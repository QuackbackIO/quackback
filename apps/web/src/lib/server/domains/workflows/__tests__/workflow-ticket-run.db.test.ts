/**
 * Workflows on tickets with no conversation. Real database, rolled back. Events
 * go through the outbox row, the dispatch jobs and their registered handlers,
 * as a worker would run them.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId, type PrincipalId, type TicketId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  seedConversation,
  seedPerson,
  seedTeam,
  seedTicket,
} from '@/lib/server/__tests__/scope-seed'
import {
  and,
  asc,
  conversationAttributeDefinitions,
  conversationMessages,
  conversations,
  conversationTags,
  eq,
  events,
  inAppNotifications,
  inArray,
  isNull,
  jobQueue,
  settings,
  slaPolicies,
  sql,
  ticketActivity,
  ticketConversations,
  tickets,
  ticketStatuses,
  ticketTypes,
  workflowRunEvents,
  workflowRuns,
  workflows,
} from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import type { WorkflowCondition } from '@/lib/shared/workflows/condition.evaluator'
import { hydrateEvent } from '@/lib/server/events/outbox'
import { toLegacyEvent } from '@/lib/server/events/to-legacy-event'
import { JOB_DEFINITIONS } from '@/lib/server/jobs/definitions'
import { kvDel } from '@/lib/server/kv/pg-kv'
import { claimById } from '@/lib/server/jobs/job-queue'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { setConversationAttribute } from '../../conversation-attributes/set-attribute.service'
import { emitTicketCreated, emitTicketStatusChanged } from '../../tickets/ticket.webhooks'
import { setTicketFieldValue } from '../../tickets/ticket-field.service'
import type { WorkflowAction } from '../action.executor'
import * as checkpoints from '../workflow-checkpoint'
import * as failures from '../workflow-failure'
import { runDateSweep } from '../workflow-date-sweep'
import { enqueueWorkflowDispatch } from '../workflow-dispatch-queue'
import { setWorkflowStatusAction } from '../workflow-management'
import { listWorkflowRuns } from '../workflow-reporting'
import { sweepOrphanedWaitingRuns, sweepStaleRunningRuns } from '../workflow-sweep'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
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
  publishTicketEvent: vi.fn(),
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishConversationUpdate: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishTyping: vi.fn(),
}))
vi.mock('@/lib/server/domains/webhooks/signing', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/webhooks/signing')>()),
  workflowWebhookSecret: () => 'whsec_test',
}))
const posted = vi.hoisted(() => [] as { url: string; body: Record<string, unknown> }[])
vi.mock('@/lib/server/content/ssrf-guard', async (original) => ({
  ...(await original<typeof import('@/lib/server/content/ssrf-guard')>()),
  safeFetch: async (url: string, init: { body: string }) => {
    posted.push({ url, body: JSON.parse(init.body) })
    return new Response('ok')
  },
}))

const fixture = await createDbTestFixture()
let agent: PrincipalId
let person: Actor
let mine: TicketId[]

beforeEach(async () => {
  posted.length = 0
  mine = []
  await fixture.begin()
  await testDb
    .insert(settings)
    .values({ id: createId('workspace'), name: 'Acme', slug: 'acme', createdAt: new Date() })
  agent = (await seedPerson('Owner', 'member')).id
  person = { principalId: agent, role: 'member', principalType: 'user', segmentIds: new Set() }
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await fixture.rollback()
})
afterAll(fixture.close)

const priority = { type: 'set_priority', priority: 'urgent' } as const
const note = { type: 'add_note', body: 'Check the order' } as const

type Step = WorkflowAction | { wait: number } | { when: WorkflowCondition }

async function rule(
  triggerType: string,
  steps: Step[],
  values: Partial<typeof workflows.$inferInsert> = {}
) {
  const nodes = [
    { id: 'start', type: 'trigger' },
    ...steps.map((step, i) => {
      const id = String(i)
      if ('wait' in step) return { id, type: 'wait', seconds: step.wait }
      if ('when' in step) return { id, type: 'condition', condition: step.when }
      return { id, type: 'action', action: step }
    }),
  ]
  const [workflow] = await testDb
    .insert(workflows)
    .values({
      name: 'Follow up',
      class: 'background',
      status: 'live',
      triggerType,
      graph: { nodes, edges: nodes.slice(1).map((n, i) => ({ from: nodes[i]!.id, to: n.id })) },
      ...values,
    })
    .returning()
  const id = workflow!.id
  return {
    id,
    runs: () =>
      testDb
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.workflowId, id))
        .orderBy(asc(workflowRuns.id)),
    history: async () =>
      (
        await testDb
          .select()
          .from(workflowRunEvents)
          .where(eq(workflowRunEvents.workflowId, id))
          .orderBy(asc(workflowRunEvents.at), asc(workflowRunEvents.id))
      ).map((row) => row.kind),
  }
}

async function standalone(
  type: 'customer' | 'back_office' | 'tracker' = 'back_office',
  values: Partial<typeof tickets.$inferInsert> = {}
) {
  const { id } = await seedTicket({ requester: agent, type })
  mine.push(id)
  await testDb
    .update(tickets)
    .set({ requesterPrincipalId: null, ...values })
    .where(eq(tickets.id, id))
  return id
}
const read = async (id: TicketId) =>
  (await testDb.select().from(tickets).where(eq(tickets.id, id)))[0]!

const queues = ['workflow-dispatch', 'workflow-ticket', 'workflow-ticket-wait', 'workflow-wait']

/** Hand saved events to the workers, as the outbox does. */
async function deliver(change?: (context: Record<string, unknown>) => void) {
  const rows = await testDb
    .select()
    .from(events)
    // Other suites commit events to the same database.
    .where(and(isNull(events.publishedAt), inArray(events.entityId, mine)))
    .orderBy(asc(events.id))
  for (const row of rows) {
    const event = hydrateEvent(row)
    change?.(event.context as unknown as Record<string, unknown>)
    await testDb.update(events).set({ publishedAt: new Date() }).where(eq(events.id, row.id))
    if (/^ticket\.(created|updated|status_changed)$/.test(event.type))
      await enqueueWorkflowDispatch(toLegacyEvent(event, 'workflow'))
  }
  await work()
}

const pending = () =>
  testDb
    .select()
    .from(jobQueue)
    .where(and(inArray(jobQueue.queue, queues), eq(jobQueue.status, 'pending')))
    .orderBy(asc(jobQueue.id))

/** Run due workflow jobs until none is left. */
async function work() {
  for (;;) {
    const job = (await pending()).find((row) => row.runAt.getTime() <= Date.now() + 1000)
    if (!job) return
    await testDb
      .update(jobQueue)
      .set({ runAt: sql`now() - interval '1 second'` })
      .where(eq(jobQueue.jobId, job.jobId))
    const claimed = await claimById(job.jobId, 60_000)
    if (!claimed) throw new Error('Could not claim ' + job.queue)
    const handler = await JOB_DEFINITIONS.find((d) => d.name === job.queue)!.handler()
    try {
      await handler(claimed)
      await testDb
        .update(jobQueue)
        .set({ status: 'succeeded', leaseToken: null })
        .where(eq(jobQueue.jobId, job.jobId))
    } catch (error) {
      await testDb
        .update(jobQueue)
        .set({ status: 'pending', leaseToken: null, lockedUntil: null })
        .where(eq(jobQueue.jobId, job.jobId))
      throw error
    }
  }
}

/** Bring every parked timer forward. */
async function elapse() {
  await testDb
    .update(jobQueue)
    .set({ runAt: sql`now() - interval '1 second'` })
    .where(and(inArray(jobQueue.queue, queues), eq(jobQueue.status, 'pending')))
  await work()
}

const created = async (id: TicketId, actor = person) =>
  emitTicketCreated(actor, await read(id), { category: 'open', stage: null })
const statusChanged = async (id: TicketId, to: 'pending' | 'closed' = 'pending') =>
  emitTicketStatusChanged(person, await read(id), 'open', to, null, null, null)

async function dateType(category: 'customer' | 'back_office' = 'customer') {
  const id = createId('ticket_type')
  await testDb.insert(ticketTypes).values({
    id,
    name: 'Request',
    slug: id,
    category,
    fields: [
      {
        key: 'day',
        label: 'Day',
        type: 'date',
        required: false,
        visibleToCustomer: false,
        order: 0,
      },
    ],
  })
  return id
}
const workspaceField = (key = 'due', fieldType: 'date' | 'text' = 'date') =>
  testDb.insert(conversationAttributeDefinitions).values({ key, label: key, fieldType })

async function link(ticketId: TicketId) {
  const { conversation } = await seedConversation({})
  await testDb
    .insert(ticketConversations)
    .values({ conversationId: conversation.id, ticketId, ticketType: 'customer' })
  return conversation.id
}

it.each(['back_office', 'tracker'] as const)(
  'starts each ticket trigger once on a %s ticket with no conversation',
  async (type) => {
    await workspaceField('stage', 'text')
    const ticketId = await standalone(type)
    const rules = [
      await rule('ticket.created', [priority]),
      await rule('ticket.updated', [priority], {
        triggerSettings: { ticketField: 'workspace.stage' },
      }),
      await rule('ticket.status_changed', [priority], {
        triggerSettings: { ticketStatusCategory: 'pending' },
      }),
    ]
    await created(ticketId)
    await setConversationAttribute({ ticketId }, 'stage', 'Review', 'teammate', person)
    await statusChanged(ticketId)
    await deliver()
    for (const wf of rules) {
      expect(await wf.runs()).toMatchObject([{ state: 'done', ticketId, conversationId: null }])
      expect(await wf.history()).toEqual(['started', 'completed'])
    }
    expect((await read(ticketId)).priority).toBe('urgent')
  }
)

it('starts on a customer ticket that was filed without a conversation', async () => {
  const visitor = (await seedPerson('Visitor', 'user')).id
  const ticketId = await standalone('customer', { requesterPrincipalId: visitor })
  const wf = await rule('ticket.status_changed', [priority])
  await statusChanged(ticketId)
  await deliver()
  expect(await wf.runs()).toMatchObject([{ state: 'done', ticketId, subjectPrincipalId: visitor }])
})

it('waits for a late link once, not again on the ticket queue', async () => {
  const ticketId = await standalone('customer')
  const wf = await rule('ticket.created', [priority])
  await created(ticketId)
  const timer = vi.spyOn(globalThis, 'setTimeout')
  await deliver()
  const polled = timer.mock.calls.reduce((sum, [, ms]) => sum + (ms === 1500 ? ms : 0), 0)
  expect(polled).toBe(4500)
  expect(await wf.runs()).toHaveLength(1)
})

it('keeps a paired ticket on its conversation', async () => {
  const ticketId = await standalone('customer')
  const conversationId = await link(ticketId)
  const wf = await rule('ticket.status_changed', [priority])
  await statusChanged(ticketId)
  await deliver()
  expect(await wf.runs()).toMatchObject([{ state: 'done', ticketId: null, conversationId }])
  expect((await read(ticketId)).priority).not.toBe('urgent')
  const [chat] = await testDb
    .select()
    .from(conversations)
    .where(eq(conversations.id, conversationId))
  expect(chat!.priority).toBe('urgent')
})

it('never starts a customer-facing or channel workflow on a ticket with no conversation', async () => {
  const ticketId = await standalone()
  const facing = await rule('ticket.status_changed', [priority], { class: 'customer_facing' })
  const channel = await rule('ticket.status_changed', [priority], {
    triggerSettings: { channels: ['email'] },
  })
  await statusChanged(ticketId)
  await deliver()
  expect(await facing.runs()).toEqual([])
  expect(await channel.runs()).toEqual([])
})

it('ignores events saved before the update, deleted tickets and its own changes', async () => {
  await workspaceField('stage', 'text')
  const old = await standalone()
  const gone = await standalone()
  const wf = await rule('ticket.updated', [
    { type: 'set_field', field: 'workspace.stage', value: { kind: 'fixed', value: 'Done' } },
  ])
  const change = (ticketId: TicketId, value: string) =>
    setConversationAttribute({ ticketId }, 'stage', value, 'teammate', person)
  await change(old, 'One')
  await deliver((context) => delete context.ticketRuns)
  await change(gone, 'One')
  await testDb.update(tickets).set({ deletedAt: new Date() }).where(eq(tickets.id, gone))
  await deliver()
  expect(await wf.runs()).toEqual([])

  await change(old, 'Two')
  await deliver()
  await deliver()
  expect(await wf.runs()).toHaveLength(1)
  expect((await read(old)).customAttributes.stage).toMatchObject({ v: 'Done', src: 'workflow' })
})

it('runs every step a ticket can take through the ticket services', async () => {
  await workspaceField('stage', 'text')
  const typeId = await dateType('back_office')
  const ticketId = await standalone('back_office', { ticketTypeId: typeId })
  const team = await seedTeam('Tier 2', [agent])
  const [done] = await testDb
    .insert(ticketStatuses)
    .values({ name: 'Done', slug: createId('ticket_status'), category: 'closed' })
    .returning()
  const [policy] = await testDb
    .insert(slaPolicies)
    .values({ name: 'Fast', timeToResolveTargetSecs: 3600 })
    .returning()
  const wf = await rule('ticket.created', [
    { type: 'set_field', field: 'workspace.stage', value: { kind: 'fixed', value: 'Review' } },
    {
      type: 'set_field',
      field: `ticket_type.${typeId}.day`,
      value: { kind: 'days', days: 2 },
    },
    priority,
    { type: 'assign_agent', principalId: agent },
    { type: 'assign_team', teamId: team },
    { type: 'notify_teammates', assignee: true, message: 'Due soon {first_name}' },
    note,
    { type: 'apply_sla', target: 'ticket', policyId: policy!.id },
    { type: 'send_webhook', url: 'https://example.com/hook' },
    { type: 'set_ticket_status', statusId: done!.id },
  ])
  await created(ticketId)
  await deliver()
  expect(await wf.history()).toEqual(['started', 'teammates_notified', 'completed'])
  expect(await read(ticketId)).toMatchObject({
    priority: 'urgent',
    assigneePrincipalId: agent,
    assigneeTeamId: team,
    statusId: done!.id,
    resolvedAt: expect.any(Date),
    slaApplied: { policyId: policy!.id },
    customAttributes: {
      stage: { v: 'Review', src: 'workflow' },
      day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    },
  })
  expect(
    await testDb
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.ticketId, ticketId))
  ).toEqual(
    expect.arrayContaining([expect.objectContaining({ content: note.body, isInternal: true })])
  )
  const [run] = await wf.runs()
  expect(posted).toMatchObject([
    { body: { data: { conversationId: null, ticketId, workflowId: wf.id, runId: run!.id } } },
  ])
  expect(await testDb.select().from(inAppNotifications)).toMatchObject([
    { principalId: agent, metadata: { ticketId, conversationId: null } },
  ])
  // The timeline and webhooks say so, as for a teammate's change.
  await vi.waitFor(async () => {
    const kinds = (
      await testDb.select().from(ticketActivity).where(eq(ticketActivity.ticketId, ticketId))
    ).map((row) => row.type)
    expect(kinds).toEqual(
      expect.arrayContaining([
        'ticket.assigned',
        'priority.changed',
        'status.changed',
        'field.changed',
      ])
    )
    const types = (await testDb.select().from(events).where(eq(events.entityId, ticketId))).map(
      (row) => row.type
    )
    expect(types).toEqual(
      expect.arrayContaining(['ticket.assigned', 'ticket.note_added', 'ticket.status_changed'])
    )
  })
})

const body = { type: 'doc', content: [{ type: 'paragraph' }] }
it.each([
  { type: 'add_tag', tagId: 'tag' },
  { type: 'remove_tag', tagId: 'tag' },
  { type: 'snooze', seconds: 60 },
  { type: 'close' },
  { type: 'reopen' },
  { type: 'convert_to_ticket' },
  { type: 'apply_sla', policyId: createId('sla_policy') },
] as const)('skips $type, says so and runs the next step', async (step) => {
  const [tag] = await testDb.insert(conversationTags).values({ name: 'Late' }).returning()
  const action = ('tagId' in step ? { ...step, tagId: tag!.id } : step) as WorkflowAction
  const ticketId = await standalone()
  const wf = await rule('ticket.created', [action, priority])
  await created(ticketId)
  await deliver()
  expect(await wf.history()).toEqual(['started', 'ticket_skipped:no_conversation', 'completed'])
  expect((await read(ticketId)).priority).toBe('urgent')
})

it.each([
  { type: 'message', body },
  { type: 'show_reply_time' },
  { type: 'send_ticket_form', body },
  // Authoring keeps these out of a background workflow. A stored one must not park.
  { type: 'reply_buttons', body, buttons: [{ key: 'a', label: 'A' }], allowTyping: true },
  { type: 'collect_reply', body, attributeKey: 'stage' },
  { type: 'request_csat', body, allowTypingInterrupt: true },
])('never sends or waits on a $type block', async (block) => {
  const ticketId = await standalone()
  const nodes = [
    { id: 't', type: 'trigger' },
    { id: 'b', ...block },
    { id: 'p', type: 'action', action: priority },
  ]
  const wf = await rule('ticket.created', [], {
    graph: {
      nodes,
      edges: [
        { from: 't', to: 'b' },
        { from: 'b', to: 'p' },
      ],
    },
  })
  await created(ticketId)
  await deliver()
  expect((await wf.runs())[0]?.state).toBe('done')
  expect(await wf.history()).toContain('ticket_skipped:no_conversation')
  expect(
    await testDb
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.ticketId, ticketId))
  ).toEqual([])
})

it('takes the handover path of an AI step instead of waiting for it', async () => {
  const ticketId = await standalone()
  const wf = await rule('ticket.created', [], {
    graph: {
      nodes: [
        { id: 't', type: 'trigger' },
        { id: 'ai', type: 'let_assistant_answer' },
        { id: 'p', type: 'action', action: priority },
      ],
      edges: [
        { from: 't', to: 'ai' },
        { from: 'ai', to: 'p', branch: 'escalated' },
      ],
    },
  })
  await created(ticketId)
  await deliver()
  expect(await wf.history()).toEqual(['started', 'ticket_skipped:no_conversation', 'completed'])
  expect((await read(ticketId)).priority).toBe('urgent')
})

it('skips a removed teammate or team, and an SLA on a tracker', async () => {
  const ticketId = await standalone('tracker')
  const [policy] = await testDb
    .insert(slaPolicies)
    .values({ name: 'Fast', timeToResolveTargetSecs: 3600 })
    .returning()
  const wf = await rule('ticket.created', [
    { type: 'assign_agent', principalId: createId('principal') },
    { type: 'assign_team', teamId: createId('team') },
    { type: 'apply_sla', target: 'ticket', policyId: policy!.id },
    priority,
  ])
  await created(ticketId)
  await deliver()
  expect(await wf.history()).toEqual([
    'started',
    'assignment_skipped:missing_agent',
    'assignment_skipped:missing_team',
    'ticket_skipped:wrong_type',
    'completed',
  ])
})

it('keeps an owner a teammate chose during the wait', async () => {
  const other = (await seedPerson('Other', 'member')).id
  const ticketId = await standalone()
  const wf = await rule('ticket.created', [
    { wait: 3600 },
    { type: 'assign_agent', principalId: agent },
  ])
  await created(ticketId)
  await deliver()
  await testDb.update(tickets).set({ assigneePrincipalId: other }).where(eq(tickets.id, ticketId))
  await elapse()
  expect((await read(ticketId)).assigneePrincipalId).toBe(other)
  expect(await wf.history()).toEqual([
    'started',
    'waiting',
    'assignment_skipped:newer',
    'completed',
  ])
})

it.each<[string, WorkflowCondition, boolean]>([
  ['its priority', { field: 'conversation.priority', op: 'eq', value: 'high' }, true],
  ['its workspace field', { field: 'conversation.attr.stage', op: 'eq', value: 'Review' }, true],
  ['no channel', { field: 'conversation.channel', op: 'eq', value: 'email' }, false],
  ['no channel, negated', { field: 'conversation.channel', op: 'neq', value: 'email' }, false],
  ['an empty channel', { field: 'conversation.channel', op: 'is_empty' }, true],
  ['no status, negated', { field: 'conversation.status', op: 'neq', value: 'closed' }, false],
  ['no tags, negated', { field: 'conversation.tags', op: 'excludes_all', value: ['x'] }, false],
  ['empty tags', { field: 'conversation.tags', op: 'is_empty' }, true],
  ['no person, negated', { field: 'person.email', op: 'neq', value: 'a@b.co' }, false],
])('reads %s from the ticket', async (_name, when, matches) => {
  await workspaceField('stage', 'text')
  const ticketId = await standalone('back_office', {
    priority: 'high',
    customAttributes: { stage: { v: 'Review', src: 'teammate', at: new Date().toISOString() } },
  })
  const wf = await rule('ticket.created', [{ when }, note])
  await created(ticketId)
  await deliver()
  const notes = await testDb
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.ticketId, ticketId))
  expect(notes).toHaveLength(matches ? 1 : 0)
  expect(await wf.runs()).toHaveLength(matches ? 1 : 0)
})

it('reads the requester where the ticket has one', async () => {
  const visitor = await seedPerson('Visitor', 'user')
  const ticketId = await standalone('customer', { requesterPrincipalId: visitor.id })
  const wf = await rule('ticket.status_changed', [
    { when: { field: 'person.email', op: 'eq', value: visitor.email } },
    { type: 'notify_teammates', principalIds: [agent], message: 'Call {first_name}' },
  ])
  await statusChanged(ticketId)
  await deliver()
  expect(await wf.history()).toEqual(['started', 'teammates_notified', 'completed'])
  expect(await testDb.select().from(inAppNotifications)).toMatchObject([{ body: 'Call Visitor' }])
})

it('waits on a timer only new workers know, then carries on once', async () => {
  const ticketId = await standalone()
  const wf = await rule('ticket.created', [{ wait: 3600 }, note])
  await created(ticketId)
  await deliver()
  const [parked] = await wf.runs()
  expect(parked).toMatchObject({ state: 'waiting', ticketId })
  // An older worker claims neither queue, and its sweep repairs "timer" waits only.
  expect((await pending()).map((job) => job.queue)).toEqual(['workflow-ticket-wait'])
  expect(parked!.cursor.waitKind).toBe('ticket')

  await elapse()
  await elapse()
  expect(await wf.history()).toEqual(['started', 'waiting', 'completed'])
  expect(
    await testDb
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.ticketId, ticketId))
  ).toHaveLength(1)
})

it('restores a lost timer on the ticket queue', async () => {
  const ticketId = await standalone()
  const wf = await rule('ticket.created', [{ wait: 3600 }, priority])
  await created(ticketId)
  await deliver()
  await testDb.delete(jobQueue).where(eq(jobQueue.queue, 'workflow-ticket-wait'))
  const later = new Date(Date.now() + 2 * 3600_000)
  await sweepStaleRunningRuns(later)
  expect(await sweepOrphanedWaitingRuns(later)).toBe(1)
  expect((await pending()).map((job) => job.queue)).toEqual(['workflow-ticket-wait'])
  await elapse()
  expect(await wf.history()).toEqual(['started', 'waiting', 'swept_rescheduled', 'completed'])
})

it.each([
  ['a conversation is linked', 'interrupted:conversation_linked'],
  ['the ticket is deleted', 'interrupted:ticket_deleted'],
] as const)('stops a waiting run when %s', async (_name, reason) => {
  const ticketId = await standalone('customer')
  const wf = await rule('ticket.status_changed', [{ wait: 3600 }, priority])
  await statusChanged(ticketId)
  await deliver()
  if (reason === 'interrupted:conversation_linked') await link(ticketId)
  else await testDb.update(tickets).set({ deletedAt: new Date() }).where(eq(tickets.id, ticketId))
  await elapse()
  expect(await wf.runs()).toMatchObject([{ state: 'interrupted', ticketId, conversationId: null }])
  expect(await wf.history()).toEqual(['started', 'waiting', reason])
  expect((await read(ticketId)).priority).not.toBe('urgent')
})

it('stops before the next step when the conversation is linked during the run', async () => {
  const ticketId = await standalone('customer')
  const finish = checkpoints.finishAction
  vi.spyOn(checkpoints, 'finishAction').mockImplementationOnce(async (...args) => {
    const result = await finish(...args)
    await link(ticketId)
    return result
  })
  const wf = await rule('ticket.status_changed', [note, priority])
  await statusChanged(ticketId)
  await deliver()
  expect(await wf.history()).toEqual(['started', 'interrupted:conversation_linked'])
  expect((await read(ticketId)).priority).not.toBe('urgent')
})

it('finishes a run once after a crash between two steps', async () => {
  const ticketId = await standalone()
  const wf = await rule('ticket.created', [note, note, priority])
  await created(ticketId)
  const finish = checkpoints.finishAction
  let steps = 0
  vi.spyOn(checkpoints, 'finishAction').mockImplementation(async (...args) => {
    if (++steps === 2) throw new Error('Worker lost')
    return finish(...args)
  })
  vi.spyOn(checkpoints, 'settleRunning').mockRejectedValueOnce(new Error('Worker lost'))
  await expect(deliver()).rejects.toThrow('Worker lost')
  vi.restoreAllMocks()
  await work()
  expect(await wf.runs()).toMatchObject([{ state: 'done', ticketId }])
  expect(
    await testDb
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.ticketId, ticketId))
  ).toHaveLength(2)
})

it.each([
  ['set_ticket_status', 'error'],
  ['assign_agent', 'error'],
  ['set_ticket_status', 'crash'],
  ['assign_agent', 'crash'],
] as const)(
  'does not call a run complete when the work after its %s was lost to a %s',
  async (type, cause) => {
    const ticketId = await standalone()
    const [closed] = await testDb
      .select()
      .from(ticketStatuses)
      .where(and(eq(ticketStatuses.category, 'closed'), isNull(ticketStatuses.deletedAt)))
      .limit(1)
    const step =
      type === 'assign_agent' ? { type, principalId: agent } : { type, statusId: closed.id }
    const wf = await rule('ticket.created', [step, note])
    await created(ticketId)
    const channels = await import('@/lib/server/realtime/conversation-channels')
    vi.mocked(channels.publishTicketEvent).mockImplementationOnce(() => {
      throw new Error('Worker lost')
    })
    if (cause === 'crash') {
      vi.spyOn(failures, 'handleActionFailure').mockRejectedValueOnce(new Error('Worker lost'))
      vi.spyOn(checkpoints, 'settleRunning').mockRejectedValueOnce(new Error('Worker lost'))
      await expect(deliver()).rejects.toThrow('Worker lost')
      vi.restoreAllMocks()
      await work()
    } else await deliver()
    const [run] = await wf.runs()
    expect(run.state).toBe('interrupted')
    const reason = cause === 'crash' ? 'action_outcome_unknown:' : 'action_failed:'
    expect(await wf.history()).toEqual(['started', reason + type])
    const now = await read(ticketId)
    if (type === 'assign_agent') expect(now.assigneePrincipalId).toBe(agent)
    else expect(now.statusId).toBe(closed.id)
  }
)

const DAY = '2030-03-10'
async function reminder(field: string, status: 'draft' | 'live' = 'draft') {
  const wf = await rule('date.reached', [note], {
    status,
    triggerSettings: { dateField: field, dateDays: 0 },
    updatedAt: new Date('2030-01-01'),
  })
  const publish = () =>
    setWorkflowStatusAction(
      {
        principal: { id: agent },
        permissions: [
          PERMISSIONS.WORKFLOW_MANAGE,
          PERMISSIONS.CONVERSATION_VIEW_ALL,
          PERMISSIONS.TICKET_VIEW_ALL,
          PERMISSIONS.CONVERSATION_SET_ATTRIBUTES,
          PERMISSIONS.TICKET_SET_STATUS,
        ],
      },
      { id: wf.id, status: 'live' }
    )
  return { ...wf, publish }
}
async function tick(instant: string) {
  vi.setSystemTime(new Date(instant))
  await runDateSweep()
}
const freeze = () => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-01-01') })

it.each(['workspace', 'ticket_type'] as const)(
  'reaches a %s date once on a ticket with no conversation',
  async (source) => {
    freeze()
    await workspaceField()
    const typeId = await dateType()
    const ticketId = await standalone(source === 'workspace' ? 'back_office' : 'customer', {
      ticketTypeId: source === 'workspace' ? null : typeId,
    })
    const field = source === 'workspace' ? 'workspace.due' : `ticket_type.${typeId}.day`
    if (source === 'workspace')
      await setConversationAttribute({ ticketId }, 'due', DAY, 'teammate', person)
    else await setTicketFieldValue(ticketId, 'day', DAY, person)
    const wf = await reminder(field)
    await wf.publish()
    await tick(`${DAY}T08:59:00Z`)
    expect(await wf.runs()).toEqual([])
    await tick(`${DAY}T09:00:00Z`)
    await tick(`${DAY}T09:01:00Z`)
    expect(await wf.runs()).toMatchObject([{ state: 'done', ticketId, conversationId: null }])
    expect(await wf.history()).toEqual(['started', 'date_reached', 'completed'])

    // The same date does not fire again from the conversation it gets later.
    if (source === 'ticket_type') {
      await link(ticketId)
      await tick(`${DAY}T09:02:00Z`)
      expect(await wf.runs()).toHaveLength(1)
    }
  }
)

it('leaves closed and deleted tickets alone on their date', async () => {
  freeze()
  await workspaceField()
  const wf = await reminder('workspace.due')
  await wf.publish()
  for (const values of [{ resolvedAt: new Date() }, { deletedAt: new Date() }]) {
    const ticketId = await standalone()
    await setConversationAttribute({ ticketId }, 'due', DAY, 'teammate', person)
    await testDb.update(tickets).set(values).where(eq(tickets.id, ticketId))
  }
  await tick(`${DAY}T09:00:00Z`)
  expect(await wf.runs()).toEqual([])
})

it('does not run a live workflow on dates that passed before the update', async () => {
  freeze()
  await workspaceField()
  const past = await standalone()
  const next = await standalone()
  await setConversationAttribute({ ticketId: past }, 'due', DAY, 'teammate', person)
  await setConversationAttribute({ ticketId: next }, 'due', '2030-03-11', 'teammate', person)
  const wf = await reminder('workspace.due')
  await wf.publish()
  // Published by the older server, which leaves no word about tickets.
  await kvDel('workflow:date:tickets')
  await tick(`${DAY}T11:00:00Z`)
  await tick(`${DAY}T11:01:00Z`)
  expect(await wf.runs()).toEqual([])
  await tick('2030-03-11T09:00:00Z')
  expect(await wf.runs()).toMatchObject([{ ticketId: next }])
})

it('lists the ticket of a run', async () => {
  const ticketId = await standalone()
  const wf = await rule('ticket.created', [priority])
  await created(ticketId)
  await deliver()
  const all = { ...person, permissions: new Set([PERMISSIONS.TICKET_VIEW_ALL]) }
  expect(await listWorkflowRuns(wf.id, all)).toMatchObject([{ ticketId, conversationId: null }])
  // The run is still listed for someone who may not see the ticket.
  const none = { ...person, permissions: new Set<never>() }
  expect(await listWorkflowRuns(wf.id, none)).toMatchObject([{ ticketId: null }])
})

it('shows a notice about such a ticket only to someone who may open it', async () => {
  const ticketId = await standalone()
  await testDb.insert(inAppNotifications).values({
    principalId: agent,
    type: 'workflow_notification',
    title: 'Check this',
    metadata: { ticketId, conversationId: null },
  })
  const may = (...permissions: PermissionKey[]): Actor => ({
    ...person,
    principalId: agent,
    permissions: new Set(permissions),
  })
  const { getUnreadCount } = await import('../../notifications/notification.service')
  expect(await getUnreadCount(agent, may(PERMISSIONS.TICKET_VIEW_ALL))).toBe(1)
  expect(await getUnreadCount(agent, may(PERMISSIONS.CONVERSATION_VIEW_ALL))).toBe(0)
})
