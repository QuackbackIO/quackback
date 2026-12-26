/**
 * Add a visitor's message to their conversation on their behalf. See
 * relayed-customer.ts for who may be written as.
 */
import type { ConversationId, PrincipalId } from '@quackback/ids'
import { ConflictError } from '@/lib/shared/errors'
import type { Actor } from '@/lib/server/policy/types'
import type { TiptapContent } from '@/lib/shared/db-types'
import type { ConversationAttachment } from '@/lib/shared/conversation/types'
import { assertConversationVisible } from './conversation-visibility'
import {
  assertCustomerMayReply,
  claimRelayedAttachments,
  loadRelayedCustomer,
  relayMetadata,
  type MessageRelay,
} from './relayed-customer'
import { sendVisitorMessage } from './conversation.service'

export async function sendRelayedVisitorMessage(
  keyActor: Actor,
  input: {
    conversationId: ConversationId
    /** Refuses the send unless this is the conversation's visitor. */
    expectedVisitorPrincipalId?: PrincipalId
    content: string
    contentJson?: TiptapContent | null
    attachments?: ConversationAttachment[]
  },
  relay: MessageRelay
) {
  // A personal key acts only on conversations its creator can see.
  const conversation = await assertConversationVisible(input.conversationId, keyActor)
  if (
    input.expectedVisitorPrincipalId &&
    input.expectedVisitorPrincipalId !== conversation.visitorPrincipalId
  ) {
    throw new ConflictError('VISITOR_MISMATCH', "That is not this conversation's visitor")
  }
  const { author, actor } = await loadRelayedCustomer(conversation.visitorPrincipalId)
  await assertCustomerMayReply(conversation.status)
  const attachments = await claimRelayedAttachments(input.attachments, author.principalId, relay)
  const { message } = await sendVisitorMessage(
    {
      conversationId: conversation.id,
      content: input.content,
      attachments,
      metadata: relayMetadata(relay),
    },
    author,
    actor,
    input.contentJson
  )
  return message
}
