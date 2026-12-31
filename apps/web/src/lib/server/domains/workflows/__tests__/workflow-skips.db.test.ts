import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId, type ConversationId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  seedConversation,
  seedPerson,
  seedTeam,
  seedTicket,
} from '@/lib/server/__tests__/scope-seed'
import {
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
import { PERMISSIONS } from '@/lib/shared/permissions'
import { getWorkflowAction } from '../workflow-management'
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
  getOfficeHoursSchedule: async () => ({ enabled: false, timezone: 'UTC', intervals: [] }),
}))
vi.mock('@/lib/server/domains/settings/settings.assistant', () => ({
  getAssistantRuntimeConfig: async () => ({
    config: { identity: { name: 'Helper', avatarUrl: null } },
  }),
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationMessage: vi.fn(),
  publishConversationUpdate: vi.fn(),
}))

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
const ticketWatcher = { type: 'add_ticket_watcher', principalId: createId('principal') } as const
const close = { type: 'close' } as const

it.each([
  [ticketStatus, 'ticket_skipped:no_ticket'],
  [ticketSla, 'ticket_skipped:no_ticket'],
  [ticketWatcher, 'ticket_skipped:no_ticket'],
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
