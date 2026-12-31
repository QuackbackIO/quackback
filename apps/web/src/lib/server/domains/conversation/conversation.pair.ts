import type { ConversationId, ConversationMessageId, PrincipalId } from '@quackback/ids'
import {
  and,
  conversationMessages,
  db,
  eq,
  isNull,
  type ConversationMessage,
  type Transaction,
} from '@/lib/server/db'
import { afterReply } from '@/lib/server/messages/after-reply'
import {
  publishAgentConversationEvent,
  publishTicketEvent,
} from '@/lib/server/realtime/conversation-channels'
import type { ConversationMessageDTO } from '@/lib/shared/conversation/types'

/** Messages shown in the pair that don't go through the ticket reply pipeline. */
export async function publishPairMessage(message: ConversationMessageDTO) {
  const { conversationId } = message
  if (!conversationId) return
  await afterReply(message.id, 'ticket publish', async () => {
    const { pairedTicketForReply, publishTicketMessage } = await import('../tickets/ticket-reply')
    const ticket = await pairedTicketForReply(db, conversationId)
    if (ticket) await publishTicketMessage(ticket, message, false)
  })
}

export async function publishPairMessageUpdate(message: ConversationMessage) {
  await afterReply(message.id, 'ticket publish', async () => {
    const { publishTicketThreadEdit } = await import('./conversation.edit')
    await publishTicketThreadEdit(message)
  })
}

export async function publishInternalMessage(
  conversationId: ConversationId,
  message: ConversationMessageDTO
) {
  publishAgentConversationEvent({ kind: 'message', conversationId, message })
  await publishPairMessage(message)
}

/** A GitHub callback can arrive while the local delete is waiting on GitHub.
 * Only the writer that removed the row gets a broadcast to run after commit. */
export async function stageMessageRemoval(
  tx: Transaction,
  conversationId: ConversationId,
  messageId: ConversationMessageId,
  deletedByPrincipalId?: PrincipalId | null
) {
  const [deleted] = await tx
    .update(conversationMessages)
    .set({ deletedAt: new Date(), deletedByPrincipalId, updatedAt: new Date() })
    .where(and(eq(conversationMessages.id, messageId), isNull(conversationMessages.deletedAt)))
    .returning({ id: conversationMessages.id })
  if (!deleted) return null
  const { resolvePairTicketIdForConversation } = await import('../tickets/pair-thread.service')
  const ticketId = await resolvePairTicketIdForConversation(conversationId, tx)
  return () => {
    if (ticketId) publishTicketEvent(ticketId, { kind: 'message_deleted', ticketId, messageId })
  }
}
