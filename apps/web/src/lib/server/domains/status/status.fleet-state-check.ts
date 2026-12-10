/**
 * A light check, every minute, that the per-fleet uptime tables exist, for a
 * pooled process with a fleet id. It sets or clears each refusal
 * (`status.fleet-state.ts`) and logs while one lasts, so readiness tells the
 * truth on a process that neither stamps ingest nor reads a breaker for a
 * while: a web replica nobody has opened a monitor page on, or one where the
 * migration has just run. The stores still set and clear the same flags as
 * they read and write.
 */
import type postgres from 'postgres'
import { logger } from '@/lib/server/logger'
import { fleetId } from '@/lib/server/workspaces/fleet-id'
import { getControlSql } from '@/lib/server/workspaces/registry'
import {
  clearFleetStateRefusal,
  FLEET_BREAKERS_TABLE,
  FLEET_INGEST_LIVENESS_TABLE,
  refuseFleetState,
  type FleetStateFeature,
} from './status.fleet-state'

const log = logger.child({ component: 'status-fleet-state' })

/** How often the tables are looked for. */
export const FLEET_STATE_CHECK_MS = 60_000

const FEATURES: ReadonlyArray<[FleetStateFeature, string]> = [
  ['ingestLiveness', FLEET_INGEST_LIVENESS_TABLE],
  ['breakers', FLEET_BREAKERS_TABLE],
]

/** Look for each per-fleet table once, and set or clear its refusal. */
export async function checkFleetStateTables(
  fleet: string,
  sql: postgres.Sql = getControlSql()
): Promise<void> {
  const rows = await sql<{ name: string; present: boolean }[]>`
    SELECT t.name, to_regclass(t.name) IS NOT NULL AS present
    FROM unnest(${FEATURES.map(([, table]) => table)}::text[]) AS t(name)`
  const present = new Map(rows.map((r) => [r.name, r.present]))
  for (const [feature, table] of FEATURES) {
    if (present.get(table)) clearFleetStateRefusal(feature)
    else refuseFleetState(feature, fleet)
  }
}

let timer: ReturnType<typeof setInterval> | null = null

/** Check now and every minute. Does nothing without a fleet id; a second call does nothing. */
export function startFleetStateChecks(sql: () => postgres.Sql = getControlSql): void {
  const fleet = fleetId()
  if (fleet === null || timer) return
  const check = () => {
    checkFleetStateTables(fleet, sql()).catch((err) => {
      log.warn({ err }, 'could not check for the per-fleet uptime tables')
    })
  }
  check()
  timer = setInterval(check, FLEET_STATE_CHECK_MS)
  timer.unref?.()
}

/** Stop checking, at shutdown. */
export function stopFleetStateChecks(): void {
  if (timer) clearInterval(timer)
  timer = null
}
