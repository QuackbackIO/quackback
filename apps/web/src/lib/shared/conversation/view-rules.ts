/** Validation of saved view rules. Kept apart from `views.ts`, which every admin page loads. */
import { z } from 'zod'
import { TICKET_TYPES, TICKET_STATUS_CATEGORIES, TICKET_STAGES } from '@/lib/shared/db-types'
import { ticketTypeIdSchema } from '@/lib/shared/schemas/ticket-settings'
import { DATE_OPERATORS, isDateOperator, validDateTarget } from './date-rules'
import { isFieldSort } from './field-sort'
import { MAX_VIEW_RULES, VALUELESS_ATTRIBUTE_OPERATORS } from './views'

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
