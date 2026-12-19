import { db, type WorkflowRun } from '@/lib/server/db'
import type { EventData } from '@/lib/server/events/types'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { isFeaturePaused } from '@/lib/server/domains/plan-limits/plan-limits.service'
import { getWorkflow } from './workflow.service'
import { checkpoint, reclaimCheckpoint } from './workflow-checkpoint'
import { recoverConversationRun, settleRunning } from './workflow.engine'
import { logRunEvent } from './workflow-run-events'
import { statusEventToWorkflowTrigger } from './status-trigger'
import { continueStatusRun, resolveStatusFacts } from './status-dispatcher'

/** Acknowledgement loss is common. Only take over an unfinished segment
 * bound to this particular job. For old jobs with no receipt, do nothing. */
export async function recoverJobRun(job: ClaimedJob, runId: WorkflowRun['id'], event?: EventData) {
  const run = await reclaimCheckpoint(job, runId)
  if (!run) return false
  const uncertain = checkpoint(run)?.inFlight
  if (uncertain) {
    await db.transaction(async (tx) => {
      const ended = await settleRunning(run, { state: 'interrupted', endedAt: new Date() }, tx)
      if (ended)
        await logRunEvent(
          run.id,
          run.workflowId,
          run.subjectPrincipalId,
          `action_outcome_unknown:${uncertain}`,
          tx
        )
    })
    return true
  }
  const workflow = await getWorkflow(run.workflowId)
  if (workflow?.status === 'live' && !(await isFeaturePaused('workflows'))) {
    if (run.conversationId) {
      await recoverConversationRun(run, workflow)
      return true
    }
    const trigger = event && statusEventToWorkflowTrigger(event)
    const facts = trigger && (await resolveStatusFacts(trigger))
    if (trigger && facts) {
      await continueStatusRun(run, workflow, trigger, facts)
      return true
    }
  }
  await settleRunning(run, { state: 'interrupted', endedAt: new Date() })
  return true
}
