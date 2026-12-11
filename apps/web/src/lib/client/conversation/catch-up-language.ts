import type { QueryClient } from '@tanstack/react-query'
import type { ConversationId } from '@quackback/ids'
import type { ConversationDTO } from '@/lib/shared/conversation/types'
import { conversationKeys } from '@/lib/client/queries/conversation-keys'

/**
 * Read an open thread again when it was loaded with no customer language.
 * Loading it detects one, and the event that says so is missed when it comes
 * before the inbox stream is listening.
 */
export function catchUpLanguage(queryClient: QueryClient, conversationId: ConversationId): void {
  const queryKey = conversationKeys.agentThread(conversationId)
  const thread = queryClient.getQueryData<{ conversation: ConversationDTO }>(queryKey)
  if (thread?.conversation.translation?.detectedCustomerLanguage) return
  void queryClient.invalidateQueries({ queryKey, exact: true })
}
