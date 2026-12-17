/**
 * Query-options factory for the unified inbox endpoint (UNIFIED-INBOX-SPEC.md
 * §3.1): the merged conversation+ticket list (`listInboxItemsFn`) and its
 * nav-badge counts (`fetchInboxCountsFn`). Only the scopes `usesUnifiedInboxList`
 * (inbox-scope.ts) recognizes call `itemList` — everything else keeps reading
 * `conversationInboxQueries.conversationList` from conversation-inbox.ts, which
 * this module does not touch.
 *
 * Also carries the standalone ticket-workspace query keys/options
 * (`ticketKeys`/`ticketQueries`, formerly `lib/client/queries/tickets.ts`,
 * folded in at UNIFIED-INBOX-SPEC.md M6): cache keys are unchanged so existing
 * invalidations keep matching.
 */
import { queryOptions } from '@tanstack/react-query'
import type { ConversationId, TicketId } from '@quackback/ids'
import {
  listInboxItemsFn,
  fetchInboxCountsFn,
  getConversationTicketLinkFn,
} from '@/lib/server/functions/inbox'
import {
  listTicketsFn,
  getTicketFn,
  listTicketStatusesFn,
  getTicketStageLabelsFn,
  listTicketMessagesFn,
  getTicketLinksFn,
  getTicketProvenanceConversationsFn,
  fetchTicketExternalLinksFn,
  getTicketWatchStatusFn,
  listTicketWatchersFn,
  listTicketWatcherCandidatesFn,
} from '@/lib/server/functions/tickets'
import { listTicketTypesFn } from '@/lib/server/functions/ticket-types'
import type { TicketListFilter } from '@/lib/server/domains/tickets'
import { asAgentMessage } from '@/lib/shared/conversation/types'
import { isNotFoundError } from '@/lib/shared/errors'
import type { InboxListParams } from '@/lib/client/conversation/inbox-scope'

/** react-query's default retry count for a query. */
const DEFAULT_QUERY_RETRIES = 3

/**
 * Retry rule for a single item's read: a NotFound answer (deleted, or outside
 * the viewer's scope) is final, so the not-found pane shows at once. Any other
 * failure keeps the default retries.
 */
export function retryUnlessNotFound(failureCount: number, error: unknown): boolean {
  return !isNotFoundError(error) && failureCount < DEFAULT_QUERY_RETRIES
}

/** A deterministic string key for a ticket-list filter (so the query cache
 *  dedupes). Mirrors `inboxListParamsKey` for the unified list. */
export function ticketListKey(filter: TicketListFilter): string {
  return [
    filter.type ?? 'all',
    filter.ticketTypeId ?? '',
    filter.statusCategory ?? 'all',
    filter.stage ?? 'all',
    filter.assignee ?? 'all',
    filter.teamId ?? '',
    filter.requesterPrincipalId ?? '',
    filter.companyId ?? '',
    filter.sort ?? 'recent',
    filter.limit ?? '',
  ].join('|')
}

export const ticketKeys = {
  /** Prefix of every ticket query (broad invalidation target). */
  all: () => ['admin', 'tickets'] as const,
  /** Prefix of every ticket-list query (all scopes/filters). */
  lists: () => [...ticketKeys.all(), 'list'] as const,
  /** One ticket list for a specific filter. */
  list: (filterKey: string) => [...ticketKeys.lists(), filterKey] as const,
  /** A single ticket's detail. */
  detail: (id: TicketId) => [...ticketKeys.all(), 'detail', id] as const,
  /** The workspace's status catalogue (drives the status picker). */
  statuses: () => [...ticketKeys.all(), 'statuses'] as const,
  /** The workspace's ticket-types registry (live rows — drives pickers). */
  types: () => [...ticketKeys.all(), 'types'] as const,
  /** The workspace's customer-facing stage labels. */
  stageLabels: () => [...ticketKeys.all(), 'stage-labels'] as const,
  /** A single ticket's message thread. */
  thread: (id: TicketId) => [...ticketKeys.all(), 'thread', id] as const,
  /** A single ticket's tracker links (the tracker it belongs to, or its linked tickets). */
  links: (id: TicketId) => [...ticketKeys.all(), 'links', id] as const,
  /** A single ticket's external issue links (GitHub). */
  externalLinks: (id: TicketId) => [...ticketKeys.all(), 'external-links', id] as const,
  /** How many conversations a ticket was opened from (its provenance links). */
  provenanceConversations: (id: TicketId) =>
    [...ticketKeys.all(), 'provenance-conversations', id] as const,
  /** The caller's own watch status on a ticket (watching/reason/mutedUntil). */
  watch: (id: TicketId) => [...ticketKeys.all(), 'watch', id] as const,
  /** A ticket's full watcher list (admin watch control). */
  watchers: (id: TicketId) => [...ticketKeys.all(), 'watchers', id] as const,
  /** The teammates the watcher picker offers for a ticket. */
  watcherCandidates: (id: TicketId) => [...ticketKeys.all(), 'watcher-candidates', id] as const,
}

export const ticketQueries = {
  /** The ticket list for a scope + type/status/sort refinement. `staleTime` keeps
   *  the loader-warmed data from refetching the instant a row mounts. */
  list: (filter: TicketListFilter) =>
    queryOptions({
      queryKey: ticketKeys.list(ticketListKey(filter)),
      queryFn: () => listTicketsFn({ data: filter }),
      staleTime: 60_000,
    }),

  /** The status catalogue, ordered by category then position. */
  statuses: () =>
    queryOptions({
      queryKey: ticketKeys.statuses(),
      queryFn: () => listTicketStatusesFn(),
      staleTime: 60_000,
    }),

  /** The live ticket-types registry (convergence Phase 4) — the create-dialog
   *  type picker, the inbox filter dropdown, and the ticket card's field join.
   *  Live rows read under `ticket.view`. */
  types: () =>
    queryOptions({
      queryKey: ticketKeys.types(),
      queryFn: () => listTicketTypesFn(),
      staleTime: 60_000,
    }),

  /** The customer-facing stage labels (drives the status picker's stage hints). */
  stageLabels: () =>
    queryOptions({
      queryKey: ticketKeys.stageLabels(),
      queryFn: () => getTicketStageLabelsFn(),
      staleTime: 60_000,
    }),

  /** A ticket's tracker links: for a tracker, the customer tickets it tracks;
   *  for a customer ticket, the tracker it belongs to (or null). */
  links: (id: TicketId) =>
    queryOptions({
      queryKey: ticketKeys.links(id),
      queryFn: () => getTicketLinksFn({ data: { ticketId: id } }),
      staleTime: 30_000,
    }),

  /** A ticket's linked GitHub issues, plus whether the integration is connected. */
  externalLinks: (id: TicketId) =>
    queryOptions({
      queryKey: ticketKeys.externalLinks(id),
      queryFn: () => fetchTicketExternalLinksFn({ data: { ticketId: id } }),
      staleTime: 30_000,
    }),

  /** How many conversations a ticket was opened from — the note composer's
   *  share control is offered only when there is somewhere to share to. */
  provenanceConversations: (id: TicketId) =>
    queryOptions({
      queryKey: ticketKeys.provenanceConversations(id),
      queryFn: () => getTicketProvenanceConversationsFn({ data: { ticketId: id } }),
      staleTime: 60_000,
    }),

  /** The caller's own watch status on a ticket, for the watch control's trigger. */
  watchStatus: (id: TicketId) =>
    queryOptions({
      queryKey: ticketKeys.watch(id),
      queryFn: () => getTicketWatchStatusFn({ data: { ticketId: id } }),
      staleTime: 30_000,
    }),

  /** A ticket's full watcher list (avatar stack + manage popover). */
  watchers: (id: TicketId) =>
    queryOptions({
      queryKey: ticketKeys.watchers(id),
      queryFn: () => listTicketWatchersFn({ data: { ticketId: id } }),
      staleTime: 30_000,
    }),

  /** The teammates the watcher picker offers, each with whether the ticket is
   *  visible to them (manage permission only — fetched when the picker opens). */
  watcherCandidates: (id: TicketId) =>
    queryOptions({
      queryKey: ticketKeys.watcherCandidates(id),
      queryFn: () => listTicketWatcherCandidatesFn({ data: { ticketId: id } }),
      staleTime: 30_000,
    }),
}

export const inboxKeys = {
  /** Prefix of every unified-inbox query (broad invalidation target). */
  all: () => ['admin', 'inbox', 'unified'] as const,
  /** Prefix of every unified item-list query (all scopes/filters). */
  items: () => [...inboxKeys.all(), 'items'] as const,
  /** One item-list page for a specific filter. */
  item: (filterKey: string) => [...inboxKeys.items(), filterKey] as const,
  /** The nav-badge counts (mine/unassigned/tickets-by-type). */
  counts: () => [...inboxKeys.all(), 'counts'] as const,
}

/** A deterministic string key for a list filter (mirrors `ticketListKey`). */
function inboxListParamsKey(params: InboxListParams): string {
  return [
    params.facet,
    (params.kinds ?? []).join(','),
    params.ticketType ?? '',
    params.ticketTypeId ?? '',
    // A saved view's stage rule: editing it must refetch the list.
    params.ticketStage ?? '',
    params.priority ?? '',
    params.search ?? '',
    params.assignee ?? '',
    params.teamId ?? '',
    params.companyId ?? '',
    params.sort ?? '',
    // A custom view can produce the same kinds+ticketType with this unset —
    // key it so the two never share a cache entry.
    params.linkedPairsOnly ? 'pairs' : '',
    params.watching ? 'watching' : '',
    params.channel ?? '',
    params.due ?? '',
    params.mentions ? 'mentions' : '',
  ].join('|')
}

export const inboxQueries = {
  /** The unified conversation+ticket list for a scope + facet/priority/search
   *  refinement. No cursor/pagination wiring yet — mirrors the conversation
   *  inbox's current first-page-only behavior (see the M2 report). */
  itemList: (params: InboxListParams) =>
    queryOptions({
      queryKey: inboxKeys.item(inboxListParamsKey(params)),
      queryFn: () => listInboxItemsFn({ data: params }),
    }),

  /** Nav-badge counts (mine/unassigned/tickets-by-type). */
  counts: () =>
    queryOptions({
      queryKey: inboxKeys.counts(),
      queryFn: () => fetchInboxCountsFn(),
      staleTime: 60_000,
    }),

  /** The linked customer ticket for one conversation, or null (unified inbox
   *  §M5): the unified thread header's ticket-status pill + the detail
   *  panel's Ticket card/Links section read this for a plain conversation
   *  item — the one-row rule means a conversation never shows its OWN ticket
   *  row, so this is the only way either surface learns about the link. */
  conversationTicketLink: (conversationId: ConversationId) =>
    queryOptions({
      queryKey: [...inboxKeys.all(), 'conversation-ticket-link', conversationId] as const,
      queryFn: () => getConversationTicketLinkFn({ data: { conversationId } }),
      staleTime: 30_000,
    }),

  // -------------------------------------------------------------------------
  // Ticket thread/detail (§2.5, M4): the unified thread's ticket-kind data.
  // Deliberately keyed under `ticketKeys` (defined above, not a separate
  // `inboxKeys` namespace) — the inbox route's `refreshInbox` already
  // invalidates `ticketKeys.all()`, so one invalidation keeps covering the
  // unified thread with no second cache entry to keep in sync.
  // -------------------------------------------------------------------------

  /** A ticket's message thread (oldest-first), coerced through `asAgentMessage`
   *  so the cache always holds `AgentConversationMessageDTO` regardless of
   *  whether the server response already carries reactions/flags. */
  ticketThread: (id: TicketId) =>
    queryOptions({
      queryKey: ticketKeys.thread(id),
      queryFn: async () => {
        const page = await listTicketMessagesFn({ data: { ticketId: id } })
        return { ...page, messages: page.messages.map(asAgentMessage) }
      },
      staleTime: 10_000,
      retry: retryUnlessNotFound,
    }),

  /** A single ticket's properties, for the unified thread's header controls
   *  (status/assignee/priority/type/stage) and the unified `InboxDetailPanel`. */
  ticketDetail: (id: TicketId) =>
    queryOptions({
      queryKey: ticketKeys.detail(id),
      queryFn: () => getTicketFn({ data: { ticketId: id } }),
      staleTime: 60_000,
      retry: retryUnlessNotFound,
    }),
}
