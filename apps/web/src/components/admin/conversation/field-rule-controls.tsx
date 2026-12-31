import { isDateOperator, type DateOperator } from '@/lib/shared/conversation/date-rules'
import {
  VALUELESS_ATTRIBUTE_OPERATORS,
  ticketFieldFilterSchema,
  type ConversationAttributeOperator,
  type ConversationViewAttributeRule,
} from '@/lib/shared/conversation/views'
import { ticketOptionName, type TicketFormField, type TicketTypeDTO } from '@/lib/shared/tickets'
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
import { DateRuleControls } from './date-rule-input'
import { DATE_RULE_MESSAGES } from './date-rule-words'
import {
  AttributeValueInput,
  type AttributeInputValue,
} from '@/components/admin/conversation/attribute-value-input'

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
    const parsed = ticketFieldFilterSchema.safeParse({ ...rule, value })
    return parsed.success ? { field: 'ticket_field', ...parsed.data } : null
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
  eq: { id: 'admin.automation.graph.operator.eq', defaultMessage: 'is' },
  neq: { id: 'admin.automation.graph.operator.neq', defaultMessage: 'is not' },
  contains: { id: 'admin.automation.graph.operator.contains', defaultMessage: 'contains' },
  not_contains: {
    id: 'admin.automation.graph.operator.notContains',
    defaultMessage: "doesn't contain",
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
          <AttributeValueInput
            definition={def}
            value={value}
            onChange={(value) => onChange({ ...rule, value })}
            className="min-w-0 flex-1"
          />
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
