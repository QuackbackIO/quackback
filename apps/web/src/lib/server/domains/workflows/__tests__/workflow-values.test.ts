import { describe, expect, it } from 'vitest'
import { walkWorkflow, type WorkflowGraph } from '@/lib/shared/workflows/graph'
import { captureMessageFacts, pinnedRunValues, withMessageFacts } from '../workflow-values'
import { makeConditionContext } from './workflow-test-utils'

const message = {
  body: 'Private reference A-572. I need another receipt.',
  senderType: 'visitor' as const,
}
const graph: WorkflowGraph = {
  nodes: [
    { id: 't', type: 'trigger' },
    {
      id: 'check',
      type: 'condition',
      condition: { field: 'message.sender', op: 'eq', value: 'visitor' },
    },
    {
      id: 'branch',
      type: 'branch',
      branches: [
        {
          key: 'billing',
          condition: {
            all: [
              { field: 'conversation.priority', op: 'eq', value: 'high' },
              {
                any: [
                  { field: 'message.body', op: 'contains', value: 'refund' },
                  { field: 'message.body', op: 'contains', value: 'receipt' },
                ],
              },
            ],
          },
        },
      ],
    },
    { id: 'finish', type: 'action', action: { type: 'close' } },
  ],
  edges: [
    { from: 't', to: 'check' },
    { from: 'check', to: 'branch' },
    { from: 'branch', branch: 'billing', to: 'finish' },
  ],
}

describe('initiating message comparisons', () => {
  it('keeps only booleans and reads the rest of a mixed group at each decision', () => {
    const start = makeConditionContext({ message })
    const saved = captureMessageFacts(graph, start)
    expect(saved).toEqual({ messageFacts: [true, false, true] })
    // The pinned graph and wait cursor are independent JSONB documents.
    const restored = structuredClone(graph)
    const values = pinnedRunValues(structuredClone(saved))
    const current = makeConditionContext({ message: null })
    const resumed = withMessageFacts(restored, current, values.messageFacts)
    expect(walkWorkflow(restored, resumed).actions).toEqual([{ type: 'close' }])
    const low = { ...current, conversation: { ...current.conversation, priority: 'low' as const } }
    expect(
      walkWorkflow(restored, withMessageFacts(restored, low, values.messageFacts)).actions
    ).toEqual([])
    expect(current.message).toBeNull()
    expect(current).not.toHaveProperty('messageMatches')
  })

  it('keeps a false answer even if another reply would match', () => {
    const other = makeConditionContext({
      message: { body: 'I have a question', senderType: 'visitor' },
    })
    const saved = captureMessageFacts(graph, other)
    const later = makeConditionContext({ message })
    expect(walkWorkflow(graph, withMessageFacts(graph, later, saved.messageFacts)).status).toBe(
      'halted'
    )
  })

  it('leaves legacy waits and triggers without a message alone', () => {
    const absent = makeConditionContext({ message: null })
    expect(captureMessageFacts(graph, absent)).toEqual({})
    expect(withMessageFacts(graph, absent)).toBe(absent)
    expect(withMessageFacts(graph, absent, [true])).toBe(absent)
    expect(
      captureMessageFacts({ nodes: [], edges: [] }, makeConditionContext({ message }))
    ).toEqual({})
  })
})

it('does not cross a gate until the collected field is available and never collects twice', () => {
  const question: WorkflowGraph = {
    nodes: [
      { id: 't', type: 'trigger' },
      {
        id: 'ask',
        type: 'collect_reply',
        body: { type: 'doc', content: [] },
        attributeKey: 'plan',
      },
      {
        id: 'gate',
        type: 'condition',
        condition: { field: 'conversation.attr.plan', op: 'eq', value: 'team' },
      },
      { id: 'done', type: 'action', action: { type: 'close' } },
    ],
    edges: [
      { from: 't', to: 'ask' },
      { from: 'ask', to: 'gate' },
      { from: 'gate', to: 'done' },
    ],
  }
  const ctx = makeConditionContext()
  const ask = walkWorkflow(question, ctx)
  const result = walkWorkflow(
    question,
    { ...ctx, blockAnswer: { kind: 'collectReply', value: 'team' } },
    ask
  )
  expect(result).toMatchObject({
    status: 'refresh',
    resumeNodeId: 'gate',
    visitedNodeIds: ['t', 'ask'],
    actions: [{ type: 'set_attribute', key: 'plan', src: 'customer', value: 'team' }],
  })
  expect(walkWorkflow(question, ctx, result).status).toBe('halted')
  const written = makeConditionContext({
    conversation: { ...ctx.conversation, attributes: { plan: 'team' } },
  })
  expect(walkWorkflow(question, written, result)).toEqual({
    status: 'completed',
    actions: [{ type: 'close' }],
  })
  question.edges[2] = { from: 'gate', to: 'ask' }
  expect(walkWorkflow(question, written, result)).toEqual({
    status: 'completed',
    actions: [],
    cycleStopped: true,
  })
})

it('keeps the new value comparison across waits without storing a ticket answer', () => {
  const flow: WorkflowGraph = {
    nodes: [
      {
        id: 'check',
        type: 'condition',
        condition: { field: 'ticket.new_value', op: 'eq', value: 'private' },
      },
    ],
    edges: [],
  }
  const saved = captureMessageFacts(flow, {
    ...makeConditionContext(),
    message: null,
    ticketNewValue: 'private',
  })
  expect(saved).toEqual({ messageFacts: [true] })
})
