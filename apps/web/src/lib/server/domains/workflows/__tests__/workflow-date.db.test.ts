import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { seedConversation, seedPerson, seedTicket } from '@/lib/server/__tests__/scope-seed'
import {
  conversationAttributeDefinitions,
  events,
  inAppNotifications,
  jobQueue,
  tickets,
  ticketTypes,
  conversations,
  eq,
  principal,
  ticketConversations,
  workflowRunEvents,
  workflowRuns,
  workflows,
  settings,
} from '@/lib/server/db'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { setWorkflowStatusAction } from '../workflow-management'
import { previewWorkflow } from '../workflow-preview'
import type { WorkflowAction } from '../action.executor'
import { runDateSweep } from '../workflow-date-sweep'
import { JOB_DEFINITIONS } from '@/lib/server/jobs/definitions'
import { setConversationAttribute } from '../../conversation-attributes/set-attribute.service'
import { setTicketFieldValue } from '../../tickets/ticket-field.service'
import { boundedServiceActor } from '@/lib/server/policy/service-actor'
import { triggerSettingsSchema, triggerTypeSchema } from '../workflow.schemas'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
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

const statements: string[] = []
const fixture = await createDbTestFixture({
  logger: {
    logQuery(query) {
      statements.push(query)
    },
  },
})
beforeEach(async () => {
  await fixture.begin()
  await testDb.insert(settings).values({
    id: createId('workspace'),
    name: 'Acme',
    slug: 'acme',
    createdAt: new Date(),
  })
})
afterEach(async () => {
  zone = 'UTC'
  vi.useRealTimers()
  vi.restoreAllMocks()
  await fixture.rollback()
})
afterAll(fixture.close)

const typeId = createId('ticket_type')
const form = `ticket_type.${typeId}.day`
const note = { type: 'add_note', body: 'Check the order' } as const

async function tick(instant: string) {
  vi.setSystemTime(new Date(instant))
  await runDateSweep()
}

async function reminder(
  offset = 0,
  field = 'workspace.due',
  action: WorkflowAction = note,
  settings = {},
  fieldType: 'date' | 'date_time' = 'date'
) {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-01-01') })
  const owner = await seedPerson('Owner', 'member')
  const { conversation, visitor } = await seedConversation({ assignee: owner.id })
  const conversationId = conversation.id
  const ticket = await seedTicket({ requester: visitor })
  await testDb.insert(ticketTypes).values({
    id: typeId,
    name: 'Request',
    slug: typeId,
    category: 'customer',
    fields: [
      {
        key: 'day',
        label: 'Day',
        type: fieldType,
        required: false,
        visibleToCustomer: false,
        order: 0,
      },
    ],
  })
  await testDb.update(tickets).set({ ticketTypeId: typeId }).where(eq(tickets.id, ticket.id))
  await testDb
    .insert(ticketConversations)
    .values({ conversationId, ticketId: ticket.id, ticketType: 'customer' })
  await testDb
    .insert(conversationAttributeDefinitions)
    .values({ key: 'due', label: 'Due', fieldType })
  const [{ id }] = await testDb
    .insert(workflows)
    .values({
      name: 'Reminder',
      class: 'background',
      triggerType: 'date.reached',
      triggerSettings: { dateField: field, dateDays: offset, ...settings },
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'a', type: 'action', action },
        ],
        edges: [{ from: 't', to: 'a' }],
      },
    })
    .returning()
  const publish = (
    permissions: PermissionKey[] = [
      PERMISSIONS.CONVERSATION_VIEW_ALL,
      PERMISSIONS.TICKET_VIEW_ALL,
      PERMISSIONS.CONVERSATION_SET_ATTRIBUTES,
      PERMISSIONS.TICKET_SET_STATUS,
    ]
  ) =>
    setWorkflowStatusAction(
      {
        principal: { id: owner.id },
        permissions: [PERMISSIONS.WORKFLOW_MANAGE, ...permissions],
      },
      { id, status: 'live' }
    )
  const change = (
    due: string | null,
    src: 'customer' | 'ai' | 'teammate' | 'workflow' = 'teammate'
  ) => setConversationAttribute({ conversationId }, 'due', due, src)
  const runs = () => testDb.select().from(workflowRuns).where(eq(workflowRuns.workflowId, id))
  return {
    id,
    conversation,
    conversationId,
    ticketId: ticket.id,
    publish,
    change,
    runs,
    preview: () => previewWorkflow({ workflowId: id, conversationId }),
    history: async () =>
      (
        await testDb.select().from(workflowRunEvents).where(eq(workflowRunEvents.workflowId, id))
      ).map((row) => row.kind),
  }
}

it('accepts bounded date triggers only', () => {
  expect(triggerTypeSchema.safeParse('date.reached').success).toBe(true)
  for (const dateDays of [-3651, 3651, 1.5, '1'])
    expect(triggerSettingsSchema.safeParse({ dateDays }).success).toBe(false)
  expect(triggerSettingsSchema.safeParse({ dateField: 'ticket_type.fake.day' }).success).toBe(false)
})

it('does not schedule or scan subjects without a live date trigger', async () => {
  statements.length = 0
  const job = JOB_DEFINITIONS.find((j) => j.name === 'workflow-date')
  expect(job?.cron).toBe('* * * * *')
  expect(await job?.cronEnabled?.()).toBe(false)
  await runDateSweep()
  expect(statements.join(' ')).not.toMatch(/from "?\b(conversations|tickets)\b/i)
})

it.each([
  ['UTC', 0, '2030-03-10', '2030-03-10T09:00:00Z'],
  ['America/New_York', -1, '2030-03-11', '2030-03-10T13:00:00Z'],
  ['America/New_York', 1, '2030-11-02', '2030-11-03T14:00:00Z'],
  ['Asia/Kathmandu', 0, '2030-03-10', '2030-03-10T03:15:00Z'],
] as const)(
  'starts once at local nine in %s, %i days from %s',
  async (tz, offset, day, instant) => {
    zone = tz
    const rule = await reminder(offset)
    await rule.change(day)
    await rule.publish()
    await tick(new Date(Date.parse(instant) - 1).toISOString())
    expect(await rule.runs()).toHaveLength(0)
    await tick(instant)
    await tick(instant)
    expect(await rule.history()).toContain('date_reached')
    expect(await rule.runs()).toHaveLength(1)
  }
)

it('moves with the zone and date, cancels clears and waits through a close before nine', async () => {
  const r = await reminder()
  await r.publish()
  await r.change('2030-02-01')
  await tick('2030-02-01T08:59Z')
  zone = 'America/New_York'
  await tick('2030-02-01T09:00Z')
  await r.change('2030-02-02')
  await tick('2030-02-01T14:00Z')
  await r.change(null)
  await tick('2030-02-02T14:00Z')
  await r.change('2030-02-03')
  const status = (status: 'closed' | 'open') =>
    testDb.update(conversations).set({ status }).where(eq(conversations.id, r.conversationId))
  await status('closed')
  await tick('2030-02-03T14:00Z')
  await r.change('2030-02-04')
  await tick('2030-02-04T13:59Z')
  expect(await r.runs()).toHaveLength(0)
  await status('open')
  await tick('2030-02-04T14:00Z')
  expect(await r.runs()).toHaveLength(1)
})

it.each(['teammate', 'ai', 'customer', 'workflow'] as const)(
  'runs once for a %s write inside the window, even after moving back',
  async (source) => {
    const r = await reminder(-2)
    await r.change(null)
    await r.publish()
    await tick('2030-03-03T20:00Z')
    await r.change('2030-03-03', source)
    await tick('2030-03-03T20:01Z')
    expect(await r.runs()).toHaveLength(1)
    await r.change('2030-03-07')
    await tick('2030-03-03T20:02Z')
    await r.change('2030-03-03')
    await tick('2030-03-03T20:03Z')
    await r.change('2030-03-02')
    await tick('2030-03-03T20:04Z')
    expect(await r.runs()).toHaveLength(1)
  }
)

it.each([0, -1, 1])('does not backfill on publication or a past write (%i)', async (offset) => {
  const r = await reminder(offset)
  await r.change('2030-04-0' + (4 - offset))
  vi.setSystemTime(new Date('2030-04-04T09:05Z'))
  await r.publish()
  await tick('2030-04-04T09:06Z')
  await r.change('2030-04-01')
  await tick('2030-04-04T09:07Z')
  expect(await r.runs()).toHaveLength(0)
})

it('catches up until the end of the day and rejects an on-date write after nine', async () => {
  const r = await reminder()
  await r.change('2030-02-01')
  await r.publish()
  await tick('2030-02-02T00:01Z')
  await tick('2030-02-02T09:04Z')
  await r.change('2030-02-02')
  await tick('2030-02-02T09:05Z')
  expect(await r.runs()).toHaveLength(0)
  await r.change('2030-02-03')
  await tick('2030-02-03T23:58Z')
  expect(await r.runs()).toHaveLength(1)
})

it.each(['workspace.due', form])(
  'checks read access and bounds daily workflow writes to %s',
  async (field) => {
    const r = await reminder(0, field, {
      type: 'set_field',
      field,
      value: { kind: 'days', days: 1 },
    })
    await expect(
      r.publish([PERMISSIONS.TICKET_SET_STATUS, PERMISSIONS.CONVERSATION_SET_ATTRIBUTES])
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await r.publish()
    await r.change('2030-02-01')
    await testDb
      .update(tickets)
      .set({ customAttributes: { day: '2030-02-01' } })
      .where(eq(tickets.id, r.ticketId))
    for (let day = 1; day <= 8; day++) await tick('2030-02-0' + day + 'T09:00Z')
    expect(await r.runs()).toHaveLength(5)
  }
)

it('runs on the ticket until a conversation is linked, and follows the field key', async () => {
  const r = await reminder(0, form)
  await r.publish()
  await testDb.delete(ticketConversations).where(eq(ticketConversations.ticketId, r.ticketId))
  const change = (day: string) =>
    testDb.update(tickets).set({ customAttributes: { day } }).where(eq(tickets.id, r.ticketId))
  await change('2030-02-01')
  await tick('2030-02-01T09:00Z')
  expect(await r.runs()).toMatchObject([{ ticketId: r.ticketId, conversationId: null }])
  await testDb
    .insert(ticketConversations)
    .values({ ticketId: r.ticketId, conversationId: r.conversationId, ticketType: 'customer' })
  await change('2030-02-02T23:00:00-08:00')
  await tick('2030-02-02T09:00Z')
  expect(await r.runs()).toHaveLength(2)
  await change('2030-02-03')
  await testDb.update(ticketTypes).set({ fields: [] }).where(eq(ticketTypes.id, typeId))
  await tick('2030-02-03T09:00Z')
  expect(await r.runs()).toHaveLength(2)
})

it('uses the actual ticket edit time for a service write inside the window', async () => {
  const r = await reminder(-1, form)
  await r.publish()
  await tick('2030-03-03T15:00Z')
  await setTicketFieldValue(
    r.ticketId,
    'day',
    '2030-03-03',
    boundedServiceActor(
      new Set([PERMISSIONS.TICKET_SET_STATUS]),
      r.conversation.assignedAgentPrincipalId!
    )
  )
  await tick('2030-03-03T15:01Z')
  expect(await r.runs()).toHaveLength(1)
})

it.each([
  'paused',
  'deleted',
  'closed ticket',
  'deleted ticket',
  'archived',
  'retyped',
  'test customer',
  'spam',
  'wrong channel',
  'outside window',
])('skips %s', async (reason) => {
  const r = await reminder(
    0,
    'workspace.due',
    note,
    reason === 'wrong channel'
      ? { channels: ['email'] }
      : reason === 'outside window'
        ? { sendWindow: 'outside_office_hours' }
        : {}
  )
  await r.publish()
  await r.change('2030-03-03')
  const id = eq(workflows.id, r.id)
  const due = eq(conversationAttributeDefinitions.key, 'due')
  switch (reason) {
    case 'paused':
      await testDb.update(workflows).set({ status: 'paused' }).where(id)
      break
    case 'deleted':
      await testDb.update(workflows).set({ deletedAt: new Date() }).where(id)
      break
    case 'closed ticket':
      await testDb.update(tickets).set({ resolvedAt: new Date() }).where(eq(tickets.id, r.ticketId))
      break
    case 'deleted ticket':
      await testDb.update(tickets).set({ deletedAt: new Date() }).where(eq(tickets.id, r.ticketId))
      break
    case 'archived':
      await testDb
        .update(conversationAttributeDefinitions)
        .set({ archivedAt: new Date() })
        .where(due)
      break
    case 'retyped':
      await testDb.update(conversationAttributeDefinitions).set({ fieldType: 'text' }).where(due)
      break
    case 'test customer':
      await testDb
        .update(principal)
        .set({ testOwnerPrincipalId: r.conversation.assignedAgentPrincipalId })
        .where(eq(principal.id, r.conversation.visitorPrincipalId))
      break
    case 'spam':
      await testDb
        .update(conversations)
        .set({ endReason: 'spam' })
        .where(eq(conversations.id, r.conversationId))
      break
  }
  await tick('2030-03-03T09:00Z')
  expect(await r.runs()).toHaveLength(0)
})

it('finds a new write inside the window behind older dates and keeps the next page after restart', async () => {
  const r = await reminder(-3)
  await r.publish()
  const visitor = r.conversation.visitorPrincipalId
  for (let i = 0; i < 102; i++) {
    await testDb.insert(conversations).values({
      visitorPrincipalId: visitor,
      channel: 'messenger',
      customAttributes: { due: { v: '2030-04-03', src: 'teammate', at: '2030-01-01T00:00:00Z' } },
    })
  }
  vi.setSystemTime(new Date('2030-04-02T12:00Z'))
  const [last] = await testDb
    .insert(conversations)
    .values({
      visitorPrincipalId: visitor,
      channel: 'messenger',
      customAttributes: { due: { v: '2030-04-03', src: 'teammate', at: new Date().toISOString() } },
    })
    .returning()
  await tick('2030-04-02T12:01Z')
  expect((await r.runs()).map((run) => run.conversationId)).toEqual([last.id])
  await testDb
    .update(conversations)
    .set({ customAttributes: { due: '2030-04-06' } })
    .where(eq(conversations.visitorPrincipalId, visitor))
  await tick('2030-04-03T09:00Z')
  expect(await r.runs()).toHaveLength(101)
  await tick('2030-04-03T09:01Z')
  expect(await r.runs()).toHaveLength(105)
})

it.each(['conversation', 'ticket'])(
  'a %s reopened after nine during downtime stays skipped',
  async (entityType) => {
    const r = await reminder()
    await r.publish()
    await r.change('2030-03-05')
    await testDb.insert(events).values({
      eventId: createId('event'),
      entityType,
      entityId: entityType === 'ticket' ? r.ticketId : r.conversationId,
      actorType: 'user',
      type: entityType + '.status_changed',
      payload: { previousStatus: 'closed', newStatus: 'open' },
      occurredAt: new Date('2030-03-05T09:02Z'),
    })
    await tick('2030-03-05T09:04Z')
    expect(await r.runs()).toHaveLength(0)
  }
)

it('does not fire the same ticket date again if the customer link changes', async () => {
  const r = await reminder(0, form)
  await r.publish()
  await testDb
    .update(tickets)
    .set({ customAttributes: { day: '2030-03-03' } })
    .where(eq(tickets.id, r.ticketId))
  await tick('2030-03-03T09:00Z')
  const { conversation } = await seedConversation({})
  await testDb
    .update(ticketConversations)
    .set({ conversationId: conversation.id })
    .where(eq(ticketConversations.ticketId, r.ticketId))
  await tick('2030-03-03T09:03Z')
  expect(await r.runs()).toHaveLength(1)
})

it('keeps manual runs and preview independent of date checks and respects the automatic cap', async () => {
  const r = await reminder(0, 'workspace.due', note, {
    frequencyCap: { type: 'n_total', count: 1 },
  })
  await r.publish()
  const { runWorkflowManuallyAction } = await import('../workflow-management')
  expect((await r.preview()).trace).toHaveLength(2)
  expect(await r.runs()).toHaveLength(0)
  expect(
    await runWorkflowManuallyAction(
      { workflowId: r.id, conversationId: r.conversationId },
      boundedServiceActor(new Set())
    )
  ).toMatchObject({ ok: true })
  await r.change('2030-03-05')
  await tick('2030-03-05T09:00Z')
  await r.change('2030-03-06')
  await tick('2030-03-06T09:00Z')
  expect(await r.runs()).toHaveLength(2)
  expect((await r.history()).filter((k) => k === 'date_reached')).toHaveLength(1)
})

it('rechecks the date at start and never repeats after pausing and enabling again', async () => {
  const r = await reminder(-1)
  await r.publish()
  await r.change('2030-03-05')
  const dispatcher = await import('../dispatcher')
  const dispatch = dispatcher.dispatchWorkflowTrigger
  vi.spyOn(dispatcher, 'dispatchWorkflowTrigger').mockImplementationOnce(async (...args) => {
    await r.change('2030-03-06')
    return dispatch(...args)
  })
  await tick('2030-03-04T09:00Z')
  expect(await r.runs()).toHaveLength(0)
  await tick('2030-03-05T09:00Z')
  expect(await r.runs()).toHaveLength(1)
  await testDb.update(workflows).set({ status: 'paused' }).where(eq(workflows.id, r.id))
  await r.publish()
  await r.change('2030-03-07')
  vi.setSystemTime(new Date('2030-03-05T10:00Z'))
  await r.change('2030-03-06')
  await tick('2030-03-05T10:01Z')
  expect(await r.runs()).toHaveLength(1)
})

it('a recent unrelated ticket update cannot hide a later edit inside the window', async () => {
  const r = await reminder(-2, form)
  await r.publish()
  vi.setSystemTime(new Date('2030-02-03T10:00Z'))
  await testDb
    .update(tickets)
    .set({ customAttributes: { day: '2030-02-03' }, title: 'Updated' })
    .where(eq(tickets.id, r.ticketId))
  await tick('2030-02-03T10:01Z')
  expect(await r.runs()).toHaveLength(0)
  const actor = boundedServiceActor(
    new Set([PERMISSIONS.TICKET_SET_STATUS]),
    r.conversation.assignedAgentPrincipalId!
  )
  await setTicketFieldValue(r.ticketId, 'day', '2030-02-10', actor)
  await setTicketFieldValue(r.ticketId, 'day', '2030-02-03', actor)
  await tick('2030-02-03T10:02Z')
  expect(await r.runs()).toHaveLength(1)
})

it('a workflow with no date field cannot go live', async () => {
  const r = await reminder()
  await testDb.update(workflows).set({ triggerSettings: {} }).where(eq(workflows.id, r.id))
  await expect(r.publish()).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
})

it.each([
  ['Remind before a date', -1],
  ['Escalate when a date passes', 1],
] as const)('installs and runs %s once after choosing a date field', async (name, offset) => {
  // The same steps as the two date templates in the gallery.
  const late = offset > 0
  const message = late ? 'Overdue' : 'Due tomorrow'
  const payload = {
    name,
    class: 'background',
    triggerType: 'date.reached',
    triggerSettings: { dateDays: offset },
    graph: {
      nodes: [
        { id: 'trigger', type: 'trigger' },
        {
          id: 'notify',
          type: 'action',
          action: { type: 'notify_teammates', assignee: true, message },
        },
        ...(late
          ? [{ id: 'priority', type: 'action', action: { type: 'set_priority', priority: 'high' } }]
          : []),
      ],
      edges: [
        { from: 'trigger', to: 'notify' },
        ...(late ? [{ from: 'notify', to: 'priority' }] : []),
      ],
    },
  }
  const { createWorkflowAction, updateWorkflowAction } = await import('../workflow-management')
  const { createSchema } = await import('../workflow-input')
  const rule = await reminder()
  const ctx = {
    principal: { id: rule.conversation.assignedAgentPrincipalId! },
    permissions: [
      PERMISSIONS.WORKFLOW_MANAGE,
      PERMISSIONS.CONVERSATION_VIEW_ALL,
      PERMISSIONS.CONVERSATION_NOTE,
    ],
  }
  const { id } = await createWorkflowAction(ctx, createSchema.parse(payload))
  const publish = () => setWorkflowStatusAction(ctx, { id, status: 'live' })
  await expect(publish()).rejects.toThrow()
  await updateWorkflowAction(ctx, {
    id,
    triggerSettings: { dateField: 'workspace.due', dateDays: offset },
  })
  await publish()
  await rule.change('2030-03-11')
  const day = 11 + offset
  await tick('2030-03-' + day + 'T08:59Z')
  expect(await testDb.select().from(inAppNotifications)).toHaveLength(0)
  await tick('2030-03-' + day + 'T09:00Z')
  await tick('2030-03-' + day + 'T09:01Z')
  expect(await testDb.select().from(inAppNotifications)).toMatchObject([
    { principalId: ctx.principal.id, body: offset < 0 ? 'Due tomorrow' : 'Overdue' },
  ])
  expect(
    await testDb.select().from(jobQueue).where(eq(jobQueue.queue, 'workflow-notification'))
  ).toHaveLength(1)
  const [row] = await testDb
    .select()
    .from(conversations)
    .where(eq(conversations.id, rule.conversationId))
  expect(row.priority).toBe(offset === 1 ? 'high' : rule.conversation.priority)
})

it('tries again after a failed start instead of losing the reminder', async () => {
  const r = await reminder()
  await r.change('2030-03-05')
  await r.publish()
  const engine = await import('../workflow.engine')
  const start = vi.spyOn(engine, 'planWorkflow').mockImplementationOnce(() => {
    throw new Error('connection lost')
  })
  await tick('2030-03-05T09:00Z')
  expect(start).toHaveBeenCalled()
  expect(await r.runs()).toHaveLength(0)
  await tick('2030-03-05T09:01Z')
  expect(await r.runs()).toHaveLength(1)
})

it('stays quiet when a reply reopens a conversation after the moment', async () => {
  const r = await reminder()
  await r.change('2030-03-05')
  await r.publish()
  const status = (status: 'open' | 'closed') =>
    testDb.update(conversations).set({ status }).where(eq(conversations.id, r.conversationId))
  await status('closed')
  await tick('2030-03-05T09:00Z')
  await status('open')
  await tick('2030-03-05T09:02Z')
  expect(await r.runs()).toHaveLength(0)
})

it('keeps running after an older server renames it, but not on a field it swapped in', async () => {
  const r = await reminder()
  await r.publish()
  const edit = (patch: Partial<typeof workflows.$inferInsert>) =>
    testDb
      .update(workflows)
      .set({ ...patch, updatedAt: new Date('2030-03-01') })
      .where(eq(workflows.id, r.id))
  await edit({ name: 'Renamed' })
  await r.change('2030-03-05')
  await tick('2030-03-05T09:00Z')
  expect(await r.runs()).toHaveLength(1)
  await edit({ triggerSettings: { dateField: form, dateDays: 0 } })
  await testDb
    .update(tickets)
    .set({ customAttributes: { day: '2030-03-06' } })
    .where(eq(tickets.id, r.ticketId))
  await tick('2030-03-06T09:00Z')
  expect(await r.runs()).toHaveLength(1)
})

describe('a date and time field', () => {
  const timed = (offset = 0, field = 'workspace.due', action: WorkflowAction = note) =>
    reminder(offset, field, action, {}, 'date_time')
  const ago = (instant: string, ms = 1) => new Date(Date.parse(instant) - ms).toISOString()

  it.each([
    ['UTC', 0, '2030-03-10T15:05Z', '2030-03-10T15:05Z'],
    // The local time stays 10:00 when the clocks change between the two days.
    ['America/New_York', -1, '2030-03-10T14:00Z', '2030-03-09T15:00Z'],
    ['America/New_York', 1, '2030-11-02T14:00Z', '2030-11-03T15:00Z'],
    // 02:30 does not exist on 10 March, so it moves forward with the clocks.
    ['America/New_York', 1, '2030-03-09T07:30Z', '2030-03-10T07:30Z'],
    // The second 01:30 of the repeated hour is its own moment.
    ['America/New_York', 0, '2030-11-03T06:30Z', '2030-11-03T06:30Z'],
    ['Asia/Kathmandu', -3, '2030-05-10T18:15Z', '2030-05-07T18:15Z'],
  ] as const)('in %s, %i days from %s, starts once at %s', async (tz, offset, moment, instant) => {
    zone = tz
    const rule = await timed(offset)
    await rule.change(moment)
    await rule.publish()
    await tick(ago(instant))
    expect(await rule.runs()).toHaveLength(0)
    await tick(instant)
    await tick(instant)
    expect(await rule.runs()).toHaveLength(1)
    expect(await rule.history()).toContain('date_reached')
  })

  it('starts for a form answer, and on a ticket with no conversation', async () => {
    const rule = await timed(0, form)
    await rule.publish()
    await testDb.delete(ticketConversations).where(eq(ticketConversations.ticketId, rule.ticketId))
    await testDb
      .update(tickets)
      .set({ customAttributes: { day: '2030-02-01T15:00:00.000Z' } })
      .where(eq(tickets.id, rule.ticketId))
    await tick('2030-02-01T14:59Z')
    expect(await rule.runs()).toHaveLength(0)
    await tick('2030-02-01T15:00Z')
    expect(await rule.runs()).toMatchObject([{ ticketId: rule.ticketId, conversationId: null }])
  })

  it('catches up after an outage for as long as a date does, then stays quiet', async () => {
    const rule = await timed()
    await rule.publish()
    await rule.change('2030-02-01T20:00Z')
    await tick('2030-02-02T11:00Z')
    expect(await rule.runs()).toHaveLength(1)
    await rule.change('2030-02-03T20:00Z')
    await tick('2030-02-04T11:01Z')
    expect(await rule.runs()).toHaveLength(1)
  })

  it('follows a moved time, never repeats one, and treats two times on a day as two', async () => {
    const rule = await timed()
    await rule.publish()
    await rule.change('2030-02-01T10:00Z')
    await rule.change('2030-02-01T12:00Z')
    await tick('2030-02-01T10:00Z')
    expect(await rule.runs()).toHaveLength(0)
    await tick('2030-02-01T12:00Z')
    expect(await rule.runs()).toHaveLength(1)
    await rule.change('2030-02-01T14:00Z')
    await tick('2030-02-01T14:00Z')
    expect(await rule.runs()).toHaveLength(2)
    await rule.change('2030-02-01T12:00Z')
    await tick('2030-02-01T14:01Z')
    await rule.change(null)
    await tick('2030-02-01T14:02Z')
    expect(await rule.runs()).toHaveLength(2)
  })

  it('runs at once when a time is set inside the days before it, but not for a past time', async () => {
    const rule = await timed(-2)
    await rule.publish()
    await tick('2030-03-03T20:00Z')
    await rule.change('2030-03-03T19:00Z')
    await tick('2030-03-03T20:01Z')
    expect(await rule.runs()).toHaveLength(0)
    await rule.change('2030-03-03T21:00Z')
    await tick('2030-03-03T20:02Z')
    await tick('2030-03-03T21:00Z')
    expect(await rule.runs()).toHaveLength(1)
  })

  it('goes out only on its own page when many moments fall in the window', async () => {
    const rule = await timed()
    await rule.publish()
    const { visitorPrincipalId } = rule.conversation
    await testDb.insert(conversations).values(
      Array.from({ length: 103 }, (_, i) => ({
        visitorPrincipalId,
        channel: 'messenger' as const,
        customAttributes: {
          due: {
            v: i < 102 ? '2030-04-02T12:00:00.000Z' : '2030-04-02T12:01:00.000Z',
            src: 'teammate',
            at: '2030-01-01T00:00:00.000Z',
          },
        },
      }))
    )
    await tick('2030-04-02T12:00Z')
    await tick('2030-04-02T12:00Z')
    expect(await rule.runs()).toHaveLength(102)
    await tick('2030-04-02T12:01Z')
    await tick('2030-04-02T12:01Z')
    expect(await rule.runs()).toHaveLength(103)
  })

  it('sets days from now at 09:00 in the office hours time zone, and clears', async () => {
    zone = 'America/New_York'
    const rule = await timed(0, 'workspace.due', {
      type: 'set_field',
      field: 'workspace.due',
      value: { kind: 'days', days: 2 },
    })
    await rule.publish()
    await rule.change('2030-03-08T20:00Z')
    await tick('2030-03-08T20:00Z')
    const due = async () => {
      const [row] = await testDb
        .select()
        .from(conversations)
        .where(eq(conversations.id, rule.conversationId))
      return (row!.customAttributes as Record<string, { v: unknown } | undefined>).due?.v
    }
    expect(await due()).toBe('2030-03-10T13:00:00.000Z')
    const { setWorkflowField } = await import('../workflow-field')
    const run = (value: object, field = 'workspace.due') =>
      setWorkflowField(
        { type: 'set_field', field, value } as never,
        {
          conversationId: rule.conversationId,
          workflowId: rule.id,
          actor: boundedServiceActor(new Set([PERMISSIONS.TICKET_SET_STATUS])),
        } as never
      )
    await run({ kind: 'fixed', value: '2030-05-01T10:00+02:00' })
    expect(await due()).toBe('2030-05-01T08:00:00.000Z')
    await expect(run({ kind: 'fixed', value: '2030-05-01T10:00' })).rejects.toThrow()
    // A copy keeps the moment. A plain date has no time to give.
    await testDb
      .insert(conversationAttributeDefinitions)
      .values({ key: 'only_day', label: 'Day', fieldType: 'date' })
    await setConversationAttribute(
      { conversationId: rule.conversationId },
      'only_day',
      '2030-06-01',
      'teammate'
    )
    await expect(run({ kind: 'copy', field: 'workspace.only_day' })).rejects.toThrow()
    await run({ kind: 'copy', field: 'workspace.due' }, form)
    const [ticket] = await testDb.select().from(tickets).where(eq(tickets.id, rule.ticketId))
    expect(ticket!.customAttributes).toMatchObject({ day: '2030-05-01T08:00:00.000Z' })
    await run({ kind: 'clear' })
    expect(await due()).toBeUndefined()
  })
})
