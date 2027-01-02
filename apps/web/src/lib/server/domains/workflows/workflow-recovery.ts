import { db, type Workflow, type WorkflowRun } from '@/lib/server/db'
import type { EventData } from '@/lib/server/events/types'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { isFeaturePaused } from '@/lib/server/domains/plan-limits/plan-limits.service'
import { getWorkflow } from './workflow.service'
import { checkpoint, ownsJob, reclaimCheckpoint, settleRunning } from './workflow-checkpoint'
import { recoverConversationRun } from './workflow.engine'
import { interruptWithReason } from './workflow-failure'
import { DispatchProgress } from './workflow-dispatch-progress'
import { logRunEvent } from './workflow-run-events'
import { slaWarningSkipReason } from '@/lib/server/domains/sla/sla-warning-clock'
import { lockConversation } from './workflow-lock-order'
import { olderTimer, silenceSkipReason, upgradeTimer } from './workflow-silence'
import { readCursor, WORKFLOW_WAIT_QUEUE } from './workflow-wait-queue'
import { statusEventToWorkflowTrigger } from './status-trigger'
import { continueStatusRun, resolveStatusFacts, statusSteps } from './status-dispatcher'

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
  const saved = checkpoint(run)
  if (
    !chat ||
    (saved?.next !== 0 && !saved?.onlySkips) ||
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

/** Acknowledgement loss is common. Only take over an unfinished segment
 * bound to this particular job. For old jobs with no receipt, do nothing. */
export async function recoverJobRun(
  job: ClaimedJob,
  runId: WorkflowRun['id'],
  event?: EventData,
  progress?: DispatchProgress
) {
  let run = await reclaimCheckpoint(job, runId)
  if (!run) return false
  const saved = checkpoint(run)
  const trigger = !run.conversationId && event ? statusEventToWorkflowTrigger(event) : null
  // Post has always saved an in-flight marker. Only its original Down
  // and the matching step of the pinned graph can reconcile it.
  const retryPost =
    saved?.inFlight === 'post_status_incident' &&
    trigger?.triggerType === 'status.monitor_down' &&
    statusSteps(run.graph)[saved.next]?.action.type === saved.inFlight
  const uncertain = saved?.inFlight
  // A rating resume checks the stored score again before its first follow-up.
  if (
    uncertain &&
    !retryPost &&
    !(uncertain === 'record_csat' && readCursor(run).ratingOnFile != null)
  ) {
    await interruptWithReason(run, `action_outcome_unknown:${uncertain}`)
    return true
  }
  const workflow = await getWorkflow(run.workflowId)
  if (workflow?.status === 'live' && !(await isFeaturePaused('workflows'))) {
    if (run.conversationId || run.ticketId) {
      // A crash on an older worker can leave a plan without a reply count.
      // Upgrade that exact claim before resuming at its saved position.
      const cursor = readCursor(run)
      if (job.queue === WORKFLOW_WAIT_QUEUE && cursor.resumedAt && olderTimer(cursor)) {
        const claimed = run
        const checked = await db.transaction((tx) => upgradeTimer(tx, claimed, ownsJob(job)))
        if (!checked || checked.state !== 'running' || checked.cursor.reminderHoldReason)
          return true
        run = checked
      }
      if (await retireStaleStart(job, run, workflow, event)) return true
      await recoverConversationRun(run, workflow, progress)
      return true
    }
    const facts = trigger && (await resolveStatusFacts(trigger))
    if (trigger && facts) {
      await continueStatusRun(run, workflow, trigger, facts, progress)
      return true
    }
  }
  await settleRunning(run, { state: 'interrupted', endedAt: new Date() })
  return true
}
