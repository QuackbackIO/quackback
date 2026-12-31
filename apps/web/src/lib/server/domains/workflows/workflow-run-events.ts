/**
 * A workflow run's timeline writer (support platform §4.6). `logRunEvent`
 * appends one row to `workflow_run_events` — the append-only ledger
 * workflow-reporting.ts reads back for the sent -> engaged -> completed
 * funnel and the run detail view's timeline. Split out as its own leaf
 * module (no other workflows import) so both the engine (workflow.engine.ts)
 * and action.executor.ts can write to the ledger directly without either one
 * importing the other — action.executor.ts is imported BY workflow.engine.ts
 * (applyAction), so an import the other way would cycle.
 */
import {
  db,
  eq,
  sql,
  workflowRuns,
  workflowRunEvents,
  type Workflow,
  type WorkflowRun,
  type Transaction,
} from '@/lib/server/db'
import type { PrincipalId } from '@quackback/ids'

type Executor = typeof db | Transaction

/** Append to a run's timeline. Exported for the sweeper, which records its
 *  reconciliations (swept_stale, swept_rescheduled) the same way. `executor`
 *  defaults to `db`; runWorkflow passes its transaction so the 'started'
 *  event lands atomically with the run insert (see runWorkflow). */
export async function logRunEvent(
  runId: string,
  workflowId: string,
  subjectPrincipalId: PrincipalId | null,
  kind: string,
  executor: Executor = db
): Promise<void> {
  const id = runId as WorkflowRun['id']
  // A sign-in can move a run while a step is in flight, so read its current
  // subject, which can be a group author. Transitions that update the run hold
  // its lock here. Standalone sends and skips on a run without a checkpoint do
  // not, and can still overlap a sign-in. Do not lock the run for them: removing
  // a participant locks the principal first, so that order can deadlock.
  const subject =
    subjectPrincipalId === null
      ? null
      : sql`(
    SELECT ${workflowRuns.subjectPrincipalId} FROM ${workflowRuns}
    WHERE ${eq(workflowRuns.id, id)}
  )`
  await executor.insert(workflowRunEvents).values({
    runId: id,
    workflowId: workflowId as Workflow['id'],
    subjectPrincipalId: subject,
    kind,
  })
}
