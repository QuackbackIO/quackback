import { db } from '@/lib/server/db'
import { WARNING_WINDOW_PREFIX } from '@/lib/server/domains/sla/sla-warning-timers'
import { postponedWarning } from '@/lib/server/domains/sla/sla-warning-clock'
import { DispatchProgress } from './workflow-dispatch-progress'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import type { EventData } from '@/lib/server/events/types'
import { runWorkflowDispatch } from './workflow-dispatch-queue'
import type { WarningLeads } from './workflow-sla-warning'

/** A delayed warning may only dispatch its original group. Missing
 * routing data would turn a timer into a second unrestricted dispatch. */
export async function runWorkflowSlaWarning(job: ClaimedJob): Promise<void> {
  const event = job.payload.event as EventData | undefined
  const { originalDueAt } = job.payload
  const progress = job.payload.progress as { warningLeads?: WarningLeads } | undefined
  const leads = Object.values(progress?.warningLeads ?? {})
  if (
    event?.type !== 'sla.approaching_breach' ||
    typeof originalDueAt !== 'string' ||
    !leads.length ||
    leads[0] !== job.payload.leadMinutes ||
    !leads.every((lead) => Number.isInteger(lead) && lead > 0 && lead === leads[0])
  ) {
    throw new Error('Invalid workflow SLA warning timer')
  }
  const receipt = new DispatchProgress(job)
  // Check inherited decisions before evaluating the audience, send
  // window or frequency cap at what may now be the wrong time.
  const freshWindow = job.dedupeKey?.startsWith(WARNING_WINDOW_PREFIX) && !receipt.previous.wait
  if ((!receipt.previous.remaining || freshWindow) && !receipt.previous.skippedWarnings) {
    const deferred = await db.transaction(async (tx) => {
      const move = await postponedWarning(tx, event, leads[0], originalDueAt)
      if (!move) return false
      await receipt.deferWarning(tx, {
        queue: job.queue,
        dedupeKey: freshWindow
          ? `${WARNING_WINDOW_PREFIX}resume:${job.jobId}`
          : `workflow-sla-warning:resume:${job.jobId}`,
        payload: {
          ...job.payload,
          event: { ...event, data: { ...event.data, dueAt: move.deadline } },
        },
        // The snooze can be visible before its pause reaction runs.
        runAt:
          move.paused && !move.pausedAt && !event.data.ticketId
            ? new Date(Date.now() + 10_000)
            : move.runAt,
        maxAttempts: job.maxAttempts,
      })
      return true
    })
    if (deferred) return
  }
  await runWorkflowDispatch(job)
}
