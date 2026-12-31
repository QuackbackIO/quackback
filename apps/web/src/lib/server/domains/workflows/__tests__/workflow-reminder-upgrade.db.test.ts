import { randomUUID } from 'node:crypto'
import { createId } from '@quackback/ids'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationMessages,
  conversations,
  eq,
  events,
  principal,
  sql,
  workflowRunEvents,
  workflowRuns,
  workflows,
  workflowVersions,
  type WorkflowRun,
} from '@/lib/server/db'
import { pruneEventsOutbox } from '@/lib/server/events/events-sweep'
import { claimById } from '@/lib/server/jobs/job-queue'
import { dispatchWorkflowsForEvent } from '../event-trigger'
import { resumeWorkflowRun } from '../workflow.engine'
import { runWorkflowWait } from '../workflow-wait-queue'
import { sweepWorkflowRuns } from '../workflow-sweep'
import { triggerSettingsSchema } from '../workflow.schemas'

const lines = vi.hoisted(() => [] as string[])
vi.mock('@/lib/server/logger', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/server/logger')>()
  return {
    ...original,
    logger: original.createLogger({
      level: 'info',
      destination: { write: (line) => void lines.push(line) },
    }),
  }
})
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: async () => ({ enabled: false, timezone: 'UTC', intervals: [] }),
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationMessage: vi.fn(),
  publishConversationUpdate: vi.fn(),
  publishConversationEvent: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
}))
vi.mock('@/lib/server/domains/conversation/conversation.webhooks', () => ({
  emitConversationStatusChanged: vi.fn(),
}))
vi.mock('@/lib/server/domains/channels', () => ({
  requireChannelAdapter: () => ({ deliverLifecycleEvent: vi.fn() }),
}))

const fixture = await createDbTestFixture()
beforeEach(fixture.begin)
afterEach(fixture.rollback)
afterAll(fixture.close)

const reminder = 'conversation.teammate_unresponsive'
const customer = 'conversation.customer_unresponsive'
const graph = {
  nodes: [
    { id: 'start', type: 'trigger' },
    { id: 'delay', type: 'wait', seconds: 60 },
    { id: 'close', type: 'action', action: { type: 'close' } },
  ],
  edges: [
    { from: 'start', to: 'delay' },
    { from: 'delay', to: 'close' },
  ],
}
const startedAt = new Date(Date.now() - 120_000)
const before = new Date(startedAt.getTime() - 3600_000)

async function parked(minutes = 15, triggerType = reminder, sinceAt = beforeStart(minutes)) {
  const [visitor] = await testDb
    .insert(principal)
    .values({ type: 'anonymous', createdAt: before })
    .returning()
  const [chat] = await testDb
    .insert(conversations)
    .values({
      visitorPrincipalId: visitor.id,
      channel: 'messenger',
    })
    .returning()
  await reply({ conversationId: chat.id }, sinceAt, triggerType === customer ? 'agent' : 'visitor')
  const [workflow] = await testDb
    .insert(workflows)
    .values({
      name: 'Follow up',
      class: 'background',
      status: 'live',
      triggerType,
      triggerSettings: { inactivityMinutes: minutes },
      graph,
      updatedAt: before,
    })
    .returning()
  const [run] = await testDb
    .insert(workflowRuns)
    .values({
      workflowId: workflow.id,
      conversationId: chat.id,
      subjectPrincipalId: visitor.id,
      state: 'waiting',
      startedAt,
      graph,
      cursor: { resumeNodeId: 'close', waitKind: 'timer', waitSeq: 1, waitSeconds: 60 },
    })
    .returning()
  return run
}

async function startedManually(run: WorkflowRun) {
  const [manual] = await testDb
    .update(workflowRuns)
    .set({ subjectPrincipalId: null })
    .where(eq(workflowRuns.id, run.id))
    .returning()
  return manual
}

async function reply(
  run: Pick<WorkflowRun, 'conversationId'>,
  createdAt = new Date(),
  senderType: 'visitor' | 'agent' = 'visitor'
) {
  const [message] = await testDb
    .insert(conversationMessages)
    .values({
      conversationId: run.conversationId,
      senderType,
      content: 'Wait',
      createdAt,
    })
    .returning()
  // A published event establishes that this earlier reply was already visible.
  if (createdAt < startedAt)
    await testDb.insert(events).values({
      eventId: randomUUID(),
      type: 'message.created',
      entityType: 'conversation_message',
      entityId: run.conversationId!,
      actorType: 'user',
      occurredAt: createdAt,
      publishedAt: createdAt,
      payload: { message: { id: message.id } },
    })
}

function beforeStart(minutes: number) {
  return new Date(startedAt.getTime() - minutes * 60_000)
}

async function silenceEvent(run: WorkflowRun, type: string, occurredAt: Date, sinceAt: Date) {
  const conversationId = run.conversationId!
  const payload = {
    conversationId,
    conversation: {
      id: conversationId,
      status: 'open',
      channel: 'messenger',
      priority: 'none',
      assignedTeamId: null,
    },
    workflowId: run.workflowId,
    silenceMinutes: Math.floor((occurredAt.getTime() - sinceAt.getTime()) / 60_000),
    sinceAt: sinceAt.toISOString(),
  }
  const eventId = randomUUID()
  await testDb.insert(events).values({
    eventId,
    type,
    entityType: 'conversation',
    entityId: conversationId,
    actorType: 'service',
    occurredAt,
    payload,
  })
  return {
    id: eventId,
    type,
    timestamp: occurredAt.toISOString(),
    actor: { type: 'service' },
    data: payload,
  }
}

async function check(run: WorkflowRun, ended: boolean) {
  const [after] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
  const [chat] = await testDb
    .select()
    .from(conversations)
    .where(eq(conversations.id, run.conversationId!))
  const history = await testDb
    .select()
    .from(workflowRunEvents)
    .where(eq(workflowRunEvents.runId, run.id))
  expect(chat.status).toBe(ended ? 'open' : 'closed')
  expect(after.state).toBe(ended ? 'interrupted' : 'done')
  expect(after.cursor).not.toHaveProperty('checkpoint')
  expect(history.map((e) => e.kind)).toContain(ended ? 'silence_ended' : 'completed')
  return after.cursor
}

it.each(['quiet', 'note', 'service', 'minimum'] as const)(
  'closes an unanswered timer (%s)',
  async (scenario) => {
    if (scenario === 'minimum') {
      expect(triggerSettingsSchema.safeParse({ inactivityMinutes: 1 }).success).toBe(true)
      expect(triggerSettingsSchema.safeParse({ inactivityMinutes: 0.5 }).success).toBe(false)
    }
    const run = scenario === 'minimum' ? await parked(1, customer) : await parked()
    if (scenario === 'service' || scenario === 'note') {
      const [author] = await testDb
        .insert(principal)
        .values({
          type: scenario === 'service' ? 'service' : 'user',
          createdAt: before,
        })
        .returning()
      await testDb.insert(conversationMessages).values({
        conversationId: run.conversationId,
        principalId: author.id,
        senderType: 'agent',
        content: 'Checking',
        isInternal: scenario === 'note',
      })
    }
    await resumeWorkflowRun(run.id)
    expect(await check(run, false)).toMatchObject({ silenceReplies: 1 })
  }
)

it.each(['visitor', 'teammate', 'deleted', 'cutoff', 'inside minimum'] as const)(
  'ends the silence on a reply (%s)',
  async (scenario) => {
    const run = await parked(scenario === 'inside minimum' ? 1 : 15, customer)
    await testDb.insert(conversationMessages).values({
      conversationId: run.conversationId,
      senderType: scenario === 'teammate' ? 'agent' : 'visitor',
      content: 'Wait',
      deletedAt: scenario === 'deleted' ? new Date() : null,
      createdAt:
        scenario === 'cutoff'
          ? new Date(startedAt.getTime() - 60_000)
          : scenario === 'inside minimum'
            ? new Date(startedAt.getTime() - 59_999)
            : new Date(),
    })
    await resumeWorkflowRun(run.id)
    await check(run, true)
  }
)

it.each([
  [true, false],
  [false, false],
  [false, true],
])(
  'uses the trigger saved before a later edit (reminder %s, tied time %s)',
  async (original, tied) => {
    const run = await parked(15, original ? reminder : 'message.created')
    const version = { workflowId: run.workflowId, name: 'Follow up', triggerSettings: {}, graph }
    const triggerType = original ? 'message.created' : reminder
    const edited = tied ? startedAt : new Date()
    await testDb.insert(workflowVersions).values([
      { ...version, triggerType: original ? reminder : 'message.created', createdAt: before },
      { ...version, triggerType, createdAt: edited },
    ])
    await testDb
      .update(workflows)
      .set({ triggerType, updatedAt: edited })
      .where(eq(workflows.id, run.workflowId))
    await reply(run)
    await resumeWorkflowRun(run.id)
    await check(run, original)
  }
)

it.each([
  [customer, 'visitor'],
  [customer, 'agent'],
  [reminder, 'agent'],
] as const)('ends %s when the %s replies before a delayed dispatch', async (type, sender) => {
  const run = await parked(15, type, beforeStart(35))
  await silenceEvent(run, type, beforeStart(20), beforeStart(35))
  await reply(run, beforeStart(10), sender)
  await resumeWorkflowRun(run.id)
  await check(run, true)
})

it.each([false, true])(
  'upgrades a reminder after outbox pruning (recent published reply %s)',
  async (recent) => {
    const run = await parked(15, reminder, beforeStart(100 * 24 * 60))
    if (recent) await reply(run, beforeStart(0.5))
    await pruneEventsOutbox()
    const remaining = await testDb
      .select()
      .from(events)
      .where(eq(events.entityId, run.conversationId!))
    expect(remaining).toHaveLength(recent ? 1 : 0)
    const after = await resumeWorkflowRun(run.id)
    expect(after?.cursor.reminderHoldReason).toBeUndefined()
    expect(await check(run, false)).toMatchObject({ silenceReplies: recent ? 2 : 1 })
  }
)

it.each([60, 61])(
  'checks a manual reply without an event %i minutes before start',
  async (minutes) => {
    const run = await startedManually(await parked())
    await testDb.insert(conversationMessages).values({
      conversationId: run.conversationId,
      senderType: 'agent',
      content: 'Checking',
      createdAt: beforeStart(minutes),
    })
    const after = await resumeWorkflowRun(run.id)
    if (minutes === 60) {
      expect(after).toMatchObject({
        state: 'waiting',
        cursor: { reminderReview: 'held', reminderHoldReason: 'reply_order_unknown' },
      })
    } else expect(await check(run, false)).toMatchObject({ silenceReplies: 2 })
  }
)

it.each([true, false])(
  'keeps the first unanswered message as the start (event %s)',
  async (saved) => {
    const run = await parked()
    if (saved) await silenceEvent(run, reminder, startedAt, beforeStart(15))
    await reply(run, beforeStart(0.5))
    await resumeWorkflowRun(run.id)
    expect(await check(run, false)).toMatchObject({ silenceReplies: 2 })
  }
)

it.each([true, false])(
  'ends the teammate wait on a visitor message at run start (event %s)',
  async (saved) => {
    const run = await parked()
    if (saved) await silenceEvent(run, reminder, startedAt, beforeStart(15))
    await reply(run, startedAt)
    await resumeWorkflowRun(run.id)
    await check(run, true)
  }
)

it('does not count the microseconds lost from the customer silence timestamp', async () => {
  const run = await parked(1, customer)
  await testDb
    .update(conversationMessages)
    .set({ createdAt: sql`created_at + interval '456 microseconds'` })
    .where(eq(conversationMessages.conversationId, run.conversationId!))
  await silenceEvent(run, customer, startedAt, beforeStart(1))
  await resumeWorkflowRun(run.id)
  expect(await check(run, false)).toMatchObject({ silenceReplies: 1 })
})

it('uses only the latest matching silence at or before the start', async () => {
  const run = await parked(15, reminder, beforeStart(20))
  const other = await parked()
  await testDb
    .update(workflows)
    .set({ updatedAt: new Date() })
    .where(eq(workflows.id, run.workflowId))
  await silenceEvent(run, customer, beforeStart(10), beforeStart(30))
  await silenceEvent(run, reminder, beforeStart(5), beforeStart(20))
  await silenceEvent({ ...run, workflowId: other.workflowId }, customer, startedAt, beforeStart(25))
  await silenceEvent(
    { ...run, conversationId: other.conversationId },
    customer,
    startedAt,
    beforeStart(25)
  )
  await silenceEvent(run, customer, new Date(), beforeStart(25))
  await reply(run, beforeStart(0.5))
  await resumeWorkflowRun(run.id)
  expect(await check(run, false)).toMatchObject({ silenceReplies: 2 })
})

it('ends the silence on a reply during a long dispatch backlog', async () => {
  const run = await parked(29, customer, beforeStart(90))
  await silenceEvent(run, customer, beforeStart(61), beforeStart(90))
  await reply(run, beforeStart(10))
  await resumeWorkflowRun(run.id)
  await check(run, true)
})

it.each([
  ['earlier silence', 10, false],
  ['reply just before', 0.5, false],
  ['reply after', -0.5, true],
] as const)('judges a manual start from its own start (%s)', async (_, minutes, ended) => {
  const run = await startedManually(await parked(29, customer, beforeStart(90)))
  await silenceEvent(run, customer, beforeStart(40), beforeStart(90))
  await reply(run, beforeStart(minutes), 'agent')
  await resumeWorkflowRun(run.id)
  await check(run, ended)
})

it('uses the outbox when the version at start was pruned and the dispatch has no progress', async () => {
  const run = await parked(15, customer)
  const event = await silenceEvent(run, customer, startedAt, beforeStart(15))
  await testDb
    .update(workflows)
    .set({ triggerType: 'message.created', updatedAt: new Date() })
    .where(eq(workflows.id, run.workflowId))
  const payload = { event }
  await testDb.execute(sql`insert into job_queue (job_id,queue,status,payload)
    values (${randomUUID()},'workflow-dispatch','succeeded',${JSON.stringify(payload)}::jsonb)`)
  await reply(run)
  await resumeWorkflowRun(run.id)
  await check(run, true)
})

it.each(['quiet', 'answered'])(
  'recovers the original plan after a crash (%s)',
  async (scenario) => {
    const run = await parked()
    const jobId = randomUUID()
    const payload = { runId: run.id, waitSeq: 1 }
    const [job] = await testDb.execute<{
      id: string
    }>(sql`insert into job_queue (job_id,queue,status,attempts,max_attempts,payload)
    values (${jobId},'workflow-wait','pending',1,3,${JSON.stringify(payload)}::jsonb) returning id::text`)
    const plan = { actions: [{ type: 'close' }], status: 'done' }
    await testDb
      .update(workflowRuns)
      .set({
        state: 'running',
        cursor: {
          ...run.cursor,
          resumedAt: new Date().toISOString(),
          checkpoint: { jobId: job.id, token: randomUUID(), plan, next: 0 },
        },
      })
      .where(eq(workflowRuns.id, run.id))
    const answered = scenario === 'answered'
    if (answered) await reply(run)
    const retry = await claimById(jobId, 30_000)
    expect(retry?.attempts).toBe(2)
    await runWorkflowWait(retry!)
    const cursor = await check(run, answered)
    if (!answered) expect(cursor.silenceReplies).toBe(1)
  }
)

it('keeps an unknown trigger with a recent reply for review and reports its age', async () => {
  const run = await parked()
  await testDb
    .update(workflows)
    .set({ updatedAt: new Date() })
    .where(eq(workflows.id, run.workflowId))
  await reply(run)
  lines.length = 0
  expect((await resumeWorkflowRun(run.id))?.cursor.reminderReview).toBe('verify_trigger')
  await sweepWorkflowRuns(new Date(Date.now() + 60_000))
  const logs = lines.map((line) => JSON.parse(line))
  expect(logs).toContainEqual(
    expect.objectContaining({ runId: run.id, reason: 'unknown_trigger', level: 'warn' })
  )
  const sweep = logs.find((row) => row.msg === 'workflow-sweep run complete')
  expect(sweep?.heldCount).toBe(1)
  expect(sweep?.oldestHeldAgeMs).toBeGreaterThanOrEqual(59_000)
  expect(await resumeWorkflowRun(run.id)).toBeNull()
  const history = await testDb
    .select()
    .from(workflowRunEvents)
    .where(eq(workflowRunEvents.runId, run.id))
  expect(history.map((event) => event.kind)).toEqual(['reminder_review_required'])
})

it('protects a quiet timer even with no remaining trigger history', async () => {
  const run = await parked()
  await testDb
    .update(workflows)
    .set({ updatedAt: new Date() })
    .where(eq(workflows.id, run.workflowId))
  await resumeWorkflowRun(run.id)
  expect(await check(run, false)).toMatchObject({ silenceReplies: 1 })
})

it('excludes the original message even if a stored delay predates the minimum', async () => {
  const run = await parked(0.5, customer)
  await resumeWorkflowRun(run.id)
  expect(await check(run, false)).toMatchObject({ silenceReplies: 1 })
})

it('records an ended silence even when the wait has no successor', async () => {
  const run = await parked()
  await testDb
    .update(workflowRuns)
    .set({ cursor: { ...run.cursor, resumeNodeId: null } })
    .where(eq(workflowRuns.id, run.id))
  await reply(run)
  await resumeWorkflowRun(run.id)
  await check(run, true)
})

it.each(['current', 'older close', 'late commit'] as const)(
  'rejects a delayed automated close after a reply to a legacy assistant reminder (%s)',
  async (scenario) => {
    const run = await parked(15, customer)
    const conversationId = run.conversationId!
    await testDb
      .update(workflowRuns)
      .set({
        customerFacing: true,
        graph: {
          nodes: [graph.nodes[0], { id: 'ask', type: 'let_assistant_answer' }, graph.nodes[2]],
          edges: [
            { from: 'start', to: 'ask' },
            { from: 'ask', to: 'close', branch: 'escalated' },
          ],
        },
        cursor: {
          waitKind: 'assistant',
          resumeNodeId: 'ask',
          waitStartedAt: startedAt.toISOString(),
          waitSeq: 1,
        },
      })
      .where(eq(workflowRuns.id, run.id))
    await testDb
      .update(conversations)
      .set({ status: 'closed' })
      .where(eq(conversations.id, conversationId))
    if (scenario === 'late commit') {
      await testDb.insert(conversationMessages).values({
        conversationId,
        senderType: 'visitor',
        content: 'Wait',
        createdAt: beforeStart(20),
      })
    } else await reply(run)
    await testDb
      .update(conversations)
      .set({ status: 'open' })
      .where(eq(conversations.id, conversationId))
    await dispatchWorkflowsForEvent({
      type: 'conversation.status_changed',
      id: randomUUID(),
      timestamp: startedAt.toISOString(),
      actor: { type: 'service' },
      closeReplies: scenario === 'older close' ? undefined : 1,
      data: {
        conversation: {
          id: conversationId,
          channel: 'messenger',
          status: 'closed',
          priority: 'none',
          assignedTeamId: null,
        },
        previousStatus: 'open',
        newStatus: 'closed',
        workflowRunId: createId('workflow_run'),
      },
    })
    await check(run, true)
  }
)

it('ignores an earlier silence after a revision switches to message.created', async () => {
  const run = await parked(15, 'message.created', startedAt)
  const version = { workflowId: run.workflowId, name: 'Follow up', triggerSettings: {}, graph }
  await testDb.insert(workflowVersions).values([
    { ...version, triggerType: customer, createdAt: before },
    { ...version, triggerType: 'message.created', createdAt: beforeStart(5) },
  ])
  await silenceEvent(run, customer, beforeStart(15), beforeStart(30))
  await resumeWorkflowRun(run.id)
  await check(run, false)
})

it('holds a reminder when the saved revision and silence disagree', async () => {
  const run = await parked(15, reminder, beforeStart(45))
  await testDb.insert(workflowVersions).values({
    workflowId: run.workflowId,
    name: 'Follow up',
    triggerSettings: {},
    graph,
    triggerType: reminder,
    createdAt: before,
  })
  await silenceEvent(run, customer, beforeStart(15), beforeStart(30))
  const after = await resumeWorkflowRun(run.id)
  expect(after).toMatchObject({
    state: 'waiting',
    cursor: { reminderHoldReason: 'unknown_trigger' },
  })
})
