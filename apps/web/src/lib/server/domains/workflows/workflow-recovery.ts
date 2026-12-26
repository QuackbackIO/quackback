import { and, db, workflowRuns, type Workflow, type WorkflowRun } from '@/lib/server/db'
import type { EventData } from '@/lib/server/events/types'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { isFeaturePaused } from '@/lib/server/domains/plan-limits/plan-limits.service'
import { getWorkflow } from './workflow.service'
import {
  checkpoint,
  ownsJob,
  reclaimCheckpoint,
  runningClaim,
  settleRunning,
} from './workflow-checkpoint'
import { recoverConversationRun } from './workflow.engine'
import { interruptWithReason } from './workflow-failure'
import { DispatchProgress } from './workflow-dispatch-progress'
import { logRunEvent } from './workflow-run-events'
import { slaWarningSkipReason } from '@/lib/server/domains/sla/sla-warning-clock'
import { lockConversation } from './workflow-lock-order'
import { needsReminderReview, silenceSkipReason } from './workflow-silence'
import { readCursor, WORKFLOW_WAIT_QUEUE } from './workflow-wait-queue'
import { statusEventToWorkflowTrigger } from './status-trigger'
import { continueStatusRun, resolveStatusFacts } from './status-dispatcher'

// A dispatch may have claimed a run just before a crash. If its first
// effect has yet to commit, the reply's interrupt can still be behind it
// in the queue. Later actions may have moved the clock themselves.
async function retireStaleStart(
  job: ClaimedJob,
  run: WorkflowRun,
  workflow: Workflow,
  event?: EventData
) {
  const chat = run.conversationId
  if (
    !chat ||
    checkpoint(run)?.next !== 0 ||
    (event?.type !== 'sla.approaching_breach' &&
      event?.type !== 'conversation.customer_unresponsive' &&
      event?.type !== 'conversation.teammate_unresponsive')
  )
    return false

  return db.transaction(async (tx) => {
    await lockConversation(tx, chat)
    const reason =
      event.type === 'sla.approaching_breach'
        ? await slaWarningSkipReason(tx, event)
        : await silenceSkipReason(tx, workflow, chat, event.data.sinceAt ?? '')
    if (!reason) return false
    const ended = await settleRunning(run, { state: 'interrupted', endedAt: new Date() }, tx)
    if (ended) {
      await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, 'interrupted', tx)
      const receipt = new DispatchProgress(job)
      if (event.type === 'sla.approaching_breach')
        await receipt.skipWarning(tx, workflow.id, reason)
      else await receipt.skipTarget(tx, workflow.id, reason)
    }
    return true
  })
}

// Recovery continues the plan saved at claim time, bypassing normal wait
// preparation. An older worker may already have claimed a reminder without
// its reply count. Preserve the exact plan and position until reviewed.
async function holdOlderReminder(job: ClaimedJob, run: WorkflowRun, workflow: Workflow) {
  if (job.queue !== WORKFLOW_WAIT_QUEUE) return false
  const cursor = readCursor(run)
  if (!cursor.resumedAt || (cursor.waitKind ?? 'timer') !== 'timer') return false
  const review = await needsReminderReview(run, workflow, cursor)
  if (!review) return false
  await db.transaction(async (tx) => {
    const [held] = await tx
      .update(workflowRuns)
      .set({ cursor: { ...run.cursor, reminderReview: review } })
      .where(and(runningClaim(run), ownsJob(job)))
      .returning({ id: workflowRuns.id })
    if (held) {
      await logRunEvent(
        run.id,
        run.workflowId,
        run.subjectPrincipalId,
        'reminder_review_required',
        tx
      )
    }
  })
  return true
}

/** Acknowledgement loss is common. Only take over an unfinished segment
 * bound to this particular job. For old jobs with no receipt, do nothing. */
export async function recoverJobRun(
  job: ClaimedJob,
  runId: WorkflowRun['id'],
  event?: EventData,
  progress?: DispatchProgress
) {
  const run = await reclaimCheckpoint(job, runId)
  if (!run) return false
  const uncertain = checkpoint(run)?.inFlight
  if (uncertain) {
    await interruptWithReason(run, `action_outcome_unknown:${uncertain}`)
    return true
  }
  const workflow = await getWorkflow(run.workflowId)
  if (workflow?.status === 'live' && !(await isFeaturePaused('workflows'))) {
    if (run.conversationId) {
      if (await holdOlderReminder(job, run, workflow)) return true
      if (await retireStaleStart(job, run, workflow, event)) return true
      await recoverConversationRun(run, workflow, progress)
      return true
    }
    const trigger = event && statusEventToWorkflowTrigger(event)
    const facts = trigger && (await resolveStatusFacts(trigger))
    if (trigger && facts) {
      await continueStatusRun(run, workflow, trigger, facts, progress)
      return true
    }
  }
  await settleRunning(run, { state: 'interrupted', endedAt: new Date() })
  return true
}
