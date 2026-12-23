/** Internal evidence for which answer a customer rated. */
import type { ConversationId, PrincipalId } from '@quackback/ids'
import {
  and,
  conversationMessages,
  count,
  desc,
  eq,
  events,
  gt,
  isNull,
  lte,
  or,
  sql,
  type Transaction,
} from '@/lib/server/db'
import type { EventContext } from '@/lib/server/events/envelope'
import { getAssistantPrincipal } from './assistant.principal'

// Use exactly the same predicate when saving and when reading a survey. A
// soft delete must not erase evidence that the customer came back. Workflow
// blocks use the assistant's principal too, including automated thank-yous.
function surveyMessages(conversationId: ConversationId, assistantId: PrincipalId | undefined) {
  return and(
    eq(conversationMessages.conversationId, conversationId),
    eq(conversationMessages.isInternal, false),
    or(
      and(
        eq(conversationMessages.senderType, 'visitor'),
        sql`${conversationMessages.metadata} #>> '{blockReply,kind}' IS DISTINCT FROM 'csat'`
      ),
      assistantId
        ? and(
            eq(conversationMessages.senderType, 'agent'),
            eq(conversationMessages.principalId, assistantId),
            sql`${conversationMessages.metadata}->'block' IS NULL`
          )
        : undefined
    )
  )
}

async function countSurveyMessages(
  tx: Transaction,
  conversationId: ConversationId,
  assistantId: PrincipalId | undefined
) {
  const [row] = await tx
    .select({ total: count() })
    .from(conversationMessages)
    .where(surveyMessages(conversationId, assistantId))
  return row.total
}

async function lastResponder(
  tx: Transaction,
  conversationId: ConversationId,
  assistantId: PrincipalId | undefined,
  at?: Date
): Promise<EventContext['surveyLastResponder']> {
  if (!assistantId) return undefined
  // A teammate message removed after submission was still visible at the time.
  const [last] = await tx
    .select({ principalId: conversationMessages.principalId })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.senderType, 'agent'),
        eq(conversationMessages.isInternal, false),
        // Workflow prompts use the assistant principal but don't answer the customer.
        sql`${conversationMessages.metadata}->'block' IS NULL`,
        // Broadcast copies look like public agent messages. A direct
        // reply from a teammate, including via a linked ticket, still counts.
        sql`${conversationMessages.metadata}->>'statusIncidentLinkId' IS NULL`,
        sql`${conversationMessages.metadata}->>'repliedAllFromTicketId' IS NULL`,
        at ? lte(conversationMessages.createdAt, at) : undefined,
        at
          ? or(isNull(conversationMessages.deletedAt), gt(conversationMessages.deletedAt, at))
          : isNull(conversationMessages.deletedAt)
      )
    )
    .orderBy(desc(conversationMessages.createdAt), desc(conversationMessages.id))
    .limit(1)
  if (!last) return 'none'
  return last.principalId === assistantId ? 'assistant' : 'teammate'
}

/** Called after taking the conversation lock. A message can start its
 * transaction before a survey and commit later, so timestamps alone do
 * not establish which messages the customer could see when they rated. */
export async function captureSurvey(tx: Transaction, conversationId: ConversationId) {
  const assistant = await getAssistantPrincipal(tx)
  const responder = await lastResponder(tx, conversationId, assistant?.id)
  return {
    surveyMessageCount: await countSurveyMessages(tx, conversationId, assistant?.id),
    ...(responder ? { surveyLastResponder: responder } : {}),
  }
}

export async function readSurvey(
  tx: Transaction,
  conversationId: ConversationId,
  submittedAt?: Date
) {
  const original = submittedAt ? await originalSurvey(tx, conversationId, submittedAt) : undefined
  const responder = original?.responder
  const total = original?.total
  if (responder === 'assistant' || responder === 'teammate' || responder === 'none') {
    return { responder, total }
  }
  // Older and pruned events only have the transcript and its timestamps.
  const assistant = await getAssistantPrincipal(tx)
  return { responder: await lastResponder(tx, conversationId, assistant?.id, submittedAt), total }
}

async function originalSurvey(tx: Transaction, conversationId: ConversationId, submittedAt: Date) {
  // Link corrections keep the original submission time. Use the first
  // submission's evidence even when processing a later correction.
  const [original] = await tx
    .select({
      responder: sql<unknown>`${events.context}->>'surveyLastResponder'`,
      total: sql<unknown>`${events.context}->'surveyMessageCount'`,
    })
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
  return original
}

export async function surveyStillApplies(
  tx: Transaction,
  conversationId: ConversationId,
  submittedAt: Date,
  lastAnswerAt: Date,
  originalCount: unknown
) {
  const assistant = await getAssistantPrincipal(tx)
  if (originalCount != null) {
    // The assistant records its answer time after the reply is committed.
    // A matching count still covers an answer recorded late.
    return originalCount === (await countSurveyMessages(tx, conversationId, assistant?.id))
  }

  // Earlier versions and pruned events have no count. Check both times:
  // the server can stop after saving a reply but before stamping the answer.
  if (lastAnswerAt > submittedAt) return false
  const [later] = await tx
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(
      and(
        surveyMessages(conversationId, assistant?.id),
        gt(conversationMessages.createdAt, submittedAt)
      )
    )
    .limit(1)
  return !later
}
