/**
 * Pair-link SQL fragments (convergence): predicates over the
 * `ticket_conversations` 1:1 customer pair edge shared by domains that cannot
 * import the tickets domain (the one-directional edge rule keeps pair
 * semantics out of conversation.query.ts's reach).
 *
 * Kept in lib/server/messages — neutral territory both the conversation and
 * inbox domains already import — so the alias semantics exist exactly once.
 */
import type { SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import {
  eq,
  isNotNull,
  isNull,
  sql,
  conversations,
  tickets,
  ticketConversations,
} from '@/lib/server/db'

/**
 * "This conversation carries an active customer-ticket link" (the convergence
 * alias semantics behind the Tickets-section scopes). EXISTS keeps the outer
 * select shape (conversations only); the tickets join excludes a link
 * pointing at a soft-deleted ticket so a deleted ticket's pair can't keep
 * listing. Used by `listConversationsForAgent`'s `hasLinkedCustomerTicket`
 * filter. The inbox nav's pair badge reads it through
 * `linkedCustomerTicketJoins` below, the same rule written as joins.
 */
export function hasLinkedCustomerTicketSql() {
  return sql`EXISTS (
    SELECT 1 FROM ${ticketConversations} tc
    INNER JOIN ${tickets} t ON t.id = tc.ticket_id AND t.deleted_at IS NULL
    WHERE tc.conversation_id = ${conversations.id}
      AND tc.ticket_type = 'customer'
  )`
}

const pairLink = () => alias(ticketConversations, 'pair_link')
const pairTicket = () => alias(tickets, 'pair_ticket')

/**
 * `hasLinkedCustomerTicketSql` for a query that counts across many
 * conversations: left-join both of these, in order, and test the result with
 * `hasLinkedCustomerTicketJoinedSql()`. A conversation has at most one
 * customer link (`ticket_conversations_customer_uq`), so the joins never add
 * rows, and the link is read in one pass instead of probed per conversation.
 */
export function linkedCustomerTicketJoins() {
  const link = pairLink()
  const ticket = pairTicket()
  return {
    link: [
      link,
      sql`${eq(link.conversationId, conversations.id)} and ${eq(link.ticketType, 'customer')}`,
    ] as const,
    ticket: [ticket, sql`${eq(ticket.id, link.ticketId)} and ${isNull(ticket.deletedAt)}`] as const,
  }
}

/** True when the joins from `linkedCustomerTicketJoins` found an active link. */
export function hasLinkedCustomerTicketJoinedSql(): SQL {
  return isNotNull(pairTicket().id)
}
