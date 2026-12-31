import type { IntlShape } from 'react-intl'
import type { DateOperator } from '@/lib/shared/conversation/date-rules'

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

export const DAYS = { id: 'admin.shell.dateRule.days', defaultMessage: 'days' }

export function dateRuleSummary(intl: IntlShape, op: DateOperator, value: unknown) {
  const label = intl.formatMessage(DATE_OPERATOR_MESSAGES[op])
  if (typeof value !== 'number') return `${label} ${value || '…'}`
  if (op === 'in_next_days') {
    const days = intl.formatNumber(value, { style: 'unit', unit: 'day', unitDisplay: 'long' })
    return `${label} ${days}`
  }
  if (value > 1)
    return `${label} ${intl.formatNumber(value)} ${intl.formatMessage(DATE_MODES.future)}`
  return `${label} ${intl.formatRelativeTime(value, 'day', { numeric: 'auto' })}`
}

export const DATE_RULE_MESSAGES = {
  ...DATE_OPERATOR_MESSAGES,
  is_set: { id: 'admin.shell.dateRule.isSet', defaultMessage: 'is set' },
  is_empty: { id: 'admin.shell.dateRule.isEmpty', defaultMessage: 'is empty' },
}
