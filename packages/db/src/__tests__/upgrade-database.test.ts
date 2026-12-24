/**
 * `upgradeDatabase()`, the one upgrade routine, in the mode the self-hosted
 * boot runs it: no session-mode requirement, so the mutex is a transaction on
 * a second connection and lock waits are bounded with `SET LOCAL`. Both have
 * to be correct through a transaction-mode pooler, which rules out a session
 * advisory lock and a session-level `SET`.
 *
 * Run against its own scratch database, starting empty.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { MigrationMeta } from 'drizzle-orm/migrator'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { MIGRATION_LOCK_NS } from '../schema-ops'
import { BUNDLED_MIGRATIONS, readAppliedLedger } from '../schema-version'
import {
  MigrationMutexLost,
  upgradeDatabase,
  withLineageLockTimeout,
  type MigrationStep,
} from '../upgrade'

const ADMIN_URL = process.env.DRIFT_CHECK_DATABASE_URL!
const DB = `qb_upgrade_runner_${randomUUID().replace(/-/g, '').slice(0, 10)}`
const dsn = ADMIN_URL.replace(/\/[^/]+$/, `/${DB}`)
/** A second empty database, for the session-mode run the fleet uses. */
const SESSION_DB = `${DB}_s`
const sessionDsn = ADMIN_URL.replace(/\/[^/]+$/, `/${SESSION_DB}`)
const PACKAGE_DIR = path.resolve(__dirname, '../..')

let admin: postgres.Sql
let sql: postgres.Sql

beforeAll(async () => {
  admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} })
  await admin.unsafe(`CREATE DATABASE ${DB}`)
  await admin.unsafe(`CREATE DATABASE ${SESSION_DB}`)
  sql = postgres(dsn, { max: 2, onnotice: () => {} })
}, 120_000)

afterAll(async () => {
  await sql?.end({ timeout: 5 }).catch(() => {})
  // Dropping a database waits for a checkpoint, which a loaded server can take minutes over.
  await admin?.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {})
  await admin?.unsafe(`DROP DATABASE IF EXISTS ${SESSION_DB} WITH (FORCE)`).catch(() => {})
  await admin?.end({ timeout: 5 }).catch(() => {})
}, 240_000)

function migration(folderMillis: number, statements: string[]): MigrationMeta {
  return { sql: statements, folderMillis, hash: `h${folderMillis}`, bps: true }
}

describe('withLineageLockTimeout', () => {
  const list = [migration(1, ['A']), migration(2, ['B1', 'B2']), migration(3, ['C'])]

  it('puts SET LOCAL first in the first pending migration and leaves the rest alone', () => {
    const timed = withLineageLockTimeout(list, (m) => m.folderMillis >= 2, 30_000)
    expect(timed.map((m) => m.sql)).toEqual([
      ['A'],
      ['SET LOCAL lock_timeout = 30000', 'B1', 'B2'],
      ['C'],
    ])
    // The ledger row drizzle writes is keyed on these, so they must not move.
    expect(timed[1]!.hash).toBe('h2')
    expect(timed[1]!.folderMillis).toBe(2)
    // And the caller's list is not edited in place.
    expect(list[1]!.sql).toEqual(['B1', 'B2'])
  })

  it('never issues a session-level SET', () => {
    const timed = withLineageLockTimeout(list, () => true, 30_000)
    const statements = timed.flatMap((m) => m.sql)
    expect(statements.filter((s) => /^SET\b/i.test(s))).toEqual(['SET LOCAL lock_timeout = 30000'])
  })

  it('changes nothing when nothing is pending or no timeout is asked for', () => {
    expect(withLineageLockTimeout(list, () => false, 30_000)).toBe(list)
    expect(withLineageLockTimeout(list, () => true, undefined)).toBe(list)
  })

  it('refuses a timeout that is not a whole number of milliseconds', () => {
    expect(() => withLineageLockTimeout(list, () => true, 1.5)).toThrow(/integer/)
    expect(() => withLineageLockTimeout(list, () => true, -1)).toThrow(/integer/)
  })
})

describe('upgradeDatabase without a session-mode requirement', () => {
  it('applies the lineage once when two runs start together on an empty database', async () => {
    // Two replicas booting at once. Without a working mutex both would plan the
    // whole lineage and the second would fail on the first CREATE TABLE.
    const pending: number[] = []
    const run = () =>
      upgradeDatabase(dsn, {
        requireSessionMode: false,
        onPending: ({ tags }) => pending.push(tags.length),
      })
    const [a, b] = await Promise.all([run(), run()])

    expect(pending.sort((x, y) => x - y)).toEqual([0, BUNDLED_MIGRATIONS.length])
    expect(a.postconditions?.ok).toBe(true)
    expect(b.postconditions?.ok).toBe(true)
    const ledger = await readAppliedLedger(sql)
    expect(ledger.count).toBe(BUNDLED_MIGRATIONS.length)
  }, 400_000)

  it('runs the same steps in the same order, ending with contracts', async () => {
    const steps: MigrationStep[] = []
    const result = await upgradeDatabase(dsn, {
      requireSessionMode: false,
      onStep: (step) => steps.push(step),
    })
    expect(steps).toEqual([
      'connect',
      'lock',
      'app-floor',
      'ledger',
      'requirements',
      'extensions',
      'heal-invalid-indexes',
      'migrate',
      'concurrent-indexes',
      'seed',
      'verify',
      'contracts',
    ])
    expect(result.ledgerGap).toBeNull()
    // No contract specs exist yet: the step runs and removes nothing.
    expect(result.contracts).toEqual({ specs: 0, ran: [] })
  }, 120_000)

  it('leaves no advisory lock behind', async () => {
    // That no session-level setting is left either is a property of the
    // statements sent, covered above ('never issues a session-level SET'): the
    // run's connection is closed by the time anything here could ask it.
    await upgradeDatabase(dsn, { requireSessionMode: false, lockTimeoutMs: 30_000 })
    // pg_locks is cluster-wide, and other suites migrate their own databases.
    const locks = await sql`
      SELECT 1 FROM pg_locks l JOIN pg_database d ON d.oid = l.database
      WHERE l.locktype = 'advisory' AND l.classid = ${MIGRATION_LOCK_NS}
        AND d.datname = current_database()`
    expect(locks).toHaveLength(0)
  }, 120_000)

  it('waits behind the session lock an older build holds, then runs', async () => {
    // The key is shared, so a boot of this build and a boot (or a fleet
    // migrator) that still takes the session lock exclude each other.
    const older = postgres(dsn, { max: 1, onnotice: () => {} })
    try {
      await older.unsafe(
        `SELECT pg_advisory_lock(${MIGRATION_LOCK_NS}, hashtext(current_database()))`
      )
      const steps: MigrationStep[] = []
      const run = upgradeDatabase(dsn, {
        requireSessionMode: false,
        onStep: (step) => steps.push(step),
      })
      await new Promise((r) => setTimeout(r, 1_500))
      expect(steps).toEqual(['connect', 'lock'])

      await older.unsafe(
        `SELECT pg_advisory_unlock(${MIGRATION_LOCK_NS}, hashtext(current_database()))`
      )
      await run
      expect(steps.at(-1)).toBe('contracts')
    } finally {
      await older.end({ timeout: 5 }).catch(() => {})
    }
  }, 120_000)

  it('holds a session lock out for the whole run, index builds and seed included', async () => {
    const probe = postgres(dsn, { max: 1, onnotice: () => {} })
    const seen: Record<string, boolean> = {}
    const checks: Promise<void>[] = []
    try {
      await upgradeDatabase(dsn, {
        requireSessionMode: false,
        onStep: (step) => {
          if (step !== 'heal-invalid-indexes' && step !== 'concurrent-indexes' && step !== 'seed') {
            return
          }
          checks.push(
            probe
              .unsafe<{ got: boolean }[]>(
                `SELECT pg_try_advisory_lock(${MIGRATION_LOCK_NS}, hashtext(current_database())) AS got`
              )
              .then(([row]) => {
                seen[step] = row!.got
              })
          )
        },
      })
      await Promise.all(checks)
      expect(seen).toEqual({
        'heal-invalid-indexes': false,
        'concurrent-indexes': false,
        seed: false,
      })
    } finally {
      await probe.end({ timeout: 5 }).catch(() => {})
    }
  }, 120_000)

  it('stops when the connection holding the mutex is gone', async () => {
    // Hold this upgrade at the ledger until the disconnect finishes. A detached
    // query can miss a fast run and instead stop the next test's lock holder.
    if ((await readAppliedLedger(sql)).count === 0)
      await upgradeDatabase(dsn, { requireSessionMode: false, lockTimeoutMs: 30_000 })
    const { run, stopped } = await sql.begin(async (hold) => {
      await hold.unsafe("SET LOCAL lock_timeout = '10s'")
      await hold.unsafe('LOCK TABLE drizzle.__drizzle_migrations IN ACCESS EXCLUSIVE MODE')
      let acquired!: () => void
      const locked = new Promise<void>((resolve) => {
        acquired = resolve
      })
      const run = upgradeDatabase(dsn, {
        requireSessionMode: false,
        onStep(step) {
          if (step === 'app-floor') acquired()
        },
      })
      // Surface an early startup failure instead of waiting for a missed step.
      await Promise.race([locked, run])
      const rows = await admin.unsafe<{ stopped: boolean }[]>(
        `SELECT pg_terminate_backend(l.pid, 5000) AS stopped FROM pg_locks l
         JOIN pg_database d ON d.oid = l.database
         WHERE l.locktype = 'advisory' AND l.granted AND l.classid = ${MIGRATION_LOCK_NS}
           AND d.datname = '${DB}'`
      )
      return { run, stopped: rows.map((row) => row.stopped) }
    })
    await expect(run).rejects.toBeInstanceOf(MigrationMutexLost)
    expect(stopped).toEqual([true])
  }, 120_000)

  it('reports a hole in the ledger and changes nothing about it', async () => {
    const hole = BUNDLED_MIGRATIONS[BUNDLED_MIGRATIONS.length - 5]!
    await sql.unsafe(`DELETE FROM drizzle.__drizzle_migrations WHERE created_at = ${hole.when}`)

    const gaps: string[][] = []
    const pending: number[] = []
    const result = await upgradeDatabase(dsn, {
      requireSessionMode: false,
      onLedgerGap: (gap) => gaps.push(gap.missing),
      onPending: ({ tags }) => pending.push(tags.length),
    })

    expect(gaps).toEqual([[hole.tag]])
    expect(result.ledgerGap?.missing).toEqual([hole.tag])
    // Nothing replayed, and the ledger was not shortened to make it replay.
    expect(pending).toEqual([0])
    const ledger = await readAppliedLedger(sql)
    expect(ledger.count).toBe(BUNDLED_MIGRATIONS.length - 1)
    expect(ledger.versions.has(hole.when)).toBe(false)
    expect(result.postconditions?.ok).toBe(true)
  }, 120_000)

  it('the boot CLI prints the hole as a warning and still starts', async () => {
    const hole = BUNDLED_MIGRATIONS[BUNDLED_MIGRATIONS.length - 5]!
    const result = await new Promise<{ code: number | null; output: string }>((resolve) => {
      const child = spawn('bun', ['src/migrate.ts'], {
        cwd: PACKAGE_DIR,
        env: { ...process.env, DATABASE_URL: dsn },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let output = ''
      child.stdout.on('data', (chunk) => (output += String(chunk)))
      child.stderr.on('data', (chunk) => (output += String(chunk)))
      child.on('exit', (code) => resolve({ code, output }))
    })
    expect(result.code).toBe(0)
    expect(result.output).toContain('The migration ledger has a gap')
    expect(result.output).toContain(hole.tag)
    expect(result.output).toContain('Migrations completed successfully')
  }, 120_000)
})

describe('upgradeDatabase with session mode required', () => {
  it('applies the lineage once when two runs start together on an empty database', async () => {
    // What two pooled replicas checking out the same new workspace do: both
    // reach the fleet's `migrateDirect`, with no lease between them. The run
    // that waits must not block inside the lock call, because a blocked
    // statement keeps its snapshot and the other run's concurrent index build
    // waits for that snapshot. Neither would ever finish.
    const pending: number[] = []
    const run = () =>
      upgradeDatabase(sessionDsn, { onPending: ({ tags }) => pending.push(tags.length) })
    const [a, b] = await Promise.all([run(), run()])

    expect(pending.sort((x, y) => x - y)).toEqual([0, BUNDLED_MIGRATIONS.length])
    expect(a.postconditions?.ok).toBe(true)
    expect(b.postconditions?.ok).toBe(true)
  }, 150_000)
})
