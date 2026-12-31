import type { ConversationId } from '@quackback/ids'
import {
  and,
  conversationMessages,
  conversations,
  db,
  eq,
  events,
  sql,
  workflowRuns,
  type Transaction,
  type WorkflowRun,
} from '@/lib/server/db'
import { scheduleRatingResume } from './workflow-rating-queue'
import { logRunEvent } from './workflow-run-events'
import { readCursor, type AnyWaitCursor } from './workflow-wait-queue'

/** Delivery order is arbitrary. Use the first server save, including the
 * last millisecond of this wait. A previous survey cannot answer a new ask. */
export function ratingWindow(cursor: AnyWaitCursor, submittedAt: Date) {
  const time = submittedAt.getTime()
  if (!cursor.waitStartedAt || !(time >= Date.parse(cursor.waitStartedAt))) return 'unrelated'
  return cursor.expiresAt && time > Date.parse(cursor.expiresAt) ? 'late' : 'accepted'
}

/** The in-thread reply and the expiry worker can both beat the submitted
 * event to the run. A correction changes the current score but keeps the
 * original timestamp. Recover the original score when the event exists so
 * the same relevance check runs whichever worker won. */
export async function savedRating(
  executor: typeof db | Transaction,
  conversationId: ConversationId,
  submitted?: { rating: number; submittedAt: Date },
  promptId?: string
) {
  const row =
    submitted ??
    (
      await executor
        .select({ rating: conversations.csatRating, submittedAt: conversations.csatSubmittedAt })
        .from(conversations)
        .where(eq(conversations.id, conversationId))
        .for('share')
    )[0]
  if (row?.rating == null || !row.submittedAt) return null

  const [original] = await executor
    .select({
      rating: sql<unknown>`${events.payload}->'rating'`,
      messageEventId: sql<unknown>`${events.context}->>'causationId'`,
    })
    .from(events)
    .where(
      and(
        eq(events.entityType, 'conversation'),
        eq(events.entityId, conversationId),
        eq(events.type, 'conversation.csat_submitted'),
        sql`${events.payload}->>'submittedAt' = ${row.submittedAt.toISOString()}`
      )
    )
    .limit(1)
  // Older submissions did not name the message that saved the score.
  // Match only a server-validated tap for this survey and close.
  let messageEventId = original?.messageEventId
  if (original && !messageEventId) {
    const [reply] = await executor
      .select({ id: conversationMessages.id })
      .from(conversationMessages)
      .innerJoin(conversations, eq(conversations.id, conversationMessages.conversationId))
      .where(
        and(
          eq(conversations.id, conversationId),
          eq(conversationMessages.senderType, 'visitor'),
          sql`${conversationMessages.metadata} #>> '{blockReply,kind}' = 'csat'`,
          sql`${conversationMessages.metadata} #>> '{blockReply,rating}' = ${String(original.rating)}`,
          promptId
            ? sql`${conversationMessages.metadata} #>> '{blockReply,inReplyToMessageId}' = ${promptId}`
            : undefined,
          sql`${conversationMessages.createdAt} between ${conversations.resolvedAt} and ${row.submittedAt.toISOString()}::timestamptz`
        )
      )
      .limit(1)
    if (reply) {
      const [message] = await executor
        .select({ id: events.eventId })
        .from(events)
        .where(
          and(
            eq(events.entityType, 'conversation_message'),
            eq(events.entityId, conversationId),
            eq(events.type, 'message.created'),
            sql`${events.payload} #>> '{message,id}' = ${reply.id}`
          )
        )
        .limit(1)
      messageEventId = message?.id
    }
  }
  return {
    rating: typeof original?.rating === 'number' ? original.rating : row.rating,
    submittedAt: row.submittedAt,
    messageEventId: typeof messageEventId === 'string' ? messageEventId : undefined,
  }
}

/** The caller holds this exact wait's row lock, taken after
 * lockConversation. Serialize the final check with recordCsat. Saving
 * the wait can itself race an earlier survey from the same close, before
 * waitStartedAt exists. Only that transaction may accept a score from the
 * gap. */
export async function captureArrivingRating(
  tx: Transaction,
  waiting: WorkflowRun,
  conversationId: ConversationId,
  at: 'park' | 'expiry'
) {
  const prior = readCursor(waiting)
  const saved = await savedRating(tx, conversationId, undefined, prior.blockMessageId)
  if (!saved) return 'unanswered'
  if (at === 'expiry') {
    const decision = ratingWindow(prior, saved.submittedAt)
    if (decision !== 'accepted') return decision
    if (prior.waitSeq == null) return 'unrelated'
  }
  const cursor = {
    ...prior,
    ratingOnFile: saved.rating,
    ...(saved.messageEventId ? { ratingMessageEventId: saved.messageEventId } : {}),
  }
  const [engaged] = await tx
    .update(workflowRuns)
    .set({ cursor })
    .where(eq(workflowRuns.id, waiting.id))
    .returning()
  await logRunEvent(waiting.id, waiting.workflowId, waiting.subjectPrincipalId, 'block_engaged', tx)
  await scheduleRatingResume(waiting.id, cursor.waitSeq ?? 0, tx)
  return engaged
}
