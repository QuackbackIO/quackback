import type { IntlShape } from 'react-intl'
import { useState } from 'react'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@/components/ui/select'
import type { ConversationAttributeOperator } from '@/lib/shared/conversation/views'
import {
  isDateOperator,
  MAX_DATE_OFFSET,
  type DateOperator,
} from '@/lib/shared/conversation/date-rules'

// The words live with the control so the inbox fetches one file for both.
export const DATE_OPERATOR_MESSAGES = {
  before: { id: 'admin.shell.dateRule.before', defaultMessage: 'is before' },
  after: { id: 'admin.shell.dateRule.after', defaultMessage: 'is after' },
  on: { id: 'admin.shell.dateRule.on', defaultMessage: 'is on' },
  in_next_days: { id: 'admin.shell.dateRule.next', defaultMessage: 'is in the next' },
}

export const DATE_MODES = {
  today: { id: 'admin.shell.dateRule.today', defaultMessage: 'today' },
  future: { id: 'admin.shell.dateRule.future', defaultMessage: 'days from now' },
  past: { id: 'admin.shell.dateRule.past', defaultMessage: 'days ago' },
  fixed: { id: 'admin.shell.dateRule.fixed', defaultMessage: 'fixed date' },
}

const DAYS = { id: 'admin.shell.dateRule.days', defaultMessage: 'days' }

export function dateRuleSummary(intl: IntlShape, op: DateOperator, value: unknown) {
  const label = intl.formatMessage(DATE_OPERATOR_MESSAGES[op])
  if (typeof value !== 'number') return `${label} ${value || '…'}`
  if (op === 'in_next_days') {
    const days = intl.formatNumber(value, { style: 'unit', unit: 'day', unitDisplay: 'long' })
    return `${label} ${days}`
  }
  return `${label} ${relativeDayLabel(intl, value)}`
}

export function relativeDayLabel(intl: IntlShape, value: number) {
  if (value > 1) return `${intl.formatNumber(value)} ${intl.formatMessage(DATE_MODES.future)}`
  return intl.formatRelativeTime(value, 'day', { numeric: 'auto' })
}

export const DATE_RULE_MESSAGES = {
  ...DATE_OPERATOR_MESSAGES,
  is_set: { id: 'admin.shell.dateRule.isSet', defaultMessage: 'is set' },
  is_empty: { id: 'admin.shell.dateRule.isEmpty', defaultMessage: 'is empty' },
}

export function dateRuleDefault(op: DateOperator, value: unknown) {
  if (op === 'in_next_days') return typeof value === 'number' && value > 0 ? value : 7
  return typeof value === 'number' || typeof value === 'string' ? value : 0
}

export function DayCountInput({
  value,
  onChange,
  min = 1,
}: {
  value: number | ''
  onChange: (days: number | '') => void
  min?: number
}) {
  const intl = useOptionalIntl()
  return (
    <Input
      type="number"
      min={min}
      max={MAX_DATE_OFFSET}
      step={1}
      aria-label={intl.formatMessage(DAYS)}
      className="h-8 w-16 px-1 text-sm"
      value={value}
      onChange={(e) =>
        onChange(Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : '')
      }
    />
  )
}

export function DateRuleInput({
  operator,
  value,
  onChange,
}: {
  operator: DateOperator
  value: unknown
  onChange: (value: number | string) => void
}) {
  const intl = useOptionalIntl()
  const [cleared, setCleared] = useState<'past' | 'future'>()
  const isWindow = operator === 'in_next_days'
  const mode = isWindow
    ? 'future'
    : value === '' && cleared
      ? cleared
      : typeof value === 'string'
        ? 'fixed'
        : !value
          ? 'today'
          : Number(value) < 0
            ? 'past'
            : 'future'
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      {mode === 'fixed' && (
        <Input
          type="date"
          aria-label={intl.formatMessage(DATE_MODES.fixed)}
          className="h-8 min-w-0 flex-1 px-1 text-xs"
          value={String(value)}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {(mode === 'past' || mode === 'future') && (
        <DayCountInput
          value={Math.abs(Number(value)) || ''}
          onChange={(count) => {
            setCleared(mode)
            onChange(count ? (mode === 'past' ? -1 : 1) * Math.abs(count) : '')
          }}
        />
      )}
      {isWindow ? (
        <span className="text-sm">{intl.formatMessage(DAYS)}</span>
      ) : (
        <Select
          value={mode}
          onValueChange={(next) => {
            setCleared(undefined)
            const count = typeof value === 'number' && value ? Math.abs(value) : 1
            onChange(
              next === 'fixed' ? '' : next === 'today' ? 0 : next === 'past' ? -count : count
            )
          }}
        >
          <SelectTrigger size="sm" className="min-w-0 flex-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(DATE_MODES).map(([id, label]) => (
              <SelectItem key={id} value={id}>
                {intl.formatMessage(label)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  )
}

export function DateRuleControls({
  operator,
  value,
  onChange,
}: {
  operator: ConversationAttributeOperator
  value: unknown
  onChange: (operator: ConversationAttributeOperator, value?: number | string) => void
}) {
  const intl = useOptionalIntl()
  return (
    <>
      <Select
        value={operator}
        onValueChange={(op) => {
          if (isDateOperator(op)) onChange(op, dateRuleDefault(op, value))
          else if (op === 'is_empty' || op === 'is_set') onChange(op)
        }}
      >
        <SelectTrigger className="min-w-0 shrink-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(DATE_RULE_MESSAGES).map(([op, message]) => (
            <SelectItem key={op} value={op}>
              {intl.formatMessage(message)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {isDateOperator(operator) && (
        <DateRuleInput
          operator={operator}
          value={value}
          onChange={(next) => onChange(operator, next)}
        />
      )}
    </>
  )
}
