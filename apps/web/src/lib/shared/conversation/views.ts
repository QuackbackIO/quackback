/**
 * Custom saved inbox views (support platform §4.6): the client-safe rule model,
 * its zod validation, and the rules→list-filter translation.
 *
 * A view is a saved filter SET, not a server-side query: running it means
 * translating its rules into the ordinary conversation-list params on the
 * client and reusing the same query factory. This module is the single source
 * of truth for the shape — the widget/portal/admin bundles and the server
 * domain all import it (the server can import shared; the client can't import
 * @quackback/db). Zod caps a view at 15 rules per the spec.
 */
import { z } from 'zod'
import { isFieldSort } from './field-sort'
import { ticketTypeIdSchema } from '@/lib/shared/schemas/ticket-settings'
import { DATE_OPERATORS, isDateOperator, validDateTarget } from './date-rules'
import type { ConversationViewId } from '@quackback/ids'
import type { ConversationStatus, ConversationPriority } from './types'
import {
  TICKET_TYPES,
  TICKET_STATUS_CATEGORIES,
  TICKET_STAGES,
  type TicketType,
  type TicketStage,
  type TicketStatusCategory,
} from '@/lib/shared/db-types'
import {
  INBOX_TRIAGE_FACETS,
  facetToConversationStatus,
  type InboxTriageFacet,
} from '@/lib/shared/inbox/items'

// ── Sorts ──────────────────────────────────────────────────────────────────

/** The inbox sorts. 'relevance' orders a searched list by how well each row
 *  answers the term; every other sort orders on a column of the row itself. */
export const CONVERSATION_SORTS = [
  'relevance',
  'recent',
  'oldest',
  'created',
  'waiting',
  'priority',
  'sla',
] as const
export type ConversationSort = (typeof CONVERSATION_SORTS)[number]
export const DEFAULT_CONVERSATION_SORT: ConversationSort = 'recent'

/** The sorts that stand on their own without a search term. 'relevance' scores
 *  rows against a term, so it is only offered — and only honored — while one is
 *  active; a saved view, which carries no term, cannot be pinned to it. Kept in
 *  lockstep with `CONVERSATION_SORTS` by a parity test. */
export const TERMLESS_CONVERSATION_SORTS = [
  'recent',
  'oldest',
  'created',
  'waiting',
  'priority',
  'sla',
] as const satisfies readonly ConversationSort[]
export type TermlessConversationSort = (typeof TERMLESS_CONVERSATION_SORTS)[number]

export function isConversationSort(v: unknown): v is ConversationSort {
  return typeof v === 'string' && (CONVERSATION_SORTS as readonly string[]).includes(v)
}

/**
 * The order a list falls back to when the caller pins no sort: relevance ranks
 * a searched list, most-recent activity ranks an unsearched one. Relevance is
 * a DEFAULT, never an override — an explicitly pinned sort always wins, so a
 * team can still scan the matches chronologically.
 */
export function defaultConversationSort(searching: boolean): ConversationSort {
  return searching ? 'relevance' : DEFAULT_CONVERSATION_SORT
}

/**
 * The sort worth putting on the wire (and in a query key): a sort that merely
 * restates the list's implicit default drops out, keeping params byte-stable,
 * and so does a term-scored sort on a list with no term — that is not a choice
 * the server can act on. Everything else is an explicit pin the server must
 * honor, including a 'recent' pinned over a searched list's relevance default.
 */
export function explicitConversationSort(
  sort: ConversationSort | undefined,
  searching: boolean
): ConversationSort | undefined {
  if (!sort) return undefined
  if (!searching && sort === 'relevance') return undefined
  return sort === defaultConversationSort(searching) ? undefined : sort
}

/** English labels for the sort picker (no locale catalogue yet; see report). */
export const CONVERSATION_SORT_LABELS: Record<ConversationSort, string> = {
  relevance: 'Best match',
  recent: 'Most recent',
  oldest: 'Oldest',
  created: 'Recently created',
  waiting: 'Waiting longest',
  priority: 'Priority',
  sla: 'SLA breach soonest',
}

// ── Rules ────────────────────────────────────────────────────────────────────

export const MAX_VIEW_RULES = 15

/** The rule fields a saved view can filter on (the ones the list query honors).
 *  The last four (unified inbox §2.8) are ticket-only rules: hidden from the
 *  field picker when `supportTickets` is off, and routed through the unified
 *  endpoint rather than the legacy conversation-only list — see
 *  `viewHasTicketRules`/`buildInboxListParams`. */
export const CONVERSATION_VIEW_RULE_FIELDS = [
  'status',
  'priority',
  'assignee',
  'team',
  'tag',
  'source',
  'waiting',
  'kind',
  'ticket_type',
  'ticket_status_category',
  'ticket_stage',
] as const
export type ConversationViewRuleField = (typeof CONVERSATION_VIEW_RULE_FIELDS)[number]

/** Rule fields that only make sense once a view targets tickets — hidden from
 *  the field picker when `supportTickets` is off, and the signal
 *  `viewHasTicketRules` reads to route a view through the unified endpoint. */
export const TICKET_VIEW_RULE_FIELDS = [
  'kind',
  'ticket_type',
  'ticket_status_category',
  'ticket_stage',
] as const satisfies readonly ConversationViewRuleField[]

// ── Attribute rules (C2.7 / AI-ATTRIBUTES-PARITY-SPEC.md Phase 4) ──────────
//
// A `conversation.attr.<key>` filter dimension over `custom_attributes`,
// mirroring the workflow condition editor's per-field-type operator set
// (components/admin/automation/workflow-graph.ts's ATTRIBUTE_OPERATORS_BY_TYPE,
// re-declared here rather than imported — that module lives in the component
// tree and pulls in workflow-schema types this shared module has no business
// depending on):
//   select:       eq | neq | is_set | is_empty     (value = an option id)
//   multi_select: includes_any | excludes_all | is_set | is_empty (value = option ids)
//   text:         contains | not_contains | eq | neq | is_set | is_empty
//   number:       eq | neq | gt | gte | lt | lte | is_set | is_empty
//   checkbox:     eq                                (value = 'true' | 'false')
//   date:         before | after | on | in_next_days | is_set | is_empty
// The schema below doesn't know field types (that lives in the live attribute
// registry), so it accepts the full operator vocabulary for any key — the UI
// constrains which operator is offered per type, and an operator/type mismatch
// just never matches anything server-side rather than 500ing.
export const CONVERSATION_ATTRIBUTE_OPERATORS = [
  ...DATE_OPERATORS,
  'eq',
  'neq',
  'contains',
  'not_contains',
  'gt',
  'gte',
  'lt',
  'lte',
  'includes_any',
  'excludes_all',
  'is_set',
  'is_empty',
] as const
export type ConversationAttributeOperator = (typeof CONVERSATION_ATTRIBUTE_OPERATORS)[number]

/** Operators that take no value — mirrors VALUELESS_OPERATORS in workflow-graph.ts. */
export const VALUELESS_ATTRIBUTE_OPERATORS: ReadonlySet<ConversationAttributeOperator> = new Set([
  'is_set',
  'is_empty',
])

const attributeFilter = z.object({
  key: z.string().trim().min(1).max(100),
  operator: z.enum(CONVERSATION_ATTRIBUTE_OPERATORS),
  // Absent for is_set/is_empty; a bare string for text/select/checkbox/date,
  // a number for number, string[] for multi_select includes_any/excludes_all.
  value: z
    .union([z.string().max(500), z.number(), z.boolean(), z.array(z.string().max(200)).max(50)])
    .optional(),
})

function validAttributeFilter({ operator, value }: z.infer<typeof attributeFilter>) {
  return !isDateOperator(operator) || validDateTarget(operator, value)
}

export const conversationAttributeFilterSchema = attributeFilter.refine(validAttributeFilter)

const ticketFieldFilter = z.object({
  operator: attributeFilter.shape.operator.exclude(['includes_any', 'excludes_all']),
  value: z.union([z.string().min(1).max(500), z.number(), z.boolean()]).optional(),
  ticketTypeId: ticketTypeIdSchema,
  key: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9_]+$/),
})
export const ticketFieldFilterSchema = ticketFieldFilter.refine(
  (filter) =>
    VALUELESS_ATTRIBUTE_OPERATORS.has(filter.operator) ||
    (filter.value !== undefined && validAttributeFilter(filter))
)
export type TicketFieldFilter = z.infer<typeof ticketFieldFilterSchema>

// A discriminated union keeps each rule's value shape honest. `assignee` is
// 'me' | 'unassigned' | a teammate principal id; `team`/`tag` carry an id;
// `waiting` is a presence flag (only "waiting" makes sense as a saved rule).
// `kind`/`ticket_type`/`ticket_status_category`/`ticket_stage` (§2.8) scope a
// view to conversations, tickets, or a ticket subset — the request routes
// through the unified inbox endpoint whenever any of these four are present.
// `attribute` (§C2.7) is the dynamic `conversation.attr.<key>` dimension —
// unlike the other fields its key isn't a fixed literal, so it carries its own
// `key`/`operator` alongside `value` instead of living in
// CONVERSATION_VIEW_RULE_FIELDS.
export const conversationViewRuleSchema = z.discriminatedUnion('field', [
  ticketFieldFilterSchema.safeExtend({ field: z.literal('ticket_field') }),
  z.object({ field: z.literal('status'), value: z.enum(['open', 'snoozed', 'closed']) }),
  z.object({
    field: z.literal('priority'),
    value: z.enum(['none', 'low', 'medium', 'high', 'urgent']),
  }),
  z.object({ field: z.literal('assignee'), value: z.string().min(1).max(64) }),
  z.object({ field: z.literal('team'), value: z.string().min(1).max(64) }),
  z.object({ field: z.literal('tag'), value: z.string().min(1).max(64) }),
  z.object({ field: z.literal('source'), value: z.string().min(1).max(32) }),
  z.object({ field: z.literal('waiting'), value: z.literal(true) }),
  z.object({ field: z.literal('kind'), value: z.enum(['conversation', 'ticket']) }),
  z.object({ field: z.literal('ticket_type'), value: z.enum(TICKET_TYPES) }),
  z.object({ field: z.literal('ticket_status_category'), value: z.enum(TICKET_STATUS_CATEGORIES) }),
  z.object({ field: z.literal('ticket_stage'), value: z.enum(TICKET_STAGES) }),
  z
    .object({ field: z.literal('attribute'), ...attributeFilter.shape })
    .refine(validAttributeFilter),
])
export type ConversationViewRule = z.infer<typeof conversationViewRuleSchema>
export type ConversationViewAttributeRule = Extract<
  ConversationViewRule,
  { field: 'attribute' | 'ticket_field' }
>

export const fieldSortSchema = z.string().max(160).refine(isFieldSort)

export const conversationViewFiltersSchema = z.object({
  // Older inboxes ignore this property and still understand the sort column.
  fieldSort: fieldSortSchema.optional(),
  rules: z.array(conversationViewRuleSchema).max(MAX_VIEW_RULES),
})
export type ConversationViewFilters = z.infer<typeof conversationViewFiltersSchema>

/** A saved view as the inbox nav + dialog consume it (per-viewer `isPinned`). */
export interface ConversationViewDTO {
  id: ConversationViewId
  name: string
  filters: ConversationViewFilters
  sort: TermlessConversationSort | null
  isShared: boolean
  isPinned: boolean
}

// ── Translation ──────────────────────────────────────────────────────────────

/**
 * The subset of the conversation-list params a view can drive. Mirrors the
 * fields `listConversationsFn` accepts; sort + search + company ride alongside
 * from the URL, not the view.
 */
/** One `conversation.attr.<key>` predicate the list query ANDs in. Mirrors
 *  `ConversationViewAttributeRule` minus the `field` discriminant. */
export type ConversationAttributeFilterParam = z.infer<typeof conversationAttributeFilterSchema>

export interface ConversationViewListParams {
  status?: ConversationStatus
  priority?: ConversationPriority
  /** 'me' | 'unassigned' | a teammate principal id. */
  assignee?: string
  teamId?: string
  tagIds?: string[]
  source?: string
  waitingOnly?: boolean
  /** Custom-attribute rules (§C2.7): every entry ANDs an additional predicate
   *  against `custom_attributes`. Unlike `tag`'s OR-collect, multiple rules on
   *  the same key AND together — two constraints on one attribute (e.g. "is
   *  set" and "contains") is a deliberate narrowing, not a repeated choice. */
  attributeFilters?: ConversationAttributeFilterParam[]
  ticketFieldFilters?: TicketFieldFilter[]
}

/**
 * Translate a view's saved rules into list-query params (client-side). Rules
 * combine with AND; repeated `tag` rules collect into the OR-semantics tagIds
 * array (matching the inbox tag filter); repeated `attribute` rules collect
 * into the AND-semantics attributeFilters array. Later rules win for
 * single-valued fields.
 */
export function viewFiltersToListParams(
  filters: ConversationViewFilters
): ConversationViewListParams {
  return sharedViewParams(filters, 'mine')
}

function sharedViewParams(
  filters: ConversationViewFilters,
  self: 'mine' | 'me'
): ConversationViewListParams {
  const params: ConversationViewListParams = {}
  const tagIds: string[] = []
  const attributeFilters: ConversationAttributeFilterParam[] = []
  const ticketFieldFilters: TicketFieldFilter[] = []
  for (const rule of filters.rules) {
    switch (rule.field) {
      case 'status':
        params.status = rule.value
        break
      case 'priority':
        params.priority = rule.value
        break
      case 'assignee':
        // The legacy list resolves 'mine', the unified list resolves 'me'.
        params.assignee = rule.value === 'me' ? self : rule.value
        break
      case 'team':
        params.teamId = rule.value
        break
      case 'tag':
        tagIds.push(rule.value)
        break
      case 'source':
        params.source = rule.value
        break
      case 'waiting':
        params.waitingOnly = true
        break
      case 'ticket_field':
        ticketFieldFilters.push({
          ticketTypeId: rule.ticketTypeId,
          key: rule.key,
          operator: rule.operator,
          value: rule.value,
        })
        break
      case 'attribute':
        attributeFilters.push({ key: rule.key, operator: rule.operator, value: rule.value })
        break
    }
  }
  if (tagIds.length > 0) params.tagIds = tagIds
  if (attributeFilters.length > 0) params.attributeFilters = attributeFilters
  if (ticketFieldFilters.length > 0) params.ticketFieldFilters = ticketFieldFilters
  return params
}

// ── Ticket rules → unified inbox params (unified inbox §2.8) ───────────────

/** Whether any of `filters`' rules only make sense against tickets (`kind`,
 *  `ticket_type`, `ticket_status_category`, `ticket_stage`, `ticket_field`). A view carrying
 *  one of these routes through the unified `inboxQueries.itemList` endpoint
 *  instead of the legacy conversation-only list — see
 *  `viewFiltersToInboxParams` for the translated params. */
export function viewHasTicketRules(filters: ConversationViewFilters): boolean {
  return filters.rules.some(
    (r) =>
      r.field === 'ticket_field' || (TICKET_VIEW_RULE_FIELDS as readonly string[]).includes(r.field)
  )
}

export interface TicketViewRuleParams extends Omit<ConversationViewListParams, 'status'> {
  kinds: Array<'conversation' | 'ticket'>
  /** Only list conversations that represent a customer ticket. */
  linkedPairsOnly?: boolean
  ticketType?: TicketType
  facet: InboxTriageFacet
  /** A paired ticket's category is independent of the conversation facet. */
  ticketStatusCategory?: TicketStatusCategory
  ticketStage?: TicketStage
}

/** Build a facet's inverse map by running the forward mapper (items.ts) over
 *  every non-'all' facet — so a new facet/category value only has to be taught
 *  to the forward function, not kept in sync by hand in a second table here. */
function invertFacetMap<V extends string>(
  forward: (facet: InboxTriageFacet) => V | undefined
): Record<V, 'open' | 'waiting' | 'closed'> {
  const out = {} as Record<V, 'open' | 'waiting' | 'closed'>
  for (const facet of INBOX_TRIAGE_FACETS) {
    if (facet === 'all') continue
    const value = forward(facet)
    if (value !== undefined) out[value] = facet
  }
  return out
}

const CONVERSATION_STATUS_TO_FACET = invertFacetMap(facetToConversationStatus)

/** Saved and built-in ticket lists show customer pairs as conversation rows.
 *  The ticket branch excludes those pairs and supplies the remaining tickets. */
export function ticketListScope(
  ticketType?: TicketType
): Pick<TicketViewRuleParams, 'kinds' | 'linkedPairsOnly' | 'ticketType'> {
  const includePairs = !ticketType || ticketType === 'customer'
  return {
    kinds: includePairs ? ['conversation', 'ticket'] : ['ticket'],
    linkedPairsOnly: includePairs || undefined,
    ticketType,
  }
}

/**
 * Translate a view's rules into unified-endpoint params. Only called once
 * `viewHasTicketRules` is true; a conversation-only view never reaches this
 * (it stays on `viewFiltersToListParams` + the legacy endpoint). Later rules
 * win for single-valued fields, matching `viewFiltersToListParams`. Ticket rules
 * imply a ticket list unless the view explicitly selects conversations.
 */
export function viewFiltersToInboxParams(filters: ConversationViewFilters): TicketViewRuleParams {
  const { status, ...shared } = sharedViewParams(filters, 'me')
  let kind: 'conversation' | 'ticket' | undefined
  let ticketType: TicketType | undefined
  let category: TicketStatusCategory | undefined
  let ticketStage: TicketStage | undefined
  for (const rule of filters.rules) {
    switch (rule.field) {
      case 'kind':
        kind = rule.value
        break
      case 'ticket_type':
        ticketType = rule.value
        break
      case 'ticket_status_category':
        category = rule.value
        break
      case 'ticket_stage':
        ticketStage = rule.value
        break
    }
  }

  const facet: InboxTriageFacet = status ? CONVERSATION_STATUS_TO_FACET[status] : 'all'
  const params = { ...shared, facet, ticketStage, ticketStatusCategory: category }
  if (kind === 'conversation') return { ...params, kinds: ['conversation'], ticketType }
  if (!kind && !ticketType && !category && !ticketStage && !shared.ticketFieldFilters)
    return { ...params, kinds: [] }
  return { ...params, ...ticketListScope(ticketType) }
}
