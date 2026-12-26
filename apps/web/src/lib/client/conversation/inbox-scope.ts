/**
 * Pure URL-scope logic for the support inbox: the nav-scope discriminated union
 * and its key, plus the URL→params derivation. Lives in lib/ (not components/)
 * because the route loader's SSR prefetch and the query factory both need it,
 * and lib/ may not import components/. Free of React/server imports so it's
 * unit-tested directly; the nav-sidebar component re-exports the nav types.
 */
import type {
  ConversationTagId,
  SegmentId,
  CompanyId,
  TeamId,
  ConversationViewId,
} from '@quackback/ids'
import type { ConversationStatus, ConversationPriority } from '@/lib/shared/conversation/types'
import { parseChannel, type Channel } from '@/lib/shared/channels'
import type {
  ConversationSort,
  ConversationViewListParams,
  ConversationViewFilters,
} from '@/lib/shared/conversation/views'
import {
  viewHasTicketRules,
  viewFiltersToInboxParams,
  explicitConversationSort,
} from '@/lib/shared/conversation/views'
import type { TicketType, TicketStage } from '@/lib/shared/db-types'
import type { TicketDueFilter } from '@/lib/shared/ticket-due'
import {
  facetToConversationStatus,
  isInboxTriageFacet,
  INBOX_TRIAGE_FACETS,
  type InboxTriageFacet,
} from '@/lib/shared/inbox/items'

// Re-exported so route/component code can pull the facet type from the one
// scope module instead of reaching into lib/shared/inbox/items directly.
export { INBOX_TRIAGE_FACETS, isInboxTriageFacet, type InboxTriageFacet }

export type InboxView =
  | 'mine'
  | 'unassigned'
  | 'all'
  | 'mentions'
  | 'saved'
  | 'quinn'
  | 'spam'
  | 'created_by_me'
  | 'test'
  // UNIFIED-INBOX-SPEC.md §2.3: the Tickets nav section. A separate group in
  // the sidebar (see inbox-nav-sidebar.tsx), but the same InboxView/InboxNavItem
  // machinery carries them through the URL + query layer.
  | 'tickets_all'
  | 'tickets_customer'
  | 'tickets_back_office'
  | 'tickets_tracker'
  // The tickets the caller watches, across every type.
  | 'tickets_watching'

/** Every InboxView. A Record so a view added to the union must be listed. */
const INBOX_VIEWS: Record<InboxView, true> = {
  mine: true,
  unassigned: true,
  all: true,
  mentions: true,
  saved: true,
  quinn: true,
  spam: true,
  created_by_me: true,
  test: true,
  tickets_all: true,
  tickets_customer: true,
  tickets_back_office: true,
  tickets_tracker: true,
  tickets_watching: true,
}

/**
 * URL-safe guard: is `v` one of the canonical inbox views (conversation scopes,
 * Quackback AI, or a Tickets-section scope)? The inbox route's `?view=` allowlist.
 * Lives here, not in the nav sidebar, because the route's validateSearch runs
 * from the route module, which every page loads eagerly.
 */
export function isInboxView(v: unknown): v is InboxView {
  return typeof v === 'string' && Object.hasOwn(INBOX_VIEWS, v)
}

type TicketInboxView =
  | 'tickets_all'
  | 'tickets_customer'
  | 'tickets_back_office'
  | 'tickets_tracker'
  | 'tickets_watching'
type TypedTicketInboxView = Exclude<TicketInboxView, 'tickets_all' | 'tickets_watching'>

const TICKET_VIEW_TYPE: Record<TypedTicketInboxView, TicketType> = {
  tickets_customer: 'customer',
  tickets_back_office: 'back_office',
  tickets_tracker: 'tracker',
}

/** Whether a view is one of the Tickets-section scopes. */
export function isTicketInboxView(view: InboxView): view is TicketInboxView {
  return (
    view === 'tickets_all' ||
    view === 'tickets_customer' ||
    view === 'tickets_back_office' ||
    view === 'tickets_tracker' ||
    view === 'tickets_watching'
  )
}

/** The ticket `type` a type-specific Tickets-section view scopes to. */
export function ticketTypeForView(view: TypedTicketInboxView): TicketType {
  return TICKET_VIEW_TYPE[view]
}

/** The ticket category a Tickets-section view scopes to, or undefined for the
 *  scopes that span every type (All tickets, Watching). */
export function ticketCategoryForView(view: TicketInboxView): TicketType | undefined {
  if (view === 'tickets_all' || view === 'tickets_watching') return undefined
  return TICKET_VIEW_TYPE[view]
}

/** Quackback AI inbox sub-filter by involvement outcome. */
export type AiBucket = 'resolved' | 'escalated' | 'pending'

/**
 * The active left-nav selection — one built-in view, one label, one segment,
 * one team inbox, or one custom saved view at a time. Scopes are mutually
 * exclusive; the URL carries exactly one.
 */
export type InboxNavItem =
  | { kind: 'view'; view: InboxView }
  | { kind: 'tag'; tagId: ConversationTagId }
  | { kind: 'segment'; segmentId: SegmentId }
  | { kind: 'team'; teamId: TeamId }
  | { kind: 'custom'; viewId: ConversationViewId }

/** Stable identity for query keys + active-state comparison. */
export function inboxNavKey(nav: InboxNavItem): string {
  if (nav.kind === 'tag') return `tag:${nav.tagId}`
  if (nav.kind === 'segment') return `segment:${nav.segmentId}`
  if (nav.kind === 'team') return `team:${nav.teamId}`
  if (nav.kind === 'custom') return `custom:${nav.viewId}`
  return `view:${nav.view}`
}

/**
 * Whether the list offers the status, priority and company refinements. A
 * custom view owns its own rules, and Mentions, Spam, Created by me and Test are
 * self-contained feeds, so a refinement carried into them would narrow the
 * list with no control to undo it.
 */
export function inboxScopeHasRefinements(nav: InboxNavItem): boolean {
  if (nav.kind === 'custom') return false
  return !(
    nav.kind === 'view' &&
    (nav.view === 'mentions' ||
      nav.view === 'spam' ||
      nav.view === 'created_by_me' ||
      nav.view === 'test')
  )
}

/** A real conversation status, or 'all' = no status filter. */
export type StatusFilter = ConversationStatus | 'all'

export const PRIORITY_VALUES = ['all', 'none', 'low', 'medium', 'high', 'urgent'] as const

/** Inbox URL search params — the source of truth for the open item + filters. */
export interface InboxSearch {
  /** The unified selection param (UNIFIED-INBOX-SPEC.md §2.2): a conversation OR
   *  ticket TypeID, discriminated by prefix via `inboxItemRefFromId`. */
  i?: string
  /** Legacy alias for `i`, accepted forever (existing deep links in notification
   *  emails, conversation.convert.ts, conversation.notify.ts). `validateSearch`
   *  normalizes `c=X` to `i=X`. */
  c?: string
  /** Deep-link target message within the open item — scrolled to + flashed on open. */
  m?: string
  view?: InboxView
  /** Quackback AI view sub-filter by involvement outcome; omitted = any AI-engaged. */
  ai?: AiBucket
  tag?: string
  segment?: string
  /** Per-team inbox scope (a team id). */
  team?: string
  /** Custom saved view scope (a conversation-view id). */
  viewId?: string
  /** The triage facet (open/waiting/closed/all) — replaces the old per-status
   *  filter. Legacy `snoozed` values normalize to `waiting` (see
   *  `normalizeTriageFacet`). */
  status?: InboxTriageFacet
  priority?: ConversationPriority | 'all'
  /** The tickets-branch registry-type dropdown (convergence Phase 4): a
   *  `ticket_type` TypeID. Only applied on the Tickets-section scopes. */
  ttype?: string
  /** The Due date filter (overdue / due within 24 hours / no due date). Only
   *  applied on the unified list, where tickets can appear. */
  due?: TicketDueFilter
  /** Inbox ordering; omitted = the list's implicit default ('relevance' while
   *  `q` is set, 'recent' otherwise). */
  sort?: ConversationSort
  q?: string
  /** Conversation channel filter. Values come from the descriptor registry. */
  channel?: Channel
  /** Company refinement (deep-linked from the conversation CompanyCard): restrict
   *  the list to conversations whose visitor belongs to this company. */
  company?: string
  /** Open post for the shared `?post=` modal (the whole admin layout mounts it).
   *  Set when an embedded post card in a conversation message is clicked; must be carried
   *  here or this route's validateSearch would strip it before the modal sees it. */
  post?: string
}

/**
 * Resolve the active left-nav scope from the URL. Scopes are mutually exclusive;
 * precedence custom > team > tag > segment > view if the URL somehow carries
 * more than one.
 *
 * With support conversations off (a tickets-only workspace) a scope that only
 * lists conversations resolves to All tickets instead, so a stale link or the
 * default never opens a conversation view the nav does not offer.
 */
export function navFromSearch(
  search: InboxSearch,
  opts: { conversations?: boolean } = {}
): InboxNavItem {
  const nav = scopeFromSearch(search)
  if (opts.conversations === false && listsOnlyConversations(nav)) {
    return { kind: 'view', view: 'tickets_all' }
  }
  return nav
}

function scopeFromSearch(search: InboxSearch): InboxNavItem {
  if (search.viewId) return { kind: 'custom', viewId: search.viewId as ConversationViewId }
  if (search.team) return { kind: 'team', teamId: search.team as TeamId }
  if (search.tag) return { kind: 'tag', tagId: search.tag as ConversationTagId }
  if (search.segment) return { kind: 'segment', segmentId: search.segment as SegmentId }
  return { kind: 'view', view: search.view ?? 'all' }
}

/**
 * Whether a scope lists conversations and nothing else: every built-in view
 * outside the Tickets section, and the team, tag and segment scopes. A saved
 * view may carry ticket rules, so it is not one.
 */
export function listsOnlyConversations(nav: InboxNavItem): boolean {
  if (nav.kind === 'custom') return false
  if (nav.kind === 'view') return !isTicketInboxView(nav.view)
  return true
}

/**
 * Map the active nav scope + filter chips to the list-query params. The primary
 * views ARE the assignee queue (Mine / Unassigned / All); Mentions is a personal
 * feed; a Label/Segment/team scope refines by tag/segment/team; a custom view
 * carries its own pre-translated rule set (`customParams`). Status + priority are
 * optional chips ('all' = unset), applied within any non-Mentions built-in
 * scope. The optional company refinement + sort narrow/order any scope.
 */
export function buildListParams(
  nav: InboxNavItem,
  status: StatusFilter,
  priorityFilter: ConversationPriority | 'all',
  search: string,
  companyId?: CompanyId,
  sort?: ConversationSort,
  customParams?: ConversationViewListParams,
  aiBucket?: AiBucket,
  channel?: Channel
) {
  const priority = priorityFilter === 'all' ? undefined : priorityFilter
  const statusParam = status === 'all' ? undefined : status
  const q = search || undefined
  const company = companyId || undefined
  // The implicit default is dropped to keep query keys + params byte-stable.
  // Which sort IS implicit depends on whether a term is active (relevance ranks
  // a searched list), so a pinned 'recent' is an explicit choice there.
  const sortParam = explicitConversationSort(sort, !!q)
  if (nav.kind === 'custom')
    return { ...(customParams ?? {}), search: q, companyId: company, sort: sortParam }
  if (nav.kind === 'team')
    return {
      teamId: nav.teamId,
      status: statusParam,
      priority,
      search: q,
      companyId: company,
      sort: sortParam,
      ...(channel ? { channel } : {}),
    }
  if (nav.kind === 'tag')
    return {
      tagIds: [nav.tagId],
      status: statusParam,
      priority,
      search: q,
      companyId: company,
      sort: sortParam,
      ...(channel ? { channel } : {}),
    }
  if (nav.kind === 'segment')
    return {
      segmentIds: [nav.segmentId],
      status: statusParam,
      priority,
      search: q,
      companyId: company,
      sort: sortParam,
      ...(channel ? { channel } : {}),
    }
  if (nav.view === 'mentions')
    return { view: 'mentions' as const, search: q, companyId: company, sort: sortParam }
  // The Spam view is self-contained (like Mentions): the list owns its
  // spam-only scope, so status/priority chips don't apply within it.
  if (nav.view === 'spam')
    return { view: 'spam' as const, search: q, companyId: company, sort: sortParam }
  // Test threads are listed whatever their status, so they can be cleared out.
  if (nav.view === 'test')
    return { view: 'test' as const, search: q, companyId: company, sort: sortParam }
  // Created-by-me is a personal feed (like Mentions): self-contained, no
  // status/priority chips.
  if (nav.view === 'created_by_me')
    return { view: 'created_by_me' as const, search: q, companyId: company, sort: sortParam }
  if (nav.view === 'quinn')
    return {
      view: 'quinn' as const,
      ai: aiBucket,
      status: statusParam,
      priority,
      search: q,
      companyId: company,
      sort: sortParam,
      ...(channel ? { channel } : {}),
    }
  const assignee =
    nav.view === 'mine'
      ? ('mine' as const)
      : nav.view === 'unassigned'
        ? ('unassigned' as const)
        : ('all' as const)
  return {
    status: statusParam,
    priority,
    assignee,
    search: q,
    companyId: company,
    sort: sortParam,
    ...(channel ? { channel } : {}),
  }
}

// ---------------------------------------------------------------------------
// Triage facet (UNIFIED-INBOX-SPEC.md §2.2/§2.4) — the URL-level `status` param.
// ---------------------------------------------------------------------------

/**
 * Parse the `?status=` param into a facet, accepting the legacy `snoozed`
 * value (pre-unified-inbox bookmarks/links) as `waiting`. Anything else
 * unrecognized falls back to `undefined` (the caller defaults to 'open').
 */
export function normalizeTriageFacet(v: unknown): InboxTriageFacet | undefined {
  if (v === 'snoozed') return 'waiting'
  if (isInboxTriageFacet(v)) return v
  return undefined
}

/** Parse `?channel=` from the descriptor registry. Unknown values drop out. */
export function normalizeInboxChannel(v: unknown): Channel | undefined {
  return parseChannel(v)
}

/**
 * Adapt a triage facet to the legacy `StatusFilter` shape `buildListParams`
 * (and the conversation-inbox query factory) expect — the scopes that still
 * run the pre-unified-inbox conversation-only list (quinn/saved,
 * tag/segment/custom views) keep calling `buildListParams` unchanged, so its
 * `ConversationStatus | 'all'` contract can't drift. `waiting` maps back to
 * `snoozed`; `all` has no conversation-status equivalent.
 */
export function facetToStatusFilter(facet: InboxTriageFacet): StatusFilter {
  return facetToConversationStatus(facet) ?? 'all'
}

// ---------------------------------------------------------------------------
// Unified list params (UNIFIED-INBOX-SPEC.md §3.1) — the subset of
// InboxNavItem scopes the unified `listInboxItemsFn` endpoint actually
// supports today: assignee queues (mine/unassigned/all), Mentions, a
// per-team inbox, and the Tickets-section scopes. Tag/segment/custom/quinn/
// saved stay on the legacy `buildListParams` + conversation-only endpoint
// (see the inbox route report — the unified endpoint's filter has no
// tagIds/segmentIds/assistantStatuses support yet).
// ---------------------------------------------------------------------------

/** The subset of `ConversationSort` the unified endpoint's `inboxSortSchema`
 *  accepts. 'sla' ranks both kinds by their nearest unmet deadline (a ticket's
 *  time-to-resolve clock). 'waiting' lists every waiting conversation longest
 *  first; tickets have no waiting clock, so they follow every conversation.
 *  `due` works on both: a ticket row by its own due date, a conversation row
 *  by its linked customer ticket's. */
const INBOX_UNIFIED_SORTS = new Set([
  'recent',
  'oldest',
  'created',
  'priority',
  'sla',
  'waiting',
  'due',
  'relevance',
])

export interface InboxListParams {
  facet: InboxTriageFacet
  kinds?: Array<'conversation' | 'ticket'>
  ticketType?: TicketType
  /** The Phase 4 registry-type filter (the tickets-branch type dropdown's
   *  URL param) — independent of `ticketType` (the category axis). */
  ticketTypeId?: string
  /** A saved view's `ticket_stage` rule (unified inbox §2.8) — no URL/chip
   *  equivalent, only ever set when a custom view carries the rule. */
  ticketStage?: TicketStage
  /** Convergence alias semantics: the conversation branch lists only pair
   *  conversations (the Tickets-section customer-category scopes). */
  linkedPairsOnly?: boolean
  /** The Watching scope: only what the caller watches. */
  watching?: boolean
  priority?: ConversationPriority
  search?: string
  assignee?: string
  teamId?: string
  companyId?: string
  /** The Due date filter: the ticket branch filters its rows, the
   *  conversation branch filters through the linked customer ticket. */
  due?: TicketDueFilter
  sort?: 'recent' | 'oldest' | 'created' | 'priority' | 'sla' | 'waiting' | 'due' | 'relevance'
  channel?: Channel
  /** The Mentions view: threads (conversations and tickets) whose internal
   *  notes @-mention the requesting teammate, resolved server-side. */
  mentions?: boolean
}

/**
 * Whether `nav` is one of the scopes the unified `listInboxItemsFn` endpoint
 * supports (mine/unassigned/all, Mentions, a per-team inbox, a Tickets-section scope,
 * or a custom saved view carrying a ticket-only rule — §2.8). Everything else
 * (tag/segment/quinn/saved/spam, and a custom view with NO ticket rules)
 * stays on the legacy conversation-only endpoint via `buildListParams`.
 */
export function usesUnifiedInboxList(
  nav: InboxNavItem,
  activeViewFilters?: ConversationViewFilters
): boolean {
  if (nav.kind === 'team') return true
  if (nav.kind === 'custom') return !!activeViewFilters && viewHasTicketRules(activeViewFilters)
  if (nav.kind === 'view') {
    return (
      nav.view === 'mine' ||
      nav.view === 'unassigned' ||
      nav.view === 'all' ||
      nav.view === 'mentions' ||
      isTicketInboxView(nav.view)
    )
  }
  return false
}

/**
 * Map the active nav scope + triage facet + filter chips to the unified
 * endpoint's list filter. Only called for the scopes the endpoint supports
 * (see the module note above); the route picks `buildListParams` instead for
 * everything else. `activeViewFilters` is only read for `nav.kind ===
 * 'custom'` (a custom view with a ticket-only rule, per `usesUnifiedInboxList`)
 * — the view's OWN rules fully determine facet/kinds/assignee/etc, mirroring
 * how `buildListParams` ignores the URL facet/priority chips for a custom
 * view on the legacy path (the view owns everything it filters on).
 */
export function buildInboxListParams(
  nav: InboxNavItem,
  facet: InboxTriageFacet,
  priorityFilter: ConversationPriority | 'all',
  search: string,
  companyId?: CompanyId,
  sort?: ConversationSort,
  activeViewFilters?: ConversationViewFilters,
  /** The tickets-branch registry-type dropdown (Phase 4); only meaningful on
   *  the Tickets-section scopes, ignored elsewhere. */
  ticketTypeId?: string,
  channel?: Channel,
  /** The Due date filter chip. A custom view ignores it and applies its own
   *  `ticket_due` rule instead (the view owns everything it filters on). */
  due?: TicketDueFilter
): InboxListParams {
  const priority = priorityFilter === 'all' ? undefined : priorityFilter
  const searchParam = search || undefined
  const company = companyId || undefined
  // Same implicit-default rule as `buildListParams`, then the endpoint's own
  // clamp for the conversation-only sorts its schema rejects.
  const pinned = explicitConversationSort(sort, !!searchParam)
  const sortParam: InboxListParams['sort'] =
    pinned && INBOX_UNIFIED_SORTS.has(pinned) ? (pinned as InboxListParams['sort']) : undefined

  if (nav.kind === 'custom' && activeViewFilters) {
    const view = viewFiltersToInboxParams(activeViewFilters)
    return {
      facet: view.facet,
      kinds: view.kinds.length > 0 ? view.kinds : undefined,
      ticketType: view.ticketType,
      ticketStage: view.ticketStage,
      assignee: view.assignee,
      teamId: view.teamId,
      priority: view.priority,
      search: searchParam,
      companyId: company,
      ...(view.due ? { due: view.due } : {}),
      sort: sortParam,
      ...(channel ? { channel } : {}),
    }
  }
  if (nav.kind === 'team') {
    return {
      facet,
      kinds: ['conversation'],
      teamId: nav.teamId,
      priority,
      search: searchParam,
      companyId: company,
      ...(due ? { due } : {}),
      sort: sortParam,
      ...(channel ? { channel } : {}),
    }
  }
  if (nav.kind === 'view' && nav.view === 'tickets_watching') {
    // Every type the caller watches. A watched pair lists as its conversation
    // row (the conversation branch narrowed to pairs), a standalone ticket as
    // its own row, exactly as under the other customer-category scopes.
    return {
      facet,
      kinds: ['conversation', 'ticket'],
      ticketTypeId: ticketTypeId || undefined,
      linkedPairsOnly: true,
      watching: true,
      priority,
      search: searchParam,
      companyId: company,
      sort: sortParam,
      ...(channel ? { channel } : {}),
    }
  }
  if (nav.kind === 'view' && isTicketInboxView(nav.view)) {
    // CONVERGENCE PHASE 2 (alias semantics): the customer-category scopes list
    // a linked pair as its ONE item — the conversation row (wearing the ticket
    // chip) from the conversation branch, restricted to pair conversations —
    // PLUS the ticket branch's still-standalone rows (its one-row-rule
    // exclusion keeps the pair off a second row). Back-office/tracker never
    // link to a conversation, so their scopes stay ticket-branch-only.
    const customerCategory = nav.view === 'tickets_all' || nav.view === 'tickets_customer'
    return {
      facet,
      kinds: customerCategory ? ['conversation', 'ticket'] : ['ticket'],
      ticketType: ticketCategoryForView(nav.view),
      ticketTypeId: ticketTypeId || undefined,
      linkedPairsOnly: customerCategory || undefined,
      priority,
      search: searchParam,
      companyId: company,
      ...(due ? { due } : {}),
      sort: sortParam,
      ...(channel ? { channel } : {}),
    }
  }
  if (nav.kind === 'view' && nav.view === 'mentions') {
    // A personal feed of both kinds, whatever their status: the list owns its
    // scope, so the status and priority chips are not offered here.
    return {
      facet: 'all',
      mentions: true,
      search: searchParam,
      companyId: company,
      sort: sortParam,
    }
  }
  if (nav.kind === 'view' && nav.view === 'all') {
    return {
      facet,
      kinds: ['conversation'],
      priority,
      search: searchParam,
      companyId: company,
      ...(due ? { due } : {}),
      sort: sortParam,
      ...(channel ? { channel } : {}),
    }
  }
  // 'mine' | 'unassigned' — the only other scopes this function is called for.
  const assignee =
    nav.kind === 'view' && nav.view === 'mine'
      ? 'me'
      : nav.kind === 'view' && nav.view === 'unassigned'
        ? 'unassigned'
        : undefined
  return {
    facet,
    kinds: ['conversation'],
    assignee,
    priority,
    search: searchParam,
    companyId: company,
    ...(due ? { due } : {}),
    sort: sortParam,
    ...(channel ? { channel } : {}),
  }
}
