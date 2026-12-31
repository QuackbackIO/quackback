import { isValidTypeId } from '@quackback/ids'
import type { ConversationSort } from './views'

export type FieldSort = `${'asc' | 'desc'}:${string}:${string}`
export type InboxOrder = ConversationSort | FieldSort

// Workspace keys can contain punctuation. Only the first two colons separate parts.
export function parseFieldSort(value: unknown) {
  if (typeof value !== 'string') return
  const match = /^(asc|desc):([^:]+):([^\0]{1,100})$/.exec(value)
  if (!match) return
  const [, direction, source, key] = match
  if (source === 'attribute') return { direction, key }
  if (isValidTypeId(source, 'ticket_type') && /^[a-z0-9_]{1,64}$/.test(key))
    return { direction, key, ticketTypeId: source }
}

export function isFieldSort(value: unknown): value is FieldSort {
  return !!parseFieldSort(value)
}

export interface SortField {
  label: string
  type: 'date' | 'date_time' | 'text' | 'long_text' | 'number' | 'checkbox' | 'select'
  value: string | number | boolean
  overdue?: boolean
}
