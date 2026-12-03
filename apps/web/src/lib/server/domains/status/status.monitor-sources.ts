/**
 * Where checks come from. A source is anything that gives a per-monitor
 * verdict: a pool of probers in one location (`probe`), or heartbeat pings
 * and inbound alerts (`push`).
 *
 * The app reads sources through one `MonitorSourceRegistry`
 * (`monitorSourceRegistry`). A single-database deployment keeps them in its
 * own `status_monitor_sources` table; a pooled deployment keeps them in the
 * registry database's `cp_monitor_sources` (`prober/prober-registry.ts`), so
 * every workspace and every prober reads one breaker per source.
 *
 * Whether a source can be trusted right now is `SourceAvailability`, which
 * callers build from the source's lease and breaker (probe) or ingest
 * liveness (push). It gates new Down confirmations through the quorum
 * evaluator and never changes a monitor's state on its own.
 */
import {
  asc,
  db,
  eq,
  sql,
  statusMonitorSources,
  type StatusMonitorSourceKind,
} from '@/lib/server/db'
import { isPooledTenancy } from '@/lib/server/workspaces/mode'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import type { TierLimits } from '@/lib/server/domains/settings/tier-limits.types'
import { createRegistrySourceRegistry } from './prober/prober-registry'

export interface MonitorSource {
  id: string
  kind: StatusMonitorSourceKind
  /** What the admin calls this location; null until the operator sets it. */
  label: string | null
  region: string | null
  enabled: boolean
  shardCount: number
  /** While in the future, the source confirms no new Down. */
  breakerOpenUntil: Date | null
}

export interface MonitorSourceRegistry {
  /** Every source, enabled or not, ordered by id. */
  listSources(): Promise<MonitorSource[]>
  /**
   * Open the source's breaker, or keep it open, until at least `holdMs` from
   * the registry's clock. Never shortens it. Returns the stored time, or null
   * when the source does not exist.
   */
  openBreaker(sourceId: string, holdMs: number): Promise<Date | null>
}

/**
 * The push source every Heartbeat monitor is checked by, so a heartbeat is
 * always 1 of 1. It holds no lease: its fence row in
 * `status_monitor_prober_claims` stays at `HEARTBEAT_EPOCH`, and it is
 * available while ingest is alive (`status.ingest-liveness.ts`).
 */
export const HEARTBEAT_SOURCE_ID = 'heartbeat'
export const HEARTBEAT_EPOCH = 0

/**
 * The push source every Inbound alert monitor is checked by: alerts POSTed
 * to its webhook URL. Like the heartbeat source it holds no lease, its fence
 * stays at `PUSH_EPOCH`, and it is available while ingest is alive.
 */
export const INBOUND_SOURCE_ID = 'inbound'
/** The fence epoch of every push source. */
export const PUSH_EPOCH = HEARTBEAT_EPOCH

export const PUSH_SOURCE_IDS = [HEARTBEAT_SOURCE_ID, INBOUND_SOURCE_ID] as const

/** Whether a source id is a push source's. */
export function isPushSourceId(sourceId: string): boolean {
  return (PUSH_SOURCE_IDS as readonly string[]).includes(sourceId)
}

/** Types checked by what is pushed to them (pings, alerts), not from locations. */
export function isPushType(checkType: string): boolean {
  return pushSourceOf(checkType) !== null
}

/**
 * The push source a check type is checked by, or null when it is probed (or
 * manual). A push-checked monitor is always 1 of 1.
 */
export function pushSourceOf(checkType: string): string | null {
  if (checkType === 'heartbeat') return HEARTBEAT_SOURCE_ID
  if (checkType === 'inbound') return INBOUND_SOURCE_ID
  return null
}

/** A source is available when it can be trusted to confirm a Down. */
export type SourceAvailability =
  /** A probe source: its lease is live and its circuit breaker is closed. */
  | { kind: 'probe'; leaseLive: boolean; breakerClosed: boolean }
  /** A push source: the process that accepts its pings is alive. */
  | { kind: 'push'; ingestAlive: boolean }

export function isSourceAvailable(availability: SourceAvailability | undefined): boolean {
  if (!availability) return false
  return availability.kind === 'probe'
    ? availability.leaseLive && availability.breakerClosed
    : availability.ingestAlive
}

/**
 * Whether the source's Up vote counts. An open breaker distrusts only a
 * source's failures (they may be our own network's), never its passes: a
 * target we reached is up. So a probe source's Up counts while its lease is
 * live, whatever its breaker says.
 */
export function countsUpVote(availability: SourceAvailability | undefined): boolean {
  if (!availability) return false
  return availability.kind === 'probe' ? availability.leaseLive : availability.ingestAlive
}

/** Whether a source's breaker is closed at `now`. */
export function isBreakerClosed(source: Pick<MonitorSource, 'breakerOpenUntil'>, now: Date) {
  return !source.breakerOpenUntil || source.breakerOpenUntil.getTime() <= now.getTime()
}

/**
 * The sources a monitor is checked from: its chosen list, or every enabled
 * probe source when it has none. A chosen source that is disabled or no
 * longer exists is not assigned. Heartbeat and Inbound alert monitors are
 * checked by their push source (`pushSourceOf`) and do not use this.
 *
 * `maxLocations` is the plan's `maxStatusMonitorLocations` (null: no limit).
 * Past it, the first locations are kept: the chosen ones in the order chosen,
 * or every location in id order. Saving refuses more than the plan allows,
 * so this only bites after a downgrade, or when a location is added to a
 * plan that allows fewer.
 */
export function assignedSourceIds(
  checkSources: readonly string[] | null,
  sources: readonly MonitorSource[],
  maxLocations: number | null = null
): string[] {
  const enabled = sources.filter((s) => s.enabled)
  const usable = new Set(enabled.map((s) => s.id))
  const assigned =
    checkSources === null
      ? enabled.filter((s) => s.kind === 'probe').map((s) => s.id)
      : [...new Set(checkSources)].filter((id) => usable.has(id))
  return maxLocations === null ? assigned : assigned.slice(0, Math.max(1, maxLocations))
}

/** How many enabled probe sources (locations) there are. */
export function probeLocationCount(sources: readonly MonitorSource[]): number {
  return sources.filter((s) => s.enabled && s.kind === 'probe').length
}

/**
 * The plan's locations per monitor, read only when there is more than one
 * location to choose from: null (no limit) otherwise, without a read.
 */
export async function monitorLocationCap(
  sources: readonly MonitorSource[],
  limits: () => Promise<Pick<TierLimits, 'maxStatusMonitorLocations'>> = () => getTierLimits()
): Promise<number | null> {
  if (probeLocationCount(sources) <= 1) return null
  return (await limits()).maxStatusMonitorLocations
}

/** The registry for a single-database deployment: this database's table. */
export const singleDatabaseSourceRegistry: MonitorSourceRegistry = {
  async listSources() {
    const rows = await db.select().from(statusMonitorSources).orderBy(asc(statusMonitorSources.id))
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      label: row.label,
      region: row.region,
      enabled: row.enabled,
      shardCount: row.shardCount,
      breakerOpenUntil: row.breakerOpenUntil,
    }))
  },

  async openBreaker(sourceId, holdMs) {
    const until = sql`now() + ${holdMs} * interval '1 millisecond'`
    const [row] = await db.transaction((tx) =>
      tx
        .update(statusMonitorSources)
        .set({
          breakerOpenUntil: sql`GREATEST(${statusMonitorSources.breakerOpenUntil}, ${until})`,
          updatedAt: sql`now()`,
        })
        .where(eq(statusMonitorSources.id, sourceId))
        .returning({ until: statusMonitorSources.breakerOpenUntil })
    )
    return row?.until ?? null
  },
}

/** The source registry for this deployment: the registry database's when pooled. */
export function monitorSourceRegistry(): MonitorSourceRegistry {
  return isPooledTenancy() ? createRegistrySourceRegistry() : singleDatabaseSourceRegistry
}
