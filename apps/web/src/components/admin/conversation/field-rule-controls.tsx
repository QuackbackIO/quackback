import { lazy, Suspense } from 'react'
import {
  isDateOperator,
  validDateTarget,
  type DateOperator,
} from '@/lib/shared/conversation/date-rules'
import {
  VALUELESS_ATTRIBUTE_OPERATORS,
  type ConversationAttributeOperator,
  type ConversationViewAttributeRule,
} from '@/lib/shared/conversation/views'
import {
  coerceTicketTypeId,
  ticketOptionName,
  type TicketFormField,
  type TicketTypeDTO,
} from '@/lib/shared/tickets'
import type { ConversationAttributeItem } from '@/lib/client/queries/conversation-attributes'
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
  SelectItem,
} from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { cn } from '@/lib/shared/utils'
import { DateRuleControls, DATE_RULE_MESSAGES } from './date-rule-input'
import type { AttributeInputValue } from '@/components/admin/conversation/attribute-value-input'

// Only a field rule being edited needs this. The inbox loads this file at once.
const AttributeValueInput = lazy(() =>
  import('@/components/admin/conversation/attribute-value-input').then((m) => ({
    default: m.AttributeValueInput,
  }))
)

export type TicketRuleType = Pick<TicketTypeDTO, 'id' | 'name' | 'fields'>
type Definition = Pick<ConversationAttributeItem, 'fieldType' | 'options'>
export type AttributeDraftRule = (
  { field: 'attribute' } | { field: 'ticket_field'; ticketTypeId: string }
) & {
  key: string
  operator: ConversationAttributeOperator
  value: AttributeInputValue
}

export function fieldRule(rule: AttributeDraftRule): ConversationViewAttributeRule | null {
  if (!rule.key) return null
  const value = VALUELESS_ATTRIBUTE_OPERATORS.has(rule.operator) ? undefined : rule.value
  if (value === null || value === '') return null
  if (rule.field === 'ticket_field') {
    // Checked by hand: the inbox shows these controls and must not load the full
    // validation. The server still runs it on every list and saved view.
    const { key, operator } = rule
    const ticketTypeId = coerceTicketTypeId(rule.ticketTypeId)
    if (!ticketTypeId || operator === 'includes_any' || operator === 'excludes_all') return null
    if (value === undefined) {
      return VALUELESS_ATTRIBUTE_OPERATORS.has(operator)
        ? { field: 'ticket_field', ticketTypeId, key, operator }
        : null
    }
    if (Array.isArray(value) || (typeof value === 'string' && value.length > 500)) return null
    if (typeof value === 'number' && !Number.isFinite(value)) return null
    if (isDateOperator(operator) && !validDateTarget(operator, value)) return null
    return { field: 'ticket_field', ticketTypeId, key, operator, value }
  }
  return { ...rule, value }
}

export function fieldValue(rule: AttributeDraftRule) {
  return rule.field === 'ticket_field'
    ? `ticket:${rule.ticketTypeId}:${rule.key}`
    : `attr:${rule.key}`
}

export function findTicketField(
  types: TicketRuleType[],
  rule: ConversationViewAttributeRule | AttributeDraftRule
) {
  if (rule.field === 'ticket_field')
    return types.find((t) => t.id === rule.ticketTypeId)?.fields.find((f) => f.key === rule.key)
}

function ticketDefinition(field: TicketFormField): Definition {
  return {
    fieldType: field.type === 'long_text' ? 'text' : field.type,
    options: field.options?.map((label) => ({ id: label, label })) ?? null,
  }
}

export function defaultTicketRule(
  ticketTypeId: string,
  field: TicketFormField
): AttributeDraftRule {
  return {
    ...defaultAttributeRule(field.key, ticketDefinition(field)),
    field: 'ticket_field',
    ticketTypeId,
  }
}

/** Operators offered per attribute field type — mirrors
 *  ATTRIBUTE_OPERATORS_BY_TYPE in components/admin/automation/workflow-graph.ts
 *  (re-declared, not imported: that module is workflow-builder-specific and
 *  pulls in workflow-schema types this dialog has no business depending on). */
const ATTRIBUTE_OPERATORS_BY_TYPE: Record<
  ConversationAttributeItem['fieldType'],
  readonly Exclude<ConversationAttributeOperator, DateOperator>[]
> = {
  text: ['contains', 'not_contains', 'eq', 'neq', 'is_set', 'is_empty'],
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'is_set', 'is_empty'],
  select: ['eq', 'neq', 'is_set', 'is_empty'],
  multi_select: ['includes_any', 'excludes_all', 'is_set', 'is_empty'],
  checkbox: ['eq'],
  date: ['is_set', 'is_empty'],
}

export const FIELD_OPERATOR_MESSAGES = {
  ...DATE_RULE_MESSAGES,
  eq: { id: 'admin.inbox.fieldRule.eq', defaultMessage: 'is' },
  neq: { id: 'admin.inbox.fieldRule.neq', defaultMessage: 'is not' },
  contains: { id: 'admin.inbox.fieldRule.contains', defaultMessage: 'contains' },
  not_contains: {
    id: 'admin.inbox.fieldRule.notContains',
    defaultMessage: "doesn't contain",
  },
  gt: { id: 'admin.inbox.fieldRule.gt', defaultMessage: 'is more than' },
  gte: { id: 'admin.inbox.fieldRule.gte', defaultMessage: 'is at least' },
  lt: { id: 'admin.inbox.fieldRule.lt', defaultMessage: 'is less than' },
  lte: { id: 'admin.inbox.fieldRule.lte', defaultMessage: 'is at most' },
  includes_any: {
    id: 'admin.inbox.fieldRule.includesAny',
    defaultMessage: 'includes any of',
  },
  excludes_all: {
    id: 'admin.inbox.fieldRule.excludesAll',
    defaultMessage: 'includes none of',
  },
}

/** The default draft for a freshly-picked attribute — first operator for its
 *  type, a sensible starting value (or null for valueless-first types). */
export function defaultAttributeRule(key: string, def?: Definition): AttributeDraftRule {
  const operators = def ? ATTRIBUTE_OPERATORS_BY_TYPE[def.fieldType] : (['is_set'] as const)
  const operator = operators[0]!
  const value: AttributeInputValue =
    !def || VALUELESS_ATTRIBUTE_OPERATORS.has(operator)
      ? null
      : def.fieldType === 'select'
        ? (def.options?.[0]?.id ?? null)
        : def.fieldType === 'checkbox'
          ? false
          : null
  return { field: 'attribute', key, operator, value }
}

/** The operator + value controls for an attribute rule row: an operator
 *  picker scoped to the definition's field type, then (unless the operator is
 *  valueless) the same typed `AttributeValueInput` the macro/workflow editors
 *  use — option-id pickers for select/multi_select, a switch for checkbox,
 *  etc. Degrades to a bare operator picker with no value control when the key
 *  has no live definition (archived / unknown), same as the workflow
 *  condition editor's unknown-attribute fallback. */
export function AttributeRuleControls({
  rule,
  attribute,
  ticketTypes,
  onChange,
}: {
  rule: AttributeDraftRule
  attribute?: Definition
  ticketTypes: TicketRuleType[]
  onChange: (rule: AttributeDraftRule) => void
}) {
  const intl = useOptionalIntl()
  const field = findTicketField(ticketTypes, rule)
  const def = field ? ticketDefinition(field) : attribute
  const value =
    field && typeof rule.value === 'string' ? ticketOptionName(field, rule.value) : rule.value
  if (def?.fieldType === 'date' || isDateOperator(rule.operator)) {
    return (
      <DateRuleControls
        operator={rule.operator}
        value={value}
        onChange={(operator, value) => onChange({ ...rule, operator, value: value ?? null })}
      />
    )
  }
  const operators = def
    ? ATTRIBUTE_OPERATORS_BY_TYPE[def.fieldType]
    : (['is_set', 'is_empty'] as const)
  const needsValue = !VALUELESS_ATTRIBUTE_OPERATORS.has(rule.operator)

  const setOperator = (operator: ConversationAttributeOperator) =>
    onChange({
      ...rule,
      operator,
      value: VALUELESS_ATTRIBUTE_OPERATORS.has(operator) ? null : rule.value,
    })

  return (
    <>
      <Select
        value={rule.operator}
        onValueChange={(v) => setOperator(v as ConversationAttributeOperator)}
      >
        <SelectTrigger className={cn('shrink-0', needsValue ? 'w-36' : 'min-w-0 flex-1')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {operators.map((op) => (
            <SelectItem key={op} value={op}>
              {intl.formatMessage(FIELD_OPERATOR_MESSAGES[op])}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {needsValue &&
        (def ? (
          <Suspense fallback={<div className="h-8 min-w-0 flex-1" />}>
            <AttributeValueInput
              definition={def}
              value={value}
              onChange={(value) => onChange({ ...rule, value })}
              className="min-w-0 flex-1"
            />
          </Suspense>
        ) : (
          <Input
            value={typeof rule.value === 'string' ? rule.value : ''}
            onChange={(e) => onChange({ ...rule, value: e.target.value })}
            placeholder={intl.formatMessage({
              id: 'admin.inbox.conversationViewDialog.value',
              defaultMessage: 'Value',
            })}
            className="h-8 min-w-0 flex-1 text-sm"
          />
        ))}
    </>
  )
}
