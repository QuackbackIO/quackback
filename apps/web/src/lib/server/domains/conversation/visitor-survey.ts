import type { ConversationId } from '@quackback/ids'
import { and, conversationMessages, db, eq, inArray, sql } from '@/lib/server/db'
import type { ConversationMessageDTO } from '@/lib/shared/conversation/types'

/** The first tap still consumes a survey after its public reply is removed.
 * Only return a flag on the matching prompt. Never load deleted content,
 * ratings or comments into the thread. Ordinary pages need no extra query. */
export async function withAnsweredSurveys(
  conversationId: ConversationId,
  messages: ConversationMessageDTO[]
): Promise<ConversationMessageDTO[]> {
  const prompts = messages
    .filter((m) => m.senderType === 'agent' && m.block?.kind === 'csat')
    .map((m) => m.id)
  if (!prompts.length) return messages
  const m = conversationMessages
  const target = sql<string>`${m.metadata} #>> '{blockReply,inReplyToMessageId}'`
  const rows = await db
    // Use the first tap, just like savedSurveyReply. Older threads may
    // contain more than one public reply to the same prompt.
    .selectDistinctOn([target], {
      target,
      id: m.id,
      removed: sql<boolean>`${m.deletedAt} is not null`,
    })
    .from(m)
    .where(
      and(
        eq(m.conversationId, conversationId),
        eq(m.senderType, 'visitor'),
        eq(m.isInternal, false),
        sql`${m.metadata} #>> '{blockReply,kind}' = 'csat'`,
        inArray(target, prompts)
      )
    )
    .orderBy(target, m.createdAt, m.id)
  const removed = rows.filter((row) => row.removed)
  if (!removed.length) return messages
  const answered = new Set(removed.map((row) => row.target))
  const hidden = new Set(removed.map((row) => row.id))
  // The delete may have committed after this page was read.
  return messages
    .filter((m) => !hidden.has(m.id))
    .map((m) => (answered.has(m.id) ? { ...m, surveyAnswered: true } : m))
}
