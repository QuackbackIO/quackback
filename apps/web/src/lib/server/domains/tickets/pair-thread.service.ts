/**
 * Pair-thread union loader (convergence Phase 0 — scratchpad/convergence-design.md,
 * mechanics appendix "Read (Phase 0)").
 *
 * PAIR RULE. A customer ticket and the conversation it was created from are ONE
 * thread. The pair is 1:1 through `ticket_conversations` — one customer ticket
 * per conversation (0150's `ticket_conversations_customer_uq`) AND one
 * conversation per customer ticket (0214's
 * `ticket_conversations_customer_ticket_uq`) — resolved here from the ticket
 * side. Back-office/tracker tickets are never conversation-linked
 * (`linkTicketToConversation` rejects them), so for them, and for a
 * not-yet-linked standalone customer ticket, the union degenerates to the
 * legacy ticket-parented thread alone — byte-identical to the pre-convergence
 * read.
 *
 * MERGE CONTRACT. A message belongs to exactly one parent. The shared
 * readThreadPage helper fetches each parent's newest rows, merges them in
 * PostgreSQL by (created_at, id), and pages both on a single message id.
 * Returning the page oldest-first preserves the existing rendering order.
 * Every returned DTO carries a `source` provenance hint
 * ('ticket' | 'conversation'); the DTO's conversationId/ticketId fields already
 * discriminate the parent — `source` just makes it explicit for renderers and
 * tests. It is additive: pre-union renderers ignore it. POST-0218 (Phase 6
 * literal convergence), `source: 'ticket'` on a CUSTOMER pair can only be an
 * internal note (agent audience) — every customer-visible row there is
 * conversation-parented; a customer-visible 'ticket' row survives only in the
 * inert no-requester/soft-deleted legacy edge 0218 deliberately skipped, and
 * on back-office/tracker threads (all ticket-parented).
 *
 * AUDIENCE RULE. `includeInternal: false` (requester portal/widget, summaries,
 * public surfaces) applies `is_internal = false` to BOTH parents — an internal
 * note is internal whichever parent it hangs off (`ticket_id + is_internal =
 * true` notes stay out of the customer view even after Phase 1a redirects
 * customer-visible writes to the conversation). `includeInternal: true`
 * (agent) returns everything from both parents.
 *
 * PHASE 0 vs 1a BOUNDARY. This loader is read-only: it changes NOTHING about
 * where new writes land. Phase 1a's write redirect re-parents new
 * customer-visible writes to the conversation, and migration 0218 (Phase 6)
 * re-parented the legacy pre-convergence customer-visible rows the same way —
 * the union stays load-bearing forever regardless (reverting Phase 1a's
 * redirect never reverts this loader): it is what serves internal notes
 * (ticket-parented always), back-office/tracker threads, and the inert
 * no-requester/soft-deleted legacy edge. Agent-view
 * enrichment (reactions/flags) stays layered in ticket-message.service's
 * `listTicketMessagesForAgent`.
 *
 * PHASE 2 — assistant-turn flagging. `isAssistant` resolves here exactly the
 * way the conversation view does (`listMessages`): the shared memoized
 * assistant-principal lookup (messages/assistant-principal) is passed to
 * `toMessageDTO`, so Quackback AI's turns carry the AI flag on BOTH parents of the
 * pair — a Quackback AI reply read through the ticket-side union renders identically
 * to the same row in the conversation view (agent pair view, and the
 * requester surfaces that already render the flag).
 */
import {
  db,
  type Transaction,
  ticketConversations,
  eq,
  and,
  inArray,
  type ConversationMessage,
} from '@/lib/server/db'
import type { ConversationId, TicketId } from '@quackback/ids'
import type { ConversationMessageDTO } from '@/lib/shared/conversation/types'
import { toMessageDTO } from '@/lib/server/messages/message-core'
import { readThreadPage } from '@/lib/server/messages/thread-page'
import { assistantPrincipalIdOnce } from '@/lib/server/messages/assistant-principal'
import { loadAuthors, fallbackAuthor } from '../principals/principal-display'

/** Same page size as the pre-convergence ticket thread (ticket-message.service). */
const MESSAGE_PAGE_SIZE = 30

/** Which parent of the pair a merged thread row hangs off. */
export type PairThreadMessageSource = 'ticket' | 'conversation'

/** A thread DTO plus its parent provenance (additive — see the module doc). */
export type PairThreadMessageDTO = ConversationMessageDTO & {
  source: PairThreadMessageSource
}

export interface PairThreadMessagePage {
  messages: PairThreadMessageDTO[]
  hasMore: boolean
}

/**
 * The conversation a CUSTOMER ticket is paired with, or null when the ticket
 * is standalone (or back-office/tracker — those are never linked, and the
 * `ticket_type` predicate keeps even a stray non-customer link row from
 * creating a pair). At most one row can match (0214's partial unique index).
 */
export async function resolvePairConversationId(
  ticketId: TicketId
): Promise<ConversationId | null> {
  const [link] = await db
    .select({ conversationId: ticketConversations.conversationId })
    .from(ticketConversations)
    .where(
      and(
        eq(ticketConversations.ticketId, ticketId),
        eq(ticketConversations.ticketType, 'customer')
      )
    )
    .limit(1)
  return link?.conversationId ?? null
}

/**
 * Batched sibling of `resolvePairConversationId` for page loaders (the ticket
 * DTO's activity read, the requester unread map) — one query resolves a whole
 * page of tickets instead of an N+1. Same pair rule: only `ticket_type =
 * 'customer'` links resolve, and unlinked tickets are simply absent from the
 * returned map.
 */
export async function resolvePairConversationIds(
  ticketIds: TicketId[]
): Promise<Map<TicketId, ConversationId>> {
  const map = new Map<TicketId, ConversationId>()
  if (ticketIds.length === 0) return map
  const links = await db
    .select({
      ticketId: ticketConversations.ticketId,
      conversationId: ticketConversations.conversationId,
    })
    .from(ticketConversations)
    .where(
      and(
        inArray(ticketConversations.ticketId, ticketIds),
        eq(ticketConversations.ticketType, 'customer')
      )
    )
  for (const link of links) map.set(link.ticketId, link.conversationId)
  return map
}

/**
 * The conversation-side twin of `resolvePairConversationId`: the CUSTOMER
 * ticket a conversation is paired with, or null when none is linked yet (the
 * pre-conversion case — the create-ticket dialog's auto-fill grounding,
 * convergence Phase 5, resolves the pair this way and then reads the union
 * through `listPairThreadMessages` exactly as the ticket side does). At most
 * one row can match (0150's partial unique index).
 */
export async function resolvePairTicketIdForConversation(
  conversationId: ConversationId,
  tx?: Transaction
): Promise<TicketId | null> {
  const [link] = await (tx ?? db)
    .select({ ticketId: ticketConversations.ticketId })
    .from(ticketConversations)
    .where(
      and(
        eq(ticketConversations.conversationId, conversationId),
        eq(ticketConversations.ticketType, 'customer')
      )
    )
    .limit(1)
  return link?.ticketId ?? null
}

/** Map merged rows to DTOs, tagging each with its parent's provenance. Quackback AI's
 *  turns are flagged (`isAssistant`) via the shared memoized assistant id —
 *  the same resolution `listMessages` applies on the conversation side. */
async function toPairDtos(
  sourced: Array<{ row: ConversationMessage; source: PairThreadMessageSource }>,
  preferAccountName: boolean
): Promise<PairThreadMessageDTO[]> {
  const [authors, assistantPrincipalId] = await Promise.all([
    loadAuthors(
      sourced.map((s) => s.row.principalId),
      // Without the account name this is the requester's thread: an API key
      // shows as the support team there.
      { preferAccountName, forCustomer: true }
    ),
    assistantPrincipalIdOnce(),
  ])
  return sourced.map(({ row, source }) => ({
    ...toMessageDTO(
      row,
      row.principalId ? (authors.get(row.principalId) ?? fallbackAuthor(row.principalId)) : null,
      assistantPrincipalId
    ),
    source,
  }))
}

/**
 * The pair thread of a ticket: the time-ordered union of its legacy
 * ticket-parented messages and its linked conversation's messages. Same
 * contract as the pre-convergence `listTicketMessages` (which now delegates
 * here): newest-loaded page returned oldest-first, `before` is a message-id
 * cursor, `all: true` returns the entire ordered thread (oldest-first, no page
 * window) for grounding-style callers. See the module doc for the pair rule,
 * merge contract, audience rule, and the Phase 0/1a boundary.
 */
export async function listPairThreadMessages(
  ticketId: TicketId,
  opts: {
    before?: string
    strictCursor?: boolean
    includeInternal?: boolean
    all?: boolean
    /** Agent reads can prefer account names while excluding internal notes. */
    preferAccountName?: boolean
  } = {}
): Promise<PairThreadMessagePage> {
  const includeInternal = opts.includeInternal ?? false
  const preferAccountName = opts.preferAccountName ?? includeInternal
  const conversationId = await resolvePairConversationId(ticketId)
  const { page, hasMore } = await readThreadPage(
    { ticketId, conversationId },
    {
      before: opts.before,
      strictCursor: opts.strictCursor,
      includeInternal,
      limit: opts.all ? null : MESSAGE_PAGE_SIZE,
    }
  )
  const sourced = page.map((row) => ({
    row,
    source: row.ticketId ? ('ticket' as const) : ('conversation' as const),
  }))
  return { messages: await toPairDtos(sourced, preferAccountName), hasMore }
}
