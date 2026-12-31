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
 * Both lists read one grouped table per kind, built from the teammate's own
 * mention rows: each thread once, with the time of its latest mention. The
 * work grows with how often the teammate was mentioned, not with the page
 * number (a heavily mentioned teammate reads the messages table once per
 * query, as the conversation-only list does), and the same table is both the
 * list's filter and its order key, so the ticket access check lives in one
 * place.
 *
 * Kept in lib/server/messages, neutral ground that both the conversation and
 * ticket list queries import, so the two branches of the Mentions view use
 * one definition of "mentioned" and of its time.
 */
import {
  and,
  eq,
  isNull,
  sql,
  conversationMessageMentions,
  conversationMessages,
  conversations,
  ticketConversations,
  tickets,
} from '@/lib/server/db'
import type { AnyColumn, SQL } from 'drizzle-orm'
import type { PrincipalId } from '@quackback/ids'
import { buildKeysetCondition, descColumn } from '@/lib/server/db/keyset'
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

/** The alias a list joins the grouped mention table under. */
const MENTION_TIMES = 'mention_times'

/** The joined thread's latest mention time, as epoch microseconds: exact
 *  (numeric), so a cursor carries it and compares it without rounding. */
export const mentionTimeMicrosSql = sql.raw(
  `(extract(epoch from ${MENTION_TIMES}.mentioned_at) * 1000000)`
)

/** Join condition: the grouped mention table's row for this thread. */
export function mentionTimesJoinOn(threadId: AnyColumn): SQL {
  return sql`${sql.raw(MENTION_TIMES)}.thread_id = ${threadId}`
}

/**
 * Each conversation a note mentions this teammate on, once, with its latest
 * mention: `(thread_id, mentioned_at)`, aliased as MENTION_TIMES. A note on
 * the conversation counts, and so does a note on its paired customer ticket
 * (one item per pair), but only while the actor may open that ticket.
 */
export function conversationMentionTimesSql(principalId: PrincipalId, actor: Actor): SQL {
  return sql`(SELECT mentioned.thread_id, max(mentioned.at) AS mentioned_at FROM (
      SELECT ${conversationMessages.conversationId} AS thread_id, ${conversationMessages.createdAt} AS at
        FROM ${conversationMessageMentions}
        INNER JOIN ${conversationMessages}
          ON ${eq(conversationMessages.id, conversationMessageMentions.conversationMessageId)}
        WHERE ${and(mentionNoteFor(principalId), sql`${conversationMessages.conversationId} IS NOT NULL`)}
      UNION ALL
      SELECT ${ticketConversations.conversationId} AS thread_id, ${conversationMessages.createdAt} AS at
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
    ) mentioned GROUP BY mentioned.thread_id) ${sql.raw(MENTION_TIMES)}`
}

/** Each ticket a note on its own thread mentions this teammate on, once,
 *  with its latest mention: `(thread_id, mentioned_at)`, aliased as
 *  MENTION_TIMES. */
export function ticketMentionTimesSql(principalId: PrincipalId): SQL {
  return sql`(SELECT ${conversationMessages.ticketId} AS thread_id,
        max(${conversationMessages.createdAt}) AS mentioned_at
      FROM ${conversationMessageMentions}
      INNER JOIN ${conversationMessages}
        ON ${eq(conversationMessages.id, conversationMessageMentions.conversationMessageId)}
      WHERE ${and(mentionNoteFor(principalId), sql`${conversationMessages.ticketId} IS NOT NULL`)}
      GROUP BY ${conversationMessages.ticketId}) ${sql.raw(MENTION_TIMES)}`
}

/** The conversations a note mentions this teammate on: the Mentions view's
 *  filter under a sort other than its mention order. */
export function conversationsMentioningSql(principalId: PrincipalId, actor: Actor): SQL {
  return sql`${conversations.id} IN (SELECT ${sql.raw(MENTION_TIMES)}.thread_id FROM ${conversationMentionTimesSql(principalId, actor)})`
}

/** The tickets a note on their own thread mentions this teammate on. */
export function ticketsMentioningSql(principalId: PrincipalId): SQL {
  return sql`${tickets.id} IN (SELECT ${sql.raw(MENTION_TIMES)}.thread_id FROM ${ticketMentionTimesSql(principalId)})`
}

/** Where the previous page of a mention-ordered list ended: its last row's
 *  id and mention time (epoch microseconds), carried by the cursor itself so
 *  a row that has since lost its mention cannot strand the list. */
export interface MentionCursor<Id extends string = string> {
  id: Id
  atMicros: number
}

/** Rows after the cursor in mention order: latest mention DESC, then id DESC. */
export function afterMentionCursorSql(threadId: AnyColumn, cursor: MentionCursor): SQL {
  const at = sql`${String(cursor.atMicros)}::numeric`
  return buildKeysetCondition([
    { equal: sql`${mentionTimeMicrosSql} = ${at}`, strict: sql`${mentionTimeMicrosSql} < ${at}` },
    descColumn(threadId, cursor.id),
  ])
}
