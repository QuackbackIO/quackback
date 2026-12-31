import { db, workflowRuns, type WorkflowRun } from '@/lib/server/db'
import type { WorkflowAction } from './action.executor'
import { checkpoint, finishAction, runningClaim, settleRunning } from './workflow-checkpoint'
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

/** Pin this choice with the graph. Missing settings on earlier runs mean Stop. */
export function failurePolicy(settings: Record<string, unknown> | undefined) {
  return settings?.onActionFailure === 'continue' ? { onActionFailure: 'continue' as const } : {}
}

/**
 * The failure and the next position must commit together. A takeover
 * either observes both or makes this claim ineligible to write either.
 * A lost response is never evidence that an external request failed.
 */
export async function handleActionFailure(
  run: WorkflowRun,
  action: WorkflowAction['type'],
  index: number,
  error: unknown,
  options: { requiresAnswer?: boolean; effectsStarted?: boolean } = {}
) {
  if (error instanceof WorkflowRequestOutcomeUnknown) {
    return interruptWithReason(run, `action_outcome_unknown:${action}`)
  }
  const reason = `action_failed:${action}`
  // A failed question has no answer to branch on. Never invent a reply
  // or leave a conversation waiting for an invisible prompt.
  if (run.cursor.onActionFailure !== 'continue' || options.requiresAnswer) {
    return interruptWithReason(run, reason)
  }

  const next = { ...run }
  const recorded = await db.transaction(async (tx) => {
    if (!checkpoint(run)) {
      // Manually started runs have no job checkpoint to advance.
      const [claim] = await tx
        .select({ id: workflowRuns.id })
        .from(workflowRuns)
        .where(runningClaim(run))
        .for('update')
      if (!claim) return false
    }
    const outcome = {
      effectsStarted: options.effectsStarted,
      assistantDeclined: action === 'let_assistant_answer',
    }
    if (!(await finishAction(next, index, outcome, tx))) return false
    await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, reason, tx)
    return true
  })
  if (!recorded) return null
  run.cursor = next.cursor
  return 'continue' as const
}
