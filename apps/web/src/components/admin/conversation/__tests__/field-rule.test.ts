import { expect, it } from 'vitest'
import { createId } from '@quackback/ids'
import {
  CONVERSATION_ATTRIBUTE_OPERATORS,
  ticketFieldFilterSchema,
} from '@/lib/shared/conversation/view-rules'
import { VALUELESS_ATTRIBUTE_OPERATORS } from '@/lib/shared/conversation/views'
import { fieldRule, type AttributeDraftRule } from '../field-rule-controls'

const ticketTypeId = createId('ticket_type')
const values = [
  'High',
  'x'.repeat(500),
  'x'.repeat(501),
  '2026-01-02',
  '2026-02-31',
  0,
  -7,
  7,
  1.5,
  4000,
  NaN,
  Infinity,
  true,
  false,
  ['a'],
  null,
  '',
]

it.each(CONVERSATION_ATTRIBUTE_OPERATORS)(
  'accepts the same %s ticket rules as the server',
  (operator) => {
    for (const value of values) {
      const rule: AttributeDraftRule = {
        field: 'ticket_field',
        ticketTypeId,
        key: 'needed',
        operator,
        value,
      }
      const sent = VALUELESS_ATTRIBUTE_OPERATORS.has(operator) ? undefined : value
      const server = ticketFieldFilterSchema.safeParse({ ...rule, value: sent })
      expect(fieldRule(rule), JSON.stringify(value)?.slice(0, 20)).toEqual(
        server.success ? { field: 'ticket_field', ...server.data } : null
      )
    }
  }
)
