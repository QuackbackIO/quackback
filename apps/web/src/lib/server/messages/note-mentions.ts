/**
 * The inbox Mentions view's SQL: which threads carry an internal note that
 * @-mentions a teammate, and when the latest such note was written.
 *
 * A note lives on a conversation or on a ticket's own thread; both are
 * `conversation_messages` rows and share the `conversation_message_mentions`
 * rows. A linked customer ticket lists as its conversation (one item per
 * pair), so a mention in a note on the pair's ticket counts for the
 * conversation, but only while the teammate may open that ticket.
 *
 * Every fragment guards on a live (not soft-deleted) internal note: mention
 * rows outlive a note's soft-delete, since the FK only cascades on a hard
 * delete.
 *
 * Kept in lib/server/messages, neutral ground that both the conversation and
 * ticket list queries import, so the two branches of the Mentions view use
 * one definition of "mentioned" and of its time.
 */
import {
  and,
  eq,
  isNull,
  or,
  sql,
  conversationMessageMentions,
  conversationMessages,
  conversations,
  ticketConversations,
  tickets,
} from '@/lib/server/db'
import type { AnyColumn, SQL } from 'drizzle-orm'
import type { ConversationId, PrincipalId, TicketId } from '@quackback/ids'
import { ticketFilter } from '@/lib/server/policy/tickets'
import type { Actor } from '@/lib/server/policy/types'

/** A live internal note that mentions this teammate. */
function mentionNoteFor(principalId: PrincipalId): SQL {
  return and(
    eq(conversationMessageMentions.principalId, principalId),
    isNull(conversationMessages.deletedAt),
    eq(conversationMessages.isInternal, true)
  )!
}

/**
 * The tickets paired with a conversation whose notes count for it: its linked
 * customer ticket, when the actor may open it.
 */
function pairedTicketIds(conversationId: AnyColumn | ConversationId, actor: Actor): SQL {
  return sql`(SELECT ${tickets.id} FROM ${ticketConversations}
    INNER JOIN ${tickets} ON ${eq(tickets.id, ticketConversations.ticketId)}
    WHERE ${and(
      eq(ticketConversations.conversationId, conversationId as ConversationId),
      eq(ticketConversations.ticketType, 'customer'),
      ticketFilter(actor)
    )})`
}

/**
 * When a note last mentioned this teammate on the conversation (or on its
 * paired ticket), or NULL. `conversationId` is the outer row's id column for
 * the list's order, or a conversation id for its cursor row.
 */
export function conversationMentionedAtSql(
  conversationId: AnyColumn | ConversationId,
  principalId: PrincipalId,
  actor: Actor
): SQL<Date | null> {
  return sql<Date | null>`(SELECT max(${conversationMessages.createdAt})
    FROM ${conversationMessageMentions}
    INNER JOIN ${conversationMessages}
      ON ${eq(conversationMessages.id, conversationMessageMentions.conversationMessageId)}
    WHERE ${and(
      mentionNoteFor(principalId),
      or(
        eq(conversationMessages.conversationId, conversationId as ConversationId),
        sql`${conversationMessages.ticketId} IN ${pairedTicketIds(conversationId, actor)}`
      )
    )})`
}

/**
 * The conversations a note mentions this teammate on, directly or through the
 * paired ticket: the Mentions view's filter on the conversation list. A set
 * over the teammate's own mention rows, so it never visits a conversation the
 * teammate was not mentioned on.
 */
export function conversationsMentioningSql(principalId: PrincipalId, actor: Actor): SQL {
  return sql`${conversations.id} IN (
    SELECT ${conversationMessages.conversationId}
      FROM ${conversationMessageMentions}
      INNER JOIN ${conversationMessages}
        ON ${eq(conversationMessages.id, conversationMessageMentions.conversationMessageId)}
      WHERE ${and(mentionNoteFor(principalId), sql`${conversationMessages.conversationId} IS NOT NULL`)}
    UNION
    SELECT ${ticketConversations.conversationId}
      FROM ${conversationMessageMentions}
      INNER JOIN ${conversationMessages}
        ON ${eq(conversationMessages.id, conversationMessageMentions.conversationMessageId)}
      INNER JOIN ${ticketConversations}
        ON ${eq(ticketConversations.ticketId, conversationMessages.ticketId)}
      INNER JOIN ${tickets} ON ${eq(tickets.id, ticketConversations.ticketId)}
      WHERE ${and(
        mentionNoteFor(principalId),
        eq(ticketConversations.ticketType, 'customer'),
        ticketFilter(actor)
      )}
  )`
}

/**
 * When a note on the ticket's own thread last mentioned this teammate, or
 * NULL. `ticketId` is the outer row's id column, or a ticket id for the
 * cursor row.
 */
export function ticketMentionedAtSql(
  ticketId: AnyColumn | TicketId,
  principalId: PrincipalId
): SQL<Date | null> {
  return sql<Date | null>`(SELECT max(${conversationMessages.createdAt})
    FROM ${conversationMessageMentions}
    INNER JOIN ${conversationMessages}
      ON ${eq(conversationMessages.id, conversationMessageMentions.conversationMessageId)}
    WHERE ${and(mentionNoteFor(principalId), eq(conversationMessages.ticketId, ticketId as TicketId))})`
}

/** The tickets a note on their own thread mentions this teammate on. */
export function ticketsMentioningSql(principalId: PrincipalId): SQL {
  return sql`${tickets.id} IN (
    SELECT ${conversationMessages.ticketId}
      FROM ${conversationMessageMentions}
      INNER JOIN ${conversationMessages}
        ON ${eq(conversationMessages.id, conversationMessageMentions.conversationMessageId)}
      WHERE ${and(mentionNoteFor(principalId), sql`${conversationMessages.ticketId} IS NOT NULL`)}
  )`
}
