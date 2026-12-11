/**
 * Uptime-monitoring state a process with a fleet id keeps per fleet in the
 * registry database, and whether it is refusing that state's feature because
 * the table is missing.
 *
 * Fleets that share a registry must not share ingest liveness or circuit
 * breakers: one fleet's live web tier would vouch for another's dead one, and
 * one fleet's open breaker would hold every fleet's Downs. So a process with a
 * fleet id reads and writes only the per-fleet tables. Until the registry
 * migration creates them it never falls back to the shared ones: it refuses
 * the feature (heartbeat misses held, probe Downs held), logs an error at most
 * once a minute while it does, and readiness reports it without failing.
 *
 * Kept apart from the stores so the readiness probe can report it without
 * loading them.
 */
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'status-fleet-state' })

/** Ingest liveness per (fleet, role); stands in for `cp_status_ingest_liveness`. */
export const FLEET_INGEST_LIVENESS_TABLE = 'cp_status_fleet_ingest_liveness'
/** The circuit breaker per (source, fleet); stands in for `cp_monitor_sources.breaker_open_until`. */
export const FLEET_BREAKERS_TABLE = 'cp_monitor_fleet_breakers'

export type FleetStateFeature = 'ingestLiveness' | 'breakers'

const TABLES: Record<FleetStateFeature, string> = {
  ingestLiveness: FLEET_INGEST_LIVENESS_TABLE,
  breakers: FLEET_BREAKERS_TABLE,
}

const CONSEQUENCE: Record<FleetStateFeature, string> = {
  ingestLiveness: 'heartbeat misses are held, never confirmed Down',
  breakers: 'Down results from probes are held, never confirmed',
}

/** How often a refusal is logged again while it lasts. */
export const FLEET_STATE_REFUSAL_LOG_MS = 60_000

/** When each refused feature was last logged; a feature is refused while it has an entry. */
const refusedAt = new Map<FleetStateFeature, number>()

/** Whether `err` is Postgres's "relation does not exist". */
export function isMissingTable(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === '42P01'
}

/** Mark `feature` refused for want of its per-fleet table, and log so at most once a minute. */
export function refuseFleetState(
  feature: FleetStateFeature,
  fleet: string,
  now: number = Date.now()
): void {
  const last = refusedAt.get(feature)
  if (last !== undefined && now - last < FLEET_STATE_REFUSAL_LOG_MS) return
  refusedAt.set(feature, now)
  log.error(
    { feature, fleet, table: TABLES[feature] },
    `the registry database lacks ${TABLES[feature]}; with a fleet id ${CONSEQUENCE[feature]} ` +
      'until the registry migration creates it'
  )
}

/** `feature`'s per-fleet table answered: it is no longer refused. */
export function clearFleetStateRefusal(feature: FleetStateFeature): void {
  refusedAt.delete(feature)
}

/** The features this process refuses for want of their per-fleet tables. */
export function fleetStateRefusals(): FleetStateFeature[] {
  return [...refusedAt.keys()].sort()
}
