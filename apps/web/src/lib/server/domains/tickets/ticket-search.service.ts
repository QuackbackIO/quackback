/**
 * Ticket full-text search (support platform §4.2, "one primitive, every
 * surface"). One `searchTickets(actor, {query, audience})` over the ticket title
 * and its messages' generated `search_vector` (0151), consumed by the portal, the
 * admin, and later the REST/MCP/Quackback AI surfaces. Audience scoping lives IN the
 * primitive: an agent sees per `ticketFilter`; a requester sees only their own
 * customer tickets, and only customer-visible (non-internal) message matches.
 */
import {
  db,
  tickets,
  conversationMessages,
  ticketConversations,
  sql,
  and,
  eq,
  isNull,
} from '@/lib/server/db'
import type { SQL } from 'drizzle-orm'
import type { Actor } from '@/lib/server/policy/types'
import { ticketFilter } from '@/lib/server/policy/tickets'
import { customerVisibleMessageSql } from '@/lib/server/messages/customer-audience'
import { buildTicketContext, ticketToDTO } from './ticket.dto'
import { buildRequesterTicketContext, toRequesterTicketDTO } from './requester-ticket.dto'
import type { RequesterTicketDTO, TicketDTO } from './ticket.types'

const DEFAULT_LIMIT = 25
const MAX_LIMIT = 50
const HEADLINE_OPTS = 'StartSel=<mark>, StopSel=</mark>, MaxWords=24, MinWords=6'

export interface TicketSearchResult<T extends TicketDTO | RequesterTicketDTO = TicketDTO> {
  /** The agent DTO, or the requester's allow-listed DTO on the requester
   *  audience. */
  ticket: T
  /** A ts_headline snippet of the best-matching message (or the title), with the
   *  matched terms wrapped in <mark>…</mark>. Safe to render as highlighted text. */
  snippet: string
}

export interface SearchTicketsOptions {
  query: string
  /** 'agent' scopes by ticketFilter; 'requester' scopes to the actor's own
   *  customer tickets and strips internal-note matches. */
  audience: 'agent' | 'requester'
  limit?: number
}

/** The customer audience rule against the `cm` alias used below. */
const CM_CUSTOMER_VISIBLE = customerVisibleMessageSql({
  isInternal: sql`cm.is_internal`,
  senderType: sql`cm.sender_type`,
  content: sql`cm.content`,
  metadata: sql`cm.metadata`,
})

interface TicketMatchOptions {
  stripInternal: boolean
  excludeConversationLinked?: boolean
}

/**
 * Search direct messages and paired customer conversations independently.
 * Correlating both parents with an OR can make Postgres rescan every text
 * match once per ticket. Both branches must apply the same visibility rules.
 * Tracker and back-office links are context only and share no messages.
 */
function ticketSearchParts(query: string, opts: TicketMatchOptions) {
  const tsq = sql`websearch_to_tsquery('english', ${query})`
  const titleMatch = sql`to_tsvector('english', ${tickets.title}) @@ ${tsq}`
  const liveMatch = sql`cm.deleted_at IS NULL AND cm.search_vector @@ ${tsq}
    ${opts.stripInternal ? sql`AND ${CM_CUSTOMER_VISIBLE}` : sql``}`
  const direct = sql`
    SELECT cm.ticket_id, cm.search_vector, cm.content
    FROM ${conversationMessages} cm
    WHERE cm.ticket_id IS NOT NULL AND ${liveMatch}`

  // The inbox already lists a paired customer ticket as a conversation.
  // Its ticket branch excludes these tickets, so skip searching those threads.
  if (opts.excludeConversationLinked) return { tsq, titleMatch, messages: direct }

  const messages = sql`${direct}
    UNION ALL
    SELECT tc.ticket_id, cm.search_vector, cm.content
    FROM ${conversationMessages} cm
    JOIN ${ticketConversations} tc ON tc.conversation_id = cm.conversation_id
      AND tc.ticket_type = 'customer'
    WHERE ${liveMatch}`
  return { tsq, titleMatch, messages }
}

export function ticketFtsMatch(
  query: string,
  opts: TicketMatchOptions = { stripInternal: false }
): { tsq: SQL; condition: SQL } {
  const { tsq, titleMatch, messages } = ticketSearchParts(query, opts)
  // An uncorrelated array lets Postgres combine the title and primary-key
  // indexes, or stop at a page of title hits without reading messages at all.
  const msgMatch = sql`${tickets.id} = ANY(ARRAY(
    SELECT DISTINCT ticket_id FROM (${messages}) hit
  ))`
  return { tsq, condition: sql`(${titleMatch} OR ${msgMatch})` }
}

export async function searchTickets(
  actor: Actor,
  opts: SearchTicketsOptions & { audience: 'agent' }
): Promise<TicketSearchResult[]>
export async function searchTickets(
  actor: Actor,
  opts: SearchTicketsOptions & { audience: 'requester' }
): Promise<TicketSearchResult<RequesterTicketDTO>[]>
export async function searchTickets(
  actor: Actor,
  opts: SearchTicketsOptions
): Promise<TicketSearchResult<TicketDTO | RequesterTicketDTO>[]> {
  const q = opts.query.trim()
  if (!q) return []
  const limit = Math.min(opts.limit ?? DEFAULT_LIMIT, MAX_LIMIT)
  const requester = opts.audience === 'requester'

  const { tsq, titleMatch, messages } = ticketSearchParts(q, { stripInternal: requester })
  const audienceScope: SQL = requester
    ? and(
        eq(tickets.type, 'customer'),
        actor.principalId ? eq(tickets.requesterPrincipalId, actor.principalId) : sql`false`,
        isNull(tickets.deletedAt)
      )!
    : ticketFilter(actor)

  // Agents rank the matching IDs once across the workspace. For a
  // requester, push their few ticket IDs into each branch of the lateral
  // join so a common term only searches messages on their own threads.
  // In both cases the outer query applies visibility before the page limit.
  const best = sql`LATERAL (
    SELECT ticket_id, coalesce(max(ts_rank(search_vector, ${tsq})), 0) AS message_rank
    FROM (
      SELECT ${tickets.id} AS ticket_id, NULL::tsvector AS search_vector
      FROM ${tickets} WHERE ${titleMatch}
      UNION ALL
      SELECT ticket_id, search_vector FROM (${messages}) matched_messages
    ) hit
    ${requester ? sql`WHERE hit.ticket_id = ${tickets.id}` : sql``}
    GROUP BY ticket_id
  ) best`
  const titleRank = sql`ts_rank(to_tsvector('english', ${tickets.title}), ${tsq})`
  // Only fetch excerpts for the final page. Correlating on ticket_id inside
  // the same two branches lets Postgres use the parent indexes, even for a
  // word that matches millions of messages. Keep the same audience filter.
  const snippet = sql<string | null>`(
    SELECT ts_headline('english', hit.content, ${tsq}, ${HEADLINE_OPTS})
    FROM (${messages}) hit
    WHERE hit.ticket_id = ${tickets.id}
    ORDER BY ts_rank(hit.search_vector, ${tsq}) DESC
    LIMIT 1
  )`
  const rows = await db
    .select({ row: tickets, snippet })
    .from(tickets)
    .innerJoin(best, sql`best.ticket_id = ${tickets.id}`)
    .where(audienceScope)
    .orderBy(sql`greatest(${titleRank}, best.message_rank) DESC`, tickets.id)
    .limit(limit)
  if (rows.length === 0) return []

  const ticketRows = rows.map((r) => r.row)
  if (requester) {
    const ctx = await buildRequesterTicketContext(ticketRows)
    return rows.map(({ row, snippet }) => ({
      ticket: toRequesterTicketDTO(row, ctx),
      snippet: snippet ?? row.title,
    }))
  }
  const ctx = await buildTicketContext(ticketRows)
  return rows.map(({ row, snippet }) => ({
    ticket: ticketToDTO(row, ctx),
    snippet: snippet ?? row.title,
  }))
}
