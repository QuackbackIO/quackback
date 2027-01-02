import { expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { previewWorkflow } from '../workflow-preview'

const typeId = createId('ticket_type')
let ticketTypeId: string | undefined
const other = createId('ticket_type')
vi.mock('../workflow.service', () => ({
  getWorkflow: async () => ({
    triggerSettings: {},
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'convert', type: 'action', action: { type: 'convert_to_ticket', ticketTypeId } },
        ...[typeId, other].map((id) => ({
          id,
          type: 'action',
          action: { type: 'set_field', field: `ticket_type.${id}.day`, value: { kind: 'clear' } },
        })),
      ],
      edges: [
        { from: 'start', to: 'convert' },
        { from: 'convert', to: typeId },
        { from: typeId, to: other },
      ],
    },
  }),
}))
vi.mock('../condition.context', () => ({ resolveConditionContext: async () => ({}) }))
vi.mock('../../tickets/ticket-type.service', () => ({
  resolveCategoryDefaultType: async (category: string) =>
    category === 'customer' ? { id: typeId } : null,
}))

it.each([undefined, ''])(
  'previews fields using the default customer type for %s',
  async (configured) => {
    ticketTypeId = configured
    const { trace } = await previewWorkflow({
      workflowId: createId('workflow'),
      conversationId: createId('conversation'),
    })
    expect(trace.slice(2).map((row) => row.skipReason)).toEqual([
      undefined,
      'ticket_skipped:wrong_type',
    ])
  }
)
