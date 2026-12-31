/**
 * The operator words of the people and company filters. The filter menus keep
 * their operators as the English below (the filters' own vocabulary); these
 * show them in the teammate's language.
 */
import type { IntlShape, MessageDescriptor } from 'react-intl'

const OPERATORS: Record<string, MessageDescriptor> = {
  equals: { id: 'admin.people.filters.op.equals', defaultMessage: 'equals' },
  'not equals': { id: 'admin.people.filters.op.notEquals', defaultMessage: 'not equals' },
  contains: { id: 'admin.people.filters.op.contains', defaultMessage: 'contains' },
  'starts with': { id: 'admin.people.filters.op.startsWith', defaultMessage: 'starts with' },
  'ends with': { id: 'admin.people.filters.op.endsWith', defaultMessage: 'ends with' },
  'is set': { id: 'admin.people.filters.op.isSet', defaultMessage: 'is set' },
  'is not set': { id: 'admin.people.filters.op.isNotSet', defaultMessage: 'is not set' },
  'more than': { id: 'admin.people.filters.op.moreThan', defaultMessage: 'more than' },
  'at least': { id: 'admin.people.filters.op.atLeast', defaultMessage: 'at least' },
  'less than': { id: 'admin.people.filters.op.lessThan', defaultMessage: 'less than' },
  'at most': { id: 'admin.people.filters.op.atMost', defaultMessage: 'at most' },
  exactly: { id: 'admin.people.filters.op.exactly', defaultMessage: 'exactly' },
  is: { id: 'admin.people.filters.op.is', defaultMessage: 'is' },
}

/** An operator's words; an operator the filters do not know shows as given. */
export function filterOperatorLabel(intl: IntlShape, english: string): string {
  const message = OPERATORS[english]
  return message ? intl.formatMessage(message) : english
}

/** Every operator the filters word, for the test that checks they all have words. */
export const FILTER_OPERATOR_WORDS = Object.keys(OPERATORS)
