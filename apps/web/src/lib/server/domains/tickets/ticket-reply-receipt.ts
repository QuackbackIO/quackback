/**
 * The ticket thread's side of one stored reply per send attempt (see
 * conversation/reply-receipt.ts).
 */
import type { PrincipalId, TicketId } from '@quackback/ids'
import { db, conversationMessages, eq } from '@/lib/server/db'
import type { ConversationAttachment } from '@/lib/shared/db-types'
import type { ConversationMessageDTO } from '@/lib/shared/conversation/types'
import { toMessageDTO } from '@/lib/server/messages/message-core'
import { loadAuthors, fallbackAuthor } from '../principals/principal-display'
import { replyReceiptKey, sentReplyId } from '../conversation/reply-receipt'

/** The receipt key of a teammate's reply from the ticket view, or undefined
 *  for a send that carries no attempt id. */
export function ticketReplyReceiptKey(
  principalId: PrincipalId,
  input: {
    ticketId: TicketId
    content: string
    attachments?: ConversationAttachment[]
    replyAll?: boolean
    attemptId?: string
  }
): string | undefined {
  if (!input.attemptId) return undefined
  return replyReceiptKey(principalId, {
    attemptId: input.attemptId,
    threadId: input.ticketId,
    content: input.content,
    attachments: input.attachments,
    replyAll: input.replyAll,
  })
}

/** The reply an earlier send of this attempt stored, as the ticket thread
 *  shows it. Null when no send of the attempt has committed. */
export async function sentTicketReply(
  receiptKey: string,
  principalId: PrincipalId
): Promise<ConversationMessageDTO | null> {
  const messageId = await sentReplyId(receiptKey)
  if (!messageId) return null
  const [row] = await db
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.id, messageId))
    .limit(1)
  if (!row) return null
  const author =
    (await loadAuthors([principalId], { preferAccountName: true })).get(principalId) ??
    fallbackAuthor(principalId)
  return toMessageDTO(row, author)
}
