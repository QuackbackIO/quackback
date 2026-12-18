/**
 * The migration mutex under failure: what a run does when the connection that
 * holds it goes away, in the middle of a step as well as between two, and what
 * it must never have in flight while an index build starts.
 *
 * The database tests run against their own scratch databases, starting empty.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import {
  CONCURRENT_INDEX_SPECS,
  MIGRATION_LOCK_NS,
  ensureConcurrentIndexes,
  type ConcurrentIndexSpec,
} from '../schema-ops'
import { BUNDLED_MIGRATIONS } from '../schema-version'
import {
  CANCEL_BLOCKING_LOCK_WAITS_SQL,
  MigrationMutexLost,
  assertSessionMutexHeld,
  lockWaitWatch,
  mutexKeepalive,
  sessionLockHeldSql,
  upgradeDatabase,
  withTransactionMutex,
  type LockWaitCancelledEvent,
} from '../upgrade'

const ADMIN_URL = process.env.DRIFT_CHECK_DATABASE_URL!
const DB = `qb_upgrade_mutex_${randomUUID().replace(/-/g, '').slice(0, 10)}`
const dsn = ADMIN_URL.replace(/\/[^/]+$/, `/${DB}`)

let admin: postgres.Sql
let sql: postgres.Sql

beforeAll(async () => {
  admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} })
  await admin.unsafe(`CREATE DATABASE ${DB}`)
  sql = postgres(dsn, { max: 2, onnotice: () => {} })
}, 120_000)

afterAll(async () => {
  await sql?.end({ timeout: 5 }).catch(() => {})
  // Dropping a database waits for a checkpoint, which a loaded server can take minutes over.
  await admin?.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {})
  await admin?.end({ timeout: 5 }).catch(() => {})
}, 240_000)

/** Close whichever backend holds the migration advisory lock on the scratch database. */
const TERMINATE_LOCK_HOLDER = `
  SELECT pg_terminate_backend(l.pid) FROM pg_locks l
  JOIN pg_database d ON d.oid = l.database
  WHERE l.locktype = 'advisory' AND l.classid = ${MIGRATION_LOCK_NS} AND d.datname = '${DB}'`

/** Sent without waiting. `.catch` is what sends it: a postgres.js query runs when awaited. */
function terminateLockHolderSoon(): void {
  admin.unsafe(TERMINATE_LOCK_HOLDER).catch(() => {})
}

const noHooks = { abort: async () => {}, onReleaseError: () => {} }

describe('mutexKeepalive', () => {
  it('pings on its interval, one ping at a time', async () => {
    vi.useFakeTimers()
    try {
      const answers: Array<() => void> = []
      const ping = vi.fn(() => new Promise<void>((resolve) => answers.push(resolve)))
      const keepalive = mutexKeepalive(ping, 1_000, () => {})
      keepalive.start()
      await vi.advanceTimersByTimeAsync(5_000)
      // The first has not answered, so no second was sent behind it.
      expect(ping).toHaveBeenCalledTimes(1)
      answers[0]!()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(ping).toHaveBeenCalledTimes(2)
      answers[1]!()
      await keepalive.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('stop waits for the ping in flight, and nothing is sent until it is started again', async () => {
    // An index build must not start while the holder has a statement running.
    vi.useFakeTimers()
    try {
      let answer!: () => void
      const ping = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)))
      const keepalive = mutexKeepalive(ping, 1_000, () => {})
      keepalive.start()
      await vi.advanceTimersByTimeAsync(1_000)
      let stopped = false
      void keepalive.stop().then(() => (stopped = true))
      await vi.advanceTimersByTimeAsync(10_000)
      expect(stopped).toBe(false)
      answer()
      await vi.advanceTimersByTimeAsync(1)
      expect(stopped).toBe(true)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(ping).toHaveBeenCalledTimes(1)
      keepalive.start()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(ping).toHaveBeenCalledTimes(2)
      answer()
      await keepalive.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports a ping that failed, and stop still resolves', async () => {
    vi.useFakeTimers()
    try {
      const onLost = vi.fn()
      const gone = new Error('connection closed')
      const keepalive = mutexKeepalive(() => Promise.reject(gone), 1_000, onLost)
      keepalive.start()
      await vi.advanceTimersByTimeAsync(1_000)
      await keepalive.stop()
      expect(onLost).toHaveBeenCalledWith(gone)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('ensureConcurrentIndexes and its guard', () => {
  const specs: ConcurrentIndexSpec[] = ['a_idx', 'b_idx', 'c_idx'].map((name) => ({
    name,
    concurrent: true,
    ddl: `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name} ON t (n)`,
  }))

  function stubSql() {
    const statements: string[] = []
    const stub = {
      unsafe: async (statement: string) => {
        statements.push(statement)
        return []
      },
    }
    return { statements, sql: stub as unknown as postgres.Sql }
  }

  it('asks before every build, and waits for the answer before it builds', async () => {
    const { statements, sql: stub } = stubSql()
    const order: string[] = []
    await ensureConcurrentIndexes(
      stub,
      specs,
      (event) => event.phase === 'start' && order.push(`build ${event.name}`),
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        order.push('asked')
      }
    )
    expect(order).toEqual(['asked', 'build a_idx', 'asked', 'build b_idx', 'asked', 'build c_idx'])
    expect(statements.filter((s) => s.startsWith('CREATE INDEX'))).toHaveLength(3)
  })

  it('builds nothing more once the guard refuses', async () => {
    const { statements, sql: stub } = stubSql()
    let asked = 0
    const refusal = new MigrationMutexLost(new Error('gone'))
    await expect(
      ensureConcurrentIndexes(
        stub,
        specs,
        () => {},
        async () => {
          if (++asked === 2) throw refusal
        }
      )
    ).rejects.toBe(refusal)
    expect(statements.filter((s) => s.startsWith('CREATE INDEX'))).toEqual([specs[0]!.ddl])
  })
})

describe('upgradeDatabase options', () => {
  it('refuses a negative lock timeout before it connects to anything', async () => {
    const steps: string[] = []
    await expect(
      // Nothing listens there: reaching the database would be a different error.
      upgradeDatabase('postgresql://nobody@127.0.0.1:1/nowhere', {
        requireSessionMode: false,
        lockTimeoutMs: -1,
        onStep: (step) => steps.push(step),
      })
    ).rejects.toThrow(/lockTimeoutMs must be a non-negative integer/)
    expect(steps).toEqual([])
  })
})

describe('withTransactionMutex', () => {
  it('stops the work and fails when the holder goes away while the body is still working', async () => {
    const abort = vi.fn(async () => {})
    await expect(
      withTransactionMutex(
        dsn,
        async () => {
          await admin.unsafe(TERMINATE_LOCK_HOLDER)
          // A step that goes on for a while after the holder has gone.
          await new Promise((resolve) => setTimeout(resolve, 1_000))
          return 'finished'
        },
        { abort, onReleaseError: () => {}, keepaliveMs: 20 }
      )
    ).rejects.toBeInstanceOf(MigrationMutexLost)
    expect(abort).toHaveBeenCalledTimes(1)
  }, 60_000)

  it('asks nothing of the holder while the body works quietly', async () => {
    // `quietly` is how the index builds run: the keepalive would otherwise put
    // a statement, and so a snapshot, on the holder while a build starts.
    // `state_change` moves each time the holder runs a statement.
    const holderLastActive = async () => {
      const [row] = await admin.unsafe<{ changed: string }[]>(
        `SELECT a.state_change::text AS changed
         FROM pg_stat_activity a JOIN pg_locks l ON l.pid = a.pid
         JOIN pg_database d ON d.oid = l.database
         WHERE l.locktype = 'advisory' AND l.classid = ${MIGRATION_LOCK_NS}
           AND d.datname = '${DB}'`
      )
      return row!.changed
    }
    const seen = { quietBefore: '', quietAfter: '', loudBefore: '', loudAfter: '' }
    await withTransactionMutex(
      dsn,
      async ({ quietly, assertHeld }) => {
        await quietly(async () => {
          await assertHeld()
          seen.quietBefore = await holderLastActive()
          await new Promise((resolve) => setTimeout(resolve, 500))
          seen.quietAfter = await holderLastActive()
        })
        // And it comes back afterwards, or a long lineage would idle the holder out.
        seen.loudBefore = await holderLastActive()
        await new Promise((resolve) => setTimeout(resolve, 500))
        seen.loudAfter = await holderLastActive()
      },
      { ...noHooks, keepaliveMs: 10 }
    )
    expect(seen.quietAfter).toBe(seen.quietBefore)
    expect(seen.loudAfter).not.toBe(seen.loudBefore)
  }, 60_000)
})

describe('sessionLockHeldSql', () => {
  it('finds the lock for a negative second key as well as a positive one', async () => {
    // pg_locks shows the second key as an unsigned oid, and hashtext() is
    // negative for about half of all database names. A wrong cast would refuse
    // every upgrade of those databases.
    const work = postgres(dsn, { max: 1, max_lifetime: null, onnotice: () => {} })
    const held = async (key: string) =>
      (await work.unsafe<{ held: boolean }[]>(sessionLockHeldSql(key)))[0]?.held
    try {
      expect(await held('-5')).toBe(false)
      await work.unsafe(`SELECT pg_advisory_lock(${MIGRATION_LOCK_NS}, -5)`)
      expect(await held('-5')).toBe(true)
      expect(await held('5')).toBe(false)
      await work.unsafe(`SELECT pg_advisory_lock(${MIGRATION_LOCK_NS}, 2147483647)`)
      expect(await held('2147483647')).toBe(true)
      await work.unsafe(`SELECT pg_advisory_lock(${MIGRATION_LOCK_NS}, -2147483648)`)
      expect(await held('-2147483648')).toBe(true)
    } finally {
      await work.end({ timeout: 5 }).catch(() => {})
    }
  }, 60_000)
})

describe('assertSessionMutexHeld', () => {
  it('passes on the backend that took the lock, and fails once that backend is gone', async () => {
    // postgres.js reopens a dropped connection without a word. The new backend
    // answers every statement and holds no lock.
    const work = postgres(dsn, { max: 1, max_lifetime: null, onnotice: () => {} })
    try {
      await expect(assertSessionMutexHeld(work)).rejects.toBeInstanceOf(MigrationMutexLost)
      await work.unsafe(
        `SELECT pg_advisory_lock(${MIGRATION_LOCK_NS}, hashtext(current_database()))`
      )
      await expect(assertSessionMutexHeld(work)).resolves.toBeUndefined()

      await admin.unsafe(TERMINATE_LOCK_HOLDER)
      // Let the client notice the closed socket, as it would between two steps.
      await new Promise((resolve) => setTimeout(resolve, 200))
      await expect(assertSessionMutexHeld(work)).rejects.toBeInstanceOf(MigrationMutexLost)
      // And the connection is usable again, which is exactly the hazard.
      const [row] = await work.unsafe<{ one: number }[]>('SELECT 1 AS one')
      expect(row?.one).toBe(1)
    } finally {
      await work.end({ timeout: 5 }).catch(() => {})
    }
  }, 60_000)
})

describe('upgradeDatabase when the mutex holder goes away mid-step', () => {
  it('stops a lineage in flight, so nothing of it commits', async () => {
    // The keepalive notices while the lineage transaction is still running.
    // Waiting for the next step to ask would let the whole lineage commit
    // with nothing guarding it.
    let applied = 0
    const run = upgradeDatabase(dsn, {
      requireSessionMode: false,
      mutexKeepaliveMs: 20,
      // The lineage is under way, past the last point a step asks.
      onMigration: () => {
        if (++applied === 3) terminateLockHolderSoon()
      },
    })
    await expect(run).rejects.toBeInstanceOf(MigrationMutexLost)
    expect(applied).toBeGreaterThanOrEqual(3)
    // Drizzle creates the ledger table before the lineage transaction, so it
    // is there. It records nothing, and no table of the lineage exists.
    const [row] = await sql<{ applied: number; posts: string | null }[]>`
      SELECT (SELECT count(*)::int FROM drizzle.__drizzle_migrations) AS applied,
             to_regclass('public.posts')::text AS posts`
    expect(row).toEqual({ applied: 0, posts: null })
  }, 120_000)

  it('asks before every index build, so a holder lost during one stops the next', async () => {
    // The holder has to be gone before the first build ends. An empty table
    // builds in tens of milliseconds, less than a busy machine can take to
    // deliver the termination, so the first build is held open: a concurrent
    // build waits for every older snapshot before it finishes, and this one is
    // released only once the holder's lock has gone with its backend.
    const blocker = postgres(dsn, { max: 1, onnotice: () => {} })
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    let snapshotTaken!: () => void
    const taken = new Promise<void>((resolve) => (snapshotTaken = resolve))
    const olderSnapshot = blocker.begin('isolation level repeatable read', async (tx) => {
      await tx`SELECT 1`
      snapshotTaken()
      await released
    })
    olderSnapshot.catch(() => {})
    await Promise.race([taken, olderSnapshot])

    const holderGone = async () => {
      await admin.unsafe(TERMINATE_LOCK_HOLDER)
      const deadline = Date.now() + 30_000
      for (;;) {
        const [row] = await admin.unsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM pg_locks l
           JOIN pg_database d ON d.oid = l.database
           WHERE l.locktype = 'advisory' AND l.classid = ${MIGRATION_LOCK_NS} AND d.datname = '${DB}'`
        )
        if (row?.n === 0) return
        if (Date.now() > deadline) throw new Error('the mutex holder is still there after 30 s')
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }

    let gone: Promise<void> | undefined
    const built: string[] = []
    try {
      const run = upgradeDatabase(dsn, {
        requireSessionMode: false,
        onIndexBuild: (event) => {
          if (event.phase === 'done') built.push(event.name)
          if (event.phase === 'start' && !gone) {
            gone = holderGone()
            void gone.then(release, release)
          }
        },
      })
      const outcome = await run.then(
        () => 'finished',
        (error: unknown) => error
      )
      // A holder that never goes fails here, by name, instead of as a timeout.
      await gone
      expect(outcome).toBeInstanceOf(MigrationMutexLost)
    } finally {
      release()
      await olderSnapshot.catch(() => {})
      await blocker.end({ timeout: 5 }).catch(() => {})
    }
    // The lineage committed. The build in flight was left to finish (killing
    // it would leave an invalid index to rebuild from nothing), and none
    // followed it.
    const [ledger] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`
    expect(ledger?.n).toBe(BUNDLED_MIGRATIONS.length)
    expect(built).toHaveLength(1)
    const [first] = await sql<{ valid: boolean | null }[]>`
      SELECT (SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass(${built[0]!})) AS valid`
    expect(first?.valid).toBe(true)
    const last = CONCURRENT_INDEX_SPECS.filter((spec) => spec.concurrent).at(-1)!
    const [row] = await sql<{ idx: string | null }[]>`SELECT to_regclass(${last.name})::text AS idx`
    expect(row?.idx).toBeNull()
  }, 180_000)

  it('a later run finishes what both stopped runs left', async () => {
    // "Anything already committed stays; start again and it continues."
    const built: string[] = []
    const result = await upgradeDatabase(dsn, {
      requireSessionMode: false,
      onIndexBuild: (event) => event.phase === 'done' && built.push(event.name),
    })
    expect(built).toContain(CONCURRENT_INDEX_SPECS.filter((spec) => spec.concurrent).at(-1)!.name)
    expect(built.length).toBeGreaterThan(10)
    expect(result.postconditions?.ok).toBe(true)
  }, 180_000)
})

describe('upgradeDatabase when an older build queues on the migration lock', () => {
  // Builds before 0.17 block in `pg_advisory_lock`, and a blocked statement
  // keeps its snapshot. A concurrent index build waits for that snapshot, the
  // older build waits for the lock, and the lock is held until the builds end.
  const [firstSpec, secondSpec] = CONCURRENT_INDEX_SPECS.filter((spec) => spec.concurrent)

  const OLD_BUILD_WAITING = `
    SELECT count(*)::int AS n FROM pg_locks l
    JOIN pg_database d ON d.oid = l.database
    WHERE l.locktype = 'advisory' AND NOT l.granted
      AND l.classid = ${MIGRATION_LOCK_NS} AND d.datname = '${DB}'`
  const TERMINATE_OLD_BUILD = `
    SELECT pg_terminate_backend(l.pid) FROM pg_locks l
    JOIN pg_database d ON d.oid = l.database
    WHERE l.locktype = 'advisory' AND NOT l.granted
      AND l.classid = ${MIGRATION_LOCK_NS} AND d.datname = '${DB}'`

  async function runWithOlderBuildQueued() {
    // Whatever ran before, or nothing: an upgraded database with exactly two
    // boot indexes to build.
    await upgradeDatabase(dsn, { requireSessionMode: false })
    await sql.unsafe(`DROP INDEX IF EXISTS "${firstSpec!.name}"`)
    await sql.unsafe(`DROP INDEX IF EXISTS "${secondSpec!.name}"`)

    // Holds the first build open until the older build is seen waiting, so the
    // older build is queued while one build is in flight and before the next
    // starts, however fast an empty table builds.
    const blocker = postgres(dsn, { max: 1, onnotice: () => {} })
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    let snapshotTaken!: () => void
    const taken = new Promise<void>((resolve) => (snapshotTaken = resolve))
    const olderSnapshot = blocker.begin('isolation level repeatable read', async (tx) => {
      await tx`SELECT 1`
      snapshotTaken()
      await released
    })
    olderSnapshot.catch(() => {})
    await Promise.race([taken, olderSnapshot])

    // The older build's runner: one connection, blocked on the lock.
    const older = postgres(dsn, { max: 1, onnotice: () => {} })
    let olderOutcome: Promise<unknown> | undefined
    const queueOlderBuild = async () => {
      olderOutcome =
        older`SELECT pg_advisory_lock(${MIGRATION_LOCK_NS}, hashtext(current_database()))`
          .then(() => 'got the lock')
          .catch((error: { code?: string }) => error.code)
      const deadline = Date.now() + 30_000
      for (;;) {
        const [row] = await admin.unsafe<{ n: number }[]>(OLD_BUILD_WAITING)
        if (row?.n === 1) return
        if (Date.now() > deadline) throw new Error('the older build never queued on the lock')
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }

    let queued: Promise<void> | undefined
    const built: string[] = []
    const cancelled: number[] = []
    try {
      const run = upgradeDatabase(dsn, {
        requireSessionMode: false,
        onIndexBuild: (event) => {
          if (event.phase === 'done') built.push(event.name)
          if (event.phase === 'start' && !queued) {
            queued = queueOlderBuild()
            void queued.then(release, release)
          }
        },
        onLockWaitCancelled: (event) => cancelled.push(...event.pids),
      })
      let timer: ReturnType<typeof setTimeout> | undefined
      const outcome = await Promise.race([
        run.then(
          () => 'finished',
          (error: unknown) => error
        ),
        // Well past a slow build on a busy machine: a run that hangs never ends.
        new Promise<string>((resolve) => (timer = setTimeout(() => resolve('hung'), 75_000))),
      ])
      clearTimeout(timer)
      await queued
      if (outcome === 'hung') {
        // Let the run end, so the failure is the assertion and not a timeout.
        await admin.unsafe(TERMINATE_OLD_BUILD)
        await run.catch(() => {})
      }
      expect(outcome).toBe('finished')
      // The older build's wait was cancelled: its runner fails and starts again.
      expect(await olderOutcome).toBe('57014')
      expect(cancelled).toHaveLength(1)
    } finally {
      release()
      await olderSnapshot.catch(() => {})
      await blocker.end({ timeout: 5 }).catch(() => {})
      await older.end({ timeout: 5 }).catch(() => {})
    }
    expect(built).toEqual([firstSpec!.name, secondSpec!.name])
    const [row] = await sql<{ valid: number; invalid: number }[]>`
      SELECT count(*) FILTER (WHERE indisvalid)::int AS valid,
             count(*) FILTER (WHERE NOT indisvalid)::int AS invalid
        FROM pg_index
       WHERE indexrelid IN (to_regclass(${firstSpec!.name}), to_regclass(${secondSpec!.name}))`
    expect(row).toEqual({ valid: 2, invalid: 0 })
  }

  it("cancels the older build's wait, so the index builds finish", async () => {
    await runWithOlderBuildQueued()
  }, 180_000)

  it('leaves an older build alone while no index build is waiting on it', async () => {
    const holder = postgres(dsn, { max: 1, onnotice: () => {} })
    const older = postgres(dsn, { max: 1, onnotice: () => {} })
    try {
      await holder.unsafe(
        `SELECT pg_advisory_lock(${MIGRATION_LOCK_NS}, hashtext(current_database()))`
      )
      let outcome = 'waiting'
      const wait =
        older`SELECT pg_advisory_lock(${MIGRATION_LOCK_NS}, hashtext(current_database()))`
          .then(() => (outcome = 'got the lock'))
          .catch((error: { code?: string }) => (outcome = String(error.code)))
      for (;;) {
        const [row] = await admin.unsafe<{ n: number }[]>(OLD_BUILD_WAITING)
        if (row?.n === 1) break
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect(await sql.unsafe(CANCEL_BLOCKING_LOCK_WAITS_SQL)).toHaveLength(0)
      expect(outcome).toBe('waiting')
      await holder.unsafe(
        `SELECT pg_advisory_unlock(${MIGRATION_LOCK_NS}, hashtext(current_database()))`
      )
      await wait
      expect(outcome).toBe('got the lock')
    } finally {
      await holder.end({ timeout: 5 }).catch(() => {})
      await older.end({ timeout: 5 }).catch(() => {})
    }
  }, 60_000)
})

describe('lockWaitWatch', () => {
  it('stops looking once it is refused permission to cancel, and says so once', async () => {
    // An older build that connects as another role: this one may not cancel it.
    const role = `qb_lock_watch_${randomUUID().replace(/-/g, '').slice(0, 10)}`
    await admin.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD 'watch'`)
    const limited = new URL(dsn)
    limited.username = role
    limited.password = 'watch'

    const holder = postgres(dsn, { max: 1, onnotice: () => {} })
    const older = postgres(dsn, { max: 1, onnotice: () => {} })
    const builder = postgres(dsn, { max: 1, onnotice: () => {} })
    const LOCK = `pg_advisory_lock(${MIGRATION_LOCK_NS}, hashtext(current_database()))`
    const waiting = async (what: string) => {
      const deadline = Date.now() + 30_000
      for (;;) {
        const [row] = await admin.unsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
           WHERE a.datname = '${DB}' AND NOT l.granted AND l.locktype = '${what}'`
        )
        if (row?.n === 1) return
        if (Date.now() > deadline) throw new Error(`nothing is waiting on ${what}`)
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }
    const looks = async () => {
      const [row] = await admin.unsafe<{ at: string | null }[]>(
        `SELECT query_start::text AS at FROM pg_stat_activity WHERE usename = '${role}'`
      )
      return row?.at ?? null
    }
    const events: LockWaitCancelledEvent[] = []
    const watch = lockWaitWatch(limited.toString(), (event) => events.push(event), 10)
    let build: Promise<unknown> | undefined
    try {
      await sql.unsafe('CREATE TABLE IF NOT EXISTS lock_watch_t (n int)')
      await holder.unsafe(`SELECT ${LOCK}`)
      const wait = older.unsafe(`SELECT ${LOCK}`)
      wait.catch(() => {})
      await waiting('advisory')
      build = builder.unsafe('CREATE INDEX CONCURRENTLY lock_watch_idx ON lock_watch_t (n)')
      build.catch(() => {})
      await waiting('virtualxid')

      watch.start()
      const deadline = Date.now() + 30_000
      while (events.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      // Many intervals later it has sent nothing more.
      const last = await looks()
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(await looks()).toBe(last)
      expect(last).not.toBeNull()
      expect(events).toHaveLength(1)
      expect((events[0]!.error as { code?: string }).code).toBe('42501')
      // The older build was not touched: it gets the lock when the holder goes.
      await holder.unsafe(
        `SELECT pg_advisory_unlock(${MIGRATION_LOCK_NS}, hashtext(current_database()))`
      )
      await wait
      await build
    } finally {
      await watch.stop()
      await holder.end({ timeout: 5 }).catch(() => {})
      await older.end({ timeout: 5 }).catch(() => {})
      await build?.catch(() => {})
      await builder.end({ timeout: 5 }).catch(() => {})
      await sql.unsafe('DROP TABLE IF EXISTS lock_watch_t').catch(() => {})
      await admin.unsafe(`DROP ROLE IF EXISTS ${role}`).catch(() => {})
    }
  }, 120_000)

  it('reports a look that fails once, and stop still resolves', async () => {
    // Nothing listens on the discard port: every look fails to connect.
    const events: LockWaitCancelledEvent[] = []
    const watch = lockWaitWatch(
      'postgresql://postgres:password@127.0.0.1:9/postgres?connect_timeout=1',
      (event) => events.push(event),
      10
    )
    watch.start()
    const deadline = Date.now() + 30_000
    while (events.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
    await watch.stop()
    expect(events).toHaveLength(1)
    expect(events[0]!.pids).toEqual([])
    expect(events[0]!.error).toBeInstanceOf(Error)
  }, 60_000)
})
