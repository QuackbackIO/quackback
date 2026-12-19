import { db, type WorkflowRun } from '@/lib/server/db'
import type { WorkflowAction } from './action.executor'
import { settleRunning } from './workflow-checkpoint'
import { logRunEvent } from './workflow-run-events'

export class WorkflowRequestOutcomeUnknown extends Error {}

/** A worker that lost its claim cannot append a competing reason. A crash
 * between these writes leaves both for the current owner to resolve. */
export function interruptWithReason(run: WorkflowRun, reason: string) {
  return db.transaction(async (tx) => {
    const ended = await settleRunning(run, { state: 'interrupted', endedAt: new Date() }, tx)
    if (ended) await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, reason, tx)
    return ended
  })
}

export function stopFailedAction(run: WorkflowRun, action: WorkflowAction['type'], error: unknown) {
  const outcome =
    error instanceof WorkflowRequestOutcomeUnknown ? 'action_outcome_unknown' : 'action_failed'
  return interruptWithReason(run, `${outcome}:${action}`)
}
