import {
  and,
  db,
  eq,
  isNull,
  sql,
  workflows,
  events,
  conversationMessages,
  or,
  type Workflow,
  type WorkflowRun,
  type Transaction,
} from '@/lib/server/db'
import { humanReply } from '@/lib/server/messages/reply-rule'
import { kvGet, kvSet } from '@/lib/server/kv/pg-kv'
import type { AnyWaitCursor } from './workflow-wait-queue'

/** Publication and starting a run must agree on which side of Pause the
 * start fell. Never hold this lock across an HTTP call or other action. */
async function lockWorkflow(tx: Transaction, id: Workflow['id']) {
  const [row] = await tx
    .select({ status: workflows.status, updatedAt: workflows.updatedAt })
    .from(workflows)
    .where(and(eq(workflows.id, id), isNull(workflows.deletedAt)))
    .for('share')
  return row
}

// Keep the activation boundary separate from edits to the title, graph or
// priorities. An old message may still need to cancel a wait, even when it
// must no longer start another run.
const activationKey = (id: Workflow['id']) => 'workflow:reactivated:' + id

export function markReactivation(tx: Transaction, row: Workflow) {
  return kvSet(activationKey(row.id), row.updatedAt.getTime(), 365 * 86400, { executor: tx })
}

/** No new runs start while paused, including from an event that happened
 * during the pause but is only dispatched after the workflow goes live. */
export async function mayStart(tx: Transaction, workflow: Workflow, occurredAt?: number) {
  const row = await lockWorkflow(tx, workflow.id)
  if (!row || row.status === 'paused' || (workflow.status === 'live' && row.status !== 'live'))
    return false
  if (
    workflow.triggerType === 'date.reached' &&
    row.updatedAt.getTime() !== workflow.updatedAt.getTime()
  )
    return false
  if (!occurredAt || occurredAt >= row.updatedAt.getTime()) return true
  const resumed = await kvGet<number>(activationKey(workflow.id), { executor: tx })
  return !resumed || occurredAt >= resumed
}

/** A reply sent during a pause can commit before its cancellation job runs.
 * When the workflow went live again after this wait began, check the
 * transcript before an old timer acts. */
export async function supersededDuringPause(run: WorkflowRun, workflow: Workflow) {
  if (!run.conversationId) return false
  const cursor = run.cursor as AnyWaitCursor
  const since = cursor.waitStartedAt ?? run.startedAt.toISOString()
  if (workflow.updatedAt.getTime() <= Date.parse(since)) return false
  const resumed = await kvGet<number>(activationKey(workflow.id))
  if (!resumed || resumed <= Date.parse(since)) return false

  const [reply] = await db
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, run.conversationId),
        sql`${conversationMessages.createdAt} > ${since}::timestamptz`,
        or(
          eq(conversationMessages.senderType, 'visitor'),
          and(humanReply, eq(conversationMessages.isInternal, false))
        )
      )
    )
    .limit(1)
  if (reply) return true
  const [closed] = await db
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.entityId, run.conversationId),
        eq(events.type, 'conversation.status_changed'),
        sql`${events.occurredAt} > ${since}::timestamptz`,
        sql`${events.payload}->>'newStatus' = 'closed' AND ${events.payload}->>'workflowRunId' IS DISTINCT FROM ${run.id}`
      )
    )
    .limit(1)
  return !!closed
}
