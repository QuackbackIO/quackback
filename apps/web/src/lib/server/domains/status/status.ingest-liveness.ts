/**
 * Whether the web tier is accepting heartbeat pings: ingest liveness.
 *
 * A heartbeat is Down when no ping arrives in time. A ping can also fail to
 * arrive because our own web tier was down or deploying, and then every
 * heartbeat would go Down at once. So each process that serves pings (role
 * `web` or `all`) stamps a row for its role every `INGEST_STAMP_INTERVAL_MS`,
 * whether or not pings arrive, and the heartbeat sweep confirms a miss only
 * when ingest was alive across the monitor's whole window.
 *
 * Each row keeps `alive_at` (the latest stamp) and `alive_since` (when its
 * current unbroken run began). A stamp more than `INGEST_GAP_MS` after the
 * last one starts a new run. Ingest is alive now when some role stamped
 * within `INGEST_GAP_MS`, and has been alive since the earliest run start
 * among those roles.
 *
 * - **Single database**: `status_ingest_liveness` in the app database.
 * - **Pooled**: the web tier is shared by every workspace, so its liveness is
 *   one row per role in the registry database's `cp_status_ingest_liveness`,
 *   created by the registry database's own migrations. Until that table
 *   exists, ingest reads as not alive: heartbeat misses are held and logged,
 *   never confirmed.
 * - **Pooled with a fleet id**: one row per (fleet, role) in
 *   `cp_status_fleet_ingest_liveness`, so one fleet's web tier never vouches
 *   for another's. Until that table exists ingest reads as not alive, the
 *   error is logged every minute and readiness reports it
 *   (`status.fleet-state.ts`); the shared table is never read. A workspace's
 *   checks also trust it only from when this process's fleet directory first
 *   held the workspace (`boundByArrival`): a workspace that just moved here
 *   from another fleet is not judged on pings this fleet could not have
 *   received.
 */
import type postgres from 'postgres'
import { db, gte, sql, statusIngestLiveness } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { getProcessRole } from '@/lib/server/process-role'
import { fleetId } from '@/lib/server/workspaces/fleet-id'
import { isPooledTenancy } from '@/lib/server/workspaces/mode'
import { directoryFirstSeenAt } from '@/lib/server/workspaces/directory'
import { getControlSql } from '@/lib/server/workspaces/registry'
import { getCurrentWorkspace } from '@/lib/server/workspaces/workspace-context'
import { clearFleetStateRefusal, isMissingTable, refuseFleetState } from './status.fleet-state'

const log = logger.child({ component: 'status-ingest-liveness' })

/** How often a process that serves pings stamps its role. */
export const INGEST_STAMP_INTERVAL_MS = 15_000
/** A role not stamped for this long is not alive, and its next stamp starts a new run. */
export const INGEST_GAP_MS = 40_000

/** The registry table a pooled deployment keeps ingest liveness in. */
export const INGEST_LIVENESS_REGISTRY_TABLE = 'cp_status_ingest_liveness'

export interface IngestLivenessStore {
  /** Stamp `role` as accepting pings at `now`. */
  stamp(role: string, now: Date): Promise<void>
  /** When ingest's current unbroken run began, or null when it is not alive at `now`. */
  aliveSince(now: Date): Promise<Date | null>
}

function toDate(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null
  return value instanceof Date ? value : new Date(value)
}

/** Ingest liveness in this database: a single-database deployment. */
export const databaseIngestLiveness: IngestLivenessStore = {
  async stamp(role, now) {
    const t = statusIngestLiveness
    const gapStart = new Date(now.getTime() - INGEST_GAP_MS).toISOString()
    await db
      .insert(t)
      .values({ role, aliveAt: now, aliveSince: now })
      .onConflictDoUpdate({
        target: t.role,
        set: {
          aliveSince: sql`CASE WHEN ${t.aliveSince} IS NULL OR ${t.aliveAt} < ${gapStart}::timestamptz
            THEN excluded.alive_since ELSE ${t.aliveSince} END`,
          aliveAt: sql`GREATEST(${t.aliveAt}, excluded.alive_at)`,
        },
      })
  },

  async aliveSince(now) {
    const t = statusIngestLiveness
    const [row] = await db
      .select({ since: sql<Date | string | null>`min(coalesce(${t.aliveSince}, ${t.aliveAt}))` })
      .from(t)
      .where(gte(t.aliveAt, new Date(now.getTime() - INGEST_GAP_MS)))
    return toDate(row?.since)
  },
}

let warnedMissing = false

/**
 * Ingest liveness in the registry database: a pooled deployment. With a fleet
 * id (by default `QUACKBACK_FLEET_ID`) it is that fleet's alone.
 */
export function createRegistryIngestLiveness(
  sqlClient: () => postgres.Sql = getControlSql,
  fleet: string | null = fleetId()
): IngestLivenessStore {
  if (fleet !== null) return fleetIngestLiveness(sqlClient, fleet)
  const missing = (err: unknown): boolean => {
    if (!isMissingTable(err)) return false
    if (!warnedMissing) {
      warnedMissing = true
      log.error(
        { table: INGEST_LIVENESS_REGISTRY_TABLE },
        'ingest liveness table is missing from the registry database; heartbeat misses are held until it exists'
      )
    }
    return true
  }
  return {
    async stamp(role, now) {
      const gapStart = new Date(now.getTime() - INGEST_GAP_MS)
      try {
        await sqlClient()`
          INSERT INTO cp_status_ingest_liveness (role, alive_at, alive_since)
          VALUES (${role}, ${now}, ${now})
          ON CONFLICT (role) DO UPDATE SET
            alive_since = CASE
              WHEN cp_status_ingest_liveness.alive_since IS NULL
                OR cp_status_ingest_liveness.alive_at < ${gapStart}
              THEN excluded.alive_since ELSE cp_status_ingest_liveness.alive_since END,
            alive_at = GREATEST(cp_status_ingest_liveness.alive_at, excluded.alive_at)`
      } catch (err) {
        if (!missing(err)) throw err
      }
    },

    async aliveSince(now) {
      try {
        const [row] = await sqlClient()<{ since: Date | null }[]>`
          SELECT min(coalesce(alive_since, alive_at)) AS since
          FROM cp_status_ingest_liveness
          WHERE alive_at >= ${new Date(now.getTime() - INGEST_GAP_MS)}`
        return toDate(row?.since)
      } catch (err) {
        if (missing(err)) return null
        throw err
      }
    },
  }
}

/** Ingest liveness for one fleet: `cp_status_fleet_ingest_liveness`, never the shared table. */
function fleetIngestLiveness(sqlClient: () => postgres.Sql, fleet: string): IngestLivenessStore {
  const missing = (err: unknown): boolean => {
    if (!isMissingTable(err)) return false
    refuseFleetState('ingestLiveness', fleet)
    return true
  }
  return {
    async stamp(role, now) {
      const gapStart = new Date(now.getTime() - INGEST_GAP_MS)
      try {
        await sqlClient()`
          INSERT INTO cp_status_fleet_ingest_liveness (fleet_id, role, alive_at, alive_since)
          VALUES (${fleet}, ${role}, ${now}, ${now})
          ON CONFLICT (fleet_id, role) DO UPDATE SET
            alive_since = CASE
              WHEN cp_status_fleet_ingest_liveness.alive_since IS NULL
                OR cp_status_fleet_ingest_liveness.alive_at < ${gapStart}
              THEN excluded.alive_since ELSE cp_status_fleet_ingest_liveness.alive_since END,
            alive_at = GREATEST(cp_status_fleet_ingest_liveness.alive_at, excluded.alive_at)`
        clearFleetStateRefusal('ingestLiveness')
      } catch (err) {
        if (!missing(err)) throw err
      }
    },

    async aliveSince(now) {
      try {
        const [row] = await sqlClient()<{ since: Date | null }[]>`
          SELECT min(coalesce(alive_since, alive_at)) AS since
          FROM cp_status_fleet_ingest_liveness
          WHERE fleet_id = ${fleet}
            AND alive_at >= ${new Date(now.getTime() - INGEST_GAP_MS)}`
        clearFleetStateRefusal('ingestLiveness')
        return toDate(row?.since)
      } catch (err) {
        if (missing(err)) return null
        throw err
      }
    },
  }
}

/**
 * `store` as one workspace's heartbeat checks may trust it: alive no earlier
 * than `arrivedAt()`, when this process's fleet directory first held the
 * workspace, and not alive while it does not hold it. A workspace that just
 * moved here from another fleet then gets a whole period and grace before a
 * miss is confirmed, as after an ingest outage: pings lost on the old fleet
 * or during the cutover never confirm a Down here. A restart starts the
 * count again, which only delays a confirmation.
 */
export function boundByArrival(
  store: IngestLivenessStore,
  arrivedAt: () => Date | null
): IngestLivenessStore {
  return {
    stamp: (role, now) => store.stamp(role, now),
    async aliveSince(now) {
      const since = await store.aliveSince(now)
      if (!since) return null
      const arrived = arrivedAt()
      if (!arrived) return null
      return arrived.getTime() > since.getTime() ? arrived : since
    },
  }
}

/** When this process's fleet directory first held the current workspace. */
function currentWorkspaceArrival(): Date | null {
  const key = getCurrentWorkspace()?.workspaceKey
  return key ? directoryFirstSeenAt(key) : null
}

/**
 * The ingest liveness store for this deployment. With a fleet id it is that
 * fleet's, bounded by when the current workspace arrived in the directory.
 */
export function ingestLiveness(): IngestLivenessStore {
  if (!isPooledTenancy()) return databaseIngestLiveness
  const store = createRegistryIngestLiveness()
  return fleetId() === null ? store : boundByArrival(store, currentWorkspaceArrival)
}

let stampTimer: ReturnType<typeof setInterval> | null = null

/**
 * Start stamping this process's role while it serves pings. Called at
 * startup on `web` and `all` processes; a second call does nothing.
 */
export function startIngestLivenessStamps(store: IngestLivenessStore = ingestLiveness()): void {
  if (stampTimer) return
  const role = getProcessRole()
  const stamp = () => {
    store.stamp(role, new Date()).catch((err) => {
      log.warn({ err, role }, 'ingest liveness stamp failed')
    })
  }
  stamp()
  stampTimer = setInterval(stamp, INGEST_STAMP_INTERVAL_MS)
  stampTimer.unref?.()
}

/** Stop stamping, at shutdown, so a stopped process stops counting as alive. */
export function stopIngestLivenessStamps(): void {
  if (stampTimer) clearInterval(stampTimer)
  stampTimer = null
}
