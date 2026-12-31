import { evaluateCondition } from '@/lib/shared/workflows/condition.evaluator'
import { describe, it, expect } from 'vitest'
import { createId } from '@quackback/ids'
import { initialSample, runSample, sampleContext, type Target } from '../sample'
import {
  collectStepIssues,
  graphToTree,
  treeToGraph,
  draftIssues,
  validateGraph,
  type WorkflowTree,
  type TreeStep,
  type GraphCondition,
} from '../../workflow-graph'
import { WORKFLOW_TEMPLATES } from '../../workflow-templates'
import { workflowGraphSchema } from '@/lib/server/domains/workflows/workflow.schemas'

type Split = Extract<TreeStep, { kind: 'branch' }>

function routes(): Split {
  return {
    kind: 'branch',
    id: 'split',
    paths: [
      ...['email', 'messenger'].map((value, i) => ({
        key: value,
        condition: { field: 'conversation.channel', op: 'eq', value } as GraphCondition,
        steps: [
          {
            kind: 'action' as const,
            id: 'assign' + i,
            action: { type: 'assign_team' as const, teamId: 'team' + i },
          },
        ],
      })),
      {
        key: 'other',
        otherwise: true,
        condition: {},
        steps: [
          { kind: 'action', id: 'assign2', action: { type: 'assign_team', teamId: 'team2' } },
        ],
      },
    ],
  }
}
const treeOf = (step: TreeStep): WorkflowTree => ({ triggerId: 'trigger', steps: [step] })
const trigger = 'conversation.created'
const settings = { channels: [] }
const test = (tree: WorkflowTree, channel = 'email', target?: Target) =>
  runSample(
    tree,
    settings,
    sampleContext(trigger, { 'conversation.channel': channel }),
    collectStepIssues(tree),
    target
  )

describe('explicit Otherwise', () => {
  it('round-trips without a synthetic status check, preserving the engine path key', () => {
    const tree = treeOf(routes())
    const graph = treeToGraph(tree)
    const stored = workflowGraphSchema.parse(graph)
    expect(graphToTree(stored)).toEqual({ ok: true, value: tree })
    expect(collectStepIssues(tree).size).toBe(0)
    expect(test(tree, 'github').trace).toEqual([
      { nodeId: 'trigger' },
      { nodeId: 'split', branchKey: 'other' },
      { nodeId: 'assign2' },
    ])
  })
  it.each(['middle', 'conditional', 'duplicate'] as const)(
    'rejects a %s fallback in both input validators',
    (kind) => {
      const split = routes()
      if (kind === 'middle') split.paths.reverse()
      if (kind === 'conditional')
        split.paths[2]!.condition = { field: 'conversation.status', op: 'is_set' }
      if (kind === 'duplicate')
        split.paths[0] = { ...split.paths[0]!, condition: {}, otherwise: true }
      const graph = treeToGraph(treeOf(split))
      expect(validateGraph(graph).ok).toBe(false)
      expect(workflowGraphSchema.safeParse(graph).success).toBe(false)
    }
  )
  it('does not promote empty or legacy branches to Otherwise. Both editor modes count individual rules', () => {
    const step = routes()
    delete step.paths[2]!.otherwise
    step.paths[0]!.condition = {}
    const tree = treeOf(step)
    const graph = treeToGraph(tree)
    expect(graphToTree(graph)).toEqual({ ok: true, value: tree })
    expect(draftIssues({ mode: 'visual', tree }).count).toBe(2)
    expect(draftIssues({ mode: 'json', text: JSON.stringify(graph) }).count).toBe(2)
    expect(test(tree, 'github')).toMatchObject({
      status: 'incomplete',
      trace: [{ nodeId: 'trigger' }, { nodeId: 'split' }],
    })
  })
})

describe('test with a sample', () => {
  it('shows missing targets and continues through conversion in the selected path', () => {
    const principalId = createId('principal')
    const teamId = createId('team')
    const status = { type: 'set_ticket_status', statusId: 'resolved' } as const
    const tree: WorkflowTree = {
      triggerId: 'trigger',
      steps: [
        { id: 'status', kind: 'action', action: status },
        {
          id: 'sla',
          kind: 'action',
          action: { type: 'apply_sla', target: 'ticket', policyId: 'clock' },
        },
        { id: 'agent', kind: 'action', action: { type: 'assign_agent', principalId } },
        { id: 'team', kind: 'action', action: { type: 'assign_team', teamId } },
        { id: 'convert', kind: 'action', action: { type: 'convert_to_ticket' } },
        { id: 'after', kind: 'action', action: status },
      ],
    }
    const labels = {
      members: new Map<string, string>(),
      teams: new Map<string, string>(),
      missingAssignmentIds: new Set([principalId, teamId]),
    }
    const sample = (event: string) =>
      runSample(tree, settings, sampleContext(event, {}), new Map(), undefined, labels)
    expect(sample(trigger).trace).toEqual([
      { nodeId: 'trigger' },
      { nodeId: 'status', skipReason: 'ticket_skipped:no_ticket' },
      { nodeId: 'sla', skipReason: 'ticket_skipped:no_ticket' },
      { nodeId: 'agent', skipReason: 'assignment_skipped:missing_agent' },
      { nodeId: 'team', skipReason: 'assignment_skipped:missing_team' },
      { nodeId: 'convert' },
      { nodeId: 'after' },
    ])
    expect(sample('ticket.created').trace[1]).toEqual({ nodeId: 'status' })
  })

  it('finds an available sample outside earlier equality rules', () => {
    const tree = treeOf(routes())
    const target = { id: 'split', key: 'other' }
    const sample = initialSample(tree, settings, target)
    expect(sample).toEqual({ 'conversation.channel': 'github' })
    expect(test(tree, sample['conversation.channel'], target)).toMatchObject({
      status: 'completed',
      missed: false,
    })
  })
  it('does not force an unreachable fallback past the channel filter', () => {
    const tree = treeOf(routes())
    const target = { id: 'split', key: 'other' }
    const email = { channels: ['email'] }
    const ctx = sampleContext(trigger, initialSample(tree, email, target))
    expect(runSample(tree, email, ctx, new Map(), target)).toMatchObject({
      status: 'completed',
      missed: true,
    })
  })
  it('can test an earlier path while a later path is unfinished, never the reverse', () => {
    const step = routes()
    step.paths[1]!.condition = {}
    expect(test(treeOf(step), 'email').status).toBe('completed')
    expect(test(treeOf(step), 'github').status).toBe('incomplete')
  })
  it('never runs a different branch to satisfy the selected target', () => {
    const step = routes()
    step.paths[1]!.condition = step.paths[0]!.condition
    const result = test(treeOf(step), 'email', { id: step.id, key: 'messenger' })
    expect(result.missed).toBe(true)
    expect(result.trace.at(-1)?.nodeId).toBe('assign0')
  })
  it('ends the preview at a wait and neither changes the tree nor follows its next step', () => {
    const tree = treeOf(routes())
    tree.steps.unshift({ id: 'delay', kind: 'wait', seconds: 120 })
    const copy = structuredClone(tree)
    expect(test(tree)).toMatchObject({
      status: 'waiting',
      trace: [{ nodeId: 'trigger' }, { nodeId: 'delay' }],
    })
    expect(tree).toEqual(copy)
  })
  it('respects the audience, channel, and office hours before planning', () => {
    const tree = treeOf(routes())
    const ctx = sampleContext(trigger, { 'conversation.channel': 'email', office_hours: 'false' })
    for (const restriction of [
      { channels: ['messenger'] },
      { sendWindow: 'inside_office_hours' },
      { audience: { field: 'person.email', op: 'is_set' } },
    ]) {
      expect(runSample(tree, { ...settings, ...restriction }, ctx, new Map())).toEqual({
        status: 'filtered',
        filter: restriction.audience ?? (restriction.channels ? 'channels' : 'sendWindow'),
        trace: [],
      })
    }
  })
  it('tests a keyword on an incoming customer message without matching a teammate reply or moving an assigned conversation', () => {
    const t = WORKFLOW_TEMPLATES.find((t) => t.id === 'route-by-keywords')!.payload
    const parsed = graphToTree(t.graph)
    if (!parsed.ok) throw new Error(parsed.error)
    const tree = parsed.value
    const opts = { ...settings, ...t.triggerSettings }
    const target = { id: 'route', key: 'billing' }
    const values = initialSample(tree, opts, target, t.triggerType)
    expect(values['message.body']).toBe('billing')
    const ctx = sampleContext(t.triggerType, values)
    expect(runSample(tree, opts, ctx, new Map(), target).missed).toBe(false)
    expect(
      runSample(
        tree,
        opts,
        sampleContext(t.triggerType, { ...values, 'message.sender': 'agent' }),
        new Map()
      ).status
    ).toBe('filtered')
    expect(
      runSample(
        tree,
        opts,
        sampleContext(t.triggerType, { ...values, 'conversation.team': 'team2' }),
        new Map()
      ).status
    ).toBe('filtered')
  })
})

it('uses the workspace day for a relative date in a sample', () => {
  const ctx = sampleContext(
    'conversation.created',
    { 'conversation.attr.due': '2025-01-01' },
    'Asia/Tokyo',
    new Date('2024-12-31T15:00:00Z')
  )
  expect(evaluateCondition({ field: 'conversation.attr.due', op: 'on', value: 0 }, ctx)).toBe(true)
})

it('reads a date and time on the workspace day, and only if it is a moment', () => {
  const matches = (sample: string) =>
    evaluateCondition(
      { field: 'conversation.attr.call', op: 'on', value: '2026-03-08' },
      sampleContext(
        'conversation.created',
        { 'conversation.attr.call': sample },
        'America/New_York',
        new Date('2026-03-01T12:00:00Z'),
        ['call']
      )
    )
  expect(matches('2026-03-09T02:00:00.000Z')).toBe(true)
  expect(matches('2026-03-08T03:00:00.000Z')).toBe(false)
  expect(matches('2026-03-08')).toBe(false)
})

it('checks the new field value in a ticket updated sample', () => {
  const is = (value: string, sample: string) =>
    evaluateCondition(
      { field: 'ticket.new_value', op: 'eq', value },
      sampleContext('ticket.updated', { 'ticket.new_value': sample })
    )
  expect(is('High', 'High')).toBe(true)
  expect(is('High', 'Low')).toBe(false)
})
