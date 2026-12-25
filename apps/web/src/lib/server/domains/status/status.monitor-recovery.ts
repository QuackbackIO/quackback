import { isTypeId } from '@quackback/ids'
import { and, eq, statusMonitorDowntimes, type Transaction } from '@/lib/server/db'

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
