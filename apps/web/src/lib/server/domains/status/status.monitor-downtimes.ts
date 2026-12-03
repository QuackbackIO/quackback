/**
 * A monitor's downtimes for the team: every confirmed Down, Not posted,
 * posted or dismissed, newest first. A Not posted one carries its draft,
 * which visitors never see, so this read is for people who post on the
 * status page. A downtime in a group's shared incident carries the group
 * draft's decisions: when it posts, the Snooze and the draft.
 */
import type { StatusComponentId } from '@quackback/ids'
import { getTableColumns } from 'drizzle-orm'
import {
  and,
  db,
  desc,
  eq,
  statusComponents,
  statusGroupDrafts,
  statusMonitorDowntimes,
} from '@/lib/server/db'
import { componentReadFilter } from '@/lib/server/policy/status'
import { NotFoundError } from '@/lib/shared/errors'
import { decisionColumns, withGroupDraft } from './status.monitor-group'

export type MonitorDowntimeRow = typeof statusMonitorDowntimes.$inferSelect

export async function listMonitorDowntimes(
  componentId: StatusComponentId,
  page: { offset: number; limit: number }
): Promise<{ items: MonitorDowntimeRow[]; hasMore: boolean }> {
  const [monitor] = await db
    .select({ id: statusComponents.id })
    .from(statusComponents)
    .where(and(eq(statusComponents.id, componentId), componentReadFilter('team')))
  if (!monitor) {
    throw new NotFoundError(
      'STATUS_COMPONENT_NOT_FOUND',
      `Status component ${componentId} not found`
    )
  }
  const rows = await db
    .select({ ...getTableColumns(statusMonitorDowntimes), ...decisionColumns() })
    .from(statusMonitorDowntimes)
    .leftJoin(statusGroupDrafts, withGroupDraft())
    .where(eq(statusMonitorDowntimes.componentId, componentId))
    .orderBy(desc(statusMonitorDowntimes.startedAt), desc(statusMonitorDowntimes.id))
    .offset(page.offset)
    .limit(page.limit + 1)
  return { items: rows.slice(0, page.limit), hasMore: rows.length > page.limit }
}
