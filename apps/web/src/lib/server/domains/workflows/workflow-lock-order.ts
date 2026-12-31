import { conversations, eq, type Transaction } from '@/lib/server/db'
import type { ConversationId } from '@quackback/ids'

/** Sign-in and deletion lock a conversation, then its runs, then its tickets.
 * A workflow that needs more than one of these must take the conversation
 * first too, or the two can deadlock. Ask for 'no key update' if anything
 * later in the transaction will: two holders of 'share' cannot both upgrade. */
export async function lockConversation(
  tx: Transaction,
  id: ConversationId,
  strength: 'share' | 'no key update' = 'share'
) {
  const [chat] = await tx
    .select({ visitor: conversations.visitorPrincipalId })
    .from(conversations)
    .where(eq(conversations.id, id))
    .for(strength)
  return chat
}
