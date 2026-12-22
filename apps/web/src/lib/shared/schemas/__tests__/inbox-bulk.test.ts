import { describe, expect, it } from 'vitest'
import { bulkUpdateConversationsSchema, bulkUpdateTicketsSchema } from '../inbox-bulk'
import {
  createTicketStatusSchema,
  createTicketTypeSchema,
  ticketStageLabels,
  ticketStatusPatch,
  ticketTypePatch,
} from '../ticket-settings'

describe.each([
  ['conversations', bulkUpdateConversationsSchema, 'conversationIds', { type: 'close' }],
  ['tickets', bulkUpdateTicketsSchema, 'ticketIds', { type: 'assign', assignTo: null }],
] as const)('%s bulk input', (_, schema, key, action) => {
  const batch = { [key]: ['first', 'second'], action }

  it('accepts distinct IDs and refuses repeats even when non-adjacent', () => {
    expect(schema.parse(batch)).toEqual(batch)
    expect(schema.safeParse({ ...batch, [key]: ['first', 'second', 'first'] }).success).toBe(false)
  })

  it('rejects unrecognized fields on both the batch and the action', () => {
    expect(schema.safeParse({ ...batch, all: true }).success).toBe(false)
    expect(schema.safeParse({ ...batch, action: { ...action, notify: false } }).success).toBe(false)
  })
})

describe('ticket settings', () => {
  it.each([
    ['new type', createTicketTypeSchema, { name: 'Question', category: 'customer' }],
    ['type patch', ticketTypePatch, { position: 2 }],
    ['new status', createTicketStatusSchema, { name: 'Ready', color: '#123456', category: 'open' }],
    ['status patch', ticketStatusPatch, { position: 1 }],
    [
      'labels',
      ticketStageLabels,
      {
        received: 'Received',
        in_progress: 'Active',
        awaiting_requester: 'Waiting',
        resolved: 'Done',
      },
    ],
  ] as const)('rejects unrecognized fields in a %s write', (_, schema, data) => {
    expect(schema.parse(data)).toEqual(data)
    expect(schema.safeParse({ ...data, typo: true }).success).toBe(false)
  })
})
