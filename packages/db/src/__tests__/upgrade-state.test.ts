/**
 * Instance leases, the first-boot record and the app floor, against a real
 * database: a scratch one that carries only `0362_upgrade_state.sql`.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import {
  APP_VERSION,
  AppBelowFloorError,
  assertAppFloor,
  compareAppVersions,
  evaluateAppFloor,
  INSTANCE_LEASE_TTL_SECONDS,
  listLiveInstances,
  parseAppVersion,
  readFirstBoot,
  readLastServedAppVersion,
  recordServedVersion,
  readMinAppVersion,
  recordFirstBoot,
  releaseInstanceLease,
  raiseMinAppVersion,
  upsertInstanceLease,
} from '../upgrade-state'

const ADMIN_URL =
  process.env.DRIFT_CHECK_DATABASE_URL ?? 'postgresql://postgres:password@localhost:5432/postgres'
const DB = `qb_upgrade_state_${randomUUID().replace(/-/g, '').slice(0, 10)}`
const MIGRATION = readFileSync(
  path.resolve(__dirname, '../../drizzle/0362_upgrade_state.sql'),
  'utf8'
)

let admin: postgres.Sql
let sql: postgres.Sql

beforeAll(async () => {
  admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} })
  await admin.unsafe(`CREATE DATABASE ${DB}`)
  sql = postgres(ADMIN_URL.replace(/\/[^/]+$/, `/${DB}`), { max: 2, onnotice: () => {} })
}, 120_000)

afterAll(async () => {
  await sql?.end({ timeout: 5 }).catch(() => {})
  // Dropping a database waits for a checkpoint, which a loaded server can take minutes over.
  await admin?.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {})
  await admin?.end({ timeout: 5 }).catch(() => {})
}, 240_000)

async function applyMigration(): Promise<void> {
  for (const statement of MIGRATION.split('--> statement-breakpoint')) {
    await sql.unsafe(statement)
  }
}

describe('app versions', () => {
  it('is the version the web app ships as', () => {
    const web = JSON.parse(
      readFileSync(path.resolve(__dirname, '../../../../apps/web/package.json'), 'utf8')
    ) as { version: string }
    expect(APP_VERSION).toBe(web.version)
    expect(parseAppVersion(APP_VERSION)).not.toBeNull()
  })

  it('orders by major, minor and patch as numbers', () => {
    expect(compareAppVersions('0.17.0', '0.16.9')).toBeGreaterThan(0)
    expect(compareAppVersions('0.9.0', '0.10.0')).toBeLessThan(0)
    expect(compareAppVersions('1.0.0', '0.99.99')).toBeGreaterThan(0)
    expect(compareAppVersions('0.17.0', '0.17.0')).toBe(0)
    expect(compareAppVersions('v0.17.0', '0.17.0')).toBe(0)
  })

  it('puts a pre-release below its release, and ignores build metadata', () => {
    expect(compareAppVersions('0.17.0-rc.1', '0.17.0')).toBeLessThan(0)
    expect(compareAppVersions('0.17.0-rc.2', '0.17.0-rc.10')).toBeLessThan(0)
    expect(compareAppVersions('0.17.0-rc.1', '0.16.4')).toBeGreaterThan(0)
    expect(compareAppVersions('0.17.0+abc', '0.17.0')).toBe(0)
  })

  it('does not parse what is not a version', () => {
    expect(parseAppVersion('dev')).toBeNull()
    expect(parseAppVersion('0.17')).toBeNull()
    expect(parseAppVersion('')).toBeNull()
    expect(compareAppVersions('dev', '0.17.0')).toBeNull()
  })
})

describe('evaluateAppFloor', () => {
  it('passes with no floor, whatever the build calls itself', () => {
    expect(evaluateAppFloor('0.17.0', null).ok).toBe(true)
    expect(evaluateAppFloor('dev', null).ok).toBe(true)
  })

  it('passes at or above the floor and refuses below it', () => {
    expect(evaluateAppFloor('0.18.0', '0.18.0').ok).toBe(true)
    expect(evaluateAppFloor('0.19.1', '0.18.0').ok).toBe(true)
    expect(evaluateAppFloor('0.17.3', '0.18.0').ok).toBe(false)
  })

  it('refuses a build that cannot say what version it is once a floor exists', () => {
    expect(evaluateAppFloor('dev', '0.18.0').ok).toBe(false)
  })

  it('refuses a floor it cannot read rather than treating it as no floor', () => {
    expect(evaluateAppFloor('0.18.0', 'banana').ok).toBe(false)
  })
})

describe('before the migration has run', () => {
  it('reads no floor and no first boot, and writes nothing', async () => {
    expect(await readMinAppVersion(sql)).toBeNull()
    await expect(assertAppFloor(sql, '0.1.0')).resolves.toBeUndefined()
    expect(await readFirstBoot(sql, '0.17.0')).toBeNull()
    expect(await recordFirstBoot(sql, '0.17.0')).toBe(false)
    expect(await readLastServedAppVersion(sql)).toBeNull()
    expect(await recordServedVersion(sql, '0.17.0')).toEqual({
      firstBoot: false,
      raisedLastServed: false,
    })
    expect(
      await upsertInstanceLease(sql, { instanceId: 'a', appVersion: '0.17.0', role: 'all' })
    ).toBe(false)
    expect(await listLiveInstances(sql)).toEqual([])
    await expect(releaseInstanceLease(sql, 'a')).resolves.toBeUndefined()
  })
})

describe('with the migration applied', () => {
  beforeAll(async () => {
    await applyMigration()
    // Twice: the file is all IF NOT EXISTS, so a replay changes nothing.
    await applyMigration()
  })

  beforeEach(async () => {
    await sql.unsafe('TRUNCATE server_instances, app_version_boots, upgrade_state')
  })

  it('upserts a lease that expires one TTL from the database clock, and renews it in place', async () => {
    const lease = { instanceId: 'web-1', appVersion: '0.17.0', role: 'web' }
    expect(await upsertInstanceLease(sql, lease)).toBe(true)
    const [first] = await sql<{ started_at: Date; lease_expires_at: Date; ttl: number }[]>`
      SELECT started_at, lease_expires_at,
             extract(epoch FROM lease_expires_at - now())::float AS ttl
      FROM server_instances WHERE instance_id = 'web-1'`
    expect(first!.ttl).toBeGreaterThan(INSTANCE_LEASE_TTL_SECONDS - 5)
    expect(first!.ttl).toBeLessThanOrEqual(INSTANCE_LEASE_TTL_SECONDS)

    await sql`UPDATE server_instances SET lease_expires_at = now() + interval '1 second'`
    expect(await upsertInstanceLease(sql, lease)).toBe(true)
    const rows = await sql<{ started_at: Date; lease_expires_at: Date }[]>`
      SELECT started_at, lease_expires_at FROM server_instances`
    expect(rows).toHaveLength(1)
    expect(rows[0]!.started_at.getTime()).toBe(first!.started_at.getTime())
    expect(rows[0]!.lease_expires_at.getTime()).toBeGreaterThan(Date.now() + 60_000)
  })

  it('lists only instances whose lease has not expired', async () => {
    await upsertInstanceLease(sql, { instanceId: 'old', appVersion: '0.17.0', role: 'all' })
    await upsertInstanceLease(sql, { instanceId: 'new', appVersion: '0.18.0', role: 'worker' })
    await sql`UPDATE server_instances SET lease_expires_at = now() - interval '1 second'
              WHERE instance_id = 'old'`
    const live = await listLiveInstances(sql)
    expect(live.map((i) => [i.instanceId, i.appVersion, i.role])).toEqual([
      ['new', '0.18.0', 'worker'],
    ])
  })

  it('prunes long-expired rows on an upsert and keeps recently expired ones', async () => {
    await upsertInstanceLease(sql, { instanceId: 'gone', appVersion: '0.17.0', role: 'all' })
    await upsertInstanceLease(sql, { instanceId: 'recent', appVersion: '0.17.0', role: 'all' })
    await sql`UPDATE server_instances SET lease_expires_at = now() - interval '2 days'
              WHERE instance_id = 'gone'`
    await sql`UPDATE server_instances SET lease_expires_at = now() - interval '5 minutes'
              WHERE instance_id = 'recent'`
    await upsertInstanceLease(sql, { instanceId: 'me', appVersion: '0.18.0', role: 'all' })
    const ids = (
      await sql<{ instance_id: string }[]>`
      SELECT instance_id FROM server_instances ORDER BY instance_id`
    ).map((r) => r.instance_id)
    expect(ids).toEqual(['me', 'recent'])
  })

  it('releases its own lease and nobody else’s', async () => {
    await upsertInstanceLease(sql, { instanceId: 'a', appVersion: '0.17.0', role: 'all' })
    await upsertInstanceLease(sql, { instanceId: 'b', appVersion: '0.17.0', role: 'all' })
    await releaseInstanceLease(sql, 'a')
    expect((await listLiveInstances(sql)).map((i) => i.instanceId)).toEqual(['b'])
  })

  it('records the first boot of a version once and never moves it', async () => {
    expect(await recordFirstBoot(sql, '0.17.0')).toBe(true)
    const first = await readFirstBoot(sql, '0.17.0')
    expect(first).toBeInstanceOf(Date)
    expect(await recordFirstBoot(sql, '0.17.0')).toBe(false)
    expect((await readFirstBoot(sql, '0.17.0'))!.getTime()).toBe(first!.getTime())
    expect(await readFirstBoot(sql, '0.18.0')).toBeNull()
  })

  it('records the highest version that has served, and an older build does not lower it', async () => {
    expect(await readLastServedAppVersion(sql)).toBeNull()
    expect(await recordServedVersion(sql, '0.17.0')).toEqual({
      firstBoot: true,
      raisedLastServed: true,
    })
    expect(await readLastServedAppVersion(sql)).toBe('0.17.0')

    // The same build boots again: nothing changes.
    expect(await recordServedVersion(sql, '0.17.0')).toEqual({
      firstBoot: false,
      raisedLastServed: false,
    })

    expect((await recordServedVersion(sql, '0.18.1')).raisedLastServed).toBe(true)
    expect(await readLastServedAppVersion(sql)).toBe('0.18.1')

    // A rollback to an older build serves, and is recorded as a first boot,
    // but the highest version this database has seen stays where it was.
    expect(await recordServedVersion(sql, '0.17.5')).toEqual({
      firstBoot: true,
      raisedLastServed: false,
    })
    expect(await readLastServedAppVersion(sql)).toBe('0.18.1')
    expect(await readFirstBoot(sql, '0.17.5')).toBeInstanceOf(Date)

    // It is not the floor: recording a served version refuses nobody.
    expect(await readMinAppVersion(sql)).toBeNull()
  })

  it('records nothing for a build that cannot say what version it is', async () => {
    expect(await recordServedVersion(sql, 'dev')).toEqual({
      firstBoot: false,
      raisedLastServed: false,
    })
    expect(await readFirstBoot(sql, 'dev')).toBeNull()
    expect(await readLastServedAppVersion(sql)).toBeNull()
  })

  it('has no floor until one is written, then refuses builds below it', async () => {
    expect(await readMinAppVersion(sql)).toBeNull()
    await expect(assertAppFloor(sql, '0.17.0')).resolves.toBeUndefined()

    expect(await raiseMinAppVersion(sql, '0.18.0')).toBe(true)
    expect(await readMinAppVersion(sql)).toBe('0.18.0')
    await expect(assertAppFloor(sql, '0.18.0')).resolves.toBeUndefined()
    await expect(assertAppFloor(sql, '0.19.0')).resolves.toBeUndefined()

    const refusal = await assertAppFloor(sql, '0.17.4').catch((err: unknown) => err)
    expect(refusal).toBeInstanceOf(AppBelowFloorError)
    const err = refusal as AppBelowFloorError
    expect(err.code).toBe('app_below_floor')
    expect(err.buildVersion).toBe('0.17.4')
    expect(err.minAppVersion).toBe('0.18.0')
    expect(err.message).toContain('0.18.0')
    expect(err.message).toContain('0.17.4')
    expect(err.message).toMatch(/upgrade/i)
    expect(err.message).toMatch(/restore a backup/i)
  })

  it('only ever raises the floor', async () => {
    expect(await raiseMinAppVersion(sql, '0.18.0')).toBe(true)
    expect(await raiseMinAppVersion(sql, '0.17.0')).toBe(false)
    expect(await raiseMinAppVersion(sql, '0.18.0')).toBe(false)
    expect(await readMinAppVersion(sql)).toBe('0.18.0')
    expect(await raiseMinAppVersion(sql, '0.19.0')).toBe(true)
    expect(await readMinAppVersion(sql)).toBe('0.19.0')
    await expect(raiseMinAppVersion(sql, 'dev')).rejects.toThrow(/not a version/)
  })

  it('answers through a drizzle-style reader as well as a bare connection', async () => {
    const { drizzle } = await import('drizzle-orm/postgres-js')
    const db = drizzle(sql)
    await raiseMinAppVersion(db, '0.18.0')
    expect(await readMinAppVersion(db)).toBe('0.18.0')
    expect(
      await upsertInstanceLease(db, { instanceId: 'd', appVersion: '0.18.0', role: 'all' })
    ).toBe(true)
    expect((await listLiveInstances(db)).map((i) => i.instanceId)).toEqual(['d'])
  })
})
