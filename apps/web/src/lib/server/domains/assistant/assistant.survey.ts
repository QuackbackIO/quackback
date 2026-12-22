/** Internal evidence for which answer a customer rated. */
import type { ConversationId } from '@quackback/ids'
import {
  and,
  conversationMessages,
  count,
  desc,
  eq,
  events,
  gt,
  or,
  sql,
  type Transaction,
} from '@/lib/server/db'
import { getAssistantPrincipal } from './assistant.principal'

// Use exactly the same predicate when saving and when reading a survey. A
// soft delete must not erase evidence that the customer came back. Workflow
// blocks use the assistant's principal too, including automated thank-yous.
async function surveyMessages(tx: Transaction, conversationId: ConversationId) {
  const assistant = await getAssistantPrincipal(tx)
  return and(
    eq(conversationMessages.conversationId, conversationId),
    eq(conversationMessages.isInternal, false),
    or(
      and(
        eq(conversationMessages.senderType, 'visitor'),
        sql`${conversationMessages.metadata} #>> '{blockReply,kind}' IS DISTINCT FROM 'csat'`
      ),
      assistant
        ? and(
            eq(conversationMessages.senderType, 'agent'),
            eq(conversationMessages.principalId, assistant.id),
            sql`${conversationMessages.metadata}->'block' IS NULL`
          )
        : undefined
    )
  )
}

/** Called after taking the conversation lock. A message can start its
 * transaction before a survey and commit later, so timestamps alone do
 * not establish which messages the customer could see when they rated. */
export async function countSurveyMessages(tx: Transaction, conversationId: ConversationId) {
  const [row] = await tx
    .select({ total: count() })
    .from(conversationMessages)
    .where(await surveyMessages(tx, conversationId))
  return row.total
}

export async function surveyStillApplies(
  tx: Transaction,
  conversationId: ConversationId,
  submittedAt: Date,
  lastAnswerAt: Date
) {
  // Link corrections keep the original submission time. Use the first
  // submission's evidence even when processing a later correction.
  const [original] = await tx
    .select({ total: sql<unknown>`${events.context}->'surveyMessageCount'` })
    .from(events)
    .where(
      and(
        eq(events.entityType, 'conversation'),
        eq(events.entityId, conversationId),
        eq(events.type, 'conversation.csat_submitted'),
        sql`${events.payload}->>'submittedAt' = ${submittedAt.toISOString()}`
      )
    )
    .orderBy(desc(events.id))
    .limit(1)
  if (original?.total != null) {
    // The assistant records its answer time after the reply is committed.
    // A matching count still covers an answer recorded late.
    return original.total === (await countSurveyMessages(tx, conversationId))
  }

  // Earlier versions and pruned events have no count. Check both times:
  // the server can stop after saving a reply but before stamping the answer.
  if (lastAnswerAt > submittedAt) return false
  const [later] = await tx
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(await surveyMessages(tx, conversationId), gt(conversationMessages.createdAt, submittedAt))
    )
    .limit(1)
  return !later
}
