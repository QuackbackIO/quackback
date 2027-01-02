/**
 * Unified inbox union query (UNIFIED-INBOX-SPEC.md §3.1): merges the
 * conversation and ticket branches into one activity-ordered feed.
 *
 * Two independently keyset-paginated branches (`listConversationsForAgent`,
 * `listTickets`) are fetched in parallel, each already scoped by its own RBAC
 * predicate (`conversationFilter`/`ticketFilter`), then merge-sorted here in
 * TS. A branch the actor cannot view at all (neither `view` nor `view_all`)
 * or that the caller excluded via `filter.kinds` is skipped outright rather
 * than run as a guaranteed-empty query.
 *
 * Field sorts share one frozen key, kind and id across both branches.
 * See field-sort.ts for the handling of rows edited between pages.
 *
 * CURSOR CONTRACT (a documented deviation from the spec's literal
 * `{ activityAt, kind, id }` triple): the opaque cursor instead carries EACH
 * branch's own native keyset cursor forward — `{ c: ConversationId | null, t:
 * TicketId | null }` — rather than a single last-emitted-item pointer. A
 * single-item pointer can't be replayed against the branch that DIDN'T emit
 * it (e.g. a ticket id can't seed `listConversationsForAgent`'s
 * conversation-row cursor lookup) without teaching both branches to accept a
 * cross-table timestamp floor. Carrying both native cursors forward instead
 * reuses each branch's already-correct, already-tested keyset semantics
 * unchanged: a branch that contributed zero rows to a page simply replays its
 * previous cursor next time (see `mergeInboxBranches`). The Mentions view's
 * own order adds each branch's last mention time (`cm`/`tm`), so its keyset
 * never depends on re-reading a row that may since have lost its mention.
 */
import {
  db,
  eq,
  and,
  or,
  isNull,
  inArray,
  sql,
  conversations,
  tickets,
  ticketStatuses,
  ticketConversations,
} from '@/lib/server/db'
import type {
  ConversationId,
  TicketId,
  TicketTypeId,
  PrincipalId,
  TeamId,
  CompanyId,
} from '@quackback/ids'
import { isValidTypeId } from '@quackback/ids'
import type { ConversationPriority } from '@/lib/shared/db-types'
import {
  viewToday,
  resolveTicketFieldCondition,
  type ViewFilters,
} from '@/lib/server/messages/view-filters'
import {
  compareFieldKeys,
  fieldCursor,
  resolveFieldOrder,
  type FieldPage,
} from '@/lib/server/messages/field-sort'
import type { Channel } from '@/lib/shared/channels'
import { PRIORITY_RANK } from '@/lib/shared/conversation/priority-meta'
import { nextSlaDue } from '@/lib/shared/conversation/sla'
import { apiAllowsResource } from '@/lib/server/policy/row-scope'
import { can } from '@/lib/server/policy/authorize'
import { conversationFilter } from '@/lib/server/policy/conversations'
import {
  currentOwnerPrincipal,
  hasNoCurrentOwnerJoinedSql,
  joinCurrentOwner,
} from '@/lib/server/policy/current-owner'
import { ticketFilter } from '@/lib/server/policy/tickets'
import {
  hasLinkedCustomerTicketJoinedSql,
  linkedCustomerTicketJoins,
  type PairedTicketRules,
} from '@/lib/server/messages/pair-link'
import { isTestPrincipalSql, notTestPrincipal } from '@/lib/server/test-data'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { isUnscopedService, rowScopePrincipalId, type Actor } from '@/lib/server/policy/types'
import type { TicketAssigneeFilter } from '@/lib/server/domains/tickets/ticket.types'
import {
  facetToConversationStatus,
  facetToTicketStatusCategory,
  resolveInboxSort,
  ticketSlaDueAt,
  type InboxItemDTO,
  type InboxSort,
  type InboxTriageFacet,
  type LinkedTicketSummary,
  type ConversationTicketLink,
} from '@/lib/shared/inbox/items'

// The sort vocabulary + its resolution live in the shared inbox module; both
// are re-exported here so callers keep one import for the list contract.
export { resolveInboxSort, type InboxSort }

// ---------------------------------------------------------------------------
// Filter + page contracts
// ---------------------------------------------------------------------------

export interface InboxListFilter extends ViewFilters, PairedTicketRules {
  facet: InboxTriageFacet
  /** Restrict to one or both kinds. Omitted = both (subject to RBAC). */
  kinds?: Array<'conversation' | 'ticket'>
  /** The Phase 4 registry-type filter (the tickets-branch type dropdown) —
   *  independent of `ticketType` (the category axis). */
  ticketTypeId?: TicketTypeId
  /** Built-in and saved ticket lists show a customer pair once, as its
   *  conversation row, alongside standalone tickets. */
  linkedPairsOnly?: boolean
  priority?: ConversationPriority
  search?: string
  /** 'me' | 'unassigned' | a teammate principal id — shared shape with
   *  `TicketAssigneeFilter`; the conversation branch translates it. */
  assignee?: TicketAssigneeFilter
  teamId?: TeamId
  companyId?: CompanyId
  sort?: InboxSort
  limit?: number
  cursor?: string
  channel?: Channel
  /** Mentions view: only threads with a live internal note that @-mentions
   *  this principal, newest mention first under the 'recent' sort. Always the
   *  requesting teammate, resolved server-side from auth. */
  mentionedPrincipalId?: PrincipalId
}

export interface InboxListPage {
  items: InboxItemDTO[]
  cursor: string | null
}

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 100

// ---------------------------------------------------------------------------
// Cursor codec (internal; see the CURSOR CONTRACT note above)
// ---------------------------------------------------------------------------

interface InboxCursorState {
  c: ConversationId | null
  t: TicketId | null
  /** Mention order only: the mention time (epoch microseconds) of `c`/`t`. */
  cm?: number | null
  tm?: number | null
}

const EMPTY_CURSOR: InboxCursorState = { c: null, t: null }

/** A carried mention time: whole epoch microseconds, exact as a JS number. */
function micros(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

function decodeInboxCursor(cursor: string | undefined): InboxCursorState {
  if (!cursor) return EMPTY_CURSOR
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    return {
      c: typeof parsed?.c === 'string' ? (parsed.c as ConversationId) : null,
      t: typeof parsed?.t === 'string' ? (parsed.t as TicketId) : null,
      cm: micros(parsed?.cm),
      tm: micros(parsed?.tm),
    }
  } catch {
    // A malformed/foreign cursor degrades to "start of list" rather than 500ing.
    return EMPTY_CURSOR
  }
}

function encodeInboxCursor(state: InboxCursorState): string {
  return Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')
}

// ---------------------------------------------------------------------------
// Pure merge (DB-free, unit-tested)
// ---------------------------------------------------------------------------

/** One branch's fetch result, as the pure merge needs it. */
export interface InboxBranchFetch extends Pick<FieldPage, 'fieldKeys' | 'movedIds'> {
  /** Rows already in the branch's own native sort order, length 0..limit+1. */
  items: InboxItemDTO[]
  /** Whether the branch itself has more rows beyond what it fetched. */
  hasMore: boolean
  /** The cursor that was used to produce this fetch (echoed back so a
   *  zero-item branch can carry its position forward unchanged). */
  cursor: ConversationId | TicketId | null
  /** Mention-ordered lists only: the mention time carried with `cursor`. */
  cursorMentionedAt?: number | null
  /** Mention-ordered lists only: each item's latest mention time, in epoch
   *  microseconds, keyed by item id (the branch's own SQL order key). */
  mentionedAt?: Readonly<Record<string, number>>
}

export interface MergeInboxBranchesInput {
  conversation: InboxBranchFetch
  ticket: InboxBranchFetch
  sort: InboxSort
  limit: number
  /**
   * True when the list is a search. Each branch then arrives in its own
   * best-match-first order (see the conversation list's relevance score), and
   * those orders are not on a shared numeric scale, so the merge fuses them by
   * within-branch position instead of re-deriving an activity key — which
   * would throw the ranking away.
   */
  relevanceOrdered?: boolean
  /**
   * True on the Mentions view's 'recent' order: both branches arrive newest
   * mention first, and the merge interleaves them on that same mention time
   * (each branch's `mentionedAt`), so the cursor stays aligned with each
   * branch's native order.
   */
  mentionOrdered?: boolean
}

export interface MergeInboxBranchesResult {
  items: InboxItemDTO[]
  cursor: string | null
}

function itemId(item: InboxItemDTO): string {
  return item.kind === 'conversation' ? item.conversation.id : item.ticket.id
}

function itemPriority(item: InboxItemDTO): ConversationPriority {
  return item.kind === 'conversation' ? item.conversation.priority : item.ticket.priority
}

function itemCreatedAt(item: InboxItemDTO): string {
  return item.kind === 'conversation' ? item.conversation.createdAt : item.ticket.createdAt
}

/** The merge's activity key (§3.1): conversation `lastMessageAt ?? createdAt`;
 *  ticket `updatedAt`. Used for the 'recent'/'oldest' sorts — the inbox's
 *  default and its inverse — which read as "most/least recently active". */
function itemActivityAt(item: InboxItemDTO): string {
  if (item.kind === 'conversation')
    return item.conversation.lastMessageAt ?? item.conversation.createdAt
  return item.ticket.updatedAt
}

/**
 * The 'sla' merge key: the item's nearest unmet SLA deadline (ms), read off
 * the same DTO fields each branch's SQL due expression orders by, or
 * +Infinity when no clock is open, so those rows follow every live deadline
 * as the branches' NULLS LAST does.
 */
function itemSlaDueMs(item: InboxItemDTO): number {
  const due =
    item.kind === 'conversation'
      ? item.conversation.sla
        ? (nextSlaDue(item.conversation.sla)?.dueAt ?? null)
        : null
      : ticketSlaDueAt(item.ticket.sla)
  return due ? due.getTime() : Number.POSITIVE_INFINITY
}

/**
 * The numeric sort value for one item under one sort. 'created' reads each
 * branch's own `createdAt` (NOT the activity key — "recently created" must
 * not fold in later message activity, unlike 'recent'/'oldest').
 */
function sortValue(item: InboxItemDTO, sort: InboxSort): number {
  if (sort === 'priority') return PRIORITY_RANK[itemPriority(item)] ?? 1
  if (sort === 'sla') return itemSlaDueMs(item)
  if (sort === 'created') return new Date(itemCreatedAt(item)).getTime()
  return new Date(itemActivityAt(item)).getTime()
}

/** An item paired with its precomputed sort key, so the comparator below never
 *  re-parses a date (or re-derives a priority rank) per comparison — the key
 *  is computed once per item up front instead of O(n log n) times during the
 *  sort. `position` is the item's index in its own branch's page. */
interface KeyedInboxItem {
  item: InboxItemDTO
  key: number
  position: number
}

/**
 * Total ordering across both branches: primary value in the given direction
 * (desc for recent/created/priority, asc for oldest and for rank fusion),
 * then kind, then the item's position in its own branch. Items of one kind
 * with equal keys therefore keep their branch's SQL order (whatever its
 * further keys and id direction), so each page holds a prefix of each branch
 * and the per-branch cursors never repeat or skip a row. Takes each side's
 * precomputed `key` rather than the raw item, so no date parsing happens
 * inside the comparator itself.
 */
function compareKeyedInboxItems(a: KeyedInboxItem, b: KeyedInboxItem, ascending: boolean): number {
  if (a.key !== b.key) return ascending ? a.key - b.key : b.key - a.key
  if (a.item.kind !== b.item.kind) return a.item.kind < b.item.kind ? -1 : 1
  return a.position - b.position
}

/** The id of the last (highest-index) item of `kind` in `items`, or null. */
function lastIdOfKind(items: InboxItemDTO[], kind: 'conversation' | 'ticket'): string | null {
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].kind === kind) return itemId(items[i])
  }
  return null
}

/**
 * Pure merge of the two branches' pages into one page (§3.1), ordered by
 * activity — or, on a searched list, by rank fusion (see `relevanceOrdered`).
 * DB-free: takes already-fetched DTOs + each branch's own hasMore/cursor and
 * derives the combined page + the next opaque cursor. See the module's
 * CURSOR CONTRACT note for why the emitted cursor carries both branches'
 * native cursors rather than a single last-item pointer.
 */
export function mergeInboxBranches(input: MergeInboxBranchesInput): MergeInboxBranchesResult {
  const { conversation, ticket, sort, limit, relevanceOrdered, mentionOrdered } = input
  // Precompute each item's numeric sort key once (up front) rather than
  // re-deriving it (a `new Date(...).getTime()` or priority-rank lookup) on
  // every comparator call during the sort. On a searched list the key is the
  // item's position within its own branch instead (see `relevanceOrdered`).
  //
  // Waiting longest: a ticket has no waiting clock, so every conversation
  // comes first, in the branch's own order (longest waiting, then the
  // nobody-waiting tail by id), and the tickets follow, by id as their branch
  // lists them. The conversation's waiting time is not on its DTO, so its
  // position within the branch is its key.
  const keyOf = (branch: InboxBranchFetch, item: InboxItemDTO, position: number): number =>
    relevanceOrdered
      ? position
      : mentionOrdered
        ? (branch.mentionedAt?.[itemId(item)] ?? Number.NEGATIVE_INFINITY)
        : sort === 'waiting'
          ? branch === conversation
            ? position
            : Number.POSITIVE_INFINITY
          : sortValue(item, sort)
  const keyed: KeyedInboxItem[] = [conversation, ticket].flatMap((branch) =>
    branch.items.map((item, position) => ({
      item,
      key: keyOf(branch, item, position),
      position,
    }))
  )
  // Rank fusion ascends (position 0 = best match), as do the oldest,
  // soonest-deadline and waiting-longest sorts.
  keyed.sort((a, b) =>
    compareKeyedInboxItems(
      a,
      b,
      relevanceOrdered || sort === 'oldest' || sort === 'sla' || sort === 'waiting'
    )
  )
  const combined = keyed.map((k) => k.item)
  const truncated = combined.length > limit ? combined.slice(0, limit) : combined
  const overflowed = combined.length > limit

  const hasMore = overflowed || conversation.hasMore || ticket.hasMore
  if (!hasMore) return { items: truncated, cursor: null }

  const lastConversation = lastIdOfKind(truncated, 'conversation')
  const lastTicket = lastIdOfKind(truncated, 'ticket')
  const nextConversationCursor = lastConversation ?? conversation.cursor
  const nextTicketCursor = lastTicket ?? ticket.cursor
  // The mention order's keyset needs each branch's mention time alongside its
  // id: the one this page ends on, or the one carried in unchanged.
  const mentionCursor = mentionOrdered
    ? {
        cm: lastConversation
          ? (conversation.mentionedAt?.[lastConversation] ?? null)
          : (conversation.cursorMentionedAt ?? null),
        tm: lastTicket
          ? (ticket.mentionedAt?.[lastTicket] ?? null)
          : (ticket.cursorMentionedAt ?? null),
      }
    : {}
  return {
    items: truncated,
    cursor: encodeInboxCursor({
      c: (nextConversationCursor as ConversationId | null) ?? null,
      t: (nextTicketCursor as TicketId | null) ?? null,
      ...mentionCursor,
    }),
  }
}

// ---------------------------------------------------------------------------
// Branch fetchers (impure; DB-backed)
// ---------------------------------------------------------------------------

const EMPTY_BRANCH = (
  cursor: string | null,
  cursorMentionedAt?: number | null
): InboxBranchFetch => ({
  items: [],
  hasMore: false,
  cursor: cursor as ConversationId | TicketId | null,
  cursorMentionedAt,
})

/**
 * Batch-load the one-row-rule enrichment for a page of conversations: the
 * linked CUSTOMER ticket (at most one per conversation, per the partial
 * unique index), joined through to its status for the chip's display fields.
 * One query for the whole page. Exported so a single-conversation lookup
 * (`getLinkedCustomerTicket`, used by the unified detail panel + header's
 * ticket-status pill on a conversation item) can reuse the same join instead
 * of duplicating it.
 *
 * Only tickets the actor may open: a conversation whose paired ticket is
 * outside the actor's ticket filter (or a role with no ticket key) gets no
 * summary, so no id, number, title or status of that ticket leaves the
 * server. A workspace-wide service actor reads every pair, a soft-deleted
 * ticket included, so a workflow's "already a ticket" check still sees it.
 */
export async function loadLinkedCustomerTicketSummaries(
  conversationIds: ConversationId[],
  actor: Actor
): Promise<Map<ConversationId, LinkedTicketSummary>> {
  const map = new Map<ConversationId, LinkedTicketSummary>()
  if (conversationIds.length === 0 || !canViewTickets(actor)) return map
  const rows = await db
    .select({
      conversationId: ticketConversations.conversationId,
      ticketId: tickets.id,
      number: tickets.number,
      title: tickets.title,
      statusName: ticketStatuses.name,
      statusCategory: ticketStatuses.category,
      ticketTypeId: tickets.ticketTypeId,
    })
    .from(ticketConversations)
    .innerJoin(tickets, eq(tickets.id, ticketConversations.ticketId))
    .innerJoin(ticketStatuses, eq(ticketStatuses.id, tickets.statusId))
    .where(
      and(
        inArray(ticketConversations.conversationId, conversationIds),
        eq(ticketConversations.ticketType, 'customer'),
        isUnscopedService(actor) && actor.apiKeyScopes === undefined
          ? undefined
          : ticketFilter(actor)
      )
    )
  for (const row of rows) {
    map.set(row.conversationId, {
      id: row.ticketId,
      number: row.number,
      title: row.title,
      statusName: row.statusName,
      statusCategory: row.statusCategory,
      ticketTypeId: row.ticketTypeId,
    })
  }
  return map
}

/** Whether the list runs in mention-time order: the Mentions view under its
 *  'recent' sort (both branches then order by the latest mention). */
function mentionOrdered(filter: InboxListFilter, sort: InboxSort): boolean {
  return !filter.fieldOrder && !!filter.mentionedPrincipalId && sort === 'recent'
}

/** The mention order's cursor for one branch: its id and mention time, both
 *  carried by the inbox cursor. Either missing reads as the first page. */
function mentionCursorFor<Id extends string>(
  id: Id | null,
  atMicros: number | null | undefined,
  prefix: 'conversation' | 'ticket'
): { id: Id; atMicros: number } | undefined {
  return id && atMicros != null && isValidTypeId(id, prefix) ? { id, atMicros } : undefined
}

async function fetchConversationBranch(
  actor: Actor,
  filter: InboxListFilter,
  sort: InboxSort,
  limit: number,
  cursor: ConversationId | null,
  cursorMentionedAt: number | null | undefined
): Promise<InboxBranchFetch> {
  const { listConversationsForAgent, loadConversationSearchSnippets } =
    await import('@/lib/server/domains/conversation/conversation.query')
  const assignedAgentPrincipalId: PrincipalId | undefined =
    filter.assignee === 'me'
      ? (rowScopePrincipalId(actor) ?? undefined)
      : filter.assignee && filter.assignee !== 'unassigned'
        ? filter.assignee
        : undefined

  // A pair is already a customer ticket. Type alone in a ticket list must
  // still show the conversation when the teammate cannot open its ticket.
  const { ticketStage, ticketStatusCategory } = filter
  const ticketType =
    filter.linkedPairsOnly && filter.ticketType === 'customer' ? undefined : filter.ticketType
  const pairedRules =
    ticketType || ticketStage || ticketStatusCategory
      ? { ticketType, ticketStage, ticketStatusCategory }
      : undefined
  const page = await listConversationsForAgent(
    {
      fieldOrder: filter.fieldOrder,
      fieldCursor: filter.cursor,
      status: facetToConversationStatus(filter.facet),
      priority: filter.priority,
      tagIds: filter.tagIds,
      source: filter.source,
      waitingOnly: filter.waitingOnly,
      attributeFilters: filter.attributeFilters,
      ticketFieldCondition: filter.ticketFieldCondition,
      today: filter.today,
      assignedAgentPrincipalId,
      unassignedOnly: filter.assignee === 'unassigned',
      teamId: filter.teamId,
      companyId: filter.companyId,
      search: filter.search,
      channel: filter.channel,
      // Convergence alias semantics: the Tickets-section scopes list a linked
      // pair as its ONE item — this branch's conversation row (the ticket
      // branch's exclusion keeps the pair off a second row).
      hasLinkedCustomerTicket: pairedRules ?? filter.linkedPairsOnly,
      mentionedPrincipalId: filter.mentionedPrincipalId,
      mentionOrder: mentionOrdered(filter, sort),
      afterMention: mentionOrdered(filter, sort)
        ? mentionCursorFor(cursor, cursorMentionedAt, 'conversation')
        : undefined,
      sort,
      before: cursor ?? undefined,
      strictCursor: actor.apiKeyScopes !== undefined,
      limit,
    },
    actor
  )

  const ids = page.conversations.map((c) => c.id)
  // A searched page carries the keyword-in-context excerpt that says why each
  // row matched; an unsearched one never runs the extra query.
  const term = filter.search?.trim()
  const [linkedTickets, snippets] = await Promise.all([
    loadLinkedCustomerTicketSummaries(ids, actor),
    term ? loadConversationSearchSnippets(ids, term) : Promise.resolve(null),
  ])
  const items: InboxItemDTO[] = page.conversations.map((conversation) => ({
    kind: 'conversation',
    conversation,
    ...(page.sortFields && { sortField: page.sortFields[conversation.id] }),
    linkedTicket: linkedTickets.get(conversation.id) ?? null,
    searchSnippet: snippets?.get(conversation.id) ?? null,
  }))
  return {
    items,
    hasMore: page.hasMore,
    cursor,
    cursorMentionedAt,
    fieldKeys: page.fieldKeys,
    movedIds: page.movedIds,
    mentionedAt: page.mentionedAtMicros,
  }
}

async function fetchTicketBranch(
  actor: Actor,
  filter: InboxListFilter,
  sort: InboxSort,
  limit: number,
  cursor: TicketId | null,
  cursorMentionedAt: number | null | undefined
): Promise<InboxBranchFetch> {
  const { listTickets } = await import('@/lib/server/domains/tickets/ticket.service')
  const { ticketUnreadMapForAgent } =
    await import('@/lib/server/domains/tickets/ticket-unread.service')

  const category = facetToTicketStatusCategory(filter.facet)
  if (category && filter.ticketStatusCategory && category !== filter.ticketStatusCategory) {
    return EMPTY_BRANCH(cursor)
  }
  const page = await listTickets(
    {
      fieldOrder: filter.fieldOrder,
      fieldCursor: filter.cursor,
      type: filter.ticketType,
      ticketTypeId: filter.ticketTypeId,
      statusCategory: filter.ticketStatusCategory ?? category,
      stage: filter.ticketStage,
      priority: filter.priority,
      tagIds: filter.tagIds,
      source: filter.source,
      waitingOnly: filter.waitingOnly,
      attributeFilters: filter.attributeFilters,
      ticketFieldCondition: filter.ticketFieldCondition,
      today: filter.today,
      assignee: filter.assignee,
      teamId: filter.teamId,
      companyId: filter.companyId,
      search: filter.search,
      // Ticket rows carry no relevance score, so this branch runs its own
      // default order and the merge fuses the two by within-branch rank.
      sort: sort === 'relevance' ? 'recent' : sort,
      cursor: cursor ?? undefined,
      strictCursor: actor.apiKeyScopes !== undefined,
      limit,
      // One-row rule (§2.1): a linked customer ticket renders as its
      // conversation's row, not its own.
      excludeConversationLinked: true,
      mentionedPrincipalId: filter.mentionedPrincipalId,
      mentionOrder: mentionOrdered(filter, sort),
      afterMention: mentionOrdered(filter, sort)
        ? mentionCursorFor(cursor, cursorMentionedAt, 'ticket')
        : undefined,
    },
    actor
  )

  const unreadMap = await ticketUnreadMapForAgent(page.tickets.map((t) => t.id))
  const items: InboxItemDTO[] = page.tickets.map((ticket) => ({
    kind: 'ticket',
    ticket,
    ...(page.sortFields && { sortField: page.sortFields[ticket.id] }),
    unreadCount: unreadMap.get(ticket.id) ?? 0,
  }))
  return {
    items,
    hasMore: page.hasMore,
    cursor,
    cursorMentionedAt,
    fieldKeys: page.fieldKeys,
    movedIds: page.movedIds,
    mentionedAt: page.mentionedAtMicros,
  }
}

// ---------------------------------------------------------------------------
// Union entry point
// ---------------------------------------------------------------------------

/**
 * Whether the actor can view conversations AT ALL (gates whether the branch
 * runs, not row scoping — that's `conversationFilter`). Unscoped service
 * principals (workspace API keys, the AI agent, workflows) are workspace-wide
 * by convention throughout the policy layer regardless of their resolved
 * permission set, mirrored here so their branch isn't wrongly skipped. A
 * personal API key needs its creator's real view permission.
 */
function canViewConversations(actor: Actor): boolean {
  if (!apiAllowsResource(actor, 'conversation')) return false
  return (
    isUnscopedService(actor) ||
    can(actor, PERMISSIONS.CONVERSATION_VIEW) ||
    can(actor, PERMISSIONS.CONVERSATION_VIEW_ALL)
  )
}

/** Ticket-branch analogue of `canViewConversations`. */
function canViewTickets(actor: Actor): boolean {
  if (!apiAllowsResource(actor, 'ticket')) return false
  return (
    isUnscopedService(actor) ||
    can(actor, PERMISSIONS.TICKET_VIEW) ||
    can(actor, PERMISSIONS.TICKET_VIEW_ALL)
  )
}

/**
 * Whether the actor can view the unified inbox AT ALL (either kind). The
 * server fn's entry gate: `requireAuth()` alone only proves a valid
 * principal, not team membership, so `listInboxItemsFn`/`fetchInboxCountsFn`
 * 403 when this is false.
 */
export function canViewInboxAtAll(actor: Actor): boolean {
  return canViewConversations(actor) || canViewTickets(actor)
}

/**
 * The unified inbox list (UNIFIED-INBOX-SPEC.md §3.1): merges the
 * conversation and ticket branches, each scoped by its own RBAC predicate and
 * paginated with its own native keyset cursor, into one activity-ordered page
 * — or, when the filter carries a search term, one relevance-ordered page
 * (the branches' own rankings are fused, never re-sorted on activity). An
 * actor lacking a kind's view permission entirely (or who excluded
 * it via `filter.kinds`) never runs that branch's query — it's treated as
 * permanently exhausted, not queried-and-empty.
 */
export async function listInboxItems(
  actor: Actor,
  filter: InboxListFilter
): Promise<InboxListPage> {
  const limit = Math.min(Math.max(filter.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT)
  const today = await viewToday(filter)
  const fieldOrder = await resolveFieldOrder(filter.fieldSort, today)
  const sort = fieldOrder ? 'recent' : resolveInboxSort(filter.sort, filter.search)
  const cursorState = fieldOrder ? EMPTY_CURSOR : decodeInboxCursor(filter.cursor)

  const wantConversations = !filter.kinds || filter.kinds.includes('conversation')
  const wantTickets = !filter.kinds || filter.kinds.includes('ticket')
  const runConversationBranch = wantConversations && canViewConversations(actor)
  const runTicketBranch = wantTickets && canViewTickets(actor)

  const ticketFieldCondition =
    filter.ticketTypeId &&
    filter.ticketFieldFilters?.some((f) => f.ticketTypeId !== filter.ticketTypeId)
      ? sql`false`
      : await resolveTicketFieldCondition(filter, today)
  filter = { ...filter, today, ticketFieldCondition, fieldOrder }
  const [conversationBranch, ticketBranch] = await Promise.all([
    runConversationBranch
      ? fetchConversationBranch(actor, filter, sort, limit, cursorState.c, cursorState.cm)
      : Promise.resolve(EMPTY_BRANCH(cursorState.c, cursorState.cm)),
    runTicketBranch
      ? fetchTicketBranch(actor, filter, sort, limit, cursorState.t, cursorState.tm)
      : Promise.resolve(EMPTY_BRANCH(cursorState.t, cursorState.tm)),
  ])

  if (fieldOrder) {
    const keys = { ...conversationBranch.fieldKeys, ...ticketBranch.fieldKeys }
    // Stable sort preserves SQL id order and puts conversations first on ties.
    const rows = [...conversationBranch.items, ...ticketBranch.items].sort((a, b) =>
      compareFieldKeys(keys[itemId(a)], keys[itemId(b)], fieldOrder)
    )
    const items = rows.slice(0, limit)
    const more = rows.length > limit || conversationBranch.hasMore || ticketBranch.hasMore
    const moved = [...(conversationBranch.movedIds ?? []), ...(ticketBranch.movedIds ?? [])]
    return {
      items,
      cursor: more ? fieldCursor(fieldOrder, items.map(itemId), keys, moved) : null,
    }
  }
  return mergeInboxBranches({
    conversation: conversationBranch,
    ticket: ticketBranch,
    sort,
    limit,
    // A relevance-ordered conversation branch comes back best-match-first, so
    // the merge must not re-sort it on activity.
    relevanceOrdered: sort === 'relevance',
    mentionOrdered: mentionOrdered(filter, sort),
  })
}

// ---------------------------------------------------------------------------
// Counts endpoint
// ---------------------------------------------------------------------------

export interface InboxCounts {
  mine: number
  unassigned: number
  /** Open-ticket counts per type. CONVERGENCE PHASE 2 (alias semantics): the
   *  `customer` bucket counts a linked pair ONCE, as its conversation — open
   *  standalone customer tickets PLUS open pair conversations (each scope
   *  gated by its own kind's view permission, mirroring the list branches). */
  ticketsByType: { customer: number; back_office: number; tracker: number }
  /** Test conversations in any status; the Test view shows only while nonzero. */
  test: number
}

/**
 * "mine"/"unassigned"/pair open-conversation counts plus the Test count in one
 * query (FILTER aggregates over one scan) instead of a round trip each. The
 * badges count real threads only: a test thread (its visitor is a test
 * customer) is counted once, by `test`, in any status, because the Test view
 * lists it until it is deleted. `principalId` undefined (no principal, or an
 * actor whose kind carries none) forces the `mine` filter to `false` rather
 * than skipping the query: the other counts still need it to run.
 */
async function countConversationScopes(
  actor: Actor,
  principalId: PrincipalId | null
): Promise<{ mine: number; unassigned: number; pair: number; test: number }> {
  const test = isTestPrincipalSql(conversations.visitorPrincipalId)
  const openReal = sql`${conversations.status} = 'open' and not ${test}`
  const pairJoins = linkedCustomerTicketJoins(actor)
  const [row] = await db
    .select({
      mine: sql<number>`count(*) FILTER (WHERE ${openReal} and ${
        principalId ? eq(conversations.assignedAgentPrincipalId, principalId) : sql`false`
      })::int`,
      unassigned: sql<number>`count(*) FILTER (WHERE ${openReal} and ${hasNoCurrentOwnerJoinedSql(conversations.assignedAgentPrincipalId)})::int`,
      pair: sql<number>`count(*) FILTER (WHERE ${openReal} and ${hasLinkedCustomerTicketJoinedSql()})::int`,
      test: sql<number>`count(*) FILTER (WHERE ${test})::int`,
    })
    .from(conversations)
    // The owner's principal and the linked customer ticket are each joined
    // once, so neither is looked up per row. A lookup per row priced this
    // count past Postgres's JIT thresholds on mid-sized inboxes, and JIT
    // compilation then cost several times the query itself.
    .leftJoin(currentOwnerPrincipal(), joinCurrentOwner(conversations.assignedAgentPrincipalId))
    .leftJoin(...pairJoins.link)
    .leftJoin(...pairJoins.ticket)
    .where(
      and(
        conversationFilter(actor, { ownerJoined: true }),
        or(eq(conversations.status, 'open'), test)
      )
    )
  return {
    mine: row?.mine ?? 0,
    unassigned: row?.unassigned ?? 0,
    pair: row?.pair ?? 0,
    test: row?.test ?? 0,
  }
}

/**
 * Open-ticket counts for all three types in one query, GROUP BY type. The
 * one-row-rule exclusion (`excludeConversationLinkedCondition`) is applied
 * unconditionally rather than only to the customer bucket: the predicate's
 * own shape (`NOT (type = 'customer' AND EXISTS (...))`) is already a no-op
 * for `back_office`/`tracker` rows (the `type = 'customer'` arm is false), so
 * folding it into the shared WHERE reproduces the previous per-type
 * behavior (customer: excluded-if-linked; the other two: unfiltered)
 * without a CASE/FILTER per bucket.
 *
 * The customer bucket these return is therefore the STANDALONE half only —
 * `countInboxScopes` adds the pair half (`countConversationScopes`' `pair`)
 * so the badge matches the converged Tickets-scope views.
 */
async function countTicketScopesByType(
  actor: Actor
): Promise<{ customer: number; back_office: number; tracker: number }> {
  const { excludeConversationLinkedCondition } =
    await import('@/lib/server/domains/tickets/ticket.service')
  const rows = await db
    .select({ type: tickets.type, c: sql<number>`count(*)::int` })
    .from(tickets)
    .where(
      and(
        ticketFilter(actor),
        inArray(
          tickets.statusId,
          db
            .select({ id: ticketStatuses.id })
            .from(ticketStatuses)
            .where(eq(ticketStatuses.category, 'open'))
        ),
        excludeConversationLinkedCondition(),
        notTestPrincipal(tickets.requesterPrincipalId)
      )
    )
    .groupBy(tickets.type)
  const byType = new Map(rows.map((r) => [r.type, r.c]))
  return {
    customer: byType.get('customer') ?? 0,
    back_office: byType.get('back_office') ?? 0,
    tracker: byType.get('tracker') ?? 0,
  }
}

/**
 * Nav-badge counts for the inbox (§3.1): "mine"/"unassigned" open
 * conversations, plus open tickets per type (the customer bucket counts a
 * linked pair once, as its conversation — see InboxCounts). Bounded by the
 * same RBAC predicates as the list; a kind the actor cannot view at all
 * contributes 0 rather than querying.
 */
export async function countInboxScopes(actor: Actor): Promise<InboxCounts> {
  const canConversations = canViewConversations(actor)
  const canTickets = canViewTickets(actor)

  const [conversationScopes, ticketsByType] = await Promise.all([
    canConversations
      ? countConversationScopes(actor, rowScopePrincipalId(actor))
      : Promise.resolve({ mine: 0, unassigned: 0, pair: 0, test: 0 }),
    canTickets
      ? countTicketScopesByType(actor)
      : Promise.resolve({ customer: 0, back_office: 0, tracker: 0 }),
  ])

  // The pair is ONE item: a linked customer ticket's share of the customer
  // bucket arrives as its conversation (the standalone half is already in
  // ticketsByType.customer via the ticket-table count).
  ticketsByType.customer += conversationScopes.pair

  return {
    mine: conversationScopes.mine,
    unassigned: conversationScopes.unassigned,
    ticketsByType,
    test: conversationScopes.test,
  }
}

// ---------------------------------------------------------------------------
// Single-conversation linked-ticket lookup (unified inbox §M5)
// ---------------------------------------------------------------------------

/**
 * The linked CUSTOMER ticket for one conversation (or null), for the unified
 * detail panel's Ticket card + Links section and the thread header's ticket-
 * status pill when a plain conversation links a ticket. Thin wrapper over the
 * same batched join the list branch uses, so it is null for a ticket the
 * actor cannot open.
 */
/**
 * The paired customer ticket of one conversation, as that conversation's own
 * view reads it: the summary when the actor may open the ticket, a bare
 * `{ hidden: true }` when a pair exists that the actor cannot open (so the view
 * offers no second ticket), or null when there is no pair.
 */
export async function getConversationTicketLink(
  conversationId: ConversationId,
  actor: Actor
): Promise<ConversationTicketLink | null> {
  const summary = await getLinkedCustomerTicket(conversationId, actor)
  if (summary) return summary
  return (await hasCustomerTicketPair(conversationId)) ? { hidden: true } : null
}

/** Whether a conversation already has a live paired customer ticket, whoever
 *  can see it. A system read: it says nothing about the ticket itself. */
export async function hasCustomerTicketPair(conversationId: ConversationId): Promise<boolean> {
  const [pair] = await db
    .select({ ticketId: ticketConversations.ticketId })
    .from(ticketConversations)
    .innerJoin(
      tickets,
      and(eq(tickets.id, ticketConversations.ticketId), isNull(tickets.deletedAt))
    )
    .where(
      and(
        eq(ticketConversations.conversationId, conversationId),
        eq(ticketConversations.ticketType, 'customer')
      )
    )
    .limit(1)
  return !!pair
}

export async function getLinkedCustomerTicket(
  conversationId: ConversationId,
  actor: Actor
): Promise<LinkedTicketSummary | null> {
  const map = await loadLinkedCustomerTicketSummaries([conversationId], actor)
  return map.get(conversationId) ?? null
}
