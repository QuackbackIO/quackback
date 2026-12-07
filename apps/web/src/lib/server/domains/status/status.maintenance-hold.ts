/**
 * Whether maintenance holds a monitor's checks right now: a Down the quorum
 * confirms opens no downtime and sends no alert while it does.
 *
 * A monitor is held while either is true:
 * - an unpaused maintenance window lists it and its current occurrence is
 *   running (posted or silent: a silent window only silences checks and
 *   alerts), unless the occurrence's posted incident was completed or deleted
 *   early, which ends the hold with it;
 * - a maintenance incident that lists it is in progress (a posted window's
 *   occurrence, or one scheduled through the incidents API or started early).
 *
 * A Down held back is marked on the monitor's state row
 * (`maintenance_held_at`) and opens as a Not posted incident when the hold
 * lifts (`releaseMaintenanceHolds`).
 */
import type { StatusComponentId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  sql,
  statusIncidentComponents,
  statusIncidents,
  statusMaintenanceWindows,
  statusMonitorSourceState,
  type Transaction,
} from '@/lib/server/db'
import { HEARTBEAT_SOURCE_ID } from './status.monitor-sources'

export async function isHeldByMaintenance(
  executor: typeof db | Transaction,
  componentId: StatusComponentId,
  now: Date
): Promise<boolean> {
  const [window] = await executor
    .select({ id: statusMaintenanceWindows.id })
    .from(statusMaintenanceWindows)
    .where(
      and(
        isNull(statusMaintenanceWindows.pausedAt),
        sql`${statusMaintenanceWindows.componentIds} @> ${JSON.stringify([componentId])}::jsonb`,
        lte(statusMaintenanceWindows.occurrenceStartAt, now),
        gt(statusMaintenanceWindows.occurrenceEndAt, now),
        sql`NOT EXISTS (SELECT 1 FROM status_incidents i
          WHERE i.id = ${statusMaintenanceWindows.incidentId}
            AND (i.status = 'completed' OR i.deleted_at IS NOT NULL))`
      )
    )
    .limit(1)
  if (window) return true
  const [incident] = await executor
    .select({ id: statusIncidents.id })
    .from(statusIncidentComponents)
    .innerJoin(statusIncidents, eq(statusIncidents.id, statusIncidentComponents.incidentId))
    .where(
      and(
        eq(statusIncidentComponents.componentId, componentId),
        eq(statusIncidents.kind, 'maintenance'),
        inArray(statusIncidents.status, ['in_progress', 'verifying']),
        isNull(statusIncidents.deletedAt)
      )
    )
    .limit(1)
  return !!incident
}

/**
 * Whether a heartbeat's miss held by maintenance has recovered: a ping was
 * stored after the hold, whether or not its Up verdict is recorded yet.
 */
export function pingedSinceHold(
  pushSourceId: string,
  lastPingAt: Date | null,
  heldAt: Date
): boolean {
  return (
    pushSourceId === HEARTBEAT_SOURCE_ID && !!lastPingAt && lastPingAt.getTime() > heldAt.getTime()
  )
}

/**
 * Store the heartbeat source's Up in place of the Down maintenance held, on
 * the transaction holding the monitor's state row lock (lock order: state
 * row, then source rows).
 */
export async function storeHeartbeatUp(
  tx: Transaction,
  componentId: StatusComponentId,
  now: Date
): Promise<void> {
  await tx
    .update(statusMonitorSourceState)
    .set({ verdict: 'up', verdictChangedAt: now, firstFailedAt: null })
    .where(
      and(
        eq(statusMonitorSourceState.componentId, componentId),
        eq(statusMonitorSourceState.sourceId, HEARTBEAT_SOURCE_ID),
        eq(statusMonitorSourceState.verdict, 'down')
      )
    )
}
