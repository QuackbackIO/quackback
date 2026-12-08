/**
 * Who is serving a database, and the oldest build that may.
 *
 * Three facts live in the database itself (`0362_upgrade_state.sql`), because
 * the database is the one thing every server pointed at it shares:
 *
 * - **Instance leases** (`server_instances`). A serving process upserts a row
 *   when it starts and renews it while it runs. A row whose lease has not
 *   expired names a build that may still be issuing queries, which is what a
 *   later step needs to know before it removes something an older build reads.
 * - **First boots** (`app_version_boots`). The first time each build served
 *   this database. A build older than the first one that writes leases never
 *   appears in `server_instances`, so "no old lease" only means "no old server"
 *   from this record onward.
 * - **The app floor** (`upgrade_state`, key `min_app_version`). The oldest build
 *   allowed to serve this database. A build below it refuses, instead of
 *   running against a schema that no longer has what it reads.
 * - **The last-served version** (`upgrade_state`, key
 *   `last_served_app_version`). The highest build that has served this
 *   database. Recorded only: nothing reads it yet. It is what a later "this
 *   database is too old to upgrade from directly" refusal will ask.
 *
 * ## Why the floor has its own table
 *
 * Not `settings`: that row does not exist until onboarding, is read through a
 * cache, and is the table a workspace reset or import rewrites. Not `kv_store`:
 * its rows carry a TTL and a sweeper deletes them. The floor has to be readable
 * with one raw statement on a bare connection (pool checkout asks before any
 * query builder exists for that database), has to outlive every cache, and has
 * to travel with a backup, so that restoring a backup taken before an upgrade
 * also restores the lower floor.
 *
 * ## Every statement here is one plain statement
 *
 * No session state, no advisory lock, no multi-statement transaction. Each one
 * is safe through a transaction-mode pooler, which is where a self-hosted
 * install may be running and where every pooled workspace connection runs.
 *
 * ## A database that has not run the migration yet
 *
 * Reads answer "nothing" and writes report that they did nothing. A server
 * started with `SKIP_MIGRATIONS=true` ahead of its migration job, and a
 * workspace a lagging provisioner created, are both ordinary states, and
 * neither is a reason to refuse.
 */
import { sql, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

/**
 * The version this build ships as. Bump it with `apps/web/package.json`.
 *
 * A constant, so that every artifact carries the same answer: the server
 * bundle, `migrate.mjs` and `fleet-migrator.mjs` are built separately, the
 * last two have no build-time define, and a package may not import the app's
 * `package.json`. `upgrade-state.test.ts` fails when this and the web app's
 * version (which the server's `__APP_VERSION__` is defined from, and which a
 * release bumps) disagree, so a release cannot ship them apart.
 */
export const APP_VERSION: string = '0.16.1'

/** A process renews its lease this often. */
export const INSTANCE_LEASE_RENEW_SECONDS = 30
/** A lease not renewed for this long vouches for nothing: three missed renewals. */
export const INSTANCE_LEASE_TTL_SECONDS = 90
/** Expired rows are kept this long for diagnosis, then removed by the next upsert. */
export const INSTANCE_LEASE_RETENTION_SECONDS = 24 * 60 * 60

export const MIN_APP_VERSION_KEY = 'min_app_version'
export const LAST_SERVED_APP_VERSION_KEY = 'last_served_app_version'
export const APP_FLOOR_REFUSAL_CODE = 'app_below_floor'

/** A drizzle database, or a bare postgres.js connection. */
export interface UpgradeStateReader {
  execute?: (query: SQL) => Promise<unknown>
  unsafe?: (query: string, params?: never[]) => Promise<unknown>
}

async function run<T>(reader: UpgradeStateReader, query: SQL): Promise<T[]> {
  let result: unknown
  if (reader.execute) {
    result = await reader.execute(query)
  } else {
    const compiled = new PgDialect().sqlToQuery(query)
    result = await reader.unsafe!(compiled.sql, compiled.params as never[])
  }
  if (Array.isArray(result)) return result as T[]
  const rows = (result as { rows?: unknown } | null)?.rows
  return Array.isArray(rows) ? (rows as T[]) : []
}

/** True when the tables of `0362_upgrade_state` are not there yet (`42P01`). */
function isMissingTable(err: unknown): boolean {
  let current: unknown = err
  for (let depth = 0; current && depth < 4; depth++) {
    if ((current as { code?: unknown }).code === '42P01') return true
    current = (current as { cause?: unknown }).cause
  }
  return false
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

export interface ParsedAppVersion {
  major: number
  minor: number
  patch: number
  /** Dot-separated pre-release identifiers; empty for a release. */
  prerelease: string[]
}

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/** `1.2.3`, `1.2.3-rc.1`, with an optional `v` and build metadata. Null otherwise. */
export function parseAppVersion(version: string): ParsedAppVersion | null {
  const match = VERSION_PATTERN.exec(version.trim())
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  }
}

function comparePrerelease(a: string[], b: string[]): number {
  // A release sorts above any of its pre-releases.
  if (a.length === 0 || b.length === 0) return b.length - a.length
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i]
    const y = b[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) {
      if (Number(x) !== Number(y)) return Number(x) - Number(y)
    } else if (xn !== yn) {
      return xn ? -1 : 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

/** Negative when `a` is older than `b`. Null when either is not a version. */
export function compareAppVersions(a: string, b: string): number | null {
  const x = parseAppVersion(a)
  const y = parseAppVersion(b)
  if (!x || !y) return null
  return (
    x.major - y.major ||
    x.minor - y.minor ||
    x.patch - y.patch ||
    comparePrerelease(x.prerelease, y.prerelease)
  )
}

// ---------------------------------------------------------------------------
// The app floor
// ---------------------------------------------------------------------------

export type AppFloorVerdict = { ok: true } | { ok: false; reason: 'below' | 'unreadable' }

/**
 * May a build calling itself `buildVersion` serve a database whose floor is
 * `minAppVersion`?
 *
 * No floor passes anything. Once there is a floor, the only passing answer is
 * a definite "at or above it": a build that cannot say what version it is, and
 * a floor that does not read as a version, both refuse. The floor exists
 * because something was removed, so guessing in the open direction is the one
 * mistake it is there to prevent.
 */
export function evaluateAppFloor(
  buildVersion: string,
  minAppVersion: string | null
): AppFloorVerdict {
  if (minAppVersion === null) return { ok: true }
  const order = compareAppVersions(buildVersion, minAppVersion)
  if (order === null) return { ok: false, reason: 'unreadable' }
  return order >= 0 ? { ok: true } : { ok: false, reason: 'below' }
}

/** This build is older than the database allows. Worded for the operator. */
export class AppBelowFloorError extends Error {
  readonly code = APP_FLOOR_REFUSAL_CODE
  readonly buildVersion: string
  readonly minAppVersion: string

  constructor(buildVersion: string, minAppVersion: string) {
    super(
      `REFUSED [${APP_FLOOR_REFUSAL_CODE}] this database needs Quackback ${minAppVersion} or ` +
        `newer, and this build is ${buildVersion}. A newer version has already upgraded this ` +
        'database and removed parts of the schema that this build reads and writes, so running ' +
        `it here would fail or damage data. Upgrade this deployment to ${minAppVersion} or ` +
        'newer, or restore a backup of the database taken before the upgrade.'
    )
    this.name = 'AppBelowFloorError'
    this.buildVersion = buildVersion
    this.minAppVersion = minAppVersion
  }
}

/** The database's floor, or null when it has none (or has not been migrated this far). */
export async function readMinAppVersion(reader: UpgradeStateReader): Promise<string | null> {
  try {
    const rows = await run<{ value: string }>(
      reader,
      sql`SELECT value FROM upgrade_state WHERE key = ${MIN_APP_VERSION_KEY}`
    )
    return rows[0]?.value ?? null
  } catch (err) {
    if (isMissingTable(err)) return null
    throw err
  }
}

/**
 * Throw {@link AppBelowFloorError} when `buildVersion` may not serve this
 * database. A failed read throws its own error, never the refusal: callers
 * exit or refuse only on a verdict, not on a database that did not answer.
 */
export async function assertAppFloor(
  reader: UpgradeStateReader,
  buildVersion: string = APP_VERSION
): Promise<void> {
  const minAppVersion = await readMinAppVersion(reader)
  if (!evaluateAppFloor(buildVersion, minAppVersion).ok) {
    throw new AppBelowFloorError(buildVersion, minAppVersion!)
  }
}

/**
 * Raise a version stored under `key` to `version`. Returns false when it is
 * already there or higher. Compare-and-set on the value read, so two writers
 * cannot lower each other. Returns false when the table is not there yet.
 */
async function raiseStoredVersion(
  reader: UpgradeStateReader,
  key: string,
  version: string
): Promise<boolean> {
  if (!parseAppVersion(version)) throw new Error(`"${version}" is not a version`)
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      const [row] = await run<{ value: string }>(
        reader,
        sql`SELECT value FROM upgrade_state WHERE key = ${key}`
      )
      const current = row?.value ?? null
      // A stored value that does not read as a version is replaced, not kept.
      if (current !== null && (compareAppVersions(version, current) ?? 1) <= 0) return false
      const written = await run<{ key: string }>(
        reader,
        current === null
          ? sql`INSERT INTO upgrade_state (key, value) VALUES (${key}, ${version})
                ON CONFLICT (key) DO NOTHING RETURNING key`
          : sql`UPDATE upgrade_state SET value = ${version}, updated_at = now()
                WHERE key = ${key} AND value = ${current} RETURNING key`
      )
      if (written.length > 0) return true
    }
  } catch (err) {
    if (isMissingTable(err)) return false
    throw err
  }
  throw new Error(`could not raise ${key}: it kept changing underneath this writer`)
}

/**
 * Raise the floor to `version`. Returns false when it is already there or
 * higher: the floor never moves down, because what it records cannot be undone
 * by the build that asks.
 *
 * Nothing in this build calls it. It is here so the step that will (running a
 * contraction) and the check that reads the result ship and are tested
 * together.
 */
export function raiseMinAppVersion(reader: UpgradeStateReader, version: string): Promise<boolean> {
  return raiseStoredVersion(reader, MIN_APP_VERSION_KEY, version)
}

// ---------------------------------------------------------------------------
// Instance leases
// ---------------------------------------------------------------------------

export interface InstanceLease {
  instanceId: string
  appVersion: string
  role: string
}

export interface LiveInstance extends InstanceLease {
  startedAt: Date
  leaseExpiresAt: Date
}

/**
 * Register or renew a lease, one TTL from the database clock, and drop rows
 * that expired long ago. One statement. Returns false when the table is not
 * there yet.
 *
 * The same statement registers and renews, so a row a renewal finds missing
 * (pruned after a long stall, or the table created since the last attempt) is
 * simply written again.
 */
export async function upsertInstanceLease(
  reader: UpgradeStateReader,
  lease: InstanceLease
): Promise<boolean> {
  try {
    await run(
      reader,
      sql`WITH pruned AS (
            DELETE FROM server_instances
            WHERE lease_expires_at < now() - make_interval(secs => ${INSTANCE_LEASE_RETENTION_SECONDS})
              AND instance_id <> ${lease.instanceId}
          )
          INSERT INTO server_instances (instance_id, app_version, role, lease_expires_at)
          VALUES (${lease.instanceId}, ${lease.appVersion}, ${lease.role},
                  now() + make_interval(secs => ${INSTANCE_LEASE_TTL_SECONDS}))
          ON CONFLICT (instance_id) DO UPDATE
            SET lease_expires_at = EXCLUDED.lease_expires_at,
                app_version = EXCLUDED.app_version,
                role = EXCLUDED.role`
    )
    return true
  } catch (err) {
    if (isMissingTable(err)) return false
    throw err
  }
}

/** Give a lease up at shutdown, so the instance stops counting at once. */
export async function releaseInstanceLease(
  reader: UpgradeStateReader,
  instanceId: string
): Promise<void> {
  try {
    await run(reader, sql`DELETE FROM server_instances WHERE instance_id = ${instanceId}`)
  } catch (err) {
    if (!isMissingTable(err)) throw err
  }
}

/** Every instance whose lease has not expired, by the database clock. */
export async function listLiveInstances(reader: UpgradeStateReader): Promise<LiveInstance[]> {
  try {
    const rows = await run<{
      instance_id: string
      app_version: string
      role: string
      started_at: Date | string
      lease_expires_at: Date | string
    }>(
      reader,
      sql`SELECT instance_id, app_version, role, started_at, lease_expires_at
          FROM server_instances WHERE lease_expires_at > now() ORDER BY started_at, instance_id`
    )
    return rows.map((r) => ({
      instanceId: r.instance_id,
      appVersion: r.app_version,
      role: r.role,
      startedAt: new Date(r.started_at),
      leaseExpiresAt: new Date(r.lease_expires_at),
    }))
  } catch (err) {
    if (isMissingTable(err)) return []
    throw err
  }
}

// ---------------------------------------------------------------------------
// First boots
// ---------------------------------------------------------------------------

/**
 * Record that `appVersion` has served this database, if nothing says so yet.
 * Returns true when this call wrote the row. The time is the database's and is
 * never moved by a later boot.
 */
export async function recordFirstBoot(
  reader: UpgradeStateReader,
  appVersion: string = APP_VERSION
): Promise<boolean> {
  try {
    const rows = await run<{ app_version: string }>(
      reader,
      sql`INSERT INTO app_version_boots (app_version) VALUES (${appVersion})
          ON CONFLICT (app_version) DO NOTHING RETURNING app_version`
    )
    return rows.length > 0
  } catch (err) {
    if (isMissingTable(err)) return false
    throw err
  }
}

/** When `appVersion` first served this database, or null if it never has. */
export async function readFirstBoot(
  reader: UpgradeStateReader,
  appVersion: string
): Promise<Date | null> {
  try {
    const rows = await run<{ first_booted_at: Date | string }>(
      reader,
      sql`SELECT first_booted_at FROM app_version_boots WHERE app_version = ${appVersion}`
    )
    return rows[0] ? new Date(rows[0].first_booted_at) : null
  } catch (err) {
    if (isMissingTable(err)) return null
    throw err
  }
}

// ---------------------------------------------------------------------------
// The last-served version
// ---------------------------------------------------------------------------

/** The highest build that has served this database, or null when none is recorded. */
export async function readLastServedAppVersion(reader: UpgradeStateReader): Promise<string | null> {
  try {
    const rows = await run<{ value: string }>(
      reader,
      sql`SELECT value FROM upgrade_state WHERE key = ${LAST_SERVED_APP_VERSION_KEY}`
    )
    return rows[0]?.value ?? null
  } catch (err) {
    if (isMissingTable(err)) return null
    throw err
  }
}

/**
 * Record that `appVersion` is serving this database: its first boot, if this
 * is the first, and the last-served version, if this build is the highest so
 * far. A build older than one that has already served leaves the last-served
 * version where it is. A build that cannot say what version it is records
 * nothing.
 *
 * At most one read and two small writes, and on every boot after the first of
 * a version, one no-op insert and one read.
 */
export async function recordServedVersion(
  reader: UpgradeStateReader,
  appVersion: string = APP_VERSION
): Promise<{ firstBoot: boolean; raisedLastServed: boolean }> {
  if (!parseAppVersion(appVersion)) return { firstBoot: false, raisedLastServed: false }
  const firstBoot = await recordFirstBoot(reader, appVersion)
  const raisedLastServed = await raiseStoredVersion(reader, LAST_SERVED_APP_VERSION_KEY, appVersion)
  return { firstBoot, raisedLastServed }
}
