import type { ConversationId } from '@quackback/ids'
import {
  and,
  conversationMessages,
  db,
  eq,
  isNull,
  ticketConversations,
  tickets,
  type Database,
  type Ticket,
  type Transaction,
} from '@/lib/server/db'
import { afterReply } from '@/lib/server/messages/after-reply'
import type { Actor } from '@/lib/server/policy/types'
import { publishTicketEvent } from '@/lib/server/realtime/conversation-channels'
import type { ConversationMessageDTO } from '@/lib/shared/conversation/types'
import {
  messageCanMoveFirstResponse,
  publishFirstResponseChange,
  recomputeTicketFirstResponse,
} from './ticket-first-response'
import { safeSubscribeToTicket } from './ticket-subscription.service'

/** Resolve a live customer ticket for a conversation write. */
export async function pairedTicketForReply(
  executor: Database | Transaction,
  conversationId: ConversationId
) {
  const [pair] = await executor
    .select({ ticket: tickets })
    .from(ticketConversations)
    .innerJoin(tickets, eq(tickets.id, ticketConversations.ticketId))
    .where(
      and(
        eq(ticketConversations.conversationId, conversationId),
        eq(ticketConversations.ticketType, 'customer'),
        isNull(tickets.deletedAt)
      )
    )
    .limit(1)
  return pair?.ticket
}

export async function finishPairAgentReply(
  ticket: Ticket,
  actor: Actor,
  message: ConversationMessageDTO
) {
  const ticketId = ticket.id
  await afterReply(message.id, 'ticket update', () =>
    db
      .update(tickets)
      .set({ updatedAt: new Date(message.createdAt) })
      .where(eq(tickets.id, ticketId))
  )
  await publishTicketMessage(ticket, message, true)
  const principalId = actor.principalId
  if (actor.principalType === 'user' && principalId) {
    await afterReply(message.id, 'ticket subscription', () =>
      safeSubscribeToTicket(principalId, ticketId, 'replier')
    )
  }
}

// Ticket and inbox channels are team-only, including for notes. The ticket
// may have moved since the write, so the publish reads its owner at send time.
export async function publishTicketMessage(
  ticket: Ticket,
  message: ConversationMessageDTO,
  agentReply: boolean,
  firstResponseChanged = false
) {
  const ticketId = ticket.id
  const publish = async () => {
    // A delete may have reached the ticket while the reply was being processed.
    if (message.conversationId) {
      const [current] = await db
        .select({ id: conversationMessages.id })
        .from(conversationMessages)
        .where(and(eq(conversationMessages.id, message.id), isNull(conversationMessages.deletedAt)))
      if (!current) return
    }
    publishTicketEvent(ticketId, { kind: 'ticket_message', ticketId, message })
  }
  if (agentReply || message.conversationId) {
    await afterReply(message.id, 'ticket publish', publish)
    if (firstResponseChanged) {
      await afterReply(message.id, 'first response publish', () =>
        publishFirstResponseChange(ticket)
      )
    }
  } else {
    await publish()
    if (firstResponseChanged) publishFirstResponseChange(ticket)
  }
}

/** The conversation send has committed. Keep the ticket view current even
 *  if one of the other updates fails. */
export async function finishRedirectedMessage(
  ticket: Ticket,
  message: ConversationMessageDTO,
  agentReply: boolean
): Promise<Ticket> {
  const updatedAt = new Date(message.createdAt)
  const touch = () => db.update(tickets).set({ updatedAt }).where(eq(tickets.id, ticket.id))
  if (agentReply) await afterReply(message.id, 'ticket update', touch)
  else await touch()
  // Agent messages were published before channel delivery started.
  if (message.senderType === 'visitor') await publishTicketMessage(ticket, message, false)

  // The reaction to message.created also recomputes this if the immediate update fails.
  const updated = { ...ticket, updatedAt }
  const added = { createdAt: updatedAt, isInternal: false }
  if (
    message.senderType === 'agent' &&
    messageCanMoveFirstResponse(ticket.firstResponseAt, added, 'added')
  ) {
    await afterReply(message.id, 'first response', async () => {
      const change = await recomputeTicketFirstResponse(ticket.id)
      if (change && change.firstResponseAt !== ticket.firstResponseAt) {
        updated.firstResponseAt = change.firstResponseAt
        publishFirstResponseChange(updated)
      }
    })
  }
  return updated
}
