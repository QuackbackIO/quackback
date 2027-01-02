import { expect, it } from 'vitest'
import type { InboxItemDTO } from '@/lib/shared/inbox/items'
import { sharedTicketTypeId } from '../inbox-cache'

const ticket = (id: string, typeId?: string) =>
  ({ kind: 'ticket', ticket: { id, ticketType: typeId ? { id: typeId } : null } }) as InboxItemDTO
const items = [ticket('a', 'bug'), ticket('b', 'bug'), ticket('c', 'task'), ticket('d')]

it.each([
  [['a', 'b'], 'bug'],
  [['a', 'c'], undefined],
  [['a', 'd'], undefined],
  [['d'], undefined],
  // A ticket that left the list has an unknown type.
  [['a', 'gone'], undefined],
])('the shared type of %j is %s', (ids, expected) => {
  expect(sharedTicketTypeId(ids, items)).toBe(expected)
})
