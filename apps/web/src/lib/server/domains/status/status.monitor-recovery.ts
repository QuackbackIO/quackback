import { isTypeId, type StatusComponentId, type StatusMonitorDowntimeId } from '@quackback/ids'
import { and, eq, statusMonitorDowntimes, type Transaction } from '@/lib/server/db'
import { canSnoozeHold } from '@/lib/shared/status-monitor-alert'
import type { DowntimeRow } from './status.monitor-locks'

/** The confirmation that started a workflow, even across a restart. */
export interface WorkflowDown {
  id: StatusMonitorDowntimeId
  componentId: StatusComponentId
  confirmedAt: Date
}

export function matchesDown(downtime: DowntimeRow, down: WorkflowDown) {
  return (
    downtime.id === down.id &&
    downtime.componentId === down.componentId &&
    downtime.confirmedAt?.getTime() === down.confirmedAt.getTime()
  )
}

export function sameDown(down: WorkflowDown) {
  return and(
    eq(statusMonitorDowntimes.id, down.id),
    eq(statusMonitorDowntimes.componentId, down.componentId),
    eq(statusMonitorDowntimes.confirmedAt, down.confirmedAt)
  )
}

type Schedule = Pick<DowntimeRow, 'snoozedBy' | 'snoozedUntil' | 'postBlockedReason'>

export function activePersonSnooze(row: Schedule, now: Date) {
  return row.snoozedBy && row.snoozedUntil && row.snoozedUntil > now
    ? { by: row.snoozedBy, until: row.snoozedUntil }
    : null
}

export function canRetryPost(row: Schedule, now: Date) {
  return !activePersonSnooze(row, now) && canSnoozeHold(row.postBlockedReason)
}

/**
 * Protect the decision through the alert write or delivery claim. A short
 * recovery can reuse the downtime row. Its next confirmation is a different
 * Down event even though the row is open again.
 */
export async function monitorRecovered(
  tx: Transaction,
  event: { type: string; data: unknown }
): Promise<boolean> {
  if (event.type !== 'status.monitor_down') return false
  const { downtimeId, componentId, confirmedAt } = (event.data ?? {}) as {
    downtimeId?: string
    componentId?: string
    confirmedAt?: string
  }
  if (
    !downtimeId ||
    !componentId ||
    !isTypeId(downtimeId, 'status_downtime') ||
    !isTypeId(componentId, 'status_component')
  )
    return false

  const [current] = await tx
    .select({
      endedAt: statusMonitorDowntimes.endedAt,
      confirmedAt: statusMonitorDowntimes.confirmedAt,
    })
    .from(statusMonitorDowntimes)
    .where(
      and(
        eq(statusMonitorDowntimes.id, downtimeId),
        eq(statusMonitorDowntimes.componentId, componentId)
      )
    )
    .for('share')

  if (!current) return false
  if (current.endedAt) return true
  return (
    !!current.confirmedAt &&
    !!confirmedAt &&
    current.confirmedAt.getTime() > Date.parse(confirmedAt)
  )
}
