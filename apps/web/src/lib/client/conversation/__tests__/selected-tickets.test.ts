import { expect, it } from 'vitest'
import type { InboxItemDTO } from '@/lib/shared/inbox/items'
import { selectedTickets } from '../inbox-cache'

const ticket = (id: string, typeId?: string) =>
  ({ kind: 'ticket', ticket: { id, ticketType: typeId ? { id: typeId } : null } }) as InboxItemDTO
const chat = (id: string, linked?: { id: string; ticketTypeId: string | null }) =>
  ({
    kind: 'conversation',
    conversation: { id },
    linkedTicket: linked ?? null,
  }) as unknown as InboxItemDTO
const items = [
  ticket('a', 'bug'),
  ticket('b', 'bug'),
  ticket('c', 'task'),
  ticket('d'),
  chat('e', { id: 'x', ticketTypeId: 'bug' }),
  chat('f', { id: 'y', ticketTypeId: null }),
  chat('g'),
]

it.each([
  [['a', 'b'], ['a', 'b'], 'bug', true],
  [['a', 'c'], ['a', 'c'], undefined, true],
  [['a', 'd'], ['a', 'd'], undefined, true],
  [['d'], ['d'], undefined, true],
  // A customer ticket is listed as its conversation.
  [['a', 'e'], ['a', 'x'], 'bug', true],
  [['e', 'f'], ['x', 'y'], undefined, true],
  // The ticket and its conversation can both be selected.
  [['x', 'e'], ['x'], 'bug', true],
  [['a', 'g'], ['a'], undefined, false],
  [['g'], [], undefined, false],
  // A row that left the list.
  [['a', 'gone'], ['a'], undefined, false],
])('the tickets behind %j', (rows, ticketIds, typeId, complete) => {
  expect(selectedTickets(rows, items)).toEqual({ ticketIds, typeId, complete })
})
