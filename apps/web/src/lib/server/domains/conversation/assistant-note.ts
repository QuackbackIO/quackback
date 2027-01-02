import type { ConversationId, PrincipalId } from '@quackback/ids'
import {
  conversations,
  conversationMessages,
  db,
  eq,
  type ConversationMessageMetadata,
  type Transaction,
} from '@/lib/server/db'
import { messageCreatedAt } from '@/lib/server/messages/message-time'
import { NotFoundError } from '@/lib/shared/errors'

/** Standalone assistant notes have no surrounding reply transaction to lock the chat. */
export async function insertAssistantNote(
  conversationId: ConversationId,
  principalId: PrincipalId,
  content: string,
  metadata?: ConversationMessageMetadata,
  executor?: Transaction
) {
  const save = async (tx: Transaction) => {
    const [chat] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .for('no key update')
    if (!chat) throw new NotFoundError('CONVERSATION_NOT_FOUND', 'Conversation not found')
    const [message] = await tx
      .insert(conversationMessages)
      .values({
        createdAt: messageCreatedAt,
        conversationId,
        principalId,
        senderType: 'agent',
        isInternal: true,
        content,
        metadata,
      })
      .returning()
    return message
  }
  return executor ? save(executor) : db.transaction(save)
}
