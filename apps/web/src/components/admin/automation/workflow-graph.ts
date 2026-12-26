/**
 * Client-side model for the workflow builder canvas (support platform §4.6).
 *
 * The stored graph JSON ({ nodes, edges }, validated server-side by
 * workflowGraphSchema) is the single source of truth; the canvas is a lossless
 * view over it. This module converts between that JSON and the path tree the
 * canvas renders (graphToTree / treeToGraph), validates JSON edits client-side
 * with the same rules the server enforces, and carries the field / operator /
 * action catalogues with display labels. Server catalogues are imported
 * type-only, so every catalogue here is compile-pinned to the server's: adding
 * a field or action server-side fails the typecheck until the editor knows it.
 */
import { workflowMessages as M } from './workflow-messages'
import {
  MAX_FREQUENCY_CAP_COUNT,
  MAX_FREQUENCY_CAP_DAYS,
  MAX_WAIT_SECONDS,
  MAX_ASSISTANT_STEP_INSTRUCTIONS,
  MAX_INACTIVITY_MINUTES,
  DEFAULT_INACTIVITY_MINUTES,
  MAX_BREACH_LEAD_MINUTES,
  DEFAULT_BREACH_LEAD_MINUTES,
  PARKING_BLOCK_KINDS,
  classRestrictedNodeIssue,
  duplicateStepIdMessage,
  missingStepMessage,
  undeclaredBranchPathMessage,
  parseInactivityMinutes,
  parseBreachLeadMinutes,
} from '@/lib/server/domains/workflows/workflow.schemas'
import type { IntlShape, MessageDescriptor } from 'react-intl'
import { routingMessages as R } from './workflow-builder/routing-messages'
import { listChannelDescriptors } from '@/lib/shared/channels'
import type {
  FrequencyCap,
  ValidatedWorkflowGraph,
} from '@/lib/server/domains/workflows/workflow.schemas'
// Re-exported so every cap symbol flows through this module: the one
// client-side boundary onto workflow.schemas.ts for the feature, instead of
// individual editors reaching past it.
export {
  MAX_FREQUENCY_CAP_COUNT,
  MAX_FREQUENCY_CAP_DAYS,
  MAX_ASSISTANT_STEP_INSTRUCTIONS,
  MAX_INACTIVITY_MINUTES,
  DEFAULT_INACTIVITY_MINUTES,
  MAX_BREACH_LEAD_MINUTES,
  DEFAULT_BREACH_LEAD_MINUTES,
  PARKING_BLOCK_KINDS,
}
import type {
  ATTRIBUTE_FIELD_PREFIX as ServerAttributeFieldPrefix,
  PERSON_ATTRIBUTE_FIELD_PREFIX as ServerPersonAttributeFieldPrefix,
  COMPANY_ATTRIBUTE_FIELD_PREFIX as ServerCompanyAttributeFieldPrefix,
  CONDITION_FIELDS,
} from '@/lib/shared/workflows/condition.evaluator'

export type { FrequencyCap } from '@/lib/server/domains/workflows/workflow.schemas'
export type { SendWindow } from '@/lib/server/domains/workflows/workflow.schemas'
import type { SendWindow } from '@/lib/server/domains/workflows/workflow.schemas'
import {
  DISPATCHABLE_TRIGGER_TYPES,
  STATUS_TRIGGER_TYPES,
  actionFitsTrigger,
  type AuthorableTriggerType,
  type StatusTriggerType,
} from '@/lib/shared/workflow-trigger-types'

export type { ConditionOperator } from '@/lib/shared/workflows/condition.evaluator'
import type { ConditionOperator } from '@/lib/shared/workflows/condition.evaluator'
import { CSAT_FACES, TICKET_STATUS_CATEGORIES } from '@/lib/shared/db-types'
import type { TiptapContent, TicketStatusCategory } from '@/lib/shared/db-types'
import { isEmptyTiptapDoc } from '@/lib/shared/utils/is-empty-tiptap-doc'
import { formatFirstRenderDate, type LocalDateFormatter } from '@/components/ui/local-date'
import { truncate } from '@/lib/shared/utils/string'

// ---------------------------------------------------------------------------
// Graph JSON types (plain-string ids: the exact shape the save mutation takes)
// ---------------------------------------------------------------------------

export type WorkflowGraphJson = ValidatedWorkflowGraph
export type GraphNode = WorkflowGraphJson['nodes'][number]
export type GraphEdge = WorkflowGraphJson['edges'][number]
export type GraphAction = Extract<GraphNode, { type: 'action' }>['action']
export type ActionType = GraphAction['type']
export type GraphCondition = Extract<GraphNode, { type: 'condition' }>['condition']

// ---------------------------------------------------------------------------
// Conversational block kinds (Phase C, slice C-5 — the visual builder side of
// the 8 node kinds C-1 added to the runtime: workflow.schemas.ts / graph.ts).
// Body types are derived from GraphNode (the zod-inferred shape) rather than
// re-declared, the same "derive, don't duplicate" pattern GraphAction /
// GraphCondition already use above — a server-side field addition/rename
// fails typecheck here too.
// ---------------------------------------------------------------------------
export type BlockBody = Extract<GraphNode, { type: 'message' }>['body']
export type GraphButtonOption = Extract<GraphNode, { type: 'reply_buttons' }>['options'][number]
export type GraphAttributeOption = NonNullable<
  Extract<GraphNode, { type: 'collect_data' }>['options']
>[number]
export type CollectFieldType = Extract<GraphNode, { type: 'collect_data' }>['fieldType']

export type BlockStepKind =
  | 'message'
  | 'send_ticket_form'
  | 'show_reply_time'
  | 'let_assistant_answer'
  | 'disable_composer'
  | 'reply_buttons'
  | 'collect_data'
  | 'collect_reply'
  | 'request_csat'

/** A message map's English, for code that shows no page language (tests, ids). */
function englishLabels<K extends string>(
  messages: Record<K, MessageDescriptor>
): Record<K, string> {
  return Object.fromEntries(
    Object.entries(messages).map(([key, message]) => [
      key,
      (message as MessageDescriptor).defaultMessage as string,
    ])
  ) as Record<K, string>
}

/** What a canvas card or outline row shows for a block whose body is empty. */
const EMPTY_BLOCK_BODY_MESSAGE: MessageDescriptor = {
  id: 'admin.automation.graph.block.emptyMessage',
  defaultMessage: 'Empty message',
}

/**
 * A branch path's starting name. A branch path's key is its name, which only
 * teammates see, so it is worded in the teammate's language.
 */
export const BRANCH_PATH_NAME_MESSAGE: MessageDescriptor = {
  id: 'admin.automation.graph.branch.defaultName',
  defaultMessage: 'Path {number}',
}

export function branchPathName(intl: IntlShape, number: number): string {
  return intl.formatMessage(BRANCH_PATH_NAME_MESSAGE, { number })
}

export const BLOCK_STEP_MESSAGES: Record<BlockStepKind, MessageDescriptor> = {
  message: { id: 'admin.automation.graph.block.message', defaultMessage: 'Message' },
  send_ticket_form: {
    id: 'admin.automation.graph.block.sendTicketForm',
    defaultMessage: 'Send ticket form',
  },
  show_reply_time: {
    id: 'admin.automation.graph.block.showReplyTime',
    defaultMessage: 'Show expected reply time',
  },
  let_assistant_answer: {
    id: 'admin.automation.graph.block.letAssistantAnswer',
    defaultMessage: 'Let the AI agent answer',
  },
  disable_composer: {
    id: 'admin.automation.graph.block.disableComposer',
    defaultMessage: 'Disable replies',
  },
  reply_buttons: {
    id: 'admin.automation.graph.block.replyButtons',
    defaultMessage: 'Reply buttons',
  },
  collect_data: { id: 'admin.automation.graph.block.collectData', defaultMessage: 'Collect data' },
  collect_reply: {
    id: 'admin.automation.graph.block.collectReply',
    defaultMessage: 'Collect customer reply',
  },
  request_csat: {
    id: 'admin.automation.graph.block.requestCsat',
    defaultMessage: 'Ask for a rating',
  },
}

/** BLOCK_STEP_MESSAGES in English, for callers with no page language. */
export const BLOCK_STEP_LABELS: Record<BlockStepKind, string> = englishLabels(BLOCK_STEP_MESSAGES)

/** The palette's SEND group: posts a message (or nothing, for the pure
 *  control-flow kinds) and continues immediately. */
export const SEND_BLOCK_KINDS: readonly BlockStepKind[] = [
  'message',
  'send_ticket_form',
  'show_reply_time',
  'let_assistant_answer',
  'disable_composer',
]
/** The palette's COLLECT group: posts a message and parks the run for the
 *  customer's structured reply. */
export const COLLECT_BLOCK_KINDS: readonly BlockStepKind[] = [
  'reply_buttons',
  'collect_data',
  'collect_reply',
  'request_csat',
]

/** A minimal, schema-valid empty rich-text body — one empty paragraph. */
export const EMPTY_BLOCK_BODY: BlockBody = { type: 'doc', content: [{ type: 'paragraph' }] }

// blockBodySchema's z.ZodType annotation (workflow.schemas.ts) declares
// `content?: unknown[]` rather than a self-referencing array — a deliberate
// simplification there, not something this module should fight — so every
// recursive walk below casts one level at a time via this helper instead of
// threading `as BlockBody[]` through each call site.
function bodyChildren(node: BlockBody): BlockBody[] {
  return (node.content ?? []) as BlockBody[]
}

/** True when a block body carries no visible text — gates the builder's
 *  issues chip (an unwritten prompt can't go live). `BlockBody` and
 *  `TiptapContent` are the same doc/paragraph/text JSON shape (the
 *  block-body schema is deliberately less strict about `content`'s element
 *  type — see bodyChildren's comment — hence the cast), so this defers to
 *  the one shared empty-doc rule (`lib/shared/utils/is-empty-tiptap-doc.ts`,
 *  also used by the widget-side welcome card) rather than re-implementing
 *  the same paragraph/heading/blockquote/text walk here. */
export function isBlockBodyEmpty(body: BlockBody | undefined): boolean {
  return isEmptyTiptapDoc(body as unknown as TiptapContent | undefined)
}

function blockBodyText(body: BlockBody): string {
  const parts: string[] = []
  const walk = (node: BlockBody) => {
    if (node.text) parts.push(node.text)
    bodyChildren(node).forEach(walk)
  }
  walk(body)
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

/** A short plain-text preview of a block's rich body, for canvas cards and
 *  outline rows — the closest thing the builder has to "what the customer
 *  will see" without rendering the full rich text. */
export function blockBodyPreview(
  intl: IntlShape,
  body: BlockBody | undefined,
  maxLen = 80
): string {
  const text = body ? blockBodyText(body) : ''
  if (!text) return intl.formatMessage(EMPTY_BLOCK_BODY_MESSAGE)
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text
}

/** Append a `{key|}` dynamic-variable token (WORKFLOW_VARIABLE_CATALOGUE,
 *  lib/shared/workflows/interpolate.ts's token syntax) to a block body's last
 *  paragraph, or a fresh one if the body is empty. The fallback text after
 *  `|` starts blank — the admin types it in place as ordinary rich text, the
 *  "fallback affordance" the design brief calls for, since the token is just
 *  literal characters once inserted (no special widget needed). Used by the
 *  message editor's insert-variable menu; a pure function so the caller (the
 *  React component) stays a thin wrapper. */
export function insertVariableToken(body: BlockBody, key: string): BlockBody {
  const token = `{${key}|}`
  const content = [...bodyChildren(body)]
  const last = content[content.length - 1]
  if (last && last.type === 'paragraph') {
    content[content.length - 1] = {
      ...last,
      content: [...bodyChildren(last), { type: 'text', text: token }],
    }
  } else {
    content.push({ type: 'paragraph', content: [{ type: 'text', text: token }] })
  }
  return { ...body, content }
}

/** Ratings the request_csat block can branch on (mirrors the server walker's
 *  `String(rating)` exact-match branch keys, graph.ts's request_csat resume
 *  case — a 5-emoji CSAT per the design brief, keyed 1-5 low to high). */
export const RATING_KEYS = ['1', '2', '3', '4', '5'] as const
export type RatingKey = (typeof RATING_KEYS)[number]
/** Derived from the canonical CSAT_FACES (index = rating-1) rather than its
 *  own hardcoded set, so the step-list summary (step-content.ts) shows the exact
 *  row the customer actually taps in the widget — not a lookalike-but-
 *  different emoji set authored separately here. */
export const RATING_EMOJI: Record<RatingKey, string> = Object.fromEntries(
  RATING_KEYS.map((key, i) => [key, CSAT_FACES[i]])
) as Record<RatingKey, string>
export const RATING_MESSAGES: Record<RatingKey, MessageDescriptor> = {
  '1': { id: 'admin.automation.graph.rating.veryUnhappy', defaultMessage: 'Very unhappy' },
  '2': { id: 'admin.automation.graph.rating.unhappy', defaultMessage: 'Unhappy' },
  '3': { id: 'admin.automation.graph.rating.neutral', defaultMessage: 'Neutral' },
  '4': { id: 'admin.automation.graph.rating.happy', defaultMessage: 'Happy' },
  '5': { id: 'admin.automation.graph.rating.veryHappy', defaultMessage: 'Very happy' },
}
const RATING_TEXT: Record<RatingKey, string> = englishLabels(RATING_MESSAGES)
/** The rating editor's add-path menu labels ("😞 Very unhappy" etc.) — built
 *  from RATING_EMOJI rather than its own hardcoded glyph set (the bug this
 *  fixes: the editor previously pinned an old 😡/😍 pair the canvas and the
 *  customer-facing widget had already moved off of, via CSAT_FACES). */
export const RATING_LABELS: Record<RatingKey, string> = Object.fromEntries(
  RATING_KEYS.map((key) => [key, `${RATING_EMOJI[key]} ${RATING_TEXT[key]}`])
) as Record<RatingKey, string>

/** Fixed path keys for let_assistant_answer's two edges — the default
 *  (unlabeled) continuation and the labeled "escalated to a human" edge
 *  (graph.ts: reserved for a later invocation seam, not yet consulted by the
 *  runtime walker — see this module's round-trip tests for why the builder
 *  still authors it: the edge is schema-valid and forward-compatible today). */
export const LET_ASSISTANT_DEFAULT_KEY = 'continue'
export const LET_ASSISTANT_ESCALATED_KEY = 'escalated'

/** Attribute field types collect_data supports (a subset of the full
 *  registry — mirrors workflow.schemas.ts's collect_data.fieldType enum;
 *  multi_select/checkbox have no collect_data equivalent in the v1 runtime). */
export const COLLECT_FIELD_TYPES: readonly CollectFieldType[] = ['text', 'number', 'select', 'date']

/**
 * Mirrors condition.evaluator's ATTRIBUTE_FIELD_PREFIX. The type-only import
 * above pins the literal so a server-side rename fails typecheck here too —
 * the server module can't be imported as a *value* from client code (only
 * its types), so the string itself has to be re-declared, not re-exported.
 */
export const ATTRIBUTE_FIELD_PREFIX: typeof ServerAttributeFieldPrefix = 'conversation.attr.'
/** Mirrors condition.evaluator's PERSON_ATTRIBUTE_FIELD_PREFIX / COMPANY_ATTRIBUTE_FIELD_PREFIX
 *  — same re-declaration rationale as ATTRIBUTE_FIELD_PREFIX above. */
export const PERSON_ATTRIBUTE_FIELD_PREFIX: typeof ServerPersonAttributeFieldPrefix = 'person.attr.'
export const COMPANY_ATTRIBUTE_FIELD_PREFIX: typeof ServerCompanyAttributeFieldPrefix =
  'company.attr.'

/** The built-in condition fields (mirrors the server's CONDITION_FIELDS). */
export type StaticConditionField = (typeof CONDITION_FIELDS)[number]
/** A dynamic `conversation.attr.<key>` predicate against a live conversation attribute definition. */
export type AttributeConditionField = `${typeof ATTRIBUTE_FIELD_PREFIX}${string}`
/** A dynamic `person.attr.<key>` predicate against a live user attribute definition. */
export type PersonAttributeConditionField = `${typeof PERSON_ATTRIBUTE_FIELD_PREFIX}${string}`
/** A dynamic `company.attr.<key>` predicate against a live company attribute definition. */
export type CompanyAttributeConditionField = `${typeof COMPANY_ATTRIBUTE_FIELD_PREFIX}${string}`
export type ConditionField =
  | StaticConditionField
  | AttributeConditionField
  | PersonAttributeConditionField
  | CompanyAttributeConditionField

type Priority = Extract<GraphAction, { type: 'set_priority' }>['priority']

export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error })

// ---------------------------------------------------------------------------
// Catalogues (labels for the editor; Record keys keep them exhaustive)
// ---------------------------------------------------------------------------

export type ConditionValueKind = 'text' | 'number' | 'list' | 'boolean' | 'choice'

export interface ConditionFieldMeta {
  label: string
  kind: ConditionValueKind
  /** For kind 'choice': the allowed values. */
  options?: readonly { value: string; label: string }[]
  /** Placeholder for text / list inputs. */
  placeholder?: string
}

export const PRIORITY_MESSAGES: Record<Priority, MessageDescriptor> = {
  none: { id: 'admin.automation.graph.priority.none', defaultMessage: 'None' },
  low: { id: 'admin.automation.graph.priority.low', defaultMessage: 'Low' },
  medium: { id: 'admin.automation.graph.priority.medium', defaultMessage: 'Medium' },
  high: { id: 'admin.automation.graph.priority.high', defaultMessage: 'High' },
  urgent: { id: 'admin.automation.graph.priority.urgent', defaultMessage: 'Urgent' },
}
/** PRIORITY_MESSAGES in English, for callers with no page language. */
export const PRIORITY_LABELS: Record<Priority, string> = englishLabels(PRIORITY_MESSAGES)
export const PRIORITIES = Object.keys(PRIORITY_LABELS) as Priority[]

const PRIORITY_OPTIONS = PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABELS[p] }))

export const CONDITION_FIELD_MESSAGES: Record<StaticConditionField, MessageDescriptor> = {
  'conversation.status': {
    id: 'admin.automation.graph.field.conversationStatus',
    defaultMessage: 'Conversation status',
  },
  'conversation.inbound_address': R.received,
  'conversation.channel': {
    id: 'admin.automation.graph.field.conversationChannel',
    defaultMessage: 'Channel',
  },
  'conversation.priority': {
    id: 'admin.automation.graph.field.conversationPriority',
    defaultMessage: 'Priority',
  },
  'conversation.waiting_minutes': {
    id: 'admin.automation.graph.field.conversationWaitingMinutes',
    defaultMessage: 'Customer waiting (minutes)',
  },
  'conversation.tags': {
    id: 'admin.automation.graph.field.conversationTags',
    defaultMessage: 'Conversation tags',
  },
  'conversation.team': {
    id: 'admin.automation.graph.field.conversationTeam',
    defaultMessage: 'Team',
  },
  'message.body': {
    id: 'admin.automation.graph.field.messageBody',
    defaultMessage: 'Message body',
  },
  'message.sender': {
    id: 'admin.automation.graph.field.messageSender',
    defaultMessage: 'Message sender',
  },
  'person.segments': {
    id: 'admin.automation.graph.field.personSegments',
    defaultMessage: 'User segments',
  },
  'person.email': { id: 'admin.automation.graph.field.personEmail', defaultMessage: 'User email' },
  'person.country': {
    id: 'admin.automation.graph.field.personCountry',
    defaultMessage: 'User country',
  },
  'person.locale': {
    id: 'admin.automation.graph.field.personLocale',
    defaultMessage: 'User locale',
  },
  'person.plan': { id: 'admin.automation.graph.field.personPlan', defaultMessage: 'User plan' },
  'ticket.type': { id: 'admin.automation.graph.field.ticketType', defaultMessage: 'Ticket type' },
  office_hours: {
    id: 'admin.automation.graph.field.officeHours',
    defaultMessage: 'Within office hours',
  },
  'csat.rating': { id: 'admin.automation.graph.field.csatRating', defaultMessage: 'CSAT rating' },
}

const CONDITION_FIELD_LABELS: Record<StaticConditionField, string> =
  englishLabels(CONDITION_FIELD_MESSAGES)

/** The built-in fields' fixed choices and placeholders, worded by value. */
export const CONDITION_OPTION_MESSAGES: Record<string, MessageDescriptor> = {
  'conversation.status:open': { id: 'admin.automation.graph.option.open', defaultMessage: 'Open' },
  'conversation.status:snoozed': {
    id: 'admin.automation.graph.option.snoozed',
    defaultMessage: 'Snoozed',
  },
  'conversation.status:closed': {
    id: 'admin.automation.graph.option.closed',
    defaultMessage: 'Closed',
  },
  'conversation.channel:email': {
    id: 'admin.automation.graph.option.email',
    defaultMessage: 'Email',
  },
  'message.sender:visitor': {
    id: 'admin.automation.graph.option.customer',
    defaultMessage: 'Customer',
  },
  'message.sender:agent': {
    id: 'admin.automation.graph.option.teammate',
    defaultMessage: 'Teammate',
  },
  ...Object.fromEntries(
    Object.entries(PRIORITY_MESSAGES).map(([value, message]) => [
      `conversation.priority:${value}`,
      message,
    ])
  ),
}
export const CONDITION_PLACEHOLDER_MESSAGES: Partial<
  Record<StaticConditionField, MessageDescriptor>
> = {
  'conversation.tags': {
    id: 'admin.automation.graph.placeholder.tagIds',
    defaultMessage: 'Tag IDs, comma-separated',
  },
  'message.body': {
    id: 'admin.automation.graph.placeholder.textToMatch',
    defaultMessage: 'Text to match',
  },
  'person.segments': {
    id: 'admin.automation.graph.placeholder.segmentIds',
    defaultMessage: 'Segment IDs, comma-separated',
  },
}

export const CONDITION_FIELD_META: Record<ConditionField, ConditionFieldMeta> = {
  'conversation.status': {
    label: CONDITION_FIELD_LABELS['conversation.status'],
    kind: 'choice',
    // Mirrors CONVERSATION_STATUSES in @quackback/db/types.
    options: (['open', 'snoozed', 'closed'] as const).map((value) => ({
      value,
      label: CONDITION_OPTION_MESSAGES[`conversation.status:${value}`]!.defaultMessage as string,
    })),
  },
  'conversation.inbound_address': {
    label: CONDITION_FIELD_LABELS['conversation.inbound_address'],
    kind: 'choice',
  },
  'conversation.channel': {
    label: CONDITION_FIELD_LABELS['conversation.channel'],
    kind: 'choice',
    options: listChannelDescriptors().map((d) => ({ value: d.id, label: d.label })),
  },
  'conversation.priority': {
    label: CONDITION_FIELD_LABELS['conversation.priority'],
    kind: 'choice',
    options: PRIORITY_OPTIONS,
  },
  'conversation.waiting_minutes': {
    label: CONDITION_FIELD_LABELS['conversation.waiting_minutes'],
    kind: 'number',
  },
  // TODO: swap the raw-id inputs for tag / segment pickers.
  'conversation.tags': {
    label: CONDITION_FIELD_LABELS['conversation.tags'],
    kind: 'list',
    placeholder: 'Tag IDs, comma-separated',
  },
  // No static options: the team list is live (WorkflowEntitiesProvider), so
  // resolveConditionField fills `options` in from the `teams` map it's
  // passed — the same lookup EntityLabels.teams already backs for actions.
  'conversation.team': { label: CONDITION_FIELD_LABELS['conversation.team'], kind: 'choice' },
  'message.body': {
    label: CONDITION_FIELD_LABELS['message.body'],
    kind: 'text',
    placeholder: 'Text to match',
  },
  'message.sender': {
    label: CONDITION_FIELD_LABELS['message.sender'],
    kind: 'choice',
    options: [
      { value: 'visitor', label: 'Customer' },
      { value: 'agent', label: 'Teammate' },
    ],
  },
  'person.segments': {
    label: CONDITION_FIELD_LABELS['person.segments'],
    kind: 'list',
    placeholder: 'Segment IDs, comma-separated',
  },
  'person.email': {
    label: CONDITION_FIELD_LABELS['person.email'],
    kind: 'text',
    placeholder: 'name@example.com',
  },
  // The visitor's first-class user columns (country captured from geo-aware
  // proxy headers; locale) — free text, not a fixed choice set: the workspace
  // sees whichever ISO country / BCP-47 values its traffic carries.
  'person.country': {
    label: CONDITION_FIELD_LABELS['person.country'],
    kind: 'text',
    placeholder: 'DE',
  },
  'person.locale': {
    label: CONDITION_FIELD_LABELS['person.locale'],
    kind: 'text',
    placeholder: 'de-DE',
  },
  // The plan label stored under user.metadata's `plan` key — the same source
  // segments' plan attribute reads, so both target the same vocabulary.
  'person.plan': {
    label: CONDITION_FIELD_LABELS['person.plan'],
    kind: 'text',
    placeholder: 'enterprise',
  },
  // The workspace's ticket-type registry is live, so — like conversation.team
  // above — resolveConditionField fills `options` in from the `ticketTypes`
  // map it's passed rather than any fixed set here.
  'ticket.type': { label: CONDITION_FIELD_LABELS['ticket.type'], kind: 'choice' },
  office_hours: { label: CONDITION_FIELD_LABELS['office_hours'], kind: 'boolean' },
  'csat.rating': { label: CONDITION_FIELD_LABELS['csat.rating'], kind: 'number' },
}

export const CONDITION_FIELD_LIST = Object.keys(CONDITION_FIELD_META) as StaticConditionField[]

/**
 * The static field picker organized by entity group (RuleGroupBuilder,
 * consumed by condition-editor.tsx / branch-editor.tsx's paths / the
 * trigger's Audience section): Conversation / Message / User / Ticket /
 * Availability. The dynamic attribute groups (Conversation attribute / User attribute /
 * Company attribute) render as their own SelectGroups alongside these, keyed
 * off the live registries instead of this static catalogue. A Record (not a
 * loop over CONDITION_FIELD_LIST) so a newly added static field fails
 * typecheck here until it's placed in a group, the same "exhaustive by
 * construction" pattern CONDITION_FIELD_META itself uses.
 */
export const STATIC_CONDITION_FIELD_GROUP: Record<StaticConditionField, string> = {
  'conversation.status': 'Conversation',
  'conversation.channel': 'Conversation',
  'conversation.inbound_address': 'Conversation',
  'conversation.priority': 'Conversation',
  'conversation.waiting_minutes': 'Conversation',
  'conversation.tags': 'Conversation',
  'conversation.team': 'Conversation',
  'csat.rating': 'Conversation',
  'message.body': 'Message',
  'message.sender': 'Message',
  'person.segments': 'User',
  'person.email': 'User',
  'person.country': 'User',
  'person.locale': 'User',
  'person.plan': 'User',
  'ticket.type': 'Ticket',
  office_hours: 'Availability',
}

/** Group display order for the field picker; a group with no fields (never
 *  the case for the static ones, always possible for a live attribute group
 *  the workspace hasn't defined any of) is simply skipped by the caller. */
export const CONDITION_FIELD_GROUP_ORDER = [
  'Conversation',
  'Message',
  'User',
  'Ticket',
  'Availability',
] as const

/** `STATIC_CONDITION_FIELD_GROUP` inverted into picker-ready groups, in
 *  `CONDITION_FIELD_GROUP_ORDER`. Computed once at module load — the
 *  catalogue is static, so there's nothing to recompute per render. */
export const CONDITION_FIELD_GROUP_MESSAGES: Record<
  (typeof CONDITION_FIELD_GROUP_ORDER)[number],
  MessageDescriptor
> = {
  Conversation: {
    id: 'admin.automation.graph.group.conversation',
    defaultMessage: 'Conversation',
  },
  Message: { id: 'admin.automation.graph.group.message', defaultMessage: 'Message' },
  User: { id: 'admin.automation.graph.group.user', defaultMessage: 'User' },
  Ticket: { id: 'admin.automation.graph.group.ticket', defaultMessage: 'Ticket' },
  Availability: {
    id: 'admin.automation.graph.group.availability',
    defaultMessage: 'Availability',
  },
}

export const STATIC_CONDITION_FIELD_GROUPS: readonly {
  label: string
  fields: readonly StaticConditionField[]
}[] = CONDITION_FIELD_GROUP_ORDER.map((label) => ({
  label,
  fields: CONDITION_FIELD_LIST.filter((f) => STATIC_CONDITION_FIELD_GROUP[f] === label),
}))

export const OPERATOR_MESSAGES: Record<ConditionOperator, MessageDescriptor> = {
  eq: { id: 'admin.automation.graph.operator.eq', defaultMessage: 'is' },
  neq: { id: 'admin.automation.graph.operator.neq', defaultMessage: 'is not' },
  contains: { id: 'admin.automation.graph.operator.contains', defaultMessage: 'contains' },
  not_contains: {
    id: 'admin.automation.graph.operator.notContains',
    defaultMessage: "doesn't contain",
  },
  contains_any: {
    id: 'admin.automation.graph.operator.containsAny',
    defaultMessage: 'contains any of',
  },
  contains_all: {
    id: 'admin.automation.graph.operator.containsAll',
    defaultMessage: 'contains all of',
  },
  gt: { id: 'admin.automation.graph.operator.gt', defaultMessage: 'is more than' },
  gte: { id: 'admin.automation.graph.operator.gte', defaultMessage: 'is at least' },
  lt: { id: 'admin.automation.graph.operator.lt', defaultMessage: 'is less than' },
  lte: { id: 'admin.automation.graph.operator.lte', defaultMessage: 'is at most' },
  includes_any: {
    id: 'admin.automation.graph.operator.includesAny',
    defaultMessage: 'includes any of',
  },
  excludes_all: {
    id: 'admin.automation.graph.operator.excludesAll',
    defaultMessage: 'includes none of',
  },
  is_set: { id: 'admin.automation.graph.operator.isSet', defaultMessage: 'is set' },
  is_empty: { id: 'admin.automation.graph.operator.isEmpty', defaultMessage: 'is empty' },
}
/** OPERATOR_MESSAGES in English, for callers with no page language. */
export const OPERATOR_LABELS: Record<ConditionOperator, string> = englishLabels(OPERATOR_MESSAGES)

/** Operators that take no value (the value input is hidden and omitted). */
export const VALUELESS_OPERATORS: ReadonlySet<ConditionOperator> = new Set(['is_set', 'is_empty'])

/** Keyword-list operators on a text subject (condition.evaluator's
 *  contains_any / contains_all): the draft value is a comma-separated string
 *  that encodes to a string array, mirroring the `list` kind's encoding. */
export const KEYWORD_OPERATORS: ReadonlySet<ConditionOperator> = new Set([
  'contains_any',
  'contains_all',
])

/** The operators that make sense per value kind, in menu order. */
export const OPERATORS_BY_KIND: Record<ConditionValueKind, readonly ConditionOperator[]> = {
  text: [
    'contains',
    'not_contains',
    'contains_any',
    'contains_all',
    'eq',
    'neq',
    'is_set',
    'is_empty',
  ],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'is_set', 'is_empty'],
  list: ['includes_any', 'excludes_all', 'is_set', 'is_empty'],
  boolean: ['eq', 'neq'],
  choice: ['eq', 'neq', 'is_set', 'is_empty'],
}

export const ALL_OPERATORS = Object.keys(OPERATOR_LABELS) as ConditionOperator[]

// ---------------------------------------------------------------------------
// Attribute conditions: `conversation.attr.<key>` fields, backed by the live
// conversation attribute registry (loaded by WorkflowEntitiesProvider). Unlike
// the static catalogue above, the field set is data-driven, so instead of a
// Record keyed by field there's a lookup (by attribute key) plus a resolver
// that produces the same shape of metadata the static CONDITION_FIELD_META
// entries carry, for a single call site (resolveConditionField) both the
// visual editor and the canvas/outline summaries can share.
// ---------------------------------------------------------------------------

/** Mirrors conversation_attribute_definitions.field_type. */
export type AttributeFieldType = 'text' | 'number' | 'select' | 'multi_select' | 'checkbox' | 'date'

export interface AttributeFieldDef {
  key: string
  label: string
  fieldType: AttributeFieldType
  /** select / multi_select only — option id is the stored value. */
  options?: readonly { id: string; label: string }[]
  /** When true, this field is AI-populated. */
  aiDetect?: boolean
}

/** The operators offered per attribute field type (v1: date stays valueless-only). */
export const ATTRIBUTE_OPERATORS_BY_TYPE: Record<AttributeFieldType, readonly ConditionOperator[]> =
  {
    text: ['contains', 'not_contains', 'eq', 'neq', 'is_set', 'is_empty'],
    number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'is_set', 'is_empty'],
    select: ['eq', 'neq', 'is_set', 'is_empty'],
    multi_select: ['includes_any', 'excludes_all', 'is_set', 'is_empty'],
    checkbox: ['eq'],
    date: ['is_set', 'is_empty'],
  }

const ATTRIBUTE_VALUE_KIND: Record<AttributeFieldType, ConditionValueKind> = {
  text: 'text',
  number: 'number',
  select: 'choice',
  multi_select: 'list',
  checkbox: 'boolean',
  // Never actually rendered: date only ever offers valueless operators.
  date: 'text',
}

/** True for `conversation.attr.<key>` (with a non-empty key). */
export function isAttributeField(field: string): field is AttributeConditionField {
  return field.startsWith(ATTRIBUTE_FIELD_PREFIX) && field.length > ATTRIBUTE_FIELD_PREFIX.length
}

export function attributeKeyFromField(field: AttributeConditionField): string {
  return field.slice(ATTRIBUTE_FIELD_PREFIX.length)
}

export function attributeFieldForKey(key: string): AttributeConditionField {
  return `${ATTRIBUTE_FIELD_PREFIX}${key}` as AttributeConditionField
}

/**
 * Build the `key -> AttributeFieldDef` lookup resolveConditionField and the
 * value editors need, from anything shaped like the live attribute registry
 * (duck-typed so this module stays decoupled from the query layer's type —
 * WorkflowEntitiesProvider's ConversationAttributeItem[] satisfies this).
 */
export function toAttributeFieldDefs(
  items: readonly {
    key: string
    label: string
    fieldType: AttributeFieldType
    options?: readonly { id: string; label: string }[] | null
    aiDetect?: boolean
  }[]
): ReadonlyMap<string, AttributeFieldDef> {
  return new Map(
    items.map((d) => [
      d.key,
      {
        key: d.key,
        label: d.label,
        fieldType: d.fieldType,
        options: d.options ?? undefined,
        aiDetect: d.aiDetect,
      },
    ])
  )
}

// ---------------------------------------------------------------------------
// person.attr.<key> / company.attr.<key>: the same data-driven pattern as
// conversation.attr above, backed instead by the live user/company attribute
// registries (user_attribute_definitions / company_attribute_definitions).
// Structurally simpler than conversation attributes: no select/multi_select
// (so never any `options`), and the field type comes from a different
// registry shape (`type`, not `fieldType`) — hence a distinct
// PersonCompanyAttributeFieldDef rather than reusing AttributeFieldDef.
// ---------------------------------------------------------------------------

/** Mirrors user_attribute_definitions.type / company_attribute_definitions.type. */
export type PersonCompanyAttributeType = 'string' | 'number' | 'boolean' | 'date' | 'currency'

export interface PersonCompanyAttributeFieldDef {
  key: string
  label: string
  type: PersonCompanyAttributeType
}

/** The operators offered per person/company attribute type (mirrors
 *  ATTRIBUTE_OPERATORS_BY_TYPE's shape; v1: date stays valueless-only,
 *  currency compares numerically like number). */
export const PERSON_COMPANY_ATTRIBUTE_OPERATORS_BY_TYPE: Record<
  PersonCompanyAttributeType,
  readonly ConditionOperator[]
> = {
  string: ['contains', 'not_contains', 'eq', 'neq', 'is_set', 'is_empty'],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'is_set', 'is_empty'],
  boolean: ['eq'],
  date: ['is_set', 'is_empty'],
  currency: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'is_set', 'is_empty'],
}

const PERSON_COMPANY_ATTRIBUTE_VALUE_KIND: Record<PersonCompanyAttributeType, ConditionValueKind> =
  {
    string: 'text',
    number: 'number',
    boolean: 'boolean',
    // Never actually rendered: date only ever offers valueless operators.
    date: 'text',
    currency: 'number',
  }

export function isPersonAttributeField(field: string): field is PersonAttributeConditionField {
  return (
    field.startsWith(PERSON_ATTRIBUTE_FIELD_PREFIX) &&
    field.length > PERSON_ATTRIBUTE_FIELD_PREFIX.length
  )
}
export function personAttributeKeyFromField(field: PersonAttributeConditionField): string {
  return field.slice(PERSON_ATTRIBUTE_FIELD_PREFIX.length)
}
export function personAttributeFieldForKey(key: string): PersonAttributeConditionField {
  return `${PERSON_ATTRIBUTE_FIELD_PREFIX}${key}` as PersonAttributeConditionField
}

export function isCompanyAttributeField(field: string): field is CompanyAttributeConditionField {
  return (
    field.startsWith(COMPANY_ATTRIBUTE_FIELD_PREFIX) &&
    field.length > COMPANY_ATTRIBUTE_FIELD_PREFIX.length
  )
}
export function companyAttributeKeyFromField(field: CompanyAttributeConditionField): string {
  return field.slice(COMPANY_ATTRIBUTE_FIELD_PREFIX.length)
}
export function companyAttributeFieldForKey(key: string): CompanyAttributeConditionField {
  return `${COMPANY_ATTRIBUTE_FIELD_PREFIX}${key}` as CompanyAttributeConditionField
}

/** Shared by the person/company attribute registry loaders — both
 *  (UserAttributeItem / CompanyAttributeItem) carry the same key/label/type
 *  shape, duck-typed so this module stays decoupled from the query layer's
 *  concrete types. */
export function toPersonCompanyAttributeFieldDefs(
  items: readonly { key: string; label: string; type: PersonCompanyAttributeType }[]
): ReadonlyMap<string, PersonCompanyAttributeFieldDef> {
  return new Map(items.map((d) => [d.key, { key: d.key, label: d.label, type: d.type }]))
}

export interface ResolvedConditionField {
  label: string
  kind: ConditionValueKind
  operators: readonly ConditionOperator[]
  options?: readonly { value: string; label: string }[]
  placeholder?: string
  /** A `conversation.attr.*` / `person.attr.*` / `company.attr.*` field with
   *  no matching live definition (archived or a key from before/after this
   *  workspace's current registry). Still editable — just degraded to a raw
   *  value input, never blocking. */
  unresolved?: boolean
}

/** Field metadata for the static catalogue and all three attribute-field
 *  groups, the single place the visual editor and the canvas/outline
 *  summaries resolve a field's label / operators / value options from.
 *  `teams` and `ticketTypes` fill in conversation.team's and ticket.type's
 *  options (id -> name, from the live team list / ticket-type registry) since
 *  they — unlike the rest of the static catalogue — have no fixed option
 *  set. */
const UNKNOWN_ATTRIBUTE_MESSAGE: MessageDescriptor = {
  id: 'admin.automation.graph.unknownAttribute',
  defaultMessage: 'Unknown attribute {key}',
}

/** A field's label, kind, operators and choices, worded in the page language. */
export function resolveConditionField(
  intl: IntlShape,
  field: ConditionField,
  attributes: ReadonlyMap<string, AttributeFieldDef> = new Map(),
  teams: ReadonlyMap<string, string> = new Map(),
  personAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map(),
  companyAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map(),
  ticketTypes: ReadonlyMap<string, string> = new Map()
): ResolvedConditionField {
  if (isAttributeField(field)) {
    const key = attributeKeyFromField(field)
    const def = attributes.get(key)
    if (!def) {
      return {
        label: intl.formatMessage(UNKNOWN_ATTRIBUTE_MESSAGE, { key }),
        kind: 'text',
        operators: ALL_OPERATORS,
        unresolved: true,
      }
    }
    return {
      label: def.label,
      kind: ATTRIBUTE_VALUE_KIND[def.fieldType],
      operators: ATTRIBUTE_OPERATORS_BY_TYPE[def.fieldType],
      options: def.options?.map((o) => ({ value: o.id, label: o.label })),
    }
  }
  if (isPersonAttributeField(field) || isCompanyAttributeField(field)) {
    const key = isPersonAttributeField(field)
      ? personAttributeKeyFromField(field)
      : companyAttributeKeyFromField(field)
    const def = (isPersonAttributeField(field) ? personAttributes : companyAttributes).get(key)
    if (!def) {
      return {
        label: intl.formatMessage(UNKNOWN_ATTRIBUTE_MESSAGE, { key }),
        kind: 'text',
        operators: ALL_OPERATORS,
        unresolved: true,
      }
    }
    return {
      label: def.label,
      kind: PERSON_COMPANY_ATTRIBUTE_VALUE_KIND[def.type],
      operators: PERSON_COMPANY_ATTRIBUTE_OPERATORS_BY_TYPE[def.type],
    }
  }
  const meta = CONDITION_FIELD_META[field]
  const liveOptions =
    field === 'conversation.team' ? teams : field === 'ticket.type' ? ticketTypes : null
  const options = liveOptions
    ? Array.from(liveOptions, ([value, label]) => ({ value, label }))
    : meta.options?.map((option) => {
        const message = CONDITION_OPTION_MESSAGES[`${field}:${option.value}`]
        return message ? { ...option, label: intl.formatMessage(message) } : option
      })
  const placeholder = CONDITION_PLACEHOLDER_MESSAGES[field as StaticConditionField]
  return {
    label: intl.formatMessage(CONDITION_FIELD_MESSAGES[field as StaticConditionField]),
    kind: meta.kind,
    operators: OPERATORS_BY_KIND[meta.kind],
    options,
    placeholder: placeholder ? intl.formatMessage(placeholder) : meta.placeholder,
  }
}

export const ACTION_MESSAGES: Record<ActionType, MessageDescriptor> = {
  assign_agent: {
    id: 'admin.automation.graph.action.assignAgent',
    defaultMessage: 'Assign to teammate',
  },
  assign_team: { id: 'admin.automation.graph.action.assignTeam', defaultMessage: 'Assign to team' },
  add_tag: { id: 'admin.automation.graph.action.addTag', defaultMessage: 'Add tag' },
  remove_tag: { id: 'admin.automation.graph.action.removeTag', defaultMessage: 'Remove tag' },
  set_priority: { id: 'admin.automation.graph.action.setPriority', defaultMessage: 'Set priority' },
  snooze: { id: 'admin.automation.graph.action.snooze', defaultMessage: 'Snooze' },
  close: { id: 'admin.automation.graph.action.close', defaultMessage: 'Close conversation' },
  // Mirrors `close` (no config — just the action kind) so a low-rating/
  // follow-up path can hand a closed conversation back to an active queue
  // (support platform's reopen action — see workflow.schemas.ts's action
  // union and this file's other `close` cases for the pattern this follows).
  reopen: { id: 'admin.automation.graph.action.reopen', defaultMessage: 'Reopen conversation' },
  apply_sla: { id: 'admin.automation.graph.action.applySla', defaultMessage: 'Apply SLA policy' },
  set_attribute: {
    id: 'admin.automation.graph.action.setAttribute',
    defaultMessage: 'Set attribute',
  },
  // Plain-text v1 internal note — see action.executor.ts's `add_note` doc.
  add_note: { id: 'admin.automation.graph.action.addNote', defaultMessage: 'Add internal note' },
  // Ticket actions (ticket-actions extension) — see action.executor.ts's
  // module doc for the resolve-the-linked-ticket policy both share.
  set_ticket_status: {
    id: 'admin.automation.graph.action.setTicketStatus',
    defaultMessage: 'Set ticket status',
  },
  set_ticket_due_date: {
    id: 'admin.automation.graph.action.setTicketDueDate',
    defaultMessage: 'Set ticket due date',
  },
  convert_to_ticket: {
    id: 'admin.automation.graph.action.convertToTicket',
    defaultMessage: 'Convert to ticket',
  },
  // A teammate who can see the linked ticket starts watching it.
  add_ticket_watcher: {
    id: 'admin.automation.graph.action.addTicketWatcher',
    defaultMessage: 'Add ticket watcher',
  },
  // Outbound POST of the event payload to a URL — see action.executor.ts's
  // `send_webhook` doc for the delivery + SSRF-guard policy.
  send_webhook: { id: 'admin.automation.graph.action.sendWebhook', defaultMessage: 'Send webhook' },
  // The status subject's actions (action.executor.ts's StatusWorkflowAction).
  notify_team: {
    id: 'automation.builder.status.action.notifyTeam',
    defaultMessage: 'Notify teammates',
  },
  post_to_chat: {
    id: 'automation.builder.status.action.postToChat',
    defaultMessage: 'Post to a chat channel',
  },
  post_status_incident: {
    id: 'automation.builder.status.action.postIncident',
    defaultMessage: 'Post the incident',
  },
  snooze_status_incident: {
    id: 'automation.builder.status.action.snoozeIncident',
    defaultMessage: 'Snooze the incident',
  },
  add_status_incident_update: {
    id: 'automation.builder.status.action.addUpdate',
    defaultMessage: 'Add an incident update',
  },
}

/** ACTION_MESSAGES in English, for callers with no page language. */
export const ACTION_LABELS: Record<ActionType, string> = englishLabels(ACTION_MESSAGES)
export const ACTION_TYPES = Object.keys(ACTION_LABELS) as ActionType[]

/** The actions a workflow on `triggerType` can hold: its subject's, and Post and
 *  Snooze only on "Monitor went down" (lib/shared/workflow-trigger-types.ts). */
export function actionTypesForTrigger(triggerType: string): ActionType[] {
  return ACTION_TYPES.filter((type) => actionFitsTrigger(triggerType, type))
}

/** Labels for the ticket status CATEGORY axis — shared by
 *  trigger-editor.tsx's ticketStatusCategory picker (a trigger setting, not a
 *  live status). Mirrors TICKET_STATUS_CATEGORIES (lib/shared/db-types); no
 *  existing client-side label map covers this axis (the admin ticket-status
 *  settings UI labels individual live statuses, not the coarser category). */
export const TICKET_STATUS_CATEGORY_LABELS: Record<TicketStatusCategory, string> = {
  open: 'Open',
  pending: 'Pending',
  closed: 'Closed',
}
export const TICKET_STATUS_CATEGORY_MESSAGES: Record<TicketStatusCategory, MessageDescriptor> = {
  open: { id: 'admin.automation.graph.ticketCategory.open', defaultMessage: 'Open' },
  pending: { id: 'admin.automation.graph.ticketCategory.pending', defaultMessage: 'Pending' },
  closed: { id: 'admin.automation.graph.ticketCategory.closed', defaultMessage: 'Closed' },
}
export const TICKET_STATUS_CATEGORY_TYPES = TICKET_STATUS_CATEGORIES

// ---------------------------------------------------------------------------
// Trigger / class / status catalogues (workflow-level, not step-level): the
// fullscreen builder's top bar + trigger inspector share these.
// ---------------------------------------------------------------------------

// The canonical list lives in lib/shared (importable from both client and
// server, same convention as routing.ts) since it's now also the server's
// authoring-validation source of truth (workflow.schemas.ts's triggerTypeSchema)
// — see that module for how it's kept in sync with the event bus.
export const TRIGGER_TYPES = DISPATCHABLE_TRIGGER_TYPES
export type TriggerType = (typeof TRIGGER_TYPES)[number]

export const TRIGGER_MESSAGES: Record<TriggerType, MessageDescriptor> = {
  'conversation.created': {
    id: 'admin.automation.graph.trigger.conversationCreated',
    defaultMessage: 'New conversation',
  },
  'message.created': {
    id: 'admin.automation.graph.trigger.messageCreated',
    defaultMessage: 'Message received',
  },
  'conversation.status_changed': {
    id: 'admin.automation.graph.trigger.conversationStatusChanged',
    defaultMessage: 'Status changed',
  },
  'conversation.assigned': {
    id: 'admin.automation.graph.trigger.conversationAssigned',
    defaultMessage: 'Assigned to team or agent',
  },
  'assistant.handed_off': {
    id: 'admin.automation.graph.trigger.assistantHandedOff',
    defaultMessage: 'AI agent handed off to a human',
  },
  'assistant.resolved': {
    id: 'admin.automation.graph.trigger.assistantResolved',
    defaultMessage: 'AI agent resolved the conversation',
  },
  'conversation.priority_changed': {
    id: 'admin.automation.graph.trigger.conversationPriorityChanged',
    defaultMessage: 'Priority changed',
  },
  'conversation.attribute_changed': {
    id: 'admin.automation.graph.trigger.conversationAttributeChanged',
    defaultMessage: 'Attribute changed',
  },
  'conversation.csat_submitted': {
    id: 'admin.automation.graph.trigger.conversationCsatSubmitted',
    defaultMessage: 'CSAT rating submitted',
  },
  'conversation.csat_changed': {
    id: 'admin.automation.graph.trigger.conversationCsatChanged',
    defaultMessage: 'CSAT rating changed',
  },
  'message.note_created': {
    id: 'admin.automation.graph.trigger.messageNoteCreated',
    defaultMessage: 'Internal note added',
  },
  'conversation.customer_unresponsive': {
    id: 'admin.automation.graph.trigger.conversationCustomerUnresponsive',
    defaultMessage: 'Customer stopped responding',
  },
  'conversation.teammate_unresponsive': {
    id: 'admin.automation.graph.trigger.conversationTeammateUnresponsive',
    defaultMessage: 'Teammate hasn’t responded',
  },
  'sla.approaching_breach': {
    id: 'admin.automation.graph.trigger.slaApproachingBreach',
    defaultMessage: 'SLA approaching breach',
  },
  'sla.breached': {
    id: 'admin.automation.graph.trigger.slaBreached',
    defaultMessage: 'SLA breached',
  },
  'ticket.created': {
    id: 'admin.automation.graph.trigger.ticketCreated',
    defaultMessage: 'Ticket created',
  },
  'ticket.status_changed': {
    id: 'admin.automation.graph.trigger.ticketStatusChanged',
    defaultMessage: 'Ticket status changed',
  },
  'ticket.due_changed': {
    id: 'admin.automation.graph.trigger.ticketDueChanged',
    defaultMessage: 'Ticket due date changed',
  },
  'ticket.due_soon': {
    id: 'admin.automation.graph.trigger.ticketDueSoon',
    defaultMessage: 'Ticket due soon',
  },
  'ticket.overdue': {
    id: 'admin.automation.graph.trigger.ticketOverdue',
    defaultMessage: 'Ticket overdue',
  },
}

/**
 * Every trigger a saved workflow may carry: the picker's triggers plus
 * page.visited, which the picker does not list but a workflow can still be
 * saved with.
 */
/** The status subject's triggers. */
export const STATUS_TRIGGER_MESSAGES: Record<StatusTriggerType, MessageDescriptor> = {
  'status.monitor_down': {
    id: 'automation.builder.status.trigger.monitorDown',
    defaultMessage: 'Monitor went down',
  },
  'status.monitor_up': {
    id: 'automation.builder.status.trigger.monitorUp',
    defaultMessage: 'Monitor recovered',
  },
  'status.incident_posted': {
    id: 'automation.builder.status.trigger.incidentPosted',
    defaultMessage: 'Incident posted',
  },
  'status.incident_resolved': {
    id: 'automation.builder.status.trigger.incidentResolved',
    defaultMessage: 'Incident resolved',
  },
}

export const AUTHORABLE_TRIGGER_MESSAGES: Record<AuthorableTriggerType, MessageDescriptor> = {
  ...TRIGGER_MESSAGES,
  ...STATUS_TRIGGER_MESSAGES,
  'page.visited': {
    id: 'admin.automation.graph.trigger.pageVisited',
    defaultMessage: 'Visitor viewed a page',
  },
}

/** TRIGGER_MESSAGES in English, for callers with no page language. */
export const TRIGGER_LABELS: Record<TriggerType, string> = englishLabels(TRIGGER_MESSAGES)

const AUTHORABLE_TRIGGER_LABELS: Record<AuthorableTriggerType, string> = englishLabels(
  AUTHORABLE_TRIGGER_MESSAGES
)

/** The two timer-driven unresponsive triggers (support platform §4.6) — the
 *  ONE trigger-editor addition this pair owns: an `inactivityMinutes` control
 *  (see workflow.schemas.ts's triggerSettingsSchema) shown only for these.
 *  Exported so trigger-editor.tsx can gate its control without re-deriving
 *  the pair inline. */
export const UNRESPONSIVE_TRIGGER_TYPES = [
  'conversation.customer_unresponsive',
  'conversation.teammate_unresponsive',
] as const

/** Extra guidance shown under the trigger picker for a trigger whose firing
 *  condition isn't self-explanatory from its label alone. Sparse by design —
 *  most triggers need none. */
export const TRIGGER_DESCRIPTION_MESSAGES: Partial<Record<TriggerType, MessageDescriptor>> = {
  'conversation.attribute_changed': {
    id: 'admin.automation.graph.triggerHint.attributeChanged',
    defaultMessage:
      'Runs when an attribute is set or changed by AI or a teammate. Pair it with a {field} condition or branch to react to the value.',
  },
  'conversation.customer_unresponsive': {
    id: 'admin.automation.graph.triggerHint.customerUnresponsive',
    defaultMessage:
      'Runs once when the customer has been silent for the configured time after the last teammate or AI reply. Never fires on a closed or snoozed conversation.',
  },
  'conversation.teammate_unresponsive': {
    id: 'admin.automation.graph.triggerHint.teammateUnresponsive',
    defaultMessage:
      'Runs once when no teammate has replied for the configured time after the customer’s last message. Never fires on a closed or snoozed conversation.',
  },
  'sla.approaching_breach': {
    id: 'admin.automation.graph.triggerHint.slaApproaching',
    defaultMessage:
      'Runs once when an applied SLA’s first response, next response, time to close, or linked ticket’s time to resolve clock enters its lead window. Set the lead time below.',
  },
  'sla.breached': {
    id: 'admin.automation.graph.triggerHint.slaBreached',
    defaultMessage:
      'Runs once when an applied SLA’s first response, next response, time to close, or linked ticket’s time to resolve clock passes its due date with nothing settling it.',
  },
  'ticket.created': {
    id: 'admin.automation.graph.triggerHint.ticketCreated',
    defaultMessage:
      'Only fires for a ticket that has a linked conversation. A standalone ticket with no linked conversation never triggers this.',
  },
  'ticket.status_changed': {
    id: 'admin.automation.graph.triggerHint.ticketStatusChanged',
    defaultMessage:
      'Only fires for a ticket that has a linked conversation. Optionally restrict it to when the ticket enters a specific status category below.',
  },
  'ticket.due_changed': {
    id: 'admin.automation.graph.triggerHint.ticketDueChanged',
    defaultMessage:
      'Runs when a teammate or integration sets, moves, or clears a ticket’s due date. Only fires for a ticket linked to a customer conversation.',
  },
  'ticket.due_soon': {
    id: 'admin.automation.graph.triggerHint.ticketDueSoon',
    defaultMessage:
      'Runs once when an open ticket’s due date is less than 24 hours away. Only fires for a ticket linked to a customer conversation.',
  },
  'ticket.overdue': {
    id: 'admin.automation.graph.triggerHint.ticketOverdue',
    defaultMessage:
      'Runs once when an open ticket’s due date passes. Only fires for a ticket linked to a customer conversation.',
  },
}

/** The status subject's triggers, in English (the trigger editor words them
 *  in the reader's language). */
export const STATUS_TRIGGER_LABELS: Record<StatusTriggerType, string> =
  englishLabels(STATUS_TRIGGER_MESSAGES)
export { STATUS_TRIGGER_TYPES }

/** Trigger label for a stored triggerType, tolerant of an unknown/legacy value. */
export function triggerLabel(triggerType: string): string {
  return (
    (AUTHORABLE_TRIGGER_LABELS as Record<string, string | undefined>)[triggerType] ?? triggerType
  )
}

/**
 * Trigger types whose dispatched event actually carries a `message` (mirrors
 * event-trigger.ts's eventToWorkflowTrigger switch: EVERY case there sets
 * `message: null` except message.created/message.note_created, which set
 * `message: { body, senderType }`). Re-declared here rather than imported —
 * event-trigger.ts is server-only — the same client-safe-literal boundary
 * ATTRIBUTE_FIELD_PREFIX/PERSON_ATTRIBUTE_FIELD_PREFIX above already use for
 * a server module's runtime shape. A future trigger case added there without
 * updating this set only degrades this authoring warning (a message.* rule
 * that's actually reachable would wrongly still warn, or vice versa) — the
 * dispatch itself is unaffected either way.
 */
export const MESSAGE_CARRYING_TRIGGER_TYPES: readonly TriggerType[] = [
  'message.created',
  'message.note_created',
]

/** True when `condition` (a leaf or an all/any group, recursively) has any
 *  leaf on a `message.*` field — used by audienceUnreachableFieldWarning
 *  below. */
export function conditionReferencesMessageField(condition: GraphCondition | undefined): boolean {
  if (!condition) return false
  if ('field' in condition) return condition.field.startsWith('message.')
  const children = [...(condition.all ?? []), ...(condition.any ?? [])]
  return children.some(conditionReferencesMessageField)
}

/**
 * Non-blocking authoring warning (support platform §4.6): a trigger's
 * Audience references a `message.*` field (message.body / message.sender)
 * while the selected trigger's event never carries a message — every trigger
 * except message.created/message.note_created (MESSAGE_CARRYING_TRIGGER_TYPES
 * above). resolveField (condition.evaluator.ts) reads an absent `message` as
 * MISSING for any op except is_empty, so the rule silently never matches —
 * the audience quietly excludes every conversation instead of erroring. This
 * is a WARNING, not a save-blocking error (mirrors draftIssues' `blocking` vs
 * `count` split): the trigger might change later, or the rule might be
 * authored ahead of a trigger switch — so it's surfaced next to the Audience
 * editor (trigger-editor.tsx) rather than gating Set Live.
 */
export function audienceUnreachableFieldWarning(
  intl: IntlShape,
  triggerType: string,
  audience: GraphCondition | undefined
): string | null {
  if (!audience) return null
  if (MESSAGE_CARRYING_TRIGGER_TYPES.includes(triggerType as TriggerType)) return null
  if (!conditionReferencesMessageField(audience)) return null
  return intl.formatMessage(
    {
      id: 'admin.automation.graph.audienceNeverMatches',
      defaultMessage:
        'This audience checks the message, but “{trigger}” never carries one, so it will never match.',
    },
    { trigger: triggerText(intl, triggerType) }
  )
}

/** A stored trigger type's label in the page language; an unknown one shows as stored. */
export function triggerText(
  intl: IntlShape,
  triggerType: string,
  settings?: Record<string, unknown>
): string {
  const message = (AUTHORABLE_TRIGGER_MESSAGES as Record<string, MessageDescriptor | undefined>)[
    triggerType
  ]
  const label = message ? intl.formatMessage(message) : triggerType
  if (settings && (UNRESPONSIVE_TRIGGER_TYPES as readonly string[]).includes(triggerType)) {
    const minutes =
      sanitizeInactivityMinutes(settings.inactivityMinutes) ?? DEFAULT_INACTIVITY_MINUTES
    return [label, durationPhrase(intl, minutes * 60)].join(' · ')
  }
  return label
}

export const WORKFLOW_CLASSES = ['customer_facing', 'background'] as const
export type WorkflowClassValue = (typeof WORKFLOW_CLASSES)[number]

/** A workflow class's name, run mode and explanation, in the page language. */
export const WORKFLOW_CLASS_MESSAGES: Record<
  WorkflowClassValue,
  { label: MessageDescriptor; mode: MessageDescriptor; description: MessageDescriptor }
> = {
  customer_facing: {
    label: { id: 'automation.workflows.customerFacing', defaultMessage: 'Customer-facing' },
    mode: { id: 'admin.automation.graph.class.exclusive', defaultMessage: 'exclusive' },
    description: {
      id: 'admin.automation.graph.class.customerFacingDescription',
      defaultMessage: 'Exclusive: only one customer-facing workflow runs per conversation.',
    },
  },
  background: {
    label: { id: 'automation.workflows.background', defaultMessage: 'Background' },
    mode: { id: 'admin.automation.graph.class.parallel', defaultMessage: 'parallel' },
    description: {
      id: 'admin.automation.graph.class.backgroundDescription',
      defaultMessage: 'Parallel: runs silently alongside other workflows.',
    },
  },
}

export const WORKFLOW_STATUSES = ['draft', 'live', 'paused'] as const
export type WorkflowStatusValue = (typeof WORKFLOW_STATUSES)[number]

/** The channel checkboxes offered under a trigger (mirrors "conversation.channel"). */
export const TRIGGER_CHANNELS = CONDITION_FIELD_META['conversation.channel'].options!

// ---------------------------------------------------------------------------
// Frequency cap: the trigger's per-person run limit (mirrors workflow.schemas.ts's
// frequencyCapSchema — see dispatcher.guards.ts's frequencyCapAllows for what
// actually enforces it). "No limit" is the absence of the key, not a stored
// 'unlimited' value; the two read identically to the guard, but the editor
// drops the key entirely rather than writing back a no-op value.
// ---------------------------------------------------------------------------

export type FrequencyCapType = FrequencyCap['type']

export const FREQUENCY_CAP_MESSAGES: Record<FrequencyCapType, MessageDescriptor> = {
  unlimited: { id: 'admin.automation.graph.frequencyCap.unlimited', defaultMessage: 'No limit' },
  once: { id: 'admin.automation.graph.frequencyCap.once', defaultMessage: 'Once per user' },
  once_per_days: {
    id: 'admin.automation.graph.frequencyCap.oncePerDays',
    defaultMessage: 'Once per user, every N days',
  },
  n_total: {
    id: 'admin.automation.graph.frequencyCap.nTotal',
    defaultMessage: 'At most N times per user',
  },
}
/** FREQUENCY_CAP_MESSAGES in English, for callers with no page language. */
export const FREQUENCY_CAP_LABELS: Record<FrequencyCapType, string> =
  englishLabels(FREQUENCY_CAP_MESSAGES)
export const FREQUENCY_CAP_TYPES = Object.keys(FREQUENCY_CAP_LABELS) as FrequencyCapType[]

/** A fresh cap of the given type with an editable default count/window. */
export function defaultFrequencyCap(type: FrequencyCapType): FrequencyCap {
  switch (type) {
    case 'unlimited':
    case 'once':
      return { type }
    case 'once_per_days':
      return { type, days: 30 }
    case 'n_total':
      return { type, count: 3 }
  }
}

/** A stored `frequencyCap` too malformed to parse (any non-UI writer: a raw
 *  API/import payload, a value predating a bounds tightening) reads as "No
 *  limit" rather than blocking every future save. See toTriggerSettingsDraft
 *  in use-workflow-builder.ts, which sanitizes it on load so the very next
 *  edit to trigger settings writes back a clean shape. */
export function sanitizeFrequencyCap(raw: unknown): FrequencyCap | undefined {
  if (raw === undefined) return undefined
  if (!isRecord(raw) || typeof raw.type !== 'string') return undefined
  const type = raw.type as FrequencyCapType
  switch (type) {
    case 'unlimited':
    case 'once':
      return { type }
    case 'once_per_days':
      return typeof raw.days === 'number' &&
        Number.isInteger(raw.days) &&
        raw.days >= 1 &&
        raw.days <= MAX_FREQUENCY_CAP_DAYS
        ? { type, days: raw.days }
        : undefined
    case 'n_total':
      return typeof raw.count === 'number' &&
        Number.isInteger(raw.count) &&
        raw.count >= 1 &&
        raw.count <= MAX_FREQUENCY_CAP_COUNT
        ? { type, count: raw.count }
        : undefined
    default:
      return undefined
  }
}

export function frequencyCapSummary(intl: IntlShape, cap: FrequencyCap | undefined): string {
  if (!cap || cap.type === 'unlimited') return intl.formatMessage(FREQUENCY_CAP_MESSAGES.unlimited)
  switch (cap.type) {
    case 'once':
      return intl.formatMessage(FREQUENCY_CAP_MESSAGES.once)
    case 'once_per_days':
      return intl.formatMessage(
        {
          id: 'admin.automation.graph.frequencyCap.oncePerDaysSummary',
          defaultMessage:
            '{days, plural, one {Once per user, every # day} other {Once per user, every # days}}',
        },
        { days: cap.days }
      )
    case 'n_total':
      return intl.formatMessage(
        {
          id: 'admin.automation.graph.frequencyCap.nTotalSummary',
          defaultMessage:
            '{count, plural, one {At most # time per user} other {At most # times per user}}',
        },
        { count: cap.count }
      )
  }
}

/** A stored `inactivityMinutes` too malformed to parse (out of bounds, not an
 *  integer, a non-UI writer) reads as `undefined` rather than blocking every
 *  future save — the same "sanitize down to unconfigured" pattern
 *  sanitizeFrequencyCap uses. The trigger-editor's own read then falls back
 *  to DEFAULT_INACTIVITY_MINUTES, matching workflow-sweep.ts's reader. Both
 *  this and sanitizeBreachLeadMinutes below delegate to workflow.schemas.ts's
 *  parseInactivityMinutes/parseBreachLeadMinutes — the SAME bounded-int
 *  predicate (derived from triggerSettingsSchema) the server-side sweep
 *  reader uses, so client and server can never drift on what counts as a
 *  valid value. */
export function sanitizeInactivityMinutes(raw: unknown): number | undefined {
  return parseInactivityMinutes(raw)
}

/** Mirrors sanitizeInactivityMinutes for `breachLeadMinutes`. */
export function sanitizeBreachLeadMinutes(raw: unknown): number | undefined {
  return parseBreachLeadMinutes(raw)
}

// ---------------------------------------------------------------------------
// Send window: the trigger's restriction to inside/outside office hours
// (mirrors workflow.schemas.ts's sendWindowSchema — see dispatcher.guards.ts's
// sendWindowAllows for what actually enforces it). 'any' is never written
// back, same "absence reads identically to the no-op value" convention
// frequencyCap's 'unlimited' already uses.
// ---------------------------------------------------------------------------

export const SEND_WINDOW_MESSAGES: Record<SendWindow, MessageDescriptor> = {
  any: { id: 'admin.automation.graph.sendWindow.any', defaultMessage: 'Any time' },
  inside_office_hours: {
    id: 'admin.automation.graph.sendWindow.inside',
    defaultMessage: 'Only inside office hours',
  },
  outside_office_hours: {
    id: 'admin.automation.graph.sendWindow.outside',
    defaultMessage: 'Only outside office hours',
  },
}
/** SEND_WINDOW_MESSAGES in English, for callers with no page language. */
export const SEND_WINDOW_LABELS: Record<SendWindow, string> = englishLabels(SEND_WINDOW_MESSAGES)
export const SEND_WINDOW_TYPES = Object.keys(SEND_WINDOW_LABELS) as SendWindow[]

/** A stored `sendWindow` too malformed to parse reads as "Any time" rather
 *  than blocking every future save — same fallback rationale as
 *  sanitizeFrequencyCap below. */
export function sanitizeSendWindow(raw: unknown): SendWindow | undefined {
  return raw === 'inside_office_hours' || raw === 'outside_office_hours' ? raw : undefined
}

export function sendWindowSummary(intl: IntlShape, sendWindow: SendWindow | undefined): string {
  return intl.formatMessage(SEND_WINDOW_MESSAGES[sendWindow ?? 'any'])
}

/** A stored `audience` too malformed to be a condition (see
 *  validateCondition below — the same structural check validateGraph runs
 *  for every graph condition node) reads as "no audience" rather than
 *  blocking every future save, mirroring sanitizeFrequencyCap/
 *  sanitizeSendWindow's fallback rationale. Unlike those two, a well-formed
 *  audience is returned AS-IS (not re-typed) — RuleGroupBuilder decodes it
 *  itself via conditionToGroupDraft, same as any other condition. */
export function sanitizeAudience(raw: unknown): GraphCondition | undefined {
  if (raw === undefined) return undefined
  return validateCondition(raw, 'audience') === null ? (raw as GraphCondition) : undefined
}

/** A fresh action of the given type with editable defaults. */
export function defaultAction(type: ActionType): GraphAction {
  switch (type) {
    case 'assign_agent':
      return { type, principalId: '' }
    case 'assign_team':
      return { type, teamId: '' }
    case 'add_tag':
      return { type, tagId: '' }
    case 'remove_tag':
      return { type, tagId: '' }
    case 'set_priority':
      return { type, priority: 'medium' }
    case 'snooze':
      return { type, untilIso: null }
    case 'close':
      return { type }
    case 'reopen':
      return { type }
    case 'apply_sla':
      return { type, policyId: '' }
    case 'set_attribute':
      return { type, key: '', value: '' }
    case 'add_note':
      return { type, body: '' }
    case 'set_ticket_status':
      return { type, statusId: '' }
    case 'set_ticket_due_date':
      return { type, seconds: 86400 }
    case 'convert_to_ticket':
      return { type }
    case 'add_ticket_watcher':
      return { type, principalId: '' }
    case 'send_webhook':
      return { type, url: '' }
    case 'notify_team':
      return { type, principalIds: [] }
    case 'post_to_chat':
      return { type, integrationId: '', channelId: '' }
    case 'post_status_incident':
      return { type }
    case 'snooze_status_incident':
      return { type, minutes: 30 }
    case 'add_status_incident_update':
      return { type, body: '', status: 'identified', notifySubscribers: true }
  }
}

/** Accepts the static catalogue and all three dynamic attribute prefixes
 *  (`conversation.attr.<key>`, `person.attr.<key>`, `company.attr.<key>`) —
 *  an unknown/archived key still passes (see resolveConditionField's
 *  "unresolved" fallback); only the shape of the field string is checked
 *  here, same as the server's authoring schema. */
export function isConditionField(v: unknown): v is ConditionField {
  return (
    typeof v === 'string' &&
    (v in CONDITION_FIELD_META ||
      isAttributeField(v) ||
      isPersonAttributeField(v) ||
      isCompanyAttributeField(v))
  )
}
function isOperator(v: unknown): v is ConditionOperator {
  return typeof v === 'string' && v in OPERATOR_LABELS
}
function isActionType(v: unknown): v is ActionType {
  return typeof v === 'string' && v in ACTION_LABELS
}
function isPriority(v: unknown): v is Priority {
  return typeof v === 'string' && v in PRIORITY_LABELS
}

// ---------------------------------------------------------------------------
// The canvas tree: what the auto-layout renders. A path is a top-to-bottom
// list of steps; a branch step splits into labeled paths and is always the
// LAST step of its path (insertStep maintains the invariant).
// ---------------------------------------------------------------------------

export interface BranchPath {
  key: string
  otherwise?: true
  condition: GraphCondition
  steps: TreeStep[]
}

/** A labeled outgoing path shared by every conversational-block kind that
 *  "spawns paths via edges" the way a branch node does (task's framing):
 *  reply_buttons (one path per button key), request_csat (one path per wired
 *  rating digit), and let_assistant_answer (its fixed default/escalated
 *  pair). Unlike BranchPath, a KeyedPath carries no condition — routing is by
 *  exact key match against the customer's structured reply (button key,
 *  rating digit) or is fixed (let_assistant_answer), never evaluated. See
 *  graph.ts's resume-path comment for how the server walker matches each. */
export interface KeyedPath {
  key: string
  label: string
  steps: TreeStep[]
}

export type TreeStep =
  | { id: string; kind: 'action'; action: GraphAction }
  | { id: string; kind: 'condition'; condition: GraphCondition }
  | { id: string; kind: 'wait'; seconds: number }
  | { id: string; kind: 'branch'; paths: BranchPath[] }
  // ── Conversational block kinds (Phase C, slice C-5) ───────────────────────
  | { id: string; kind: 'message'; body: BlockBody }
  | { id: string; kind: 'send_ticket_form'; body: BlockBody; askDueDate?: boolean }
  | { id: string; kind: 'show_reply_time' }
  | { id: string; kind: 'disable_composer' }
  | {
      id: string
      kind: 'collect_data'
      body: BlockBody
      attributeKey: string
      fieldType: CollectFieldType
      options?: GraphAttributeOption[]
      required: boolean
    }
  | { id: string; kind: 'collect_reply'; body: BlockBody; attributeKey: string }
  /** paths: exactly LET_ASSISTANT_DEFAULT_KEY + LET_ASSISTANT_ESCALATED_KEY,
   *  always both present (not user add/remove/reorderable — see the
   *  let-assistant editor). instructions (Phase C, slice C-6) mirror the
   *  server node's own optional field. */
  | {
      id: string
      kind: 'let_assistant_answer'
      instructions?: string
      paths: KeyedPath[]
    }
  | { id: string; kind: 'reply_buttons'; body: BlockBody; allowTyping: boolean; paths: KeyedPath[] }
  | {
      id: string
      kind: 'request_csat'
      body: BlockBody
      allowTypingInterrupt: boolean
      commentPrompt?: string
      /** Zero or more wired rating digits ('1'..'5'); a rating with no path
       *  just records and ends the run there (see graph.ts's request_csat
       *  resume case — no matching branch edge is a valid, terminal outcome). */
      paths: KeyedPath[]
    }

export interface WorkflowTree {
  triggerId: string
  steps: TreeStep[]
}

/**
 * The labeled paths a step "spawns via edges" (branch keys), normalized to
 * one shape regardless of kind — branch's own BranchPath (label reads as its
 * key, since a rule pill's name IS the key there), reply_buttons/
 * request_csat/let_assistant_answer's native KeyedPath. Null for every other
 * kind (nothing to fan out). Shared by the tree-editing helpers below and the
 * step-list walk (tree-walk.ts), which both need to walk every
 * fan-out kind the same way instead of hand-copying a `kind === 'branch'`
 * special case per call site.
 */
export function stepPaths(step: TreeStep): KeyedPath[] | null {
  switch (step.kind) {
    case 'branch':
      return step.paths.map((p) => ({ key: p.key, label: p.key, steps: p.steps }))
    case 'reply_buttons':
    case 'request_csat':
    case 'let_assistant_answer':
      return step.paths.length > 0 ? step.paths : null
    default:
      return null
  }
}

/** Write a fan-out step's named path back with new `steps`, preserving every
 *  other field (a branch path's condition, a button's label, ...). Paired
 *  with stepPaths for the tree-editing helpers' read/modify/write cycle. */
function withPathSteps(step: TreeStep, key: string, steps: TreeStep[]): TreeStep {
  switch (step.kind) {
    case 'branch':
      return { ...step, paths: step.paths.map((p) => (p.key === key ? { ...p, steps } : p)) }
    case 'reply_buttons':
    case 'request_csat':
    case 'let_assistant_answer':
      return { ...step, paths: step.paths.map((p) => (p.key === key ? { ...p, steps } : p)) }
    default:
      return step
  }
}

export function newTree(): WorkflowTree {
  return { triggerId: 'trigger', steps: [] }
}

function collectIds(steps: TreeStep[], into: Set<string>): void {
  for (const step of steps) {
    into.add(step.id)
    const paths = stepPaths(step)
    if (paths) for (const p of paths) collectIds(p.steps, into)
  }
}

/** A readable id ("wait-2") that is unique across the whole tree. */
export function freshStepId(tree: WorkflowTree, kind: TreeStep['kind']): string {
  const used = new Set<string>([tree.triggerId])
  collectIds(tree.steps, used)
  let n = 1
  while (used.has(`${kind}-${n}`)) n++
  return `${kind}-${n}`
}

/** A fresh step of the given kind with a tree-unique id. `intl` words a new
 *  branch's path names. `actionType` picks the initial action for an 'action' step (the step palette inserts a
 *  specific type directly, e.g. "Apply SLA policy" rather than a generic
 *  action the editor then has to be switched away from). */
export function createStep(
  tree: WorkflowTree,
  kind: TreeStep['kind'],
  intl: IntlShape,
  actionType?: ActionType
): TreeStep {
  const id = freshStepId(tree, kind)
  switch (kind) {
    case 'action':
      return { id, kind, action: defaultAction(actionType ?? 'assign_agent') }
    case 'condition':
      return { id, kind, condition: {} }
    case 'branch':
      return {
        id,
        kind,
        paths: [
          { key: branchPathName(intl, 1), condition: {}, steps: [] },
          { key: intl.formatMessage(M.otherwise), otherwise: true, condition: {}, steps: [] },
        ],
      }
    case 'wait':
      return { id, kind, seconds: 3600 }
    // ── Conversational block kinds (Phase C, slice C-5) ───────────────────
    case 'message':
      return { id, kind, body: EMPTY_BLOCK_BODY }
    case 'send_ticket_form':
      return { id, kind, body: EMPTY_BLOCK_BODY }
    case 'show_reply_time':
      return { id, kind }
    case 'disable_composer':
      return { id, kind }
    case 'collect_data':
      return {
        id,
        kind,
        body: EMPTY_BLOCK_BODY,
        attributeKey: '',
        fieldType: 'text',
        required: false,
      }
    case 'collect_reply':
      return { id, kind, body: EMPTY_BLOCK_BODY, attributeKey: '' }
    case 'let_assistant_answer':
      return {
        id,
        kind,
        paths: [
          { key: LET_ASSISTANT_DEFAULT_KEY, label: 'Continues', steps: [] },
          { key: LET_ASSISTANT_ESCALATED_KEY, label: 'If escalated to a human', steps: [] },
        ],
      }
    case 'reply_buttons':
      return {
        id,
        kind,
        body: EMPTY_BLOCK_BODY,
        allowTyping: false,
        paths: [
          { key: 'option_1', label: 'Option 1', steps: [] },
          { key: 'option_2', label: 'Option 2', steps: [] },
        ],
      }
    case 'request_csat':
      // Starts with no wired rating paths (not one per digit): request_csat
      // has no declared-keys field on the node (unlike reply_buttons'
      // `options` or branch's `branches`), so a wired-but-empty path has no
      // edge to survive a JSON-mode round-trip on — see this module's
      // round-trip test for request_csat. Defaulting to zero avoids handing
      // the admin 5 paths that would silently vanish before they've added a
      // step to any of them; the CSAT editor's "Add path for rating N" wires
      // them in one at a time instead.
      return {
        id,
        kind,
        body: EMPTY_BLOCK_BODY,
        allowTypingInterrupt: true,
        paths: [],
      }
  }
}

/**
 * Insert a step at `index`. Inserting a branch (or any other fan-out kind —
 * reply_buttons/request_csat/let_assistant_answer) splits the path: the
 * steps after the insertion point move into the new step's first declared
 * path, so no step ever follows a fan-out step within one lane.
 */
export function insertStep(steps: TreeStep[], index: number, step: TreeStep): TreeStep[] {
  const head = steps.slice(0, index)
  const tail = steps.slice(index)
  if (tail.length === 0) return [...head, step, ...tail]
  const paths = stepPaths(step)
  if (!paths || !paths[0]) return [...head, step, ...tail]
  const merged = withPathSteps(step, paths[0].key, [...paths[0].steps, ...tail])
  return [...head, merged]
}

/** Steps in a subtree, for "this deletes N steps" confirmations. */
export function countSteps(steps: TreeStep[]): number {
  let n = 0
  for (const step of steps) {
    n++
    const paths = stepPaths(step)
    if (paths) for (const p of paths) n += countSteps(p.steps)
  }
  return n
}

// ---------------------------------------------------------------------------
// Graph validation. Mirrors workflowGraphSchema (the server re-validates on
// save either way); errors aim to be actionable, not zod-shaped.
// ---------------------------------------------------------------------------

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
const nonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0

/** Lenient URL check for builder-side messages; the server's send_webhook
 *  schema enforces the strict `.url()` on save. */
const isLikelyUrl = (v: unknown): v is string => {
  if (typeof v !== 'string' || v.length === 0) return false
  try {
    return new URL(v).protocol === 'https:'
  } catch {
    return false
  }
}

/** Shared send_webhook "needs a URL" phrase (used by validateAction + actionIssue). */
const WEBHOOK_URL_HINT = 'a valid HTTPS webhook URL'

// Mirrors z.string().datetime(): UTC, seconds required, optional fraction.
const isUtcTimestamp = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(v) &&
  !Number.isNaN(Date.parse(v))

function validateCondition(v: unknown, where: string): string | null {
  if (!isRecord(v)) return `${where}: a condition must be an object`
  if ('field' in v) {
    if (!isConditionField(v.field)) return `${where}: unknown condition field "${String(v.field)}"`
    if (!isOperator(v.op)) return `${where}: unknown operator "${String(v.op)}"`
    return null
  }
  for (const key of Object.keys(v)) {
    if (key !== 'all' && key !== 'any')
      return `${where}: unexpected key "${key}" in a condition group`
  }
  for (const key of ['all', 'any'] as const) {
    const list = v[key]
    if (list === undefined) continue
    if (!Array.isArray(list)) return `${where}: "${key}" must be an array of conditions`
    for (let i = 0; i < list.length; i++) {
      const err = validateCondition(list[i], `${where}.${key}[${i}]`)
      if (err) return err
    }
  }
  return null
}

/** Shallow check that a body value is at least shaped like a TipTap doc (has
 *  a `type`) — mirrors the server's blockBodySchema CALIBRATION: catching a
 *  shape the interpolator/walker can't make sense of, not a full recursive
 *  mirror (the server re-validates the whole tree on save either way). */
function validateBlockBody(v: unknown, where: string): string | null {
  return isRecord(v) && nonEmptyString(v.type) ? null : `${where}: the message needs content`
}

function validateAction(v: unknown, where: string): string | null {
  if (!isRecord(v)) return `${where}: the action must be an object`
  if (!isActionType(v.type)) return `${where}: unknown action "${String(v.type)}"`
  switch (v.type) {
    case 'assign_agent':
      return nonEmptyString(v.principalId) ? null : `${where}: choose a teammate to assign`
    case 'assign_team':
      return nonEmptyString(v.teamId) ? null : `${where}: choose a team to assign`
    case 'add_tag':
    case 'remove_tag':
      return nonEmptyString(v.tagId) ? null : `${where}: choose a tag`
    case 'set_priority':
      return isPriority(v.priority) ? null : `${where}: pick a priority`
    case 'snooze':
      // Relative (seconds) or legacy absolute (untilIso, a UTC timestamp, or
      // null for "until they reply") — see workflow.schemas.ts's
      // snoozeActionSchema union. Only a sanity check here (a whole,
      // non-negative number of seconds); the server bounds it by
      // MAX_WAIT_SECONDS on save, same as the wait step's "seconds" below.
      if ('seconds' in v) {
        return typeof v.seconds === 'number' && Number.isInteger(v.seconds) && v.seconds >= 0
          ? null
          : `${where}: snooze duration must be a whole number of seconds (0 or more)`
      }
      return v.untilIso === null || isUtcTimestamp(v.untilIso)
        ? null
        : `${where}: snooze needs a UTC timestamp (e.g. 2026-08-01T09:00:00Z) or null`
    case 'close':
    case 'reopen':
      return null
    case 'apply_sla':
      return nonEmptyString(v.policyId) ? null : `${where}: enter an SLA policy id`
    case 'set_attribute':
      return nonEmptyString(v.key) ? null : `${where}: enter an attribute key`
    case 'add_note':
      return nonEmptyString(v.body) ? null : `${where}: write the note`
    case 'set_ticket_status':
      return nonEmptyString(v.statusId) ? null : `${where}: choose a ticket status`
    case 'set_ticket_due_date':
      // Relative (seconds) or absolute (dueAtIso, a UTC timestamp, or null to
      // clear) — see workflow.schemas.ts's setTicketDueDateActionSchema. The
      // server bounds seconds by MAX_DUE_OFFSET_SECONDS on save.
      if ('seconds' in v) {
        return typeof v.seconds === 'number' && Number.isInteger(v.seconds) && v.seconds >= 60
          ? null
          : `${where}: the due date offset must be a whole number of seconds (60 or more)`
      }
      return v.dueAtIso === null || isUtcTimestamp(v.dueAtIso)
        ? null
        : `${where}: the due date needs a UTC timestamp (e.g. 2026-08-01T09:00:00Z) or null`
    case 'add_ticket_watcher':
      return nonEmptyString(v.principalId) ? null : `${where}: choose a teammate to add`
    case 'convert_to_ticket':
      return null
    case 'send_webhook':
      return isLikelyUrl(v.url) ? null : `${where}: enter ${WEBHOOK_URL_HINT}`
    case 'notify_team':
      return Array.isArray(v.principalIds) && v.principalIds.length > 0
        ? null
        : `${where}: choose who to notify`
    case 'post_to_chat':
      return nonEmptyString(v.integrationId) && nonEmptyString(v.channelId)
        ? null
        : `${where}: choose a chat channel`
    case 'post_status_incident':
      return null
    case 'snooze_status_incident':
      return typeof v.minutes === 'number' && Number.isInteger(v.minutes) && v.minutes >= 5
        ? null
        : `${where}: snooze for at least 5 minutes`
    case 'add_status_incident_update':
      return nonEmptyString(v.body) ? null : `${where}: write the update`
  }
}

/** Structural validation of an unknown value as a workflow graph. Mirrors
 *  workflowGraphSchema's superRefine cross-node checks too (duplicate node
 *  ids, an edge referencing a missing node, an edge's branch key the node
 *  doesn't declare, a wait past MAX_WAIT_SECONDS): the server re-validates on
 *  save either way, but without these here a JSON-mode graph hitting one of
 *  them would only fail as a bare server 400 instead of a readable message. */
export function validateGraph(input: unknown): Result<WorkflowGraphJson> {
  if (!isRecord(input)) return fail('The graph must be an object with "nodes" and "edges"')
  const { nodes, edges } = input
  if (!Array.isArray(nodes)) return fail('"nodes" must be an array')
  if (!Array.isArray(edges)) return fail('"edges" must be an array')
  if (nodes.length > 200) return fail('A workflow can have at most 200 steps')
  if (edges.length > 400) return fail('A workflow can have at most 400 connections')

  const nodeIds = new Set<string>()
  const branchKeysByNodeId = new Map<string, Set<string>>()

  for (let i = 0; i < nodes.length; i++) {
    const node: unknown = nodes[i]
    if (!isRecord(node)) return fail(`nodes[${i}] must be an object`)
    if (!nonEmptyString(node.id)) return fail(`nodes[${i}] needs a non-empty string id`)
    if (nodeIds.has(node.id)) return fail(duplicateStepIdMessage(node.id))
    nodeIds.add(node.id)
    const where = `Step "${node.id}"`
    switch (node.type) {
      case 'trigger':
        break
      case 'action': {
        const err = validateAction(node.action, where)
        if (err) return fail(err)
        break
      }
      case 'condition': {
        const err = validateCondition(node.condition, where)
        if (err) return fail(err)
        break
      }
      case 'branch': {
        if (!Array.isArray(node.branches)) return fail(`${where}: "branches" must be an array`)
        const keys = new Set<string>()
        for (let b = 0; b < node.branches.length; b++) {
          const br: unknown = node.branches[b]
          if (!isRecord(br) || !nonEmptyString(br.key)) {
            return fail(`${where}: every branch path needs a non-empty key`)
          }
          const err = validateCondition(br.condition, `${where} path "${br.key}"`)
          if (err) return fail(err)
          if (
            br.otherwise !== undefined &&
            (br.otherwise !== true ||
              b !== node.branches.length - 1 ||
              !isRecord(br.condition) ||
              Object.keys(br.condition).length !== 0)
          ) {
            return fail(`${where}: an Otherwise path must be last and have no conditions`)
          }
          keys.add(br.key)
        }
        branchKeysByNodeId.set(node.id, keys)
        break
      }
      case 'wait': {
        if (
          typeof node.seconds !== 'number' ||
          !Number.isInteger(node.seconds) ||
          node.seconds < 0
        ) {
          return fail(`${where}: "seconds" must be a whole number of seconds (0 or more)`)
        }
        if (node.seconds > MAX_WAIT_SECONDS) {
          return fail(`${where}: a wait can be at most ${MAX_WAIT_SECONDS / 86400} days`)
        }
        break
      }
      // ── Conversational block kinds (Phase C, slice C-5) ──────────────────
      case 'message': {
        const err = validateBlockBody(node.body, where)
        if (err) return fail(err)
        break
      }
      case 'send_ticket_form': {
        const err = validateBlockBody(node.body, where)
        if (err) return fail(err)
        if (node.askDueDate !== undefined && typeof node.askDueDate !== 'boolean') {
          return fail(`${where}: "askDueDate" must be true or false when present`)
        }
        break
      }
      case 'show_reply_time':
      case 'disable_composer':
        break
      case 'let_assistant_answer':
        // The escalated edge (if present) is validated below like a branch's
        // labeled edges: only 'escalated' is a declared path off this node.
        branchKeysByNodeId.set(node.id, new Set([LET_ASSISTANT_ESCALATED_KEY]))
        if (node.instructions !== undefined) {
          if (typeof node.instructions !== 'string') {
            return fail(`${where}: "instructions" must be a string when present`)
          }
          if (node.instructions.length > MAX_ASSISTANT_STEP_INSTRUCTIONS) {
            return fail(
              `${where}: instructions must be at most ${MAX_ASSISTANT_STEP_INSTRUCTIONS} characters`
            )
          }
        }
        break
      case 'reply_buttons': {
        const err = validateBlockBody(node.body, where)
        if (err) return fail(err)
        if (!Array.isArray(node.options) || node.options.length === 0) {
          return fail(`${where}: add at least one button`)
        }
        const keys = new Set<string>()
        for (const opt of node.options) {
          if (!isRecord(opt) || !nonEmptyString(opt.key) || !nonEmptyString(opt.label)) {
            return fail(`${where}: every button needs a key and a label`)
          }
          keys.add(opt.key)
        }
        // Reuses the same edge-branch-key check the general edge loop below
        // already runs for a 'branch' node's declared keys — a button's key
        // IS a branch key from the walker's point of view (graph.ts:
        // reply_buttons resumes via the same branch-edge matching).
        branchKeysByNodeId.set(node.id, keys)
        if (typeof node.allowTyping !== 'boolean') {
          return fail(`${where}: "allowTyping" must be true or false`)
        }
        break
      }
      case 'collect_data': {
        const err = validateBlockBody(node.body, where)
        if (err) return fail(err)
        if (!nonEmptyString(node.attributeKey)) return fail(`${where}: choose an attribute`)
        if (!COLLECT_FIELD_TYPES.includes(node.fieldType as CollectFieldType)) {
          return fail(`${where}: unknown field type "${String(node.fieldType)}"`)
        }
        if (typeof node.required !== 'boolean') {
          return fail(`${where}: "required" must be true or false`)
        }
        break
      }
      case 'collect_reply': {
        const err = validateBlockBody(node.body, where)
        if (err) return fail(err)
        if (!nonEmptyString(node.attributeKey)) return fail(`${where}: choose an attribute`)
        break
      }
      case 'request_csat': {
        const err = validateBlockBody(node.body, where)
        if (err) return fail(err)
        if (typeof node.allowTypingInterrupt !== 'boolean') {
          return fail(`${where}: "allowTypingInterrupt" must be true or false`)
        }
        break
      }
      default:
        return fail(`nodes[${i}]: unknown step type "${String(node.type)}"`)
    }
  }

  for (let i = 0; i < edges.length; i++) {
    const edge: unknown = edges[i]
    if (!isRecord(edge) || !nonEmptyString(edge.from) || !nonEmptyString(edge.to)) {
      return fail(`edges[${i}] needs "from" and "to" step ids`)
    }
    if (edge.branch !== undefined && typeof edge.branch !== 'string') {
      return fail(`edges[${i}]: "branch" must be a string when present`)
    }
    if (!nodeIds.has(edge.from)) {
      return fail(`edges[${i}]: ${missingStepMessage(edge.from)}`)
    }
    if (!nodeIds.has(edge.to)) {
      return fail(`edges[${i}]: ${missingStepMessage(edge.to)}`)
    }
    // A branch key the node doesn't declare can never be taken (the runtime
    // walker matches branches by key), so it's dead weight at best and a
    // stale rename at worst — same rule as the server's superRefine. An edge
    // with no branch key, or one leaving a non-branch node, is left alone.
    const declaredKeys = branchKeysByNodeId.get(edge.from)
    if (declaredKeys && edge.branch !== undefined && !declaredKeys.has(edge.branch)) {
      return fail(`edges[${i}]: ${undeclaredBranchPathMessage(edge.from, edge.branch)}`)
    }
  }

  // Structure fully checked above; the cast narrows the JSON to the graph shape.
  return { ok: true, value: input as unknown as WorkflowGraphJson }
}

/** Parse + validate JSON text (the "Edit as JSON" mode and stored graphs). */
export function parseWorkflowGraphText(text: string): Result<WorkflowGraphJson> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (e) {
    return fail(`Not valid JSON: ${e instanceof Error ? e.message : String(e)}`)
  }
  return validateGraph(parsed)
}

// ---------------------------------------------------------------------------
// Graph <-> tree. graphToTree fails (with a reason) on shapes the auto-layout
// cannot show: no/multiple triggers, merges, cycles, unreachable steps. Those
// stay editable as JSON; nothing is silently dropped.
// ---------------------------------------------------------------------------

/** Resolve a fixed pair with one unlabeled default successor and one optional
 *  labeled successor. */
function resolveFixedTwoPathEdges(
  node: GraphNode,
  outs: GraphEdge[],
  labeledKey: string,
  labeledWord: string,
  displayName: string,
  walkFrom: (startId: string | undefined) => Result<TreeStep[]>
): Result<{ defaultSteps: TreeStep[]; labeledSteps: TreeStep[] }> {
  const defaultEdges = outs.filter((e) => e.branch === undefined)
  const labeledEdges = outs.filter((e) => e.branch === labeledKey)
  const other = outs.filter((e) => e.branch !== undefined && e.branch !== labeledKey)
  if (other.length > 0) {
    return fail(
      `"${displayName}" step "${node.id}" has a connection for an unknown path "${other[0]!.branch}"`
    )
  }
  if (defaultEdges.length > 1) {
    return fail(`"${displayName}" step "${node.id}" has more than one default connection`)
  }
  if (labeledEdges.length > 1) {
    return fail(`"${displayName}" step "${node.id}" has more than one ${labeledWord} connection`)
  }
  const defaultSub = walkFrom(defaultEdges[0]?.to)
  if (!defaultSub.ok) return defaultSub
  const labeledSub = walkFrom(labeledEdges[0]?.to)
  if (!labeledSub.ok) return labeledSub
  return { ok: true, value: { defaultSteps: defaultSub.value, labeledSteps: labeledSub.value } }
}

/** Emit the same fixed-two-path pair, treeToGraph side: emits the
 *  default (unlabeled) edge for the default-keyed path and the labeled edge
 *  for the labeled-keyed path, when each is present — the reverse of
 *  resolveFixedTwoPathEdges above, kept next to it for the same reason. */
function emitFixedTwoPathEdges(
  step: { id: string; paths: KeyedPath[] },
  defaultKey: string,
  labeledKey: string,
  emit: (steps: TreeStep[], from: string, branchKey?: string) => void
): void {
  const defaultPath = step.paths.find((p) => p.key === defaultKey)
  const labeledPath = step.paths.find((p) => p.key === labeledKey)
  if (defaultPath) emit(defaultPath.steps, step.id)
  if (labeledPath) emit(labeledPath.steps, step.id, labeledKey)
}

export function graphToTree(graph: WorkflowGraphJson): Result<WorkflowTree> {
  if (graph.nodes.length === 0) return { ok: true, value: newTree() }

  const byId = new Map<string, GraphNode>()
  for (const node of graph.nodes) {
    if (byId.has(node.id)) return fail(`two steps share the id "${node.id}"`)
    byId.set(node.id, node)
  }

  const triggers = graph.nodes.filter((n) => n.type === 'trigger')
  if (triggers.length === 0) return fail('the graph has no trigger step')
  if (triggers.length > 1) return fail('the graph has more than one trigger step')
  const trigger = triggers[0]!

  const incoming = new Map<string, number>()
  const outgoing = new Map<string, GraphEdge[]>()
  for (const edge of graph.edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) {
      return fail(`a connection references a missing step ("${edge.from}" to "${edge.to}")`)
    }
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1)
    const outs = outgoing.get(edge.from) ?? []
    outs.push(edge)
    outgoing.set(edge.from, outs)
  }

  if ((incoming.get(trigger.id) ?? 0) > 0) return fail('the trigger has an incoming connection')
  for (const node of graph.nodes) {
    if (node.type !== 'trigger' && (incoming.get(node.id) ?? 0) !== 1) {
      return fail(`step "${node.id}" needs exactly one incoming connection`)
    }
  }

  const visited = new Set<string>([trigger.id])

  const singleSuccessor = (node: GraphNode): Result<string | undefined> => {
    const outs = outgoing.get(node.id) ?? []
    if (outs.some((e) => e.branch !== undefined)) {
      return fail(`step "${node.id}" has a labeled connection but is not a branch`)
    }
    if (outs.length > 1) return fail(`step "${node.id}" has more than one outgoing connection`)
    return { ok: true, value: outs[0]?.to }
  }

  const walkFrom = (startId: string | undefined): Result<TreeStep[]> => {
    const steps: TreeStep[] = []
    let currentId = startId
    while (currentId !== undefined) {
      if (visited.has(currentId)) return fail('the graph contains a cycle')
      visited.add(currentId)
      const node = byId.get(currentId)!
      if (node.type === 'trigger') return fail('a trigger appears in the middle of a path')
      if (node.type === 'branch') {
        const keys = new Set(node.branches.map((b) => b.key))
        if (keys.size !== node.branches.length) {
          return fail(`branch "${node.id}" has duplicate path keys`)
        }
        const edgeByKey = new Map<string, GraphEdge>()
        for (const edge of outgoing.get(node.id) ?? []) {
          if (edge.branch === undefined) {
            return fail(`branch "${node.id}" has an unlabeled outgoing connection`)
          }
          if (!keys.has(edge.branch)) {
            return fail(`branch "${node.id}" has a connection for an unknown path "${edge.branch}"`)
          }
          if (edgeByKey.has(edge.branch)) {
            return fail(`branch "${node.id}" has two connections for path "${edge.branch}"`)
          }
          edgeByKey.set(edge.branch, edge)
        }
        const paths: BranchPath[] = []
        for (const b of node.branches) {
          const sub = walkFrom(edgeByKey.get(b.key)?.to)
          if (!sub.ok) return sub
          paths.push({ ...b, steps: sub.value })
        }
        steps.push({ id: node.id, kind: 'branch', paths })
        return { ok: true, value: steps }
      }

      // ── reply_buttons: one path per declared button key (Phase C, C-5) ───
      if (node.type === 'reply_buttons') {
        const keys = new Set(node.options.map((o) => o.key))
        if (keys.size !== node.options.length) {
          return fail(`reply buttons "${node.id}" has duplicate button keys`)
        }
        const edgeByKey = new Map<string, GraphEdge>()
        for (const edge of outgoing.get(node.id) ?? []) {
          if (edge.branch === undefined) {
            return fail(`reply buttons "${node.id}" has an unlabeled outgoing connection`)
          }
          if (!keys.has(edge.branch)) {
            return fail(
              `reply buttons "${node.id}" has a connection for an unknown button "${edge.branch}"`
            )
          }
          if (edgeByKey.has(edge.branch)) {
            return fail(
              `reply buttons "${node.id}" has two connections for button "${edge.branch}"`
            )
          }
          edgeByKey.set(edge.branch, edge)
        }
        const paths: KeyedPath[] = []
        for (const opt of node.options) {
          const sub = walkFrom(edgeByKey.get(opt.key)?.to)
          if (!sub.ok) return sub
          paths.push({ key: opt.key, label: opt.label, steps: sub.value })
        }
        steps.push({
          id: node.id,
          kind: 'reply_buttons',
          body: node.body,
          allowTyping: node.allowTyping,
          paths,
        })
        return { ok: true, value: steps }
      }

      // ── request_csat: one path per WIRED rating digit, if any (C-5) ──────
      // An empty CSAT (no rating edges yet) is linear: one unlabeled
      // successor is the rest of the lane, same as a message step.
      if (node.type === 'request_csat') {
        const outs = outgoing.get(node.id) ?? []
        const unlabeled = outs.filter((e) => e.branch === undefined)
        const labeled = outs.filter((e) => e.branch !== undefined)
        const edgeByKey = new Map<string, GraphEdge>()
        for (const edge of labeled) {
          if (!(RATING_KEYS as readonly string[]).includes(edge.branch!)) {
            return fail(
              `ask-for-rating "${node.id}" has a connection with an unexpected label ("${edge.branch}")`
            )
          }
          if (edgeByKey.has(edge.branch!)) {
            return fail(`ask-for-rating "${node.id}" has two connections for rating ${edge.branch}`)
          }
          edgeByKey.set(edge.branch!, edge)
        }
        if (labeled.length > 0) {
          if (unlabeled.length > 0) {
            return fail(`ask-for-rating "${node.id}" has both a continuation and rating paths`)
          }
          const paths: KeyedPath[] = []
          for (const key of RATING_KEYS) {
            const edge = edgeByKey.get(key)
            if (!edge) continue
            const sub = walkFrom(edge.to)
            if (!sub.ok) return sub
            paths.push({ key, label: RATING_LABELS[key], steps: sub.value })
          }
          steps.push({
            id: node.id,
            kind: 'request_csat',
            body: node.body,
            allowTypingInterrupt: node.allowTypingInterrupt,
            commentPrompt: node.commentPrompt,
            paths,
          })
          return { ok: true, value: steps }
        }
        if (unlabeled.length > 1) {
          return fail(`ask-for-rating "${node.id}" has more than one outgoing connection`)
        }
        steps.push({
          id: node.id,
          kind: 'request_csat',
          body: node.body,
          allowTypingInterrupt: node.allowTypingInterrupt,
          commentPrompt: node.commentPrompt,
          paths: [],
        })
        currentId = unlabeled[0]?.to
        continue
      }

      // ── let_assistant_answer: default (unlabeled) + optional 'escalated' ─
      if (node.type === 'let_assistant_answer') {
        const outs = outgoing.get(node.id) ?? []
        const resolved = resolveFixedTwoPathEdges(
          node,
          outs,
          LET_ASSISTANT_ESCALATED_KEY,
          'escalated',
          'Let the AI agent answer',
          walkFrom
        )
        if (!resolved.ok) return resolved
        steps.push({
          id: node.id,
          kind: 'let_assistant_answer',
          instructions: node.instructions,
          paths: [
            {
              key: LET_ASSISTANT_DEFAULT_KEY,
              label: 'Continues',
              steps: resolved.value.defaultSteps,
            },
            {
              key: LET_ASSISTANT_ESCALATED_KEY,
              label: 'If escalated to a human',
              steps: resolved.value.labeledSteps,
            },
          ],
        })
        return { ok: true, value: steps }
      }

      const next = singleSuccessor(node)
      if (!next.ok) return next
      switch (node.type) {
        case 'action':
          steps.push({ id: node.id, kind: 'action', action: node.action })
          break
        case 'condition':
          steps.push({ id: node.id, kind: 'condition', condition: node.condition })
          break
        case 'wait':
          steps.push({ id: node.id, kind: 'wait', seconds: node.seconds })
          break
        case 'message':
          steps.push({ id: node.id, kind: 'message', body: node.body })
          break
        case 'send_ticket_form':
          steps.push({
            id: node.id,
            kind: 'send_ticket_form',
            body: node.body,
            ...(node.askDueDate === true ? { askDueDate: true } : {}),
          })
          break
        case 'show_reply_time':
          steps.push({ id: node.id, kind: 'show_reply_time' })
          break
        case 'disable_composer':
          steps.push({ id: node.id, kind: 'disable_composer' })
          break
        case 'collect_data':
          steps.push({
            id: node.id,
            kind: 'collect_data',
            body: node.body,
            attributeKey: node.attributeKey,
            fieldType: node.fieldType,
            options: node.options,
            required: node.required,
          })
          break
        case 'collect_reply':
          steps.push({
            id: node.id,
            kind: 'collect_reply',
            body: node.body,
            attributeKey: node.attributeKey,
          })
          break
      }
      currentId = next.value
    }
    return { ok: true, value: steps }
  }

  const start = singleSuccessor(trigger)
  if (!start.ok) return start
  const walked = walkFrom(start.value)
  if (!walked.ok) return walked
  if (visited.size !== graph.nodes.length) {
    const orphans = graph.nodes.length - visited.size
    return fail(`${orphans} step${orphans === 1 ? ' is' : 's are'} not connected to the trigger`)
  }
  return { ok: true, value: { triggerId: trigger.id, steps: walked.value } }
}

/** Serialize the canvas tree back to graph JSON (deterministic DFS order). */
export function treeToGraph(tree: WorkflowTree): WorkflowGraphJson {
  const nodes: GraphNode[] = [{ id: tree.triggerId, type: 'trigger' }]
  const edges: GraphEdge[] = []

  const emit = (steps: TreeStep[], from: string, branchKey?: string): void => {
    let prev = from
    let label = branchKey
    for (const step of steps) {
      edges.push(
        label === undefined
          ? { from: prev, to: step.id }
          : { from: prev, to: step.id, branch: label }
      )
      label = undefined
      switch (step.kind) {
        case 'action':
          nodes.push({ id: step.id, type: 'action', action: step.action })
          break
        case 'condition':
          nodes.push({ id: step.id, type: 'condition', condition: step.condition })
          break
        case 'wait':
          nodes.push({ id: step.id, type: 'wait', seconds: step.seconds })
          break
        case 'branch':
          nodes.push({
            id: step.id,
            type: 'branch',
            branches: step.paths.map(({ steps: _steps, ...path }) => path),
          })
          for (const p of step.paths) emit(p.steps, step.id, p.key)
          break
        // ── Conversational block kinds (Phase C, slice C-5) ───────────────
        case 'message':
          nodes.push({ id: step.id, type: 'message', body: step.body })
          break
        case 'send_ticket_form':
          nodes.push({
            id: step.id,
            type: 'send_ticket_form',
            body: step.body,
            // Only when on, so an untouched form saves the same graph as before.
            ...(step.askDueDate === true ? { askDueDate: true } : {}),
          })
          break
        case 'show_reply_time':
          nodes.push({ id: step.id, type: 'show_reply_time' })
          break
        case 'disable_composer':
          nodes.push({ id: step.id, type: 'disable_composer' })
          break
        case 'collect_data':
          nodes.push({
            id: step.id,
            type: 'collect_data',
            body: step.body,
            attributeKey: step.attributeKey,
            fieldType: step.fieldType,
            options: step.options,
            required: step.required,
          })
          break
        case 'collect_reply':
          nodes.push({
            id: step.id,
            type: 'collect_reply',
            body: step.body,
            attributeKey: step.attributeKey,
          })
          break
        case 'reply_buttons':
          nodes.push({
            id: step.id,
            type: 'reply_buttons',
            body: step.body,
            options: step.paths.map((p) => ({ key: p.key, label: p.label })),
            allowTyping: step.allowTyping,
          })
          for (const p of step.paths) emit(p.steps, step.id, p.key)
          break
        case 'request_csat':
          nodes.push({
            id: step.id,
            type: 'request_csat',
            body: step.body,
            allowTypingInterrupt: step.allowTypingInterrupt,
            commentPrompt: step.commentPrompt,
          })
          for (const p of step.paths) emit(p.steps, step.id, p.key)
          break
        case 'let_assistant_answer': {
          nodes.push({
            id: step.id,
            type: 'let_assistant_answer',
            instructions: step.instructions,
          })
          emitFixedTwoPathEdges(step, LET_ASSISTANT_DEFAULT_KEY, LET_ASSISTANT_ESCALATED_KEY, emit)
          break
        }
      }
      prev = step.id
    }
  }

  emit(tree.steps, tree.triggerId)
  return { nodes, edges }
}

// ---------------------------------------------------------------------------
// Condition drafts: the one-level "all/any of these rules" shape the visual
// builder edits. Nested groups (or values that don't fit the field's kind)
// stay untouched as an "advanced" condition, still editable via JSON mode.
// ---------------------------------------------------------------------------

export interface ConditionRuleDraft {
  field: ConditionField
  op: ConditionOperator
  value: string
}

export interface SimpleConditionDraft {
  kind: 'simple'
  mode: 'all' | 'any'
  rules: ConditionRuleDraft[]
}

export type ConditionDraft = SimpleConditionDraft | { kind: 'advanced'; condition: GraphCondition }

type ConditionLeaf = Extract<GraphCondition, { field: string }>

function leafToRule(leaf: ConditionLeaf): ConditionRuleDraft | null {
  if (!isConditionField(leaf.field) || !isOperator(leaf.op)) return null
  const { field, op } = leaf
  if (VALUELESS_OPERATORS.has(op)) return { field, op, value: '' }
  const v = leaf.value
  // Attribute fields (all three prefixes) don't need their live definition to
  // read a leaf back into draft form: the stored JSON value's own runtime
  // type says whether it's a checkbox/boolean, a number, a multi_select
  // array, or a plain string (select ids and text share the same string
  // representation). person.attr/company.attr never carry an array value in
  // practice (no multi-value type in that registry), but the same decode
  // stays harmless if one ever shows up via JSON-mode authoring.
  if (isAttributeField(field) || isPersonAttributeField(field) || isCompanyAttributeField(field)) {
    if (typeof v === 'boolean') return { field, op, value: v ? 'true' : 'false' }
    if (typeof v === 'number' && Number.isFinite(v)) return { field, op, value: String(v) }
    if (Array.isArray(v) && v.every((x) => typeof x === 'string'))
      return { field, op, value: v.join(', ') }
    return typeof v === 'string' ? { field, op, value: v } : null
  }
  switch (CONDITION_FIELD_META[field].kind) {
    case 'text':
      // Keyword operators store a string array (see KEYWORD_OPERATORS); the
      // draft edits it as a comma-separated string, same as the list kind.
      if (KEYWORD_OPERATORS.has(op)) {
        return Array.isArray(v) && v.every((x) => typeof x === 'string')
          ? { field, op, value: v.join(', ') }
          : null
      }
      return typeof v === 'string' ? { field, op, value: v } : null
    case 'choice':
      return typeof v === 'string' ? { field, op, value: v } : null
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? { field, op, value: String(v) } : null
    case 'boolean':
      return typeof v === 'boolean' ? { field, op, value: v ? 'true' : 'false' } : null
    case 'list':
      return Array.isArray(v) && v.every((x) => typeof x === 'string')
        ? { field, op, value: v.join(', ') }
        : null
  }
}

export function conditionToDraft(condition: GraphCondition): ConditionDraft {
  const advanced: ConditionDraft = { kind: 'advanced', condition }
  if ('field' in condition) {
    const rule = leafToRule(condition)
    return rule ? { kind: 'simple', mode: 'all', rules: [rule] } : advanced
  }
  const hasAll = condition.all !== undefined && condition.all.length > 0
  const hasAny = condition.any !== undefined && condition.any.length > 0
  if (hasAll && hasAny) return advanced
  if (!hasAll && !hasAny) return { kind: 'simple', mode: 'all', rules: [] }
  const rules: ConditionRuleDraft[] = []
  for (const child of (hasAll ? condition.all : condition.any)!) {
    if (!('field' in child)) return advanced
    const rule = leafToRule(child)
    if (!rule) return advanced
    rules.push(rule)
  }
  return { kind: 'simple', mode: hasAll ? 'all' : 'any', rules }
}

/** Shared by encodeAttributeConditionValue and its person/company-attribute
 *  counterpart: the operator alone disambiguates the array
 *  (includes_any/excludes_all) and numeric (gt/gte/lt/lte) cases; only
 *  eq/neq/contains/not_contains need the caller's boolean/number hint (from
 *  the live definition) to tell a checkbox/boolean or numeric value apart
 *  from plain text. */
function encodeDynamicAttributeConditionValue(
  rule: ConditionRuleDraft,
  isBooleanValue: boolean,
  isNumberValue: boolean
): unknown {
  if (rule.op === 'includes_any' || rule.op === 'excludes_all') {
    return rule.value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  }
  if (rule.op === 'gt' || rule.op === 'gte' || rule.op === 'lt' || rule.op === 'lte') {
    const n = Number(rule.value)
    return Number.isFinite(n) ? n : 0
  }
  if (isBooleanValue) return rule.value === 'true'
  if (isNumberValue) {
    const n = Number(rule.value)
    return Number.isFinite(n) ? n : 0
  }
  return rule.value
}

/** Encode a conversation.attr rule's string-form value back to typed JSON —
 *  an unresolved (archived/unknown) key falls back to the raw string, same
 *  as the set_attribute action editor's raw-JSON fallback for unknown keys. */
function encodeAttributeConditionValue(
  rule: ConditionRuleDraft,
  attributes: ReadonlyMap<string, AttributeFieldDef>
): unknown {
  const def = isAttributeField(rule.field)
    ? attributes.get(attributeKeyFromField(rule.field))
    : undefined
  return encodeDynamicAttributeConditionValue(
    rule,
    def?.fieldType === 'checkbox',
    def?.fieldType === 'number'
  )
}

/** Encode a person.attr/company.attr rule's string-form value back to typed
 *  JSON — mirrors encodeAttributeConditionValue, keyed off the
 *  PersonCompanyAttributeFieldDef registry instead. */
function encodePersonCompanyAttributeConditionValue(
  rule: ConditionRuleDraft,
  defs: ReadonlyMap<string, PersonCompanyAttributeFieldDef>
): unknown {
  const key = isPersonAttributeField(rule.field)
    ? personAttributeKeyFromField(rule.field)
    : isCompanyAttributeField(rule.field)
      ? companyAttributeKeyFromField(rule.field)
      : undefined
  const def = key !== undefined ? defs.get(key) : undefined
  return encodeDynamicAttributeConditionValue(
    rule,
    def?.type === 'boolean',
    def?.type === 'number' || def?.type === 'currency'
  )
}

function ruleToLeaf(
  rule: ConditionRuleDraft,
  attributes: ReadonlyMap<string, AttributeFieldDef> = new Map(),
  personAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map(),
  companyAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map()
): GraphCondition {
  if (VALUELESS_OPERATORS.has(rule.op)) return { field: rule.field, op: rule.op }
  if (isAttributeField(rule.field)) {
    return {
      field: rule.field,
      op: rule.op,
      value: encodeAttributeConditionValue(rule, attributes),
    }
  }
  if (isPersonAttributeField(rule.field)) {
    return {
      field: rule.field,
      op: rule.op,
      value: encodePersonCompanyAttributeConditionValue(rule, personAttributes),
    }
  }
  if (isCompanyAttributeField(rule.field)) {
    return {
      field: rule.field,
      op: rule.op,
      value: encodePersonCompanyAttributeConditionValue(rule, companyAttributes),
    }
  }
  let value: unknown
  switch (CONDITION_FIELD_META[rule.field].kind) {
    case 'number': {
      const n = Number(rule.value)
      value = Number.isFinite(n) ? n : 0
      break
    }
    case 'boolean':
      value = rule.value === 'true'
      break
    case 'list':
      value = rule.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      break
    default:
      // Keyword operators encode to a string array (see KEYWORD_OPERATORS),
      // the same comma-split the list kind uses.
      value = KEYWORD_OPERATORS.has(rule.op)
        ? rule.value
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : rule.value
  }
  return { field: rule.field, op: rule.op, value }
}

export function draftToCondition(
  draft: SimpleConditionDraft,
  attributes: ReadonlyMap<string, AttributeFieldDef> = new Map(),
  personAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map(),
  companyAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map()
): GraphCondition {
  if (draft.rules.length === 0) return {}
  const leaves = draft.rules.map((rule) =>
    ruleToLeaf(rule, attributes, personAttributes, companyAttributes)
  )
  if (leaves.length === 1) return leaves[0]!
  return draft.mode === 'all' ? { all: leaves } : { any: leaves }
}

export function defaultRule(): ConditionRuleDraft {
  return { field: 'conversation.status', op: 'eq', value: 'open' }
}

// ---------------------------------------------------------------------------
// Rule GROUP drafts (RuleGroupBuilder): one level up from the flat
// SimpleConditionDraft above. The stored shape a 2-level condition needs is
// an OR of groups — `{ any: [ {all: [...leaves]}, {any: [...leaves]}, ... ] }`
// — each group itself an all/any of LEAVES ONLY (no further nesting). A
// single group collapses to (and round-trips through) the exact flat shape
// SimpleConditionDraft already produces, so every condition the old
// one-level editor could show renders identically here — RuleGroupBuilder
// only ADDS the ability to combine multiple such groups with OR, and to
// render (read-only degrade aside) a condition already stored that way.
// Anything deeper (a group containing a group, an AND of groups, a top level
// mixing bare leaves with groups) stays 'advanced' — exactly like
// SimpleConditionDraft's own 'advanced' bail, just one level further out.
// ---------------------------------------------------------------------------

export interface RuleGroupDraft {
  mode: 'all' | 'any'
  rules: ConditionRuleDraft[]
}

export type ConditionGroupsDraft =
  { kind: 'groups'; groups: RuleGroupDraft[] } | { kind: 'advanced'; condition: GraphCondition }

const isLeafCondition = (c: GraphCondition): c is ConditionLeaf => 'field' in c

/** A group's own all/any of leaves, decoded the same way leafToRule already
 *  decodes a flat draft's rules — null when any child isn't a plain leaf
 *  (nested further) or doesn't decode (an unrecognized field/shape). */
function groupFromLeafChildren(
  children: GraphCondition[],
  mode: 'all' | 'any'
): RuleGroupDraft | null {
  const rules: ConditionRuleDraft[] = []
  for (const child of children) {
    if (!isLeafCondition(child)) return null
    const rule = leafToRule(child)
    if (!rule) return null
    rules.push(rule)
  }
  return { mode, rules }
}

/** One `{all:[...]}` / `{any:[...]}` / `{}` group-shaped child of a top-level
 *  OR-of-groups condition, decoded to a RuleGroupDraft — null when the child
 *  isn't a clean single-mode group of leaves (e.g. it carries both `all` and
 *  `any`, or nests a group inside). */
function decodeGroupChild(child: GraphCondition): RuleGroupDraft | null {
  if (isLeafCondition(child)) return null // handled by the caller (mixed leaf+group)
  const hasAll = child.all !== undefined && child.all.length > 0
  const hasAny = child.any !== undefined && child.any.length > 0
  if (hasAll && hasAny) return null
  return groupFromLeafChildren(
    hasAll ? child.all! : hasAny ? child.any! : [],
    hasAll ? 'all' : 'any'
  )
}

/**
 * Decode a stored condition into the groups draft. Tries the flat one-level
 * shape first (conditionToDraft) so every condition today's editor already
 * renders keeps rendering as a single implicit group, unchanged; only a
 * shape conditionToDraft itself calls 'advanced' is inspected for the
 * one-level-deeper OR-of-groups shape before this, too, gives up.
 */
export function conditionToGroupDraft(condition: GraphCondition): ConditionGroupsDraft {
  const advanced: ConditionGroupsDraft = { kind: 'advanced', condition }
  const flat = conditionToDraft(condition)
  if (flat.kind === 'simple') {
    return { kind: 'groups', groups: [{ mode: flat.mode, rules: flat.rules }] }
  }
  // Only representable deeper shape: a top-level `any` (never `all`, per the
  // module doc) of clean single-mode groups — no bare leaf mixed in among
  // them (that's just a flat draft, already handled above) and no group
  // nesting a group.
  if (isLeafCondition(condition)) return advanced
  const anyChildren = condition.all === undefined ? condition.any : undefined
  if (!anyChildren || anyChildren.length === 0) return advanced
  const groups: RuleGroupDraft[] = []
  for (const child of anyChildren) {
    const group = decodeGroupChild(child)
    if (!group) return advanced
    groups.push(group)
  }
  return { kind: 'groups', groups }
}

/** Encode groups back to a stored condition. A single group collapses through
 *  draftToCondition exactly like today's flat editor (a lone rule becomes a
 *  bare leaf, not a wrapped `{all:[...]}`) — the round-trip a plain
 *  ConditionEditor / branch path relies on. Two or more groups always wrap
 *  EACH group explicitly (`{all:[...]}` / `{any:[...]}`, even a
 *  single-rule one) inside a top-level `any`, so the group boundary survives
 *  the round trip regardless of how many rules a given group holds.
 *
 *  An emptied group (`rules: []`) is dropped BEFORE wrapping whenever it's one
 *  of several — encoding it as `{all:[]}` / `{any:[]}` would be vacuously true
 *  in evaluateCondition (condition.evaluator.ts: an empty `all` has nothing to
 *  fail, an empty `any` is "no constraint"), which inside a top-level `any`
 *  makes the WHOLE OR match every input, silently overriding every other
 *  group's real rules the moment one group in the OR is emptied out (e.g.
 *  deleting a group's last rule instead of removing the group). "No rules
 *  yet, so everything matches" (RuleGroup's empty-state copy) stays true only
 *  for a single group — the branch below — never as a side effect of one
 *  group among several being emptied. All-groups-emptied collapses to `{}`,
 *  same as zero groups; exactly one survivor re-collapses through the
 *  single-group branch too, so it never stays wrapped in a pointless `any`. */
export function groupsToCondition(
  groups: RuleGroupDraft[],
  attributes: ReadonlyMap<string, AttributeFieldDef> = new Map(),
  personAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map(),
  companyAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map()
): GraphCondition {
  const relevant = groups.length > 1 ? groups.filter((g) => g.rules.length > 0) : groups
  if (relevant.length === 0) return {}
  if (relevant.length === 1) {
    const only = relevant[0]!
    return draftToCondition(
      { kind: 'simple', mode: only.mode, rules: only.rules },
      attributes,
      personAttributes,
      companyAttributes
    )
  }
  const wrapped = relevant.map((g): GraphCondition => {
    const leaves = g.rules.map((r) =>
      ruleToLeaf(r, attributes, personAttributes, companyAttributes)
    )
    return g.mode === 'all' ? { all: leaves } : { any: leaves }
  })
  return { any: wrapped }
}

/** A fresh single-rule group, for "Add group". */
export function defaultRuleGroup(): RuleGroupDraft {
  return { mode: 'all', rules: [defaultRule()] }
}

// ---------------------------------------------------------------------------
// Display helpers
// ---------------------------------------------------------------------------

/** Entity id -> display name lookups for card summaries. */
export interface EntityLabels {
  members?: ReadonlyMap<string, string>
  teams?: ReadonlyMap<string, string>
  tags?: ReadonlyMap<string, string>
  slaPolicies?: ReadonlyMap<string, string>
  /** Attribute key -> live definition, for conversation.attr.* condition
   *  summaries (canvas rule pills, outline rows, branch path rows). */
  attributes?: ReadonlyMap<string, AttributeFieldDef>
  /** Attribute key -> live definition, for person.attr.* / company.attr.*
   *  condition summaries — same role as `attributes` above, one map per
   *  registry since the three attribute stores are keyed independently. */
  personAttributes?: ReadonlyMap<string, PersonCompanyAttributeFieldDef>
  companyAttributes?: ReadonlyMap<string, PersonCompanyAttributeFieldDef>
  /** Ticket status id -> display name, for set_ticket_status step summaries —
   *  same role as `tags`/`slaPolicies` above. */
  ticketStatuses?: ReadonlyMap<string, string>
  /** Ticket-type id -> display name, for convert_to_ticket step summaries
   *  (convergence Phase 4). */
  ticketTypes?: ReadonlyMap<string, string>
  /** Formats an absolute instant (a legacy snooze's wake time). The builder
   *  passes `useLocalDateFormatter()`'s, so the server and the hydrating
   *  browser render the same text; without one, the first-render format. */
  formatDate?: LocalDateFormatter
}

/** A legacy absolute snooze's wake time, e.g. "Aug 1, 2026, 9:00 AM". */
export const SNOOZE_UNTIL_FORMAT: Intl.DateTimeFormatOptions = {
  dateStyle: 'medium',
  timeStyle: 'short',
}

/** A legacy absolute snooze's wake time, with the labels' formatter. */
export function snoozeUntilLabel(untilIso: string, labels: EntityLabels): string {
  return (labels.formatDate ?? formatFirstRenderDate)(untilIso, SNOOZE_UNTIL_FORMAT)
}

const shortId = (id: string): string => (id.length > 14 ? `${id.slice(0, 14)}…` : id)

// Needs-setup placeholders summarize as "not chosen yet", not as a raw id.
const named = (id: string, lookup: ReadonlyMap<string, string> | undefined, missing: string) => {
  if (!id || isNeedsSetupRef(id)) return missing
  return lookup ? (lookup.get(id) ?? shortId(id)) : '…'
}

const ACTION_SUMMARY = {
  assignAgent: {
    id: 'admin.automation.graph.summary.assignTo',
    defaultMessage: 'Assign to {name}',
  },
  aTeammate: { id: 'admin.automation.graph.summary.aTeammate', defaultMessage: 'a teammate…' },
  aTeam: { id: 'admin.automation.graph.summary.aTeam', defaultMessage: 'a team…' },
  addTag: { id: 'admin.automation.graph.summary.addTag', defaultMessage: 'Add tag {name}' },
  removeTag: {
    id: 'admin.automation.graph.summary.removeTag',
    defaultMessage: 'Remove tag {name}',
  },
  setPriority: {
    id: 'admin.automation.graph.summary.setPriority',
    defaultMessage: 'Set priority to {priority}',
  },
  snoozeFor: {
    id: 'admin.automation.graph.summary.snoozeFor',
    defaultMessage: 'Snooze for {duration}',
  },
  snoozeUntil: {
    id: 'admin.automation.graph.summary.snoozeUntil',
    defaultMessage: 'Snooze until {time}',
  },
  snoozeUntilReply: {
    id: 'admin.automation.graph.summary.snoozeUntilReply',
    defaultMessage: 'Snooze until they reply',
  },
  close: { id: 'admin.automation.graph.summary.close', defaultMessage: 'Close the conversation' },
  reopen: {
    id: 'admin.automation.graph.summary.reopen',
    defaultMessage: 'Reopen the conversation',
  },
  applySlaTicket: {
    id: 'admin.automation.graph.summary.applySlaTicket',
    defaultMessage: 'Apply SLA {name} to the linked ticket',
  },
  applySla: { id: 'admin.automation.graph.summary.applySla', defaultMessage: 'Apply SLA {name}' },
  setAttribute: { id: 'admin.automation.graph.summary.setAttribute', defaultMessage: 'Set {key}' },
  setAnAttribute: {
    id: 'admin.automation.graph.summary.setAnAttribute',
    defaultMessage: 'Set an attribute…',
  },
  note: { id: 'admin.automation.graph.summary.note', defaultMessage: 'Note: {text}' },
  addNote: { id: 'admin.automation.graph.summary.addNote', defaultMessage: 'Add a note…' },
  setTicketStatus: {
    id: 'admin.automation.graph.summary.setTicketStatus',
    defaultMessage: 'Set ticket status to {name}',
  },
  aStatus: { id: 'admin.automation.graph.summary.aStatus', defaultMessage: 'a status…' },
  setTicketDueIn: {
    id: 'admin.automation.graph.summary.setTicketDueIn',
    defaultMessage: 'Set ticket due date: in {duration}',
  },
  setTicketDueAt: {
    id: 'admin.automation.graph.summary.setTicketDueAt',
    defaultMessage: 'Set ticket due date: {time}',
  },
  clearTicketDue: {
    id: 'admin.automation.graph.summary.clearTicketDue',
    defaultMessage: 'Clear ticket due date',
  },
  convertTo: {
    id: 'admin.automation.graph.summary.convertTo',
    defaultMessage: 'Convert to a {name}',
  },
  ticket: { id: 'admin.automation.graph.summary.ticket', defaultMessage: 'ticket' },
  convert: { id: 'admin.automation.graph.summary.convert', defaultMessage: 'Convert to a ticket' },
  addTicketWatcher: {
    id: 'admin.automation.graph.summary.addTicketWatcher',
    defaultMessage: 'Add {name} as a ticket watcher',
  },
  webhookTo: {
    id: 'admin.automation.graph.summary.webhookTo',
    defaultMessage: 'Send webhook to {url}',
  },
  webhook: { id: 'admin.automation.graph.summary.webhook', defaultMessage: 'Send a webhook…' },
  notifyTeam: { id: 'admin.automation.graph.summary.notifyTeam', defaultMessage: 'Notify {names}' },
  notifyTeamEmpty: {
    id: 'admin.automation.graph.summary.notifyTeamEmpty',
    defaultMessage: 'Notify teammates…',
  },
  postToChat: {
    id: 'admin.automation.graph.summary.postToChat',
    defaultMessage: 'Post to {channel}',
  },
  postToChatEmpty: {
    id: 'admin.automation.graph.summary.postToChatEmpty',
    defaultMessage: 'Post to a chat channel…',
  },
  snoozeIncident: {
    id: 'admin.automation.graph.summary.snoozeIncident',
    defaultMessage: 'Snooze the incident for {duration}',
  },
  incidentUpdate: {
    id: 'admin.automation.graph.summary.incidentUpdate',
    defaultMessage: 'Update: {body}',
  },
  incidentUpdateEmpty: {
    id: 'admin.automation.graph.summary.incidentUpdateEmpty',
    defaultMessage: 'Add an incident update…',
  },
} satisfies Record<string, MessageDescriptor>

export function actionSummary(
  intl: IntlShape,
  action: GraphAction,
  labels: EntityLabels = {}
): string {
  const t = (message: MessageDescriptor, values?: Record<string, string>) =>
    intl.formatMessage(message, values)
  switch (action.type) {
    case 'assign_agent':
      return t(ACTION_SUMMARY.assignAgent, {
        name: named(action.principalId, labels.members, t(ACTION_SUMMARY.aTeammate)),
      })
    case 'assign_team':
      return t(ACTION_SUMMARY.assignAgent, {
        name: named(action.teamId, labels.teams, t(ACTION_SUMMARY.aTeam)),
      })
    case 'add_tag':
      return t(ACTION_SUMMARY.addTag, { name: named(action.tagId, labels.tags, '…') })
    case 'remove_tag':
      return t(ACTION_SUMMARY.removeTag, { name: named(action.tagId, labels.tags, '…') })
    case 'set_priority':
      return t(ACTION_SUMMARY.setPriority, {
        priority: t(PRIORITY_MESSAGES[action.priority]),
      })
    case 'snooze':
      if ('seconds' in action) {
        return t(ACTION_SUMMARY.snoozeFor, { duration: durationPhrase(intl, action.seconds) })
      }
      return action.untilIso
        ? t(ACTION_SUMMARY.snoozeUntil, { time: snoozeUntilLabel(action.untilIso, labels) })
        : t(ACTION_SUMMARY.snoozeUntilReply)
    case 'close':
      return t(ACTION_SUMMARY.close)
    case 'reopen':
      return t(ACTION_SUMMARY.reopen)
    case 'apply_sla':
      return t(
        action.target === 'ticket' ? ACTION_SUMMARY.applySlaTicket : ACTION_SUMMARY.applySla,
        {
          name: named(action.policyId, labels.slaPolicies, '…'),
        }
      )
    case 'set_attribute':
      return action.key
        ? t(ACTION_SUMMARY.setAttribute, { key: action.key })
        : t(ACTION_SUMMARY.setAnAttribute)
    case 'add_note':
      return action.body.trim()
        ? t(ACTION_SUMMARY.note, { text: truncate(action.body.trim(), 60) })
        : t(ACTION_SUMMARY.addNote)
    case 'set_ticket_status':
      return t(ACTION_SUMMARY.setTicketStatus, {
        name: named(action.statusId, labels.ticketStatuses, t(ACTION_SUMMARY.aStatus)),
      })
    case 'set_ticket_due_date':
      if ('seconds' in action) {
        return t(ACTION_SUMMARY.setTicketDueIn, { duration: durationPhrase(intl, action.seconds) })
      }
      return action.dueAtIso
        ? t(ACTION_SUMMARY.setTicketDueAt, { time: snoozeUntilLabel(action.dueAtIso, labels) })
        : t(ACTION_SUMMARY.clearTicketDue)
    case 'convert_to_ticket':
      return action.ticketTypeId
        ? t(ACTION_SUMMARY.convertTo, {
            name: named(action.ticketTypeId, labels.ticketTypes, t(ACTION_SUMMARY.ticket)),
          })
        : t(ACTION_SUMMARY.convert)
    case 'add_ticket_watcher':
      return t(ACTION_SUMMARY.addTicketWatcher, {
        name: named(action.principalId, labels.members, t(ACTION_SUMMARY.aTeammate)),
      })
    case 'send_webhook':
      return action.url
        ? t(ACTION_SUMMARY.webhookTo, { url: truncate(action.url, 40) })
        : t(ACTION_SUMMARY.webhook)
    case 'notify_team':
      return action.principalIds.length > 0
        ? t(ACTION_SUMMARY.notifyTeam, {
            names: action.principalIds.map((id) => named(id, labels.members, '…')).join(', '),
          })
        : t(ACTION_SUMMARY.notifyTeamEmpty)
    case 'post_to_chat':
      return action.channelId
        ? t(ACTION_SUMMARY.postToChat, { channel: action.channelId })
        : t(ACTION_SUMMARY.postToChatEmpty)
    case 'post_status_incident':
      return t(ACTION_MESSAGES.post_status_incident)
    case 'snooze_status_incident':
      return t(ACTION_SUMMARY.snoozeIncident, {
        duration: durationPhrase(intl, action.minutes * 60),
      })
    case 'add_status_incident_update':
      return action.body.trim()
        ? t(ACTION_SUMMARY.incidentUpdate, { body: truncate(action.body.trim(), 60) })
        : t(ACTION_SUMMARY.incidentUpdateEmpty)
  }
}

function ruleSummary(
  intl: IntlShape,
  rule: ConditionRuleDraft,
  attributes: ReadonlyMap<string, AttributeFieldDef> = new Map(),
  teams: ReadonlyMap<string, string> = new Map(),
  personAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map(),
  companyAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map(),
  ticketTypes: ReadonlyMap<string, string> = new Map()
): string {
  const meta = resolveConditionField(
    intl,
    rule.field,
    attributes,
    teams,
    personAttributes,
    companyAttributes,
    ticketTypes
  )
  const op = intl.formatMessage(OPERATOR_MESSAGES[rule.op])
  if (VALUELESS_OPERATORS.has(rule.op)) return `${meta.label} ${op}`
  let value = rule.value
  if (meta.kind === 'choice') {
    value = meta.options?.find((o) => o.value === rule.value)?.label ?? rule.value
  } else if (meta.kind === 'boolean') {
    value = intl.formatMessage(
      rule.value === 'true'
        ? { id: 'admin.automation.graph.summary.yes', defaultMessage: 'yes' }
        : { id: 'admin.automation.graph.summary.no', defaultMessage: 'no' }
    )
  } else if (meta.kind === 'list' && meta.options) {
    // Attribute multi_select: render option labels, not the raw stored ids
    // (static list fields like tags have no `options` metadata, so they keep
    // showing raw ids — unchanged, pre-existing behavior).
    const ids = rule.value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    value = ids.map((id) => meta.options!.find((o) => o.value === id)?.label ?? id).join(', ')
  }
  return `${meta.label} ${op} ${value || '…'}`
}

/** One group's own summary text, reusing the same "first rule, +N more" shape
 *  the flat (single-group) case has always used. */
function ruleGroupSummary(
  intl: IntlShape,
  group: RuleGroupDraft,
  attributes: ReadonlyMap<string, AttributeFieldDef>,
  teams: ReadonlyMap<string, string>,
  personAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef>,
  companyAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef>,
  ticketTypes: ReadonlyMap<string, string>
): string {
  if (group.rules.length === 0) {
    return intl.formatMessage({
      id: 'admin.automation.graph.summary.matchesEverything',
      defaultMessage: 'Matches everything',
    })
  }
  const first = ruleSummary(
    intl,
    group.rules[0]!,
    attributes,
    teams,
    personAttributes,
    companyAttributes,
    ticketTypes
  )
  if (group.rules.length === 1) return first
  return intl.formatMessage(
    { id: 'admin.automation.graph.summary.andMore', defaultMessage: '{first} +{count} more' },
    { first, count: group.rules.length - 1 }
  )
}

/** A single-line summary of a condition, for canvas rule pills, outline rows,
 *  and branch path rows. Handles the flat single-group shape (unchanged
 *  wording) and the RuleGroupBuilder's OR-of-groups shape ("any of N
 *  groups matched") instead of bailing to "Custom condition" the way it used
 *  to for every nested shape — only a condition genuinely too deep for
 *  RuleGroupBuilder to render (see conditionToGroupDraft's doc) still falls
 *  back to that. */
export function conditionSummary(
  intl: IntlShape,
  condition: GraphCondition,
  attributes: ReadonlyMap<string, AttributeFieldDef> = new Map(),
  teams: ReadonlyMap<string, string> = new Map(),
  personAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map(),
  companyAttributes: ReadonlyMap<string, PersonCompanyAttributeFieldDef> = new Map(),
  ticketTypes: ReadonlyMap<string, string> = new Map()
): string {
  const draft = conditionToGroupDraft(condition)
  if (draft.kind === 'advanced') {
    return intl.formatMessage({
      id: 'admin.automation.graph.summary.customCondition',
      defaultMessage: 'Custom condition',
    })
  }
  if (draft.groups.length > 1) {
    return intl.formatMessage(
      {
        id: 'admin.automation.graph.summary.anyOfGroups',
        defaultMessage: 'Any of {count} groups matched',
      },
      { count: draft.groups.length }
    )
  }
  const only = draft.groups[0]
  if (!only || only.rules.length === 0) {
    return intl.formatMessage({
      id: 'admin.automation.graph.summary.matchesEverything',
      defaultMessage: 'Matches everything',
    })
  }
  return ruleGroupSummary(
    intl,
    only,
    attributes,
    teams,
    personAttributes,
    companyAttributes,
    ticketTypes
  )
}

export const WAIT_UNITS = [
  { value: 'seconds', seconds: 1, singular: 'second', plural: 'seconds' },
  { value: 'minutes', seconds: 60, singular: 'minute', plural: 'minutes' },
  { value: 'hours', seconds: 3600, singular: 'hour', plural: 'hours' },
  { value: 'days', seconds: 86400, singular: 'day', plural: 'days' },
] as const

export type WaitUnit = (typeof WAIT_UNITS)[number]['value']

/** The largest unit that divides the wait evenly (falls back to seconds). */
export function secondsToWaitParts(total: number): { amount: number; unit: WaitUnit } {
  for (let i = WAIT_UNITS.length - 1; i >= 0; i--) {
    const unit = WAIT_UNITS[i]!
    if (total > 0 && total % unit.seconds === 0) {
      return { amount: total / unit.seconds, unit: unit.value }
    }
  }
  return { amount: total, unit: 'minutes' }
}

/** "N units" phrase for a duration in seconds, without a leading verb, so
 *  callers compose their own ("Wait ", "Snooze for ", "For "). Shared by
 *  waitSummary below and the snooze action's relative-duration summary. */
/** A wait unit's name with its count's plural ("5 minutes"), in the page language. */
export const WAIT_UNIT_MESSAGES: Record<WaitUnit, MessageDescriptor> = {
  seconds: {
    id: 'admin.automation.graph.unit.seconds',
    defaultMessage: '{count, plural, one {# second} other {# seconds}}',
  },
  minutes: {
    id: 'admin.automation.graph.unit.minutes',
    defaultMessage: '{count, plural, one {# minute} other {# minutes}}',
  },
  hours: {
    id: 'admin.automation.graph.unit.hours',
    defaultMessage: '{count, plural, one {# hour} other {# hours}}',
  },
  days: {
    id: 'admin.automation.graph.unit.days',
    defaultMessage: '{count, plural, one {# day} other {# days}}',
  },
}

/** A unit's name on its own, for the wait pickers' unit menu. */
export const WAIT_UNIT_NAME_MESSAGES: Record<WaitUnit, MessageDescriptor> = {
  seconds: { id: 'admin.automation.graph.unitName.seconds', defaultMessage: 'seconds' },
  minutes: { id: 'admin.automation.graph.unitName.minutes', defaultMessage: 'minutes' },
  hours: { id: 'admin.automation.graph.unitName.hours', defaultMessage: 'hours' },
  days: { id: 'admin.automation.graph.unitName.days', defaultMessage: 'days' },
}

export function durationPhrase(intl: IntlShape, totalSeconds: number): string {
  const { amount, unit } = secondsToWaitParts(totalSeconds)
  return intl.formatMessage(WAIT_UNIT_MESSAGES[unit], { count: amount })
}

export function waitSummary(intl: IntlShape, totalSeconds: number): string {
  return intl.formatMessage(
    { id: 'admin.automation.graph.summary.wait', defaultMessage: 'Wait {duration}' },
    { duration: durationPhrase(intl, totalSeconds) }
  )
}

/** set_attribute values keep JSON types: "5" stays a number, "vip" a string. */
export function parseAttributeValue(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export function attributeValueText(value: unknown): string {
  if (typeof value === 'string') return value
  return JSON.stringify(value) ?? ''
}

// ---------------------------------------------------------------------------
// The editor draft: visual (tree) or JSON text, switchable both ways.
// ---------------------------------------------------------------------------

export type GraphDraft =
  { mode: 'visual'; tree: WorkflowTree } | { mode: 'json'; text: string; notice?: string }

/**
 * Open a stored graph for editing: visual when the graph is tree-shaped,
 * otherwise JSON mode with the reason (nothing is dropped or rewritten).
 */
export function initialGraphDraft(graph: unknown): GraphDraft {
  if (graph == null) return { mode: 'visual', tree: newTree() }
  const asText = () => JSON.stringify(graph, null, 2) ?? ''
  const valid = validateGraph(graph)
  if (!valid.ok) {
    return {
      mode: 'json',
      text: asText(),
      notice: `The stored graph needs attention: ${valid.error}`,
    }
  }
  const tree = graphToTree(valid.value)
  if (!tree.ok) {
    return {
      mode: 'json',
      text: asText(),
      notice: `Shown as JSON because ${tree.error}. The visual builder needs a single tree of paths.`,
    }
  }
  return { mode: 'visual', tree: tree.value }
}

/** The graph JSON to save, from whichever mode the editor is in. */
export function draftToGraphJson(draft: GraphDraft): Result<WorkflowGraphJson> {
  if (draft.mode === 'json') return parseWorkflowGraphText(draft.text)
  // Re-validate so half-filled steps (e.g. an assign with no teammate) fail
  // here with a readable message instead of a server 400.
  const graph = treeToGraph(draft.tree)
  const check = validateGraph(graph)
  return check.ok ? { ok: true, value: graph } : check
}

// ---------------------------------------------------------------------------
// Step addressing: locate/replace a step by id without threading positional
// callbacks through the render recursion. The fullscreen builder's inspector
// panel is not co-located with the node it edits (the canvas only renders
// cards and reports a selected id), so it needs to turn "step X changed" into
// an updated tree knowing only X's id.
// ---------------------------------------------------------------------------

/** One branch hop (which branch step, which of its paths) from the tree root. */
export interface StepLocation {
  path: { branchId: string; pathKey: string }[]
}

export const ROOT_LOCATION: StepLocation = { path: [] }

/** The steps array a location addresses (the root list, or a branch path's). */
export function stepsAtLocation(tree: WorkflowTree, location: StepLocation): TreeStep[] {
  let steps = tree.steps
  for (const hop of location.path) {
    const branch = steps.find((s) => s.id === hop.branchId)
    const paths = branch ? stepPaths(branch) : null
    if (!paths) return []
    const path = paths.find((p) => p.key === hop.pathKey)
    steps = path ? path.steps : []
  }
  return steps
}

function replaceStepsAtLocation(
  tree: WorkflowTree,
  location: StepLocation,
  steps: TreeStep[]
): WorkflowTree {
  if (location.path.length === 0) return { ...tree, steps }
  const replaceIn = (current: TreeStep[], hops: StepLocation['path']): TreeStep[] => {
    const [hop, ...rest] = hops
    return current.map((s) => {
      if (!hop || s.id !== hop.branchId) return s
      const paths = stepPaths(s)
      if (!paths) return s
      const path = paths.find((p) => p.key === hop.pathKey)
      const nextSteps = rest.length === 0 ? steps : replaceIn(path?.steps ?? [], rest)
      return withPathSteps(s, hop.pathKey, nextSteps)
    })
  }
  return { ...tree, steps: replaceIn(tree.steps, location.path) }
}

/** Find a step anywhere in the tree by id, with the location needed to update it. */
export function findStepById(
  tree: WorkflowTree,
  id: string
): { step: TreeStep; location: StepLocation } | null {
  const search = (
    steps: TreeStep[],
    location: StepLocation
  ): { step: TreeStep; location: StepLocation } | null => {
    for (const step of steps) {
      if (step.id === id) return { step, location }
      const paths = stepPaths(step)
      if (paths) {
        for (const p of paths) {
          const found = search(p.steps, {
            path: [...location.path, { branchId: step.id, pathKey: p.key }],
          })
          if (found) return found
        }
      }
    }
    return null
  }
  return search(tree.steps, ROOT_LOCATION)
}

/** Insert `step` at `index` within the steps array `location` addresses. */
export function insertStepAt(
  tree: WorkflowTree,
  location: StepLocation,
  index: number,
  step: TreeStep
): WorkflowTree {
  return replaceStepsAtLocation(
    tree,
    location,
    insertStep(stepsAtLocation(tree, location), index, step)
  )
}

/** Replace the step with `id` (wherever it is) via `updater`. A no-op if missing. */
export function updateStepById(
  tree: WorkflowTree,
  id: string,
  updater: (step: TreeStep) => TreeStep
): WorkflowTree {
  const found = findStepById(tree, id)
  if (!found) return tree
  const steps = stepsAtLocation(tree, found.location)
  return replaceStepsAtLocation(
    tree,
    found.location,
    steps.map((s) => (s.id === id ? updater(s) : s))
  )
}

/** Remove the step with `id` (wherever it is), along with any nested steps. */
export function removeStepById(tree: WorkflowTree, id: string): WorkflowTree {
  const found = findStepById(tree, id)
  if (!found) return tree
  const steps = stepsAtLocation(tree, found.location)
  return replaceStepsAtLocation(
    tree,
    found.location,
    steps.filter((s) => s.id !== id)
  )
}

// ---------------------------------------------------------------------------
// Per-step issues: the subset of validateAction's rules that apply to an
// already-typed GraphAction. Every step in a WorkflowTree is well-formed (it
// came from a validated graph or from createStep's defaults), so the only
// thing left to flag is a step still missing a required choice — e.g. an
// "Assign to team" step with no team picked yet. Kept in sync with
// validateAction by hand: that one validates unknown JSON and prefixes a
// "where", this one validates a typed action for a plain message, so they
// can't share one function body.
// ---------------------------------------------------------------------------

/** Sentinel ref prefix used by workflow templates for config only the workspace
 *  can supply (a team id, an SLA policy id). Sentinels keep template graphs
 *  schema-valid so they create cleanly, while reading as unset here so the list
 *  badge and the builder's issues chip demand setup before going live. */
export const NEEDS_SETUP_PREFIX = 'needs-setup-'
export const NEEDS_SETUP_TEAM = `${NEEDS_SETUP_PREFIX}team`

/** True when the ref is a template placeholder rather than a real id. */
export function isNeedsSetupRef(v: string | undefined): boolean {
  return typeof v === 'string' && v.startsWith(NEEDS_SETUP_PREFIX)
}

const isSetRef = (v: string | undefined): boolean => Boolean(v) && !isNeedsSetupRef(v)

// ---------------------------------------------------------------------------
// Conversational block summaries + issues (Phase C, slice C-5): the outline
// row / canvas card text for each of the 8 new kinds, and the collectStepIssues
// rules the "Set live" gate enforces for them.
// ---------------------------------------------------------------------------

function attributeLabel(
  intl: IntlShape,
  key: string,
  attributes: ReadonlyMap<string, AttributeFieldDef>
): string {
  if (!key) {
    return intl.formatMessage({
      id: 'admin.automation.graph.summary.chooseAttribute',
      defaultMessage: 'Choose an attribute…',
    })
  }
  return attributes.get(key)?.label ?? key
}

export function collectDataSummary(
  intl: IntlShape,
  step: Extract<TreeStep, { kind: 'collect_data' }>,
  attributes: ReadonlyMap<string, AttributeFieldDef> = new Map()
): string {
  return intl.formatMessage(
    { id: 'admin.automation.graph.summary.collect', defaultMessage: 'Collect {attribute}' },
    { attribute: attributeLabel(intl, step.attributeKey, attributes) }
  )
}

export function collectReplySummary(
  intl: IntlShape,
  step: Extract<TreeStep, { kind: 'collect_reply' }>,
  attributes: ReadonlyMap<string, AttributeFieldDef> = new Map()
): string {
  return intl.formatMessage(
    {
      id: 'admin.automation.graph.summary.saveReplyTo',
      defaultMessage: 'Save reply to {attribute}',
    },
    { attribute: attributeLabel(intl, step.attributeKey, attributes) }
  )
}

export function replyButtonsSummary(
  intl: IntlShape,
  step: Extract<TreeStep, { kind: 'reply_buttons' }>
): string {
  const labels = step.paths.map((p) => p.label).filter(Boolean)
  return labels.length === 0
    ? intl.formatMessage({
        id: 'admin.automation.graph.summary.noButtons',
        defaultMessage: 'No buttons yet',
      })
    : labels.join(' · ')
}

export function csatSummary(
  intl: IntlShape,
  step: Extract<TreeStep, { kind: 'request_csat' }>
): string {
  const n = step.paths.length
  return n === 0
    ? intl.formatMessage(BLOCK_STEP_MESSAGES.request_csat)
    : intl.formatMessage(
        {
          id: 'admin.automation.graph.summary.csatBranches',
          defaultMessage:
            '{count, plural, one {Ask for a rating · branches on # rating} other {Ask for a rating · branches on # ratings}}',
        },
        { count: n }
      )
}

/** Kinds SEND_BLOCK_KINDS/COLLECT_BLOCK_KINDS both cover — every
 *  conversational block, for the standalone-disable_composer adjacency
 *  check below (only the two interactive/interrupt-relevant kinds count as
 *  "adjacent", per the contract's interrupt matrix). */
const INTERRUPT_RELEVANT_KINDS = new Set<TreeStep['kind']>(['reply_buttons', 'request_csat'])

/** Per-block-kind "Set live" issue, mirroring actionIssue's shape for the
 *  pre-existing action steps. Covers the brief's amendment-3-adjacent gate
 *  rules: an empty message body, zero buttons, a missing attribute pick. */
/** What a step still needs, worded for the canvas and the inspector. */
export const STEP_ISSUE_MESSAGES = {
  writeMessage: {
    id: 'admin.automation.graph.issue.writeMessage',
    defaultMessage: 'Write the message',
  },
  addButton: {
    id: 'admin.automation.graph.issue.addButton',
    defaultMessage: 'Add at least one button',
  },
  buttonLabel: {
    id: 'admin.automation.graph.issue.buttonLabel',
    defaultMessage: 'Every button needs a label',
  },
  writePrompt: {
    id: 'admin.automation.graph.issue.writePrompt',
    defaultMessage: 'Write the prompt',
  },
  chooseAttribute: {
    id: 'admin.automation.graph.issue.chooseAttribute',
    defaultMessage: 'Choose an attribute',
  },
  chooseTeammate: {
    id: 'admin.automation.graph.issue.chooseTeammate',
    defaultMessage: 'Choose a teammate to assign',
  },
  chooseTeam: {
    id: 'admin.automation.graph.issue.chooseTeam',
    defaultMessage: 'Choose a team to assign',
  },
  chooseTagToAdd: {
    id: 'admin.automation.graph.issue.chooseTagToAdd',
    defaultMessage: 'Choose a tag to add',
  },
  chooseTagToRemove: {
    id: 'admin.automation.graph.issue.chooseTagToRemove',
    defaultMessage: 'Choose a tag to remove',
  },
  chooseSla: {
    id: 'admin.automation.graph.issue.chooseSla',
    defaultMessage: 'Choose an SLA policy',
  },
  chooseSnooze: {
    id: 'admin.automation.graph.issue.chooseSnooze',
    defaultMessage: 'Choose how long to snooze for',
  },
  writeNote: { id: 'admin.automation.graph.issue.writeNote', defaultMessage: 'Write the note' },
  chooseTicketStatus: {
    id: 'admin.automation.graph.issue.chooseTicketStatus',
    defaultMessage: 'Choose a ticket status',
  },
  chooseTicketDue: {
    id: 'admin.automation.graph.issue.chooseTicketDue',
    defaultMessage: 'Choose how far ahead it is due',
  },
  chooseWatcher: {
    id: 'admin.automation.graph.issue.chooseWatcher',
    defaultMessage: 'Choose a teammate to add',
  },
  webhookUrl: {
    id: 'admin.automation.graph.issue.webhookUrl',
    defaultMessage: 'Enter a valid HTTPS webhook URL',
  },
  notifyWho: {
    id: 'admin.automation.graph.issue.notifyWho',
    defaultMessage: 'Choose who to notify',
  },
  chatChannel: {
    id: 'admin.automation.graph.issue.chatChannel',
    defaultMessage: 'Choose a chat channel',
  },
  writeUpdate: {
    id: 'admin.automation.graph.issue.writeUpdate',
    defaultMessage: 'Write the update',
  },
  classRestricted: {
    id: 'admin.automation.graph.issue.classRestricted',
    defaultMessage:
      'Only allowed in a customer-facing workflow. A background run parked here could never resume',
  },
  audience: {
    id: 'admin.automation.graph.issue.audience',
    defaultMessage: 'Audience needs a complete condition',
  },
  conditionValue: {
    id: 'admin.automation.graph.issue.conditionValue',
    defaultMessage: 'This condition is missing a value',
  },
  branchValue: {
    id: 'admin.automation.graph.issue.branchValue',
    defaultMessage: 'A branch path is missing a condition value',
  },
  disableComposer: {
    id: 'admin.automation.graph.issue.disableComposer',
    defaultMessage: 'Place this next to a reply-buttons or rating step, or remove it',
  },
} satisfies Record<string, MessageDescriptor>

function blockStepIssue(step: TreeStep): MessageDescriptor | null {
  switch (step.kind) {
    case 'message':
      return isBlockBodyEmpty(step.body) ? STEP_ISSUE_MESSAGES.writeMessage : null
    case 'send_ticket_form':
      // The form card itself is the content; the intro body is optional.
      return null
    case 'reply_buttons':
      if (step.paths.length === 0) return STEP_ISSUE_MESSAGES.addButton
      if (step.paths.some((p) => !p.label.trim())) return STEP_ISSUE_MESSAGES.buttonLabel
      return isBlockBodyEmpty(step.body) ? STEP_ISSUE_MESSAGES.writePrompt : null
    case 'collect_data':
      // isSetRef (not a bare truthiness check) so a template's needs-setup-
      // attribute sentinel also reads as unresolved, same as every other
      // workspace ref (team/policy/tag) actionIssue already gates on.
      if (!isSetRef(step.attributeKey)) return STEP_ISSUE_MESSAGES.chooseAttribute
      return isBlockBodyEmpty(step.body) ? STEP_ISSUE_MESSAGES.writePrompt : null
    case 'collect_reply':
      if (!isSetRef(step.attributeKey)) return STEP_ISSUE_MESSAGES.chooseAttribute
      return isBlockBodyEmpty(step.body) ? STEP_ISSUE_MESSAGES.writePrompt : null
    case 'request_csat':
      return isBlockBodyEmpty(step.body) ? STEP_ISSUE_MESSAGES.writePrompt : null
    default:
      return null
  }
}

export function actionIssue(action: GraphAction): MessageDescriptor | null {
  switch (action.type) {
    case 'assign_agent':
      return isSetRef(action.principalId) ? null : STEP_ISSUE_MESSAGES.chooseTeammate
    case 'assign_team':
      return isSetRef(action.teamId) ? null : STEP_ISSUE_MESSAGES.chooseTeam
    case 'add_tag':
      return isSetRef(action.tagId) ? null : STEP_ISSUE_MESSAGES.chooseTagToAdd
    case 'remove_tag':
      return isSetRef(action.tagId) ? null : STEP_ISSUE_MESSAGES.chooseTagToRemove
    case 'apply_sla':
      return isSetRef(action.policyId) ? null : STEP_ISSUE_MESSAGES.chooseSla
    case 'set_attribute':
      return action.key ? null : STEP_ISSUE_MESSAGES.chooseAttribute
    case 'snooze':
      // A relative snooze with no (or zero) duration never actually pauses —
      // the legacy absolute/until-reply form has no equivalent "unset" state
      // (untilIso is always either a real timestamp or explicitly null).
      return 'seconds' in action && action.seconds <= 0 ? STEP_ISSUE_MESSAGES.chooseSnooze : null
    case 'add_note':
      return action.body.trim() ? null : STEP_ISSUE_MESSAGES.writeNote
    case 'set_ticket_status':
      return isSetRef(action.statusId) ? null : STEP_ISSUE_MESSAGES.chooseTicketStatus
    case 'set_ticket_due_date':
      // A date or an explicit clear is always complete; a relative offset
      // under a minute is one the server rejects on save.
      return 'seconds' in action && action.seconds < 60 ? STEP_ISSUE_MESSAGES.chooseTicketDue : null
    case 'add_ticket_watcher':
      return isSetRef(action.principalId) ? null : STEP_ISSUE_MESSAGES.chooseWatcher
    case 'send_webhook':
      return isLikelyUrl(action.url) ? null : STEP_ISSUE_MESSAGES.webhookUrl
    case 'notify_team':
      return action.principalIds.length > 0 ? null : STEP_ISSUE_MESSAGES.notifyWho
    case 'post_to_chat':
      return action.integrationId && action.channelId ? null : STEP_ISSUE_MESSAGES.chatChannel
    case 'add_status_incident_update':
      return action.body.trim() ? null : STEP_ISSUE_MESSAGES.writeUpdate
    case 'set_priority':
    case 'close':
    case 'reopen':
    case 'convert_to_ticket':
    case 'post_status_incident':
    case 'snooze_status_incident':
      return null
  }
}

/** Empty rules, including template placeholders, must be completed before activation. */
export function conditionNeedsSetup(condition: GraphCondition | undefined): boolean {
  if (!condition) return true
  if ('field' in condition) {
    if (!condition.field) return true
    if (VALUELESS_OPERATORS.has(condition.op)) return false
    const value = condition.value
    if (value === undefined || value === null || value === '') return true
    if (Array.isArray(value) && value.length === 0) return true
    if (typeof value === 'string' && isNeedsSetupRef(value)) return true
    return false
  }
  const children = [...(condition.all ?? []), ...(condition.any ?? [])]
  if (children.length === 0) return true
  return children.some(conditionNeedsSetup)
}

/** Only an explicit final fallback may omit its condition. Deleting a
 * normal path's last rule never makes it a fallback. */
export function pathNeedsSetup(path: BranchPath, index: number, paths: BranchPath[]): boolean {
  return path.otherwise
    ? index !== paths.length - 1 || Object.keys(path.condition).length > 0
    : conditionNeedsSetup(path.condition)
}

export function referencesRecipient(c: GraphCondition | undefined): boolean {
  if (!c) return false
  if ('field' in c) return c.field === 'conversation.inbound_address'
  return (c.all ?? []).some(referencesRecipient) || (c.any ?? []).some(referencesRecipient)
}

export function needsRecipients(steps: TreeStep[]): boolean {
  return steps.some(
    (step) =>
      (step.kind === 'condition' && referencesRecipient(step.condition)) ||
      (step.kind === 'branch' && step.paths.some((p) => referencesRecipient(p.condition))) ||
      !!stepPaths(step)?.some((path) => needsRecipients(path.steps))
  )
}

function disconnected(c: GraphCondition | undefined, addresses?: ReadonlySet<string>): boolean {
  if (!c || !addresses) return false
  if ('field' in c)
    return (
      c.field === 'conversation.inbound_address' &&
      !VALUELESS_OPERATORS.has(c.op) &&
      typeof c.value === 'string' &&
      !!c.value &&
      !addresses.has(c.value)
    )
  return [...(c.all ?? []), ...(c.any ?? [])].some((rule) => disconnected(rule, addresses))
}

/** Two literal equalities for the same recipient cannot both be reached.
 * Conditions containing other fields are allowed to narrow a first match. */
export function recipientIssue(
  path: BranchPath,
  index: number,
  paths: BranchPath[],
  addresses?: ReadonlySet<string>
): MessageDescriptor | undefined {
  const c = path.condition
  if (disconnected(c, addresses)) return R.removed
  if (
    'field' in c &&
    c.field === 'conversation.inbound_address' &&
    c.op === 'eq' &&
    c.value &&
    paths
      .slice(0, index)
      .some(
        (p) =>
          'field' in p.condition &&
          p.condition.field === c.field &&
          p.condition.op === 'eq' &&
          p.condition.value === c.value
      )
  )
    return R.duplicate
}

/** One warning per node, plus a separate count of unresolved path conditions. */
function inspectSetup(
  tree: WorkflowTree,
  workflowClass: WorkflowClassValue = 'customer_facing',
  triggerSettings?: { audience?: GraphCondition; addresses?: ReadonlySet<string> }
) {
  let branchOptions = 0
  let incompleteBranches = 0
  const issues = new Map<string, MessageDescriptor>()
  const addresses = triggerSettings?.addresses
  if (disconnected(triggerSettings?.audience, addresses)) {
    issues.set('trigger-audience', R.removed)
  } else if (triggerSettings?.audience && conditionNeedsSetup(triggerSettings.audience)) {
    issues.set('trigger-audience', STEP_ISSUE_MESSAGES.audience)
  }
  const walk = (steps: TreeStep[]) => {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!
      if (workflowClass !== 'customer_facing' && PARKING_BLOCK_KINDS.has(step.kind)) {
        issues.set(step.id, STEP_ISSUE_MESSAGES.classRestricted)
      } else if (step.kind === 'action') {
        const message = actionIssue(step.action)
        if (message) issues.set(step.id, message)
      } else if (step.kind === 'condition') {
        if (disconnected(step.condition, addresses)) {
          issues.set(step.id, R.removed)
        } else if (conditionNeedsSetup(step.condition)) {
          issues.set(step.id, STEP_ISSUE_MESSAGES.conditionValue)
        }
      } else if (step.kind === 'branch') {
        const pathIssues = step.paths.map((path, i, paths) =>
          recipientIssue(path, i, paths, addresses)
        )
        const missing = step.paths.length
          ? step.paths.filter((path, i, paths) => pathNeedsSetup(path, i, paths) || pathIssues[i])
              .length
          : 1
        if (missing) {
          branchOptions += missing
          incompleteBranches++
          issues.set(step.id, pathIssues.find(Boolean) ?? STEP_ISSUE_MESSAGES.branchValue)
        }
      } else if (step.kind === 'disable_composer') {
        const adjacent = (s: TreeStep | undefined) => !!s && INTERRUPT_RELEVANT_KINDS.has(s.kind)
        if (!adjacent(steps[i - 1]) && !adjacent(steps[i + 1])) {
          issues.set(step.id, STEP_ISSUE_MESSAGES.disableComposer)
        }
      } else {
        const message = blockStepIssue(step)
        if (message) issues.set(step.id, message)
      }
      const paths = stepPaths(step)
      if (paths) for (const p of paths) walk(p.steps)
    }
  }
  walk(tree.steps)
  // Each unfinished condition is a separate thing to fix, even when the
  // canvas shows just one warning on their shared branch card.
  return { issues, branchOptions, other: issues.size - incompleteBranches }
}

export function collectStepIssues(...args: Parameters<typeof inspectSetup>) {
  return inspectSetup(...args).issues
}

export function countSetupIssues(...args: Parameters<typeof inspectSetup>) {
  const { branchOptions, other } = inspectSetup(...args)
  return { branchOptions, other }
}

/** A condition alone (or an empty split) can never do any work. */
export function hasWorkflowActions(steps: TreeStep[]): boolean {
  return steps.some((step) =>
    step.kind === 'branch'
      ? step.paths.some((p) => hasWorkflowActions(p.steps))
      : step.kind !== 'condition' && step.kind !== 'wait'
  )
}

export interface DraftIssues {
  count: number
  ids: ReadonlySet<string>
  firstId: string | null
  /** A structural problem (bad JSON, a cycle, an orphan step) blocking save entirely. */
  blocking: string | null
}

/** Validation summary for the top bar's issues chip and the Set-live gate.
 *  `workflowClass` (Phase C, slice C-6, default 'customer_facing' — see
 *  collectStepIssues' doc) also gates JSON mode: a JSON edit is the same
 *  "already-stored-shape" write path create/updateWorkflowFn validates
 *  server-side, so a parking-kind node saved into a non-customer_facing
 *  workflow via JSON mode is surfaced here as a blocking error too, instead
 *  of only failing as a server 400 after Save is clicked.
 */
export function draftIssues(
  draft: GraphDraft,
  workflowClass: WorkflowClassValue = 'customer_facing',
  triggerSettings?: { audience?: GraphCondition; addresses?: ReadonlySet<string> }
): DraftIssues {
  if (draft.mode === 'json') {
    const parsed = parseWorkflowGraphText(draft.text)
    if (!parsed.ok) return { count: 1, ids: new Set(), firstId: null, blocking: parsed.error }
    const classIssue = classRestrictedNodeIssue(parsed.value, workflowClass)
    if (classIssue) return { count: 1, ids: new Set(), firstId: null, blocking: classIssue }
    // Switching view must not bypass incomplete template and audience checks.
    const tree = graphToTree(parsed.value)
    if (tree.ok) {
      if (!hasWorkflowActions(tree.value.steps))
        return { count: 1, ids: new Set(), firstId: null, blocking: null }
      return draftIssues({ mode: 'visual', tree: tree.value }, workflowClass, triggerSettings)
    }
    return { count: 0, ids: new Set(), firstId: null, blocking: null }
  }
  const {
    issues: stepIssues,
    branchOptions,
    other,
  } = inspectSetup(draft.tree, workflowClass, triggerSettings)
  const ids = new Set(stepIssues.keys())
  const [firstId = null] = ids
  return { count: branchOptions + other, ids, firstId, blocking: null }
}

// ---------------------------------------------------------------------------
// Outline: a flat top-to-bottom list for the builder's left rail, derived from
// the same tree the canvas renders. Branch paths get an unselectable section
// header row ("Path A · Billing"); everything else is one selectable row per
// step, indented one level per branch nesting.
// ---------------------------------------------------------------------------

export type OutlineEntry =
  | { kind: 'trigger'; id: string; label: string; depth: number; hasIssue: false }
  | { kind: TreeStep['kind']; id: string; label: string; depth: number; hasIssue: boolean }
  | { kind: 'path-header'; label: string; depth: number }

export const PATH_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

export function stepLabel(intl: IntlShape, step: TreeStep, labels: EntityLabels): string {
  switch (step.kind) {
    case 'action':
      return actionSummary(intl, step.action, labels)
    case 'condition':
      return conditionSummary(
        intl,
        step.condition,
        labels.attributes,
        labels.teams,
        labels.personAttributes,
        labels.companyAttributes,
        labels.ticketTypes
      )
    case 'wait':
      return waitSummary(intl, step.seconds)
    case 'branch':
      return intl.formatMessage(
        {
          id: 'admin.automation.graph.summary.branchPaths',
          defaultMessage: '{count, plural, one {Branch · # path} other {Branch · # paths}}',
        },
        { count: step.paths.length }
      )
    case 'message':
      return blockBodyPreview(intl, step.body)
    case 'send_ticket_form': {
      const summary = isBlockBodyEmpty(step.body)
        ? intl.formatMessage(BLOCK_STEP_MESSAGES.send_ticket_form)
        : `${intl.formatMessage(BLOCK_STEP_MESSAGES.send_ticket_form)} · ${blockBodyPreview(intl, step.body)}`
      return step.askDueDate
        ? intl.formatMessage(
            {
              id: 'admin.automation.graph.summary.ticketFormAsksDueDate',
              defaultMessage: '{summary} · asks for a due date',
            },
            { summary }
          )
        : summary
    }
    case 'show_reply_time':
    case 'disable_composer':
    case 'let_assistant_answer':
      return intl.formatMessage(BLOCK_STEP_MESSAGES[step.kind])
    case 'reply_buttons':
      return replyButtonsSummary(intl, step)
    case 'collect_data':
      return collectDataSummary(intl, step, labels.attributes)
    case 'collect_reply':
      return collectReplySummary(intl, step, labels.attributes)
    case 'request_csat':
      return csatSummary(intl, step)
  }
}

/**
 * A path's name in the page language: the AI agent's two fixed paths and a
 * rating path are worded by key; any other path keeps the name it was given.
 */
export function pathLabel(
  intl: IntlShape,
  step: Pick<TreeStep, 'kind'>,
  path: { key: string; label: string }
): string {
  if (step.kind === 'request_csat' && path.key in RATING_MESSAGES) {
    const key = path.key as RatingKey
    return `${RATING_EMOJI[key]} ${intl.formatMessage(RATING_MESSAGES[key])}`
  }
  if (step.kind !== 'let_assistant_answer') return path.label
  if (path.key === LET_ASSISTANT_DEFAULT_KEY) {
    return intl.formatMessage({
      id: 'admin.automation.graph.path.continues',
      defaultMessage: 'Continues',
    })
  }
  if (path.key === LET_ASSISTANT_ESCALATED_KEY) {
    return intl.formatMessage({
      id: 'admin.automation.graph.path.escalated',
      defaultMessage: 'If escalated to a human',
    })
  }
  return path.label
}

export function deriveOutline(
  intl: IntlShape,
  tree: WorkflowTree,
  triggerLabelText: string,
  issues: ReadonlyMap<string, unknown>,
  labels: EntityLabels = {}
): OutlineEntry[] {
  const entries: OutlineEntry[] = [
    { kind: 'trigger', id: tree.triggerId, label: triggerLabelText, depth: 0, hasIssue: false },
  ]
  const walk = (steps: TreeStep[], depth: number) => {
    for (const step of steps) {
      entries.push({
        kind: step.kind,
        id: step.id,
        label: stepLabel(intl, step, labels),
        depth,
        hasIssue: issues.has(step.id),
      })
      const paths = stepPaths(step)
      if (paths) {
        paths.forEach((p, i) => {
          const path = step.kind === 'branch' ? step.paths[i] : undefined
          const letter = path ? intl.formatNumber(i + 1) : (PATH_LETTERS[i] ?? String(i + 1))
          const name = path
            ? conditionNeedsSetup(path.condition)
              ? intl.formatMessage(M.configure)
              : conditionSummary(
                  intl,
                  path.condition,
                  labels.attributes,
                  labels.teams,
                  labels.personAttributes,
                  labels.companyAttributes,
                  labels.ticketTypes
                )
            : pathLabel(intl, step, p)
          entries.push({
            kind: 'path-header',
            label: path?.otherwise
              ? intl.formatMessage(M.otherwise)
              : intl.formatMessage(
                  {
                    id: 'admin.automation.graph.path.header',
                    defaultMessage: 'Path {letter} · {name}',
                  },
                  { letter, name }
                ),
            depth: depth + 1,
          })
          walk(p.steps, depth + 1)
        })
      }
    }
  }
  walk(tree.steps, 0)
  return entries
}

// ---------------------------------------------------------------------------
// Insertion context: the inspector palette's subtitle when a "+" connector is
// active ("Inserts in path B · Bug reports", "Appends to path A · Billing").
// Additive helper for the React Flow canvas rebuild — the trunk/path framing
// mirrors deriveOutline's path headers so the two stay in the same voice.
// ---------------------------------------------------------------------------

/** Human-readable description of where a pending palette insertion lands. */
export function describeInsertionContext(
  intl: IntlShape,
  tree: WorkflowTree,
  location: StepLocation,
  index: number
): string {
  const steps = stepsAtLocation(tree, location)
  const appending = index >= steps.length

  if (location.path.length === 0) {
    return intl.formatMessage(
      appending
        ? {
            id: 'admin.automation.graph.insert.appendWorkflow',
            defaultMessage: 'Appends to the workflow',
          }
        : {
            id: 'admin.automation.graph.insert.insertWorkflow',
            defaultMessage: 'Inserts into the workflow',
          }
    )
  }

  const lastHop = location.path[location.path.length - 1]!
  const branch = findStepById(tree, lastHop.branchId)?.step
  const paths = branch ? (stepPaths(branch) ?? []) : []
  const pathIndex = paths.findIndex((p) => p.key === lastHop.pathKey)
  const letter =
    branch?.kind === 'branch'
      ? intl.formatNumber(pathIndex + 1)
      : (PATH_LETTERS[pathIndex] ?? String(pathIndex + 1))
  const path = paths[pathIndex]
  const name =
    branch?.kind === 'branch' && branch.paths[pathIndex]?.otherwise
      ? intl.formatMessage(M.otherwise)
      : path && branch
        ? pathLabel(intl, branch, path)
        : lastHop.pathKey
  return intl.formatMessage(
    appending
      ? {
          id: 'admin.automation.graph.insert.appendPath',
          defaultMessage: 'Appends to path {letter} · {name}',
        }
      : {
          id: 'admin.automation.graph.insert.insertPath',
          defaultMessage: 'Inserts in path {letter} · {name}',
        },
    { letter, name }
  )
}
