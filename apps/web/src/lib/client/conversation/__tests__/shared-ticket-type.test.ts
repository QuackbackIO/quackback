import { expect, it } from 'vitest'
import { createId } from '@quackback/ids'
import type { InboxItemDTO } from '@/lib/shared/inbox/items'
import { selectedTicketIds, sharedTicketTypeId } from '../inbox-cache'

const ticket = (id: string, typeId?: string) =>
  ({ kind: 'ticket', ticket: { id, ticketType: typeId ? { id: typeId } : null } }) as InboxItemDTO
const chat = (id: string, linked: { id: string; ticketTypeId: string | null } | null) =>
  ({ kind: 'conversation', conversation: { id }, linkedTicket: linked }) as unknown as InboxItemDTO
const items = [
  ticket('a', 'bug'),
  ticket('b', 'bug'),
  ticket('c', 'task'),
  ticket('d'),
  chat('e', { id: 'x', ticketTypeId: 'bug' }),
  chat('f', null),
]

it.each([
  [['a', 'b'], 'bug'],
  [['a', 'c'], undefined],
  [['a', 'd'], undefined],
  [['d'], undefined],
  // A customer ticket is listed as its conversation.
  [['a', 'e'], 'bug'],
  [['e', 'f'], undefined],
  // A ticket that left the list has an unknown type.
  [['a', 'gone'], undefined],
])('the shared type of %j is %s', (ids, expected) => {
  expect(sharedTicketTypeId(ids, items)).toBe(expected)
})

it('finds the ticket behind each row, and leaves out a conversation without one', () => {
  const ticketId = createId('ticket')
  const [linked, plain] = [createId('conversation'), createId('conversation')]
  const rows = [
    ticket(ticketId),
    chat(linked, { id: 'ticket_linked', ticketTypeId: null }),
    chat(plain, null),
  ]
  expect(selectedTicketIds([linked, ticketId], rows)).toEqual(['ticket_linked', ticketId])
  expect(selectedTicketIds([linked, plain], rows)).toEqual(['ticket_linked'])
  // A conversation that left the list has an unknown ticket.
  expect(selectedTicketIds([createId('conversation')], rows)).toEqual([])
})
