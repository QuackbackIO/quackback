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
import { DATE_RULE_MESSAGES, DATE_MODES, DAYS } from './date-rule-words'

export function dateRuleDefault(op: DateOperator, value: unknown) {
  if (op === 'in_next_days') return typeof value === 'number' && value > 0 ? value : 7
  return typeof value === 'number' || typeof value === 'string' ? value : 0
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
        <Input
          type="number"
          min={1}
          max={MAX_DATE_OFFSET}
          step={1}
          aria-label={intl.formatMessage(DAYS)}
          className="h-8 w-16 px-1 text-sm"
          value={Math.abs(Number(value)) || ''}
          onChange={(e) => {
            const count = e.target.valueAsNumber
            setCleared(mode)
            onChange(
              Number.isFinite(count) && count !== 0
                ? (mode === 'past' ? -1 : 1) * Math.abs(count)
                : ''
            )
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
