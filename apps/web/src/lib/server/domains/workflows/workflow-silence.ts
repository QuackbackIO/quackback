import type { ConversationId } from '@quackback/ids'
import {
  and,
  conversationMessages,
  conversations,
  db,
  count,
  eq,
  principal,
  sql,
  workflowVersions,
  workflowRunEvents,
  inArray,
  type WorkflowRun,
  type Transaction,
  type Workflow,
} from '@/lib/server/db'
import type { AnyWaitCursor } from './workflow-wait-queue'
import { DEFAULT_INACTIVITY_MINUTES, parseInactivityMinutes } from './workflow.schemas'

// The sweep runs every five minutes. It looks back three ticks for silences
// it has not queued yet. Once queued, a late job still runs if it is valid.
export const SILENCE_GRACE_MS = 15 * 60_000

export function inactivityMs(workflow: Pick<Workflow, 'triggerSettings'>): number {
  const minutes = parseInactivityMinutes(workflow.triggerSettings.inactivityMinutes)
  return (minutes ?? DEFAULT_INACTIVITY_MINUTES) * 60_000
}

/** Only inactivity runs read this conversation's public reply count.
 * Reminders change lastMessageAt, and now() records transaction start so
 * timestamps and UUIDs can sort a late commit before an earlier reply.
 * Deleted messages stay in the transcript as tombstones and still count. */
export async function publicReplyCount(
  executor: Transaction | typeof db,
  conversationId: ConversationId
) {
  const [row] = await executor
    .select({ replies: count() })
    .from(conversationMessages)
    .leftJoin(principal, eq(conversationMessages.principalId, principal.id))
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.isInternal, false),
        sql`(${conversationMessages.senderType} = 'visitor' OR
        (${conversationMessages.senderType} = 'agent' AND ${principal.type} IS DISTINCT FROM 'service'))`
      )
    )
  return row!.replies
}

export class SilenceEnded extends Error {}

/** Lock until the run and its receipt commit. A reply that wins the row
 * lock first must be visible to this check, even if the reply's own event
 * is still behind the timer in the queue. */
export async function silenceSkipReason(
  tx: Transaction,
  workflow: Workflow,
  conversationId: ConversationId,
  sinceAt: string
) {
  const [row] = await tx
    .select({
      status: conversations.status,
      waitingSince: conversations.waitingSince,
      lastMessageAt: conversations.lastMessageAt,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .for('share')

  if (!row || row.status === 'closed' || row.status === 'snoozed') return 'conversation_inactive'
  const anchor =
    workflow.triggerType === 'conversation.teammate_unresponsive'
      ? row.waitingSince
      : row.waitingSince === null
        ? row.lastMessageAt
        : null
  if (!anchor || anchor.getTime() !== Date.parse(sinceAt)) return 'silence_ended'
  const lateBy = Date.now() - anchor.getTime() - inactivityMs(workflow)
  if (lateBy < 0) return 'silence_not_due'
  return null
}

function isReminder(trigger: string) {
  return (
    trigger === 'conversation.customer_unresponsive' ||
    trigger === 'conversation.teammate_unresponsive'
  )
}

/** Only old timers can lack both an explicit exemption and the count.
 * Graph snapshots have no trigger type. A later edit can turn an inactivity
 * rule into an ordinary one, or a restore can bring the same graph back.
 * If we cannot rule out an inactivity start, keep the timer for review. */
export async function needsReminderReview(
  run: WorkflowRun,
  workflow: Workflow,
  cursor: AnyWaitCursor
) {
  if (
    cursor.reminderReview === 'unnecessary' ||
    cursor.silenceReplies !== undefined ||
    cursor.fromConversationCreated ||
    cursor.fromAssistantHandoff ||
    (cursor.manualThroughEvent && cursor.manualThroughEvent !== '0')
  )
    return false
  // A node can be visited even if its question is skipped or the
  // assistant declines. Require a recorded change of turn.
  if ((cursor.waitSeq ?? 1) > 1) {
    const [turn] = await db
      .select({ id: workflowRunEvents.id })
      .from(workflowRunEvents)
      .where(
        and(
          eq(workflowRunEvents.runId, run.id),
          inArray(workflowRunEvents.kind, ['block_engaged', 'swept_assistant_expired'])
        )
      )
      .limit(1)
    if (turn) return false
  }
  const reminder = isReminder(workflow.triggerType)
  if (workflow.updatedAt.getTime() <= run.startedAt.getTime() && reminder) return 'held' as const

  // A retained matching revision must cover the start. With pruned history,
  // absence of an inactivity trigger alone proves nothing.
  const matches = await db
    .select({ trigger: workflowVersions.triggerType, saved: workflowVersions.createdAt })
    .from(workflowVersions)
    .where(
      and(eq(workflowVersions.workflowId, run.workflowId), eq(workflowVersions.graph, run.graph))
    )
  const possibleReminder = matches.some((version) => isReminder(version.trigger))
  const edited = workflow.updatedAt.getTime() > run.startedAt.getTime()
  const covered = matches.some((version) => version.saved <= run.startedAt)
  if (!possibleReminder && !reminder && (covered || !edited)) return false
  if (reminder && covered && matches.every((version) => isReminder(version.trigger))) {
    return 'held' as const
  }
  return 'verify_trigger' as const
}
