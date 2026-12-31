/**
 * Pair-link SQL fragments (convergence): predicates over the
 * `ticket_conversations` 1:1 customer pair edge shared by domains that cannot
 * import the tickets domain (the one-directional edge rule keeps pair
 * semantics out of conversation.query.ts's reach).
 *
 * Kept in lib/server/messages — neutral territory both the conversation and
 * inbox domains already import — so the alias semantics exist exactly once.
 */
import type { Actor } from '@/lib/server/policy/types'
import { ticketFilter } from '@/lib/server/policy/tickets'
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
  ticketSubscriptions,
} from '@/lib/server/db'
import type { PrincipalId } from '@quackback/ids'

// The interactive UI can signal that an inaccessible pair exists so an
// agent won't create another ticket. REST summaries and counts only report
// a ticket the caller may open, including for a workspace key.
function listedTicket(actor: Actor) {
  return actor.apiKeyScopes === undefined ? isNull(tickets.deletedAt) : ticketFilter(actor)
}

/**
 * "This conversation carries an active customer-ticket link" (the convergence
 * alias semantics behind the Tickets-section scopes). EXISTS keeps the outer
 * select shape (conversations only); the tickets join excludes a link
 * pointing at a soft-deleted ticket so a deleted ticket's pair can't keep
 * listing. Used by `listConversationsForAgent`'s `hasLinkedCustomerTicket`
 * filter. The inbox nav's pair badge reads it through
 * `linkedCustomerTicketJoins` below, the same rule written as joins.
 */
export function hasLinkedCustomerTicketSql(actor: Actor) {
  return sql`EXISTS (
    SELECT 1 FROM ${ticketConversations} tc
    INNER JOIN ${tickets} ON ${tickets.id} = tc.ticket_id AND ${listedTicket(actor)}
    WHERE tc.conversation_id = ${conversations.id}
      AND tc.ticket_type = 'customer'
  )`
}

/**
 * "This conversation is a pair whose customer ticket `principalId` watches"
 * (a ticket_subscriptions row, muted or not): the conversation branch of the
 * inbox's Watching view, where a watched pair lists as its conversation row
 * just as it does under the other Tickets-section scopes.
 */
export function pairTicketWatchedBySql(principalId: PrincipalId, actor: Actor) {
  return sql`EXISTS (
    SELECT 1 FROM ${ticketConversations} tc
    INNER JOIN ${tickets} ON ${tickets.id} = tc.ticket_id AND ${listedTicket(actor)}
    INNER JOIN ${ticketSubscriptions} ON ${ticketSubscriptions.ticketId} = tc.ticket_id
    WHERE tc.conversation_id = ${conversations.id}
      AND tc.ticket_type = 'customer'
      AND ${eq(ticketSubscriptions.principalId, principalId)}
  )`
}

const pairLink = () => alias(ticketConversations, 'pair_link')

/**
 * `hasLinkedCustomerTicketSql` for a query that counts across many
 * conversations: left-join both of these, in order, and test the result with
 * `hasLinkedCustomerTicketJoinedSql()`. A conversation has at most one
 * customer link (`ticket_conversations_customer_uq`), so the joins never add
 * rows, and the link is read in one pass instead of probed per conversation.
 */
export function linkedCustomerTicketJoins(actor: Actor) {
  const link = pairLink()
  const ticket = tickets
  return {
    link: [
      link,
      sql`${eq(link.conversationId, conversations.id)} and ${eq(link.ticketType, 'customer')}`,
    ] as const,
    ticket: [ticket, sql`${eq(ticket.id, link.ticketId)} and ${listedTicket(actor)}`] as const,
  }
}

/** True when the joins from `linkedCustomerTicketJoins` found an active link. */
export function hasLinkedCustomerTicketJoinedSql(): SQL {
  return isNotNull(tickets.id)
}
