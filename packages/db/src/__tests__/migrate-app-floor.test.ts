/**
 * The boot migration refuses a database whose app floor is above this build.
 *
 * An older build pointed at a database a newer one has upgraded would apply no
 * migrations (the ledger is ahead of it) and then seed, writing its own idea of
 * the system data into a schema that has moved on. So it stops before it plans
 * anything, with a message that says what to do, and changes nothing.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { AppBelowFloorError, runMigrations } from '../migrate-runtime'
import { APP_VERSION, raiseMinAppVersion } from '../upgrade-state'

const ADMIN_URL =
  process.env.DRIFT_CHECK_DATABASE_URL ?? 'postgresql://postgres:password@localhost:5432/postgres'
const DB = `qb_app_floor_${randomUUID().replace(/-/g, '').slice(0, 10)}`
const dsn = ADMIN_URL.replace(/\/[^/]+$/, `/${DB}`)
const PACKAGE_DIR = path.resolve(__dirname, '../..')
const FLOOR = '999.0.0'

let admin: postgres.Sql
let sql: postgres.Sql

function boot(): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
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
}

async function drizzleSchema(): Promise<string[]> {
  const rows = await sql<{ nspname: string }[]>`
    SELECT nspname FROM pg_namespace WHERE nspname = 'drizzle'`
  return rows.map((r) => r.nspname)
}

beforeAll(async () => {
  admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} })
  await admin.unsafe(`CREATE DATABASE ${DB}`)
  sql = postgres(dsn, { max: 1, onnotice: () => {} })
  // Only the upgrade-state tables, so that "nothing else was touched" is a
  // statement about the catalogue: no ledger, no extension, no seeded row.
  const migration = readFileSync(path.join(PACKAGE_DIR, 'drizzle/0362_upgrade_state.sql'), 'utf8')
  for (const statement of migration.split('--> statement-breakpoint')) await sql.unsafe(statement)
  await raiseMinAppVersion(sql, FLOOR)
}, 120_000)

afterAll(async () => {
  await sql?.end({ timeout: 5 }).catch(() => {})
  // Dropping a database waits for a checkpoint, which a loaded server can take minutes over.
  await admin?.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {})
  await admin?.end({ timeout: 5 }).catch(() => {})
}, 240_000)

describe('a database whose floor is above this build', () => {
  it('is refused by the executor before it plans or writes anything', async () => {
    const err = await runMigrations(dsn, { requireSessionMode: false }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AppBelowFloorError)
    expect((err as AppBelowFloorError).minAppVersion).toBe(FLOOR)
    expect((err as AppBelowFloorError).buildVersion).toBe(APP_VERSION)
    expect(await drizzleSchema()).toEqual([])
  })

  it('stops the boot CLI with exit 1 and tells the operator to upgrade or restore', async () => {
    const result = await boot()
    expect(result.code).toBe(1)
    expect(result.output).toContain(`needs Quackback ${FLOOR} or newer`)
    expect(result.output).toMatch(/Upgrade this deployment/)
    expect(result.output).toMatch(/restore a backup/)
    // Worded for the operator: no stack trace burying it.
    expect(result.output).not.toMatch(/\n\s+at /)
    expect(await drizzleSchema()).toEqual([])
  }, 60_000)

  it('is let through by a build at the floor', async () => {
    const err = await runMigrations(dsn, {
      requireSessionMode: false,
      appVersion: FLOOR,
      // The check under test is the floor; stop at the first step past it.
      onStep: (step) => {
        if (step === 'requirements') throw new Error('past the floor')
      },
    }).catch((e: unknown) => e)
    expect((err as Error).message).toBe('past the floor')
  })
})
