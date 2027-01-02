/**
 * Add a requester's message to their customer ticket on their behalf. See
 * conversation/relayed-customer.ts for who may be written as.
 */
import type { PrincipalId, TicketId } from '@quackback/ids'
import { ConflictError } from '@/lib/shared/errors'
import type { Actor } from '@/lib/server/policy/types'
import type { TiptapContent } from '@/lib/shared/db-types'
import type { ConversationAttachment } from '@/lib/shared/conversation/types'
import { assertConversationVisible } from '../conversation/conversation-visibility'
import {
  assertCustomerMayReply,
  claimRelayedAttachments,
  loadRelayedCustomer,
  relayMetadata,
  type MessageRelay,
} from '../conversation/relayed-customer'
import { resolvePairConversationId } from './pair-thread.service'
import { appendRequesterReply } from './requester.service'
import { assertTicketVisible } from './ticket.service'

export async function sendRelayedRequesterMessage(
  keyActor: Actor,
  input: {
    ticketId: TicketId
    /** Refuses the send unless this is the ticket's requester. */
    expectedRequesterPrincipalId?: PrincipalId
    content: string
    contentJson?: TiptapContent | null
    attachments?: ConversationAttachment[]
  },
  relay: MessageRelay
) {
  const ticket = await assertTicketVisible(input.ticketId, keyActor)
  if (ticket.type !== 'customer') {
    throw new ConflictError(
      'NOT_A_CUSTOMER_TICKET',
      'Only customer tickets take requester messages'
    )
  }
  if (!ticket.requesterPrincipalId) {
    throw new ConflictError('NO_REQUESTER', 'This ticket has no requester')
  }
  if (
    input.expectedRequesterPrincipalId &&
    input.expectedRequesterPrincipalId !== ticket.requesterPrincipalId
  ) {
    throw new ConflictError('REQUESTER_MISMATCH', "That is not this ticket's requester")
  }
  const { author, actor } = await loadRelayedCustomer(ticket.requesterPrincipalId)
  const pairConversationId = await resolvePairConversationId(ticket.id)
  if (pairConversationId) {
    // As the requester: their own conversation, whatever the key may read.
    const conversation = await assertConversationVisible(pairConversationId, actor)
    await assertCustomerMayReply(conversation.status)
  }
  const attachments = await claimRelayedAttachments(input.attachments, author.principalId, relay)
  const { message } = await appendRequesterReply(
    ticket.id,
    author.principalId,
    {
      ticketId: ticket.id,
      content: input.content,
      contentJson: input.contentJson,
      attachments,
      metadata: { ...relayMetadata(relay) },
    },
    actor
  )
  return message
}
