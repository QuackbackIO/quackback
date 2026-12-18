/**
 * Monitor rollup retention: an hourly job that rolls hourly check counts
 * older than 90 days into daily ones, deletes daily ones older than a year
 * and trims each monitor's failed checks (`runMonitorRetention`).
 *
 * Gated on a deadline (`deadlines.ts`): a workspace with no rollups, so no
 * monitor that ever ran, never ticks or wakes for it, and one with rollups
 * wakes about once a day, when its oldest hourly day ages out. Schedule and
 * retry policy live in `jobs/definitions.ts`.
 */
import { logger } from '@/lib/server/logger'
import { dueWithin, registerWorkspaceDeadline } from '@/lib/server/jobs/deadlines'
import { nextMonitorRetentionAt, runMonitorRetention } from './status.monitor-rollups'

const log = logger.child({ component: 'status-monitor-retention' })

const QUEUE = 'status-monitor-retention'
const SLOT_MS = 60 * 60_000

registerWorkspaceDeadline(QUEUE, nextMonitorRetentionAt)

/** The cron gate: is retention due inside the next hourly slot? */
export function isMonitorRetentionDue(): Promise<boolean> {
  return dueWithin(QUEUE, SLOT_MS)
}

export async function runMonitorRetentionJob(): Promise<void> {
  const result = await runMonitorRetention(new Date())
  if (result.rolledHours > 0 || result.deletedDays > 0 || result.trimmedFailures > 0) {
    log.info(result, 'monitor rollup retention complete')
  }
}
