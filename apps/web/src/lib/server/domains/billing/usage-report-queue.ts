/**
 * Push a monthly usage snapshot to hosted billing.
 *
 * Self-host with no hosted URL: successful no-op, not a retry. Hourly cron
 * slots coalesce onto a per-month key; the handler reports previousUtcMonth()
 * of now (UTC) rather than the local scheduledFor wall time.
 */
import { and, isNull, sql } from 'drizzle-orm'
import { db, posts, boards } from '@/lib/server/db'
import { reportWorkspaceUsage } from '@/lib/server/control-plane/client'
import { aiTokensInUtcMonth } from '@/lib/server/domains/ai/usage-counter'
import { emailsSentInUtcMonth } from '@/lib/server/email/email-budget'
import { countSeatUsage } from '@/lib/server/domains/principals/seat-usage'
import { logger } from '@/lib/server/logger'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { TerminalJobError } from '@/lib/server/jobs/definitions'
import {
  detectPlanLimitsQuietly,
  getPlanLimits,
} from '@/lib/server/domains/plan-limits/plan-limits.service'
import { sendPlanLimitsEmailsQuietly } from '@/lib/server/domains/plan-limits/plan-limits.emails'
import { notTestPrincipal } from '@/lib/server/test-data'
import { registerWorkspaceDeadline } from '@/lib/server/jobs/deadlines'
import { readNextPlanLimitsWorkAt } from '@/lib/server/domains/plan-limits/plan-limits.deadline'
import {
  enqueueUsageReport,
  isHostedBillingConfigured,
  previousUtcMonth,
  usageReportDedupeKey,
} from './usage-report'

const log = logger.child({ component: 'usage-report' })

export { isHostedBillingConfigured }

/**
 * Wake a parked workspace for plan limits work its hourly slot does on the
 * clock (`plan-limits.deadline.ts`). No cron gate reads this, so the slot of a
 * workspace that is awake runs every hour as before.
 */
export function planLimitsDeadline(): Promise<Date | null> {
  return isHostedBillingConfigured() ? readNextPlanLimitsWorkAt() : Promise.resolve(null)
}

registerWorkspaceDeadline('usage-report', planLimitsDeadline)

const MONTH_RE = /^\d{4}-\d{2}$/

export function monthFromJob(job: ClaimedJob, now = new Date()): string {
  const raw = job.payload?.month
  if (typeof raw === 'string' && MONTH_RE.test(raw)) return raw
  return previousUtcMonth(now)
}

export function dateForUtcMonth(month: string): Date {
  const [year, mon] = month.split('-').map(Number)
  return new Date(Date.UTC(year, mon - 1, 1))
}

/** The reminder and enforcement emails ride the same hourly slot as detection. */
async function sendPlanLimitsEmailsForSlot(): Promise<void> {
  try {
    await sendPlanLimitsEmailsQuietly(await getPlanLimits())
  } catch (err) {
    log.warn({ err }, 'plan limits emails skipped')
  }
}

export async function runUsageReport(job: ClaimedJob): Promise<void> {
  if (!isHostedBillingConfigured()) {
    log.debug('usage-report skipped: hosted billing is not configured')
    return
  }
  const month = monthFromJob(job)
  if (!MONTH_RE.test(month)) {
    throw new TerminalJobError(`invalid usage-report month: ${month}`)
  }
  const monthKey = usageReportDedupeKey(month)
  if (job.dedupeKey !== monthKey) {
    // The hourly slot, at this workspace's stable offset, doubles as plan
    // limits detection, so a drop on the clock (a term lapsing) starts its
    // grace without anyone visiting. It never fails the slot.
    await detectPlanLimitsQuietly()
    await sendPlanLimitsEmailsForSlot()
    await enqueueUsageReport({ month })
    return
  }
  // The month's report is also what a visit queues for a parked workspace
  // (`jobs/parked-visits.ts`), which runs no hourly slot: it detects here too, so a
  // workspace parked over its limits starts its grace (and gets the start
  // email) at the first report after a month boundary, or at its next request
  // if that comes first.
  await detectPlanLimitsQuietly()
  const at = dateForUtcMonth(month)
  const [aiTokens, emailsSent, seats, postRow, boardRow] = await Promise.all([
    aiTokensInUtcMonth(at),
    emailsSentInUtcMonth(at),
    countSeatUsage(),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(posts)
      .where(and(isNull(posts.deletedAt), notTestPrincipal(posts.principalId))),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(boards)
      .where(isNull(boards.deletedAt)),
  ])
  await reportWorkspaceUsage({
    month,
    aiTokens,
    emailsSent,
    teamSeatCount: seats.members,
    pendingInviteCount: seats.pendingInvites,
    postCount: postRow[0]?.count ?? 0,
    boardCount: boardRow[0]?.count ?? 0,
  })
}
