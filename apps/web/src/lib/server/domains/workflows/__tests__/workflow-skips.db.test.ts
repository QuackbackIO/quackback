import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId, type ConversationId, type PrincipalId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  seedConversation,
  seedPerson,
  seedTeam,
  seedTicket,
} from '@/lib/server/__tests__/scope-seed'
import {
  conversationAttributeDefinitions,
  events,
  inAppNotifications,
  jobQueue,
  notificationPreferences,
  settings,
  tickets,
  ticketTypes,
  ticketActivity,
  conversations,
  conversationMessages,
  eq,
  principal,
  teams,
  sql,
  ticketConversations,
  workflowRunEvents,
  workflowRuns,
  workflows,
} from '@/lib/server/db'
import * as routing from '../../conversation/routing'
import * as teamService from '../../teams'
import * as seats from '../../plan-limits/plan-limits.seats'
import { resolveConditionContext } from '../condition.context'
import * as checkpoints from '../workflow-checkpoint'
import { claimById } from '@/lib/server/jobs/job-queue'
import type { SlaApproachingBreachEvent } from '@/lib/server/events/types'
import { DispatchProgress } from '../workflow-dispatch-progress'
import { runWorkflowWait } from '../workflow-wait-queue'
import { recoverJobRun } from '../workflow-recovery'
import { runWorkflow, recoverConversationRun } from '../workflow.engine'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { createConversationAttribute } from '../../conversation-attributes/conversation-attribute.service'
import { getWorkflowAction, setWorkflowStatusAction } from '../workflow-management'
import { previewWorkflow } from '../workflow-preview'
import { claimedDispatch } from './dispatch-fixture'
import type { WorkflowAction } from '../action.executor'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: new Proxy((await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb, {
    get(target, key) {
      if (key !== 'transaction') return Reflect.get(target, key)
      return async (...args: Parameters<typeof target.transaction>) => {
        const result = await target.transaction(...args).catch(async (error: unknown) => {
          if (afterRotationFailure) await afterRotationFailure()
          throw error
        })
        if (lost) {
          lost = false
          loseCommit = null
          throw new Error('Lost acknowledgement')
        }
        return result
      }
    },
  }),
}))
vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: async () => ({ enabled: false, timezone: zone, intervals: [] }),
}))
vi.mock('@/lib/server/domains/settings/settings.assistant', () => ({
  getAssistantRuntimeConfig: async () => ({
    config: { identity: { name: 'Helper', avatarUrl: null } },
  }),
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishTicketEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishConversationUpdate: vi.fn(),
}))

let zone = 'UTC'
let loseCommit: string | null = null
let afterRotationFailure: (() => Promise<void>) | undefined
let lost = false
const statements: string[] = []
const fixture = await createDbTestFixture({
  logger: {
    logQuery(query, params) {
      statements.push(query)
      if (loseCommit && params.includes(loseCommit)) lost = true
    },
  },
})
beforeEach(fixture.begin)
afterEach(async () => {
  zone = 'UTC'
  loseCommit = null
  lost = false
  afterRotationFailure = undefined
  vi.restoreAllMocks()
  await fixture.rollback()
})
afterAll(fixture.close)

async function setup(...actions: WorkflowAction[]) {
  const owner = await seedPerson('Owner', 'member')
  const team = await seedTeam('Support', [owner.id])
  const { conversation } = await seedConversation({ assignee: owner.id, team })
  const nodes = [
    { id: 'start', type: 'trigger' },
    ...actions.map((action, i) => ({ id: String(i), type: 'action', action })),
  ]
  const [workflow] = await testDb
    .insert(workflows)
    .values({
      name: 'Follow up',
      class: 'background',
      status: 'live',
      triggerType: 'conversation.created',
      graph: { nodes, edges: nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id })) },
    })
    .returning()
  const conversationId = conversation.id
  const ctx = (await resolveConditionContext(conversationId))!
  const progress = await (await claimedDispatch())()
  return {
    workflow,
    ctx,
    start: () => runWorkflow(workflow, ctx, { conversationId, progress }),
    preview: () => previewWorkflow({ workflowId: workflow.id, conversationId }),
    history: async () =>
      (
        await testDb
          .select()
          .from(workflowRunEvents)
          .where(eq(workflowRunEvents.workflowId, workflow.id))
      ).map((row) => row.kind),
    chat: async () =>
      (await testDb.select().from(conversations).where(eq(conversations.id, conversationId)))[0],
    conversation,
  }
}

const ticketStatus = { type: 'set_ticket_status', statusId: createId('ticket_status') } as const
const ticketSla = { type: 'apply_sla', target: 'ticket', policyId: createId('sla_policy') } as const
const close = { type: 'close' } as const

it.each([
  [ticketStatus, 'ticket_skipped:no_ticket'],
  [ticketSla, 'ticket_skipped:no_ticket'],
  [
    { type: 'assign_agent', principalId: createId('principal') },
    'assignment_skipped:missing_agent',
  ],
  [{ type: 'assign_team', teamId: createId('team') }, 'assignment_skipped:missing_team'],
] as const)('skips $type with no target and runs the next step', async (action, reason) => {
  const rule = await setup(action, close)
  expect((await rule.start())?.state).toBe('done')
  expect(await rule.history()).toEqual(['started', reason, 'completed'])
  expect(await rule.chat()).toMatchObject({
    status: 'closed',
    assignedTeamId: rule.conversation.assignedTeamId,
    assignedAgentPrincipalId: rule.conversation.assignedAgentPrincipalId,
  })
})

it('continues when a teammate takes over between a failed rotation and the team-only retry', async () => {
  const agent = await seedPerson('Next', 'member')
  const teamId = await seedTeam('Rotation', [agent.id])
  await testDb.update(teams).set({ assignmentMethod: 'round_robin' }).where(eq(teams.id, teamId))
  const rule = await setup({ type: 'assign_team', teamId }, close)
  vi.spyOn(routing, 'distributeToTeamMember').mockResolvedValueOnce(agent.id)
  vi.spyOn(teamService, 'setRoundRobinCursor').mockImplementationOnce(async () => {
    afterRotationFailure = async () => {
      afterRotationFailure = undefined
      await testDb
        .update(conversations)
        .set({ assignedTeamId: null })
        .where(eq(conversations.id, rule.conversation.id))
    }
    throw new Error('Rotation failed')
  })
  expect((await rule.start())?.state).toBe('done')
  expect(await rule.history()).toEqual(['started', 'assignment_skipped:newer', 'completed'])
  expect(await rule.chat()).toMatchObject({
    status: 'closed',
    assignedTeamId: null,
    assignedAgentPrincipalId: rule.conversation.assignedAgentPrincipalId,
  })
})

it('keeps both owners after a teammate leaves and a team is deleted', async () => {
  const { id: principalId } = await seedPerson('Former', 'member')
  const teamId = await seedTeam('Retired', [])
  const rule = await setup(
    { type: 'assign_agent', principalId },
    { type: 'assign_team', teamId },
    close
  )
  await testDb.update(principal).set({ role: 'user' }).where(eq(principal.id, principalId))
  await testDb.update(teams).set({ deletedAt: new Date() }).where(eq(teams.id, teamId))
  expect((await rule.start())?.state).toBe('done')
  expect(await rule.history()).toEqual([
    'started',
    'assignment_skipped:missing_agent',
    'assignment_skipped:missing_team',
    'completed',
  ])
  expect(await rule.chat()).toMatchObject({
    status: 'closed',
    assignedTeamId: rule.conversation.assignedTeamId,
    assignedAgentPrincipalId: rule.conversation.assignedAgentPrincipalId,
  })
})

it.each(['blocked', 'no access', 'paused seat'])(
  'stops for an existing teammate with %s',
  async (reason) => {
    const target = await seedPerson(
      'Restricted',
      'member',
      reason === 'no access' ? { keys: [] } : {}
    )
    if (reason === 'blocked')
      await testDb
        .update(principal)
        .set({ blockedAt: new Date() })
        .where(eq(principal.id, target.id))
    const rule = await setup({ type: 'assign_agent', principalId: target.id }, close)
    if (reason === 'paused seat')
      vi.spyOn(seats, 'isSeatPausedForRequest').mockResolvedValueOnce(true)
    expect((await rule.start())?.state).toBe('interrupted')
    expect(await rule.history()).toEqual(['started', 'action_failed:assign_agent'])
    expect(await rule.chat()).toMatchObject({
      status: 'open',
      assignedAgentPrincipalId: rule.conversation.assignedAgentPrincipalId,
    })
  }
)

it('stops on a bad destination status when the conversation has a ticket', async () => {
  const rule = await setup(ticketStatus, close)
  const ticket = await seedTicket({
    requester: rule.conversation.visitorPrincipalId!,
    type: 'customer',
  })
  await testDb
    .insert(ticketConversations)
    .values({ ticketId: ticket.id, conversationId: rule.conversation.id, ticketType: 'customer' })
  expect((await rule.start())?.state).toBe('interrupted')
  expect(await rule.history()).toEqual(['started', 'action_failed:set_ticket_status'])
  expect((await rule.chat()).status).toBe('open')
})

it('previews skips up to conversion without writing anything', async () => {
  const rule = await setup(
    ticketStatus,
    ticketSla,
    { type: 'assign_team', teamId: createId('team') },
    { type: 'assign_agent', principalId: createId('principal') },
    { type: 'convert_to_ticket' },
    ticketStatus,
    close
  )
  const { trace } = await rule.preview()
  expect(trace.map((row) => row.outcome)).toEqual([...Array(7).fill('planned'), 'end'])
  expect(trace.map((row) => row.skipReason)).toEqual([
    undefined,
    'ticket_skipped:no_ticket',
    'ticket_skipped:no_ticket',
    'assignment_skipped:missing_team',
    'assignment_skipped:missing_agent',
    undefined,
    undefined,
    undefined,
  ])
  expect(await rule.history()).toEqual([])
  expect((await rule.chat()).status).toBe('open')
})

it('resumes after a lost skip acknowledgement and a crash before the next note', async () => {
  const rule = await setup(ticketStatus, note)
  loseCommit = 'ticket_skipped:no_ticket'
  crashBeforeNote()
  await expect(rule.start()).rejects.toThrow('Worker stopped')
  expect(loseCommit).toBeNull()
  vi.restoreAllMocks()
  const [run] = await testDb
    .select()
    .from(workflowRuns)
    .where(eq(workflowRuns.workflowId, rule.workflow.id))
  expect(checkpoints.checkpoint(run)).toMatchObject({ next: 1, inFlight: null })
  expect((await recoverConversationRun(run, rule.workflow))?.state).toBe('done')
  expect(await rule.history()).toEqual(['started', 'ticket_skipped:no_ticket', 'completed'])
  expect(await notes(rule.conversation.id)).toEqual([note.body])
})

it('loads distinct assignments in one read per type on the preview path', async () => {
  const routes = [
    { type: 'assign_team', teamId: createId('team') },
    { type: 'assign_team', teamId: createId('team') },
    { type: 'assign_agent', principalId: createId('principal') },
    { type: 'assign_agent', principalId: createId('principal') },
  ] as const
  const rule = await setup(...routes, ...routes)
  statements.length = 0
  const { trace } = await rule.preview()
  for (const table of ['teams', 'principal']) {
    const reads = statements.filter((q) => q.includes('from "' + table + '" where'))
    expect(reads).toHaveLength(1)
    expect(reads[0]).toContain('in ($1, $2)')
  }
  expect(trace.at(-1)).toMatchObject({
    outcome: 'end',
    skipReason: 'assignment_skipped:missing_agent',
  })
})

async function claim(queue: string, payload = {}) {
  const id = crypto.randomUUID()
  await testDb.execute(sql`insert into job_queue (job_id,queue,status,attempts,max_attempts,payload)
    values (${id},${queue},'pending',1,3,${JSON.stringify(payload)}::jsonb)`)
  return (await claimById(id, 30_000))!
}

const note = { type: 'add_note', body: 'Check the order' } as const
async function notes(id: ConversationId) {
  return (
    await testDb
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, id))
  )
    .filter((row) => row.senderType === 'agent')
    .map((row) => row.content)
}

it.each([
  'ticket_skipped:no_ticket',
  'assignment_skipped:missing_agent',
  'assignment_skipped:newer',
])('recovers a lost commit acknowledgement for %s', async (reason) => {
  const principalId =
    reason === 'assignment_skipped:newer'
      ? (await seedPerson('Next', 'member')).id
      : createId('principal')
  const rule = await setup(
    reason.startsWith('ticket') ? ticketStatus : { type: 'assign_agent', principalId },
    note
  )
  if (reason === 'assignment_skipped:newer')
    await testDb
      .update(conversations)
      .set({ assignedAgentPrincipalId: null })
      .where(eq(conversations.id, rule.conversation.id))
  const job = await claim('workflow-dispatch')
  loseCommit = reason
  const run = await runWorkflow(rule.workflow, rule.ctx, {
    conversationId: rule.conversation.id,
    progress: new DispatchProgress(job),
  })
  expect(loseCommit).toBeNull()
  expect(run?.state).toBe('done')
  await recoverJobRun(job, run!.id)
  expect(await rule.history()).toEqual(['started', reason, 'completed'])
  expect(await notes(rule.conversation.id)).toEqual([note.body])
})

function crashBeforeNote() {
  const begin = checkpoints.beginAction
  vi.spyOn(checkpoints, 'beginAction').mockImplementation(async (run, action, tx) => {
    if (action.type === 'add_note') throw new Error('Worker stopped')
    return begin(run, action, tx)
  })
}

it('keeps the committed skip when a timer loses the next claim lookup', async () => {
  const rule = await setup(ticketStatus, note)
  const [run] = await testDb
    .insert(workflowRuns)
    .values({
      workflowId: rule.workflow.id,
      conversationId: rule.conversation.id,
      state: 'waiting',
      graph: rule.workflow.graph,
      cursor: {
        waitKind: 'timer',
        resumeNodeId: '0',
        waitSeq: 1,
        waitSeconds: 60,
        waitStartedAt: new Date().toISOString(),
      },
    })
    .returning()
  const job = await claim('workflow-wait', { runId: run.id, waitSeq: 1 })
  crashBeforeNote()
  await expect(runWorkflowWait(job)).rejects.toThrow('Worker stopped')
  vi.restoreAllMocks()
  await runWorkflowWait(job)
  expect(await rule.history()).toEqual(['ticket_skipped:no_ticket', 'completed'])
  expect(await notes(rule.conversation.id)).toEqual([note.body])
})

it.each([false, true])(
  'rechecks a settled warning after only skips (earlier write: %s)',
  async (written) => {
    const route = { type: 'assign_agent', principalId: createId('principal') } as const
    const rule = await setup(
      ...(written ? [{ type: 'set_priority', priority: 'urgent' } as const] : []),
      route,
      ticketStatus,
      note
    )
    const job = await claim('workflow-dispatch')
    const conversationId = rule.conversation.id
    const dueAt = new Date(Date.now() + 600000).toISOString()
    const stamp = {
      policyId: createId('sla_policy'),
      policyName: 'Standard',
      appliedAt: new Date().toISOString(),
      firstResponseDueAt: dueAt,
    }
    await testDb
      .update(conversations)
      .set({ slaApplied: stamp })
      .where(eq(conversations.id, conversationId))
    const event: SlaApproachingBreachEvent = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      actor: { type: 'service' },
      type: 'sla.approaching_breach',
      data: {
        conversationId,
        conversation: {
          id: conversationId,
          status: 'open',
          channel: 'messenger',
          priority: 'none',
        },
        clock: 'first_response',
        dueAt,
      },
    }
    crashBeforeNote()
    await expect(
      runWorkflow(rule.workflow, rule.ctx, {
        conversationId,
        progress: new DispatchProgress(job),
        slaWarning: event,
      })
    ).rejects.toThrow('Worker stopped')
    vi.restoreAllMocks()
    await testDb
      .update(conversations)
      .set({ slaApplied: { ...stamp, firstResponseAt: new Date().toISOString() } })
      .where(eq(conversations.id, conversationId))
    const [run] = await testDb
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.workflowId, rule.workflow.id))
    await recoverJobRun(job, run.id, event)
    expect(await notes(conversationId)).toEqual(written ? [note.body] : [])
    expect((await rule.history()).at(-1)).toBe(written ? 'completed' : 'interrupted')
  }
)

it('skips a teammate removed while preparing the assignment', async () => {
  const target = await seedPerson('Former', 'member')
  const rule = await setup({ type: 'assign_agent', principalId: target.id }, close)
  vi.spyOn(seats, 'isSeatPausedForRequest').mockImplementationOnce(async () => {
    await testDb.update(principal).set({ role: 'user' }).where(eq(principal.id, target.id))
    return false
  })
  expect((await rule.start())?.state).toBe('done')
  expect(await rule.history()).toEqual(['started', 'assignment_skipped:missing_agent', 'completed'])
  expect((await rule.chat()).assignedAgentPrincipalId).toBe(
    rule.conversation.assignedAgentPrincipalId
  )
})

it('confirms only removed targets on a saved workflow for a roster viewer', async () => {
  const active = await seedPerson('New', 'member')
  const service = await seedPerson('Helper', 'member')
  await testDb.update(principal).set({ type: 'service' }).where(eq(principal.id, service.id))
  const removed = createId('principal')
  const retired = createId('team')
  const rule = await setup(
    { type: 'assign_agent', principalId: active.id },
    { type: 'assign_agent', principalId: service.id },
    { type: 'assign_agent', principalId: removed },
    { type: 'assign_team', teamId: retired },
    { type: 'assign_team', teamId: 'broken' as typeof retired }
  )
  const data = { id: rule.workflow.id }
  expect((await getWorkflowAction(data, []))?.officeTimezone).toBe('UTC')
  expect((await getWorkflowAction(data, []))?.missingAssignmentIds).toBeUndefined()
  expect((await getWorkflowAction(data, [PERMISSIONS.MEMBER_VIEW]))?.missingAssignmentIds).toEqual([
    removed,
    retired,
  ])
})

it('does not claim priority for a removed owner still on the conversation', async () => {
  const rule = await setup(close)
  const { assignedTeamId, assignedAgentPrincipalId } = rule.conversation
  await testDb.update(teams).set({ deletedAt: new Date() }).where(eq(teams.id, assignedTeamId!))
  await testDb
    .update(principal)
    .set({ role: 'user' })
    .where(eq(principal.id, assignedAgentPrincipalId!))
  const graph = {
    nodes: [
      { id: 'start', type: 'trigger' },
      {
        id: 'agent',
        type: 'action',
        action: { type: 'assign_agent', principalId: assignedAgentPrincipalId },
      },
      { id: 'team', type: 'action', action: { type: 'assign_team', teamId: assignedTeamId } },
    ],
    edges: [
      { from: 'start', to: 'agent' },
      { from: 'agent', to: 'team' },
    ],
  }
  await runWorkflow({ ...rule.workflow, graph }, rule.ctx, { conversationId: rule.conversation.id })
  expect(await rule.history()).toEqual([
    'started',
    'assignment_skipped:missing_agent',
    'assignment_skipped:missing_team',
    'completed',
  ])
})

const typeId = createId('ticket_type')
const form = (key: string) => `ticket_type.${typeId}.${key}`
type SetField = Extract<WorkflowAction, { type: 'set_field' }>
const set = (field: string, value: SetField['value']): SetField => ({
  type: 'set_field',
  field,
  value,
})
const copy = (field: string) => ({ kind: 'copy', field }) as const
const days = { kind: 'days', days: 1 } as const

async function fields(...actions: WorkflowAction[]) {
  const rule = await setup(...actions)
  const conversationId = rule.conversation.id
  const base = { required: false, visibleToCustomer: false, order: 0 }
  await testDb.insert(ticketTypes).values({
    id: typeId,
    name: 'Request',
    slug: typeId,
    category: 'customer',
    fields: [
      { ...base, key: 'day', label: 'Day', type: 'date' },
      { ...base, key: 'public', label: 'Public', type: 'text', visibleToCustomer: true },
      { ...base, key: 'details', label: 'Details', type: 'long_text' },
      {
        ...base,
        key: 'choice',
        label: 'Choice',
        type: 'select',
        options: ['one', 'two'],
        optionAliases: { old: 'two' },
      },
      { ...base, key: 'flag', label: 'Flag', type: 'checkbox' },
      { ...base, key: 'count', label: 'Count', type: 'number' },
    ],
  })
  await testDb.insert(conversationAttributeDefinitions).values([
    { key: 'due', label: 'Due', fieldType: 'date' },
    { key: 'title', label: 'Title', fieldType: 'text' },
    { key: 'empty', label: 'Empty', fieldType: 'text' },
    { key: 'past', label: 'Past', fieldType: 'text', archivedAt: new Date() },
    { key: 'total', label: 'Total', fieldType: 'number' },
    { key: 'active', label: 'Active', fieldType: 'checkbox' },
    {
      key: 'area',
      label: 'Area',
      fieldType: 'select',
      options: [
        { id: 'two', label: 'Second' },
        { id: 'other', label: 'Other' },
      ],
    },
  ])
  await testDb
    .update(conversations)
    .set({
      customAttributes: {
        title: { v: 'Internal', src: 'teammate' },
        due: '2024-01-01',
        area: 'other',
        active: false,
      },
    })
    .where(eq(conversations.id, conversationId))
  const { id } = await seedTicket({ requester: rule.conversation.visitorPrincipalId! })
  await testDb
    .update(tickets)
    .set({
      ticketTypeId: typeId,
      customAttributes: { day: '2025-01-01', details: 'Kept', choice: 'old', count: 0 },
    })
    .where(eq(tickets.id, id))
  await testDb
    .insert(ticketConversations)
    .values({ conversationId, ticketId: id, ticketType: 'customer' })
  return {
    ...rule,
    conversationId,
    updates: async () =>
      (await testDb.select().from(events).where(eq(events.entityId, id))).filter(
        (e) => e.type === 'ticket.updated'
      ),
    activity: () => testDb.select().from(ticketActivity).where(eq(ticketActivity.ticketId, id)),
    ticket: async () =>
      (await testDb.select().from(tickets).where(eq(tickets.id, id)))[0].customAttributes,
  }
}

it.each(['workspace', 'ticket'])('sets, copies and clears a %s field in order', async (target) => {
  const workspace = target === 'workspace'
  const field = workspace ? 'workspace.due' : form('day')
  const rule = await fields(
    set(field, { kind: 'fixed', value: '2026-01-15' }),
    set(field, days),
    set(field, copy(workspace ? form('day') : 'workspace.due')),
    set(field, { kind: 'clear' }),
    set(field, { kind: 'clear' })
  )
  rule.ctx.today = '2026-12-31'
  expect((await rule.start())?.state).toBe('done')
  const events = await rule.updates()
  const key = workspace ? 'workspace.due' : 'ticket_type.day'
  expect(events.map((event) => event.payload)).toMatchObject(
    ['2026-01-15', '2027-01-01', workspace ? '2025-01-01' : '2024-01-01', null].map((to) => ({
      changedBy: { source: 'workflow', workflowId: rule.workflow.id },
      changes: { [key]: { to } },
    }))
  )
  const activity = await rule.activity()
  expect(activity).toHaveLength(workspace ? 0 : 4)
  for (const entry of activity)
    expect(entry.metadata).toMatchObject({ workflowId: rule.workflow.id })
  expect(workspace ? (await rule.chat()).customAttributes : await rule.ticket()).not.toHaveProperty(
    workspace ? 'due' : 'day'
  )
})

it('copies current answers including renamed options, false and zero, and skips an empty source', async () => {
  const rule = await fields(
    set('workspace.total', copy(form('count'))),
    set(form('flag'), copy('workspace.active')),
    set('workspace.area', copy(form('choice'))),
    set(form('details'), copy('workspace.title')),
    set(form('details'), copy('workspace.empty')),
    set('workspace.title', copy('workspace.empty'))
  )
  expect((await rule.start())?.state).toBe('done')
  expect((await rule.chat()).customAttributes).toMatchObject({
    total: { v: 0, src: 'workflow' },
    area: { v: 'two' },
    title: { v: 'Internal' },
  })
  expect(await rule.ticket()).toMatchObject({ flag: false, details: 'Internal' })
  expect(await rule.updates()).toHaveLength(4)
  expect(await rule.history()).toContain('field_skipped:empty')
})

it.each([
  set(form('public'), copy('workspace.title')),
  set(form('public'), copy(form('details'))),
  set(form('details'), copy('workspace.due')),
  set(form('choice'), copy('workspace.area')),
  set('workspace.title', days),
  set('workspace.past', { kind: 'clear' }),
  set(form('gone'), { kind: 'clear' }),
  set(form('choice'), { kind: 'fixed', value: 'gone' }),
  set('workspace.area', { kind: 'fixed', value: 'gone' }),
])('applies the action failure policy for an invalid field write %#', async (action) => {
  const rule = await fields(
    set('workspace.title', { kind: 'fixed', value: 'First' }),
    action,
    close
  )
  expect((await rule.start())?.state).toBe('interrupted')
  expect(await rule.history()).toContain('action_failed:set_field')
  expect(await rule.updates()).toHaveLength(1)
  expect((await rule.chat()).customAttributes).toMatchObject({ title: { v: 'First' } })
})

it('records missing and mismatched ticket types for targets and sources without stopping', async () => {
  const wrong = `ticket_type.${createId('ticket_type')}.day`
  const actions = [
    set(wrong, days),
    set('workspace.due', copy(wrong)),
    set(form('day'), copy(wrong)),
    close,
  ]
  const missing = await setup(...actions)
  const mismatch = await fields(...actions)
  for (const [rule, reason] of [
    [missing, 'ticket_skipped:no_ticket'],
    [mismatch, 'ticket_skipped:wrong_type'],
  ] as const) {
    expect((await rule.preview()).trace.slice(1, 4).map((step) => step.skipReason)).toEqual([
      reason,
      reason,
      reason,
    ])
    expect((await rule.start())?.state).toBe('done')
    expect(await rule.history()).toEqual(['started', reason, reason, reason, 'completed'])
    expect((await rule.chat()).status).toBe('closed')
  }
  expect(await mismatch.updates()).toHaveLength(0)
})

it.each([
  ['America/New_York', '2026-03-08T04:45:00Z', '2026-03-08'],
  ['America/New_York', '2026-11-01T04:15:00Z', '2026-11-02'],
  ['Europe/London', '2026-03-29T23:05:00Z', '2026-03-31'],
])('pins the calendar day in %s at %s before a crash', async (timezone, instant, expected) => {
  zone = timezone
  const rule = await fields(set(form('day'), days))
  const ctx = (await resolveConditionContext(rule.conversationId, { at: new Date(instant) }))!
  vi.spyOn(checkpoints, 'beginAction').mockRejectedValueOnce(new Error('Worker stopped'))
  await expect(
    runWorkflow(rule.workflow, ctx, {
      conversationId: rule.conversationId,
      progress: await (await claimedDispatch())(),
    })
  ).rejects.toThrow('Worker stopped')
  vi.restoreAllMocks()
  const [run] = await testDb
    .select()
    .from(workflowRuns)
    .where(eq(workflowRuns.workflowId, rule.workflow.id))
  expect((await recoverConversationRun(run, rule.workflow))?.state).toBe('done')
  expect(await rule.ticket()).toMatchObject({ day: expected })
  expect(await rule.updates()).toHaveLength(1)
})

it('commits both field writes with the timer checkpoint even after a lost acknowledgement', async () => {
  const rule = await fields(set(form('day'), days), set('workspace.due', days), note)
  const [run] = await testDb
    .insert(workflowRuns)
    .values({
      workflowId: rule.workflow.id,
      conversationId: rule.conversationId,
      state: 'waiting',
      graph: rule.workflow.graph,
      cursor: {
        waitKind: 'timer',
        resumeNodeId: '0',
        waitSeq: 1,
        waitSeconds: 60,
        waitStartedAt: '2020-01-01T00:00:00Z',
      },
    })
    .returning()
  const job = await claim('workflow-wait', { runId: run.id, waitSeq: 1 })
  loseCommit = 'field.changed'
  crashBeforeNote()
  await expect(runWorkflowWait(job)).rejects.toThrow('Worker stopped')
  expect(loseCommit).toBeNull()
  const before = await rule.ticket()
  expect(before).toMatchObject({ day: expect.any(String) })
  expect(before).not.toMatchObject({ day: '2025-01-01' })
  const values = (await rule.chat()).customAttributes
  expect(values).toMatchObject({ due: { src: 'workflow', v: before.day } })
  vi.restoreAllMocks()
  await runWorkflowWait(job)
  expect((await rule.chat()).customAttributes).toEqual(values)
  expect(await rule.ticket()).toEqual(before)
  expect(await rule.updates()).toHaveLength(2)
  expect(await rule.activity()).toHaveLength(1)
  expect(await notes(rule.conversationId)).toEqual([note.body])
})

it('checks both sides of a copy before publishing', async () => {
  const rule = await fields(set(form('day'), copy('workspace.due')))
  const publish = (permissions: PermissionKey[]) =>
    setWorkflowStatusAction(
      {
        principal: { id: rule.conversation.assignedAgentPrincipalId! },
        permissions: [PERMISSIONS.WORKFLOW_MANAGE, ...permissions],
      },
      { id: rule.workflow.id, status: 'live' }
    )
  await expect(publish([PERMISSIONS.CONVERSATION_VIEW_ALL])).rejects.toMatchObject({
    code: 'FORBIDDEN',
  })
  await expect(publish([PERMISSIONS.TICKET_SET_STATUS])).rejects.toMatchObject({
    code: 'FORBIDDEN',
  })
  await expect(
    publish([PERMISSIONS.TICKET_SET_STATUS, PERMISSIONS.CONVERSATION_VIEW_ALL])
  ).resolves.toMatchObject({ status: 'live' })
})

it('does not write a field or event if interrupted after the initial manual claim check', async () => {
  const rule = await fields(set(form('day'), { kind: 'clear' }))
  const begin = checkpoints.beginAction
  vi.spyOn(checkpoints, 'beginAction').mockImplementationOnce(async (run, action, tx) => {
    const owned = await begin(run, action, tx)
    await checkpoints.settleRunning(run, { state: 'interrupted', endedAt: new Date() })
    return owned
  })
  const run = await runWorkflow(rule.workflow, rule.ctx, {
    conversationId: rule.conversationId,
    manual: true,
  })
  expect(run?.state).toBe('interrupted')
  expect(await rule.ticket()).toMatchObject({ day: '2025-01-01' })
  expect(await rule.updates()).toEqual([])
  expect(await rule.activity()).toEqual([])
  expect(await rule.history()).toEqual(['started'])
})

it('rejects disjoint registry selects even before the source has an answer', async () => {
  const rule = await setup(set('workspace.second', copy('workspace.first')))
  for (const key of ['first', 'second']) {
    await createConversationAttribute({
      key,
      label: key,
      fieldType: 'select',
      options: [{ label: 'Same' }],
    })
  }
  expect((await rule.start())?.state).toBe('interrupted')
  expect(await rule.history()).toContain('action_failed:set_field')
})

const alert = { type: 'notify_teammates', assignee: true, message: 'Check {name}' } as const
const bells = () =>
  testDb
    .select()
    .from(inAppNotifications)
    .where(eq(inAppNotifications.type, 'workflow_notification'))
const mail = () => testDb.select().from(jobQueue).where(eq(jobQueue.queue, 'workflow-notification'))

it.each([true, false])(
  'notifies the current assignee or falls back to their team (assigned %s)',
  async (assigned) => {
    const rule = await setup(alert)
    const other = await seedPerson('Second', 'member')
    const team = await seedTeam('Next', [other.id])
    await testDb
      .update(conversations)
      .set({
        assignedAgentPrincipalId: assigned ? rule.conversation.assignedAgentPrincipalId : null,
        assignedTeamId: team,
      })
      .where(eq(conversations.id, rule.conversation.id))
    await rule.start()
    const expected = assigned ? rule.conversation.assignedAgentPrincipalId : other.id
    expect(await bells()).toMatchObject([{ principalId: expected, body: 'Check Visitor' }])
    expect(await mail()).toMatchObject([{ payload: { principalId: expected } }])
    expect(await notes(rule.conversation.id)).toEqual([])
  }
)

it('unions named, team and assignee targets once across a lost commit and recovery', async () => {
  const a = await seedPerson('First', 'member')
  const b = await seedPerson('Second', 'member')
  const teamId = await seedTeam('Team', [a.id, b.id])
  const rule = await setup({ ...alert, teamId, principalIds: [a.id, a.id] }, note)
  await testDb
    .update(conversations)
    .set({ assignedAgentPrincipalId: b.id })
    .where(eq(conversations.id, rule.conversation.id))
  loseCommit = 'teammates_notified'
  crashBeforeNote()
  await expect(rule.start()).rejects.toThrow('Worker stopped')
  expect(loseCommit).toBeNull()
  vi.restoreAllMocks()
  const [run] = await testDb
    .select()
    .from(workflowRuns)
    .where(eq(workflowRuns.workflowId, rule.workflow.id))
  expect((await recoverConversationRun(run, rule.workflow))?.state).toBe('done')
  expect((await bells()).map((n) => n.principalId).sort()).toEqual([a.id, b.id].sort())
  expect(await mail()).toHaveLength(2)
})

it('excludes customers, blocked, paused, removed and out-of-scope people and reports missing targets', async () => {
  const former = await seedPerson('Former', 'member')
  const blocked = await seedPerson('Blocked', 'member')
  const paused = await seedPerson('Paused', 'member')
  const hidden = await seedPerson('Hidden', 'member', { keys: [] })
  const customer = await seedPerson('Customer', 'user')
  const active = await seedPerson('Active', 'member')
  const teamId = await seedTeam('Old', [])
  const rule = await setup(
    {
      ...alert,
      assignee: false,
      principalIds: [former.id, blocked.id, paused.id, hidden.id, customer.id, active.id],
    },
    { ...alert, assignee: false, teamId }
  )
  await testDb.update(teams).set({ deletedAt: new Date() }).where(eq(teams.id, teamId))
  await testDb.update(principal).set({ role: 'user' }).where(eq(principal.id, former.id))
  await testDb.update(principal).set({ blockedAt: new Date() }).where(eq(principal.id, blocked.id))
  vi.spyOn(seats, 'withoutPausedSeats').mockImplementation(async (ids) =>
    ids.filter((id) => id !== paused.id)
  )
  expect((await rule.preview()).trace.at(-1)?.skipReason).toBe('assignment_skipped:missing_team')
  await rule.start()
  expect(await rule.history()).toContain('assignment_skipped:missing_agent')
  expect(await rule.history()).toContain('assignment_skipped:missing_team')
  expect(await bells()).toMatchObject([{ principalId: active.id }])
  expect(await mail()).toMatchObject([{ payload: { principalId: active.id } }])
})

it('requires access to the linked ticket as well as the conversation', async () => {
  const agent = await seedPerson('Limited', 'member', {
    keys: [PERMISSIONS.CONVERSATION_VIEW_ALL, PERMISSIONS.CONVERSATION_VIEW],
  })
  const rule = await setup({ ...alert, assignee: false, principalIds: [agent.id] })
  const ticket = await seedTicket({ requester: rule.conversation.visitorPrincipalId! })
  await testDb
    .insert(ticketConversations)
    .values({ ticketType: 'customer', ticketId: ticket.id, conversationId: rule.conversation.id })
  await rule.start()
  expect(await rule.history()).toContain('notification_skipped:empty')
  expect(await bells()).toHaveLength(0)
  expect(await mail()).toHaveLength(0)
})

it('applies both channel switches, global email pause and per-workflow mute and undo', async () => {
  const a = await seedPerson('App', 'member')
  const b = await seedPerson('Mail', 'member')
  const c = await seedPerson('Muted', 'member')
  const teamId = await seedTeam('Support', [a.id, b.id, c.id])
  const rule = await setup({ ...alert, assignee: false, teamId })
  await testDb.insert(notificationPreferences).values([
    { principalId: a.id, emailMuted: true },
    { principalId: b.id, matrix: { workflow_notification: { inApp: false } } },
    {
      principalId: c.id,
      matrix: { ['workflow.' + rule.workflow.id]: { inApp: false, email: false } },
    },
  ])
  await rule.start()
  expect(await bells()).toMatchObject([{ principalId: a.id }])
  expect(await mail()).toMatchObject([{ payload: { principalId: b.id } }])
  await testDb
    .update(notificationPreferences)
    .set({ matrix: {} })
    .where(eq(notificationPreferences.principalId, c.id))
  await runWorkflow(rule.workflow, rule.ctx, { conversationId: rule.conversation.id })
  expect((await bells()).map((row) => row.principalId)).toContain(c.id)
  expect(
    (await mail()).map((row) => (row.payload as { principalId: string }).principalId)
  ).toContain(c.id)
})

it('keeps a mute when a page opened before it saves, until it is undone', async () => {
  const { updateNotificationPreferences: save } =
    await import('../../subscriptions/subscription.service')
  const rule = await setup(alert)
  const me = rule.conversation.assignedAgentPrincipalId!
  const key = 'workflow.' + rule.workflow.id
  await save(me, { matrix: { chat_message: { email: false } } })
  await save(me, { matrix: { [key]: { inApp: false, email: false } } })
  const stale = await save(me, { matrix: { chat_mention: { email: false } } })
  expect(stale.matrix).toEqual({
    chat_mention: { email: false },
    [key]: { inApp: false, email: false },
  })
  await rule.start()
  expect(await bells()).toHaveLength(0)
  await save(me, { matrix: { [key]: { inApp: true, email: true } } })
  await runWorkflow(rule.workflow, rule.ctx, { conversationId: rule.conversation.id })
  expect(await bells()).toHaveLength(1)
})

it.each([true, false])(
  'mails after a ticket is linked, when it can be opened: %s',
  async (open) => {
    const { previewEmail } = await import('@quackback/email/preview')
    const { runWorkflowNotification } = await import('../workflow-notification')
    await testDb.insert(settings).values({ name: 'Help', slug: 'help', createdAt: new Date() })
    const keys = [PERMISSIONS.CONVERSATION_VIEW_ALL, PERMISSIONS.CONVERSATION_VIEW]
    const agent = await seedPerson('Agent', 'member', open ? undefined : { keys })
    const rule = await setup({ ...alert, assignee: false, principalIds: [agent.id] })
    await rule.start()
    const [queued] = await mail()
    const ticket = await seedTicket({ requester: rule.conversation.visitorPrincipalId! })
    await testDb.insert(ticketConversations).values({
      ticketType: 'customer',
      ticketId: ticket.id,
      conversationId: rule.conversation.id,
    })
    const job = (await claimById(queued.jobId, 30000))!
    const sent = previewEmail(() => runWorkflowNotification(job))
    if (open) expect((await sent).html).toContain('Check Visitor')
    else await expect(sent).rejects.toThrow('nothing was rendered')
  }
)

it('skips oversized teams and the step crossing the hourly cap, then continues', async () => {
  const ids: PrincipalId[] = []
  for (let i = 0; i < 26; i++) ids.push((await seedPerson('Agent' + i, 'member')).id)
  const teamId = await seedTeam('Large', ids)
  const group = { ...alert, assignee: false, principalIds: ids.slice(1) }
  const rule = await setup({ ...alert, teamId }, group, group, group, group, alert, close)
  await rule.start()
  expect((await rule.history()).filter((s) => s === 'notification_skipped:limit')).toHaveLength(2)
  expect(await bells()).toHaveLength(100)
  expect(await mail()).toHaveLength(100)
  expect((await rule.chat()).status).toBe('closed')
})

it('does not send for a test customer', async () => {
  const rule = await setup(alert)
  await testDb
    .update(principal)
    .set({ testOwnerPrincipalId: rule.conversation.assignedAgentPrincipalId })
    .where(eq(principal.id, rule.conversation.visitorPrincipalId!))
  await rule.start()
  expect(await rule.history()).toContain('notification_skipped:empty')
  expect(await mail()).toHaveLength(0)
  expect(await bells()).toHaveLength(0)
})

it.each(['removed', 'muted', 'delivered'])(
  'rechecks at mail delivery and fences a repeated worker: %s',
  async (outcome) => {
    const { previewEmail } = await import('@quackback/email/preview')
    await testDb.insert(settings).values({ name: 'Help', slug: 'help', createdAt: new Date() })
    const { findJobDefinition } = await import('@/lib/server/jobs/definitions')
    const rule = await setup(alert)
    const principalId = rule.conversation.assignedAgentPrincipalId!
    await rule.start()
    const [queued] = await mail()
    expect(queued).toBeDefined()
    const job = (await claimById(queued.jobId, 30000))!
    const send = await findJobDefinition('workflow-notification')!.handler()
    if (outcome === 'removed')
      await testDb.update(principal).set({ role: 'user' }).where(eq(principal.id, principalId))
    if (outcome === 'muted')
      await testDb.insert(notificationPreferences).values({
        principalId,
        matrix: { ['workflow.' + rule.workflow.id]: { inApp: false, email: false } },
      })
    const attempt = () => previewEmail(() => send(job))
    if (outcome === 'delivered') expect((await attempt()).html).toContain('Check Visitor')
    await expect(attempt()).rejects.toThrow('nothing was rendered')
  }
)

it('sends on the next attempt after the mail provider refuses one', async () => {
  const email = await import('@quackback/email')
  const { previewEmail } = await import('@quackback/email/preview')
  const { runWorkflowNotification } = await import('../workflow-notification')
  await testDb.insert(settings).values({ name: 'Help', slug: 'help', createdAt: new Date() })
  const rule = await setup(alert)
  await rule.start()
  const [queued] = await mail()
  const job = (await claimById(queued.jobId, 30000))!
  vi.spyOn(email, 'sendWorkflowNotificationEmail').mockRejectedValueOnce(new Error('offline'))
  await expect(runWorkflowNotification(job)).rejects.toThrow('offline')
  vi.restoreAllMocks()
  expect((await previewEmail(() => runWorkflowNotification(job))).html).toContain('Check Visitor')
})

it('requires the internal note permission to publish notifications', async () => {
  const rule = await setup(alert)
  await expect(
    setWorkflowStatusAction(
      {
        principal: { id: rule.conversation.assignedAgentPrincipalId! },
        permissions: [PERMISSIONS.WORKFLOW_MANAGE],
      },
      { id: rule.workflow.id, status: 'live' }
    )
  ).rejects.toThrow('conversation.note')
})
