import { randomUUID } from 'node:crypto'
import type { ConversationId, SegmentId } from '@quackback/ids'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  apiKeys,
  assistantInvolvements,
  conversationMessages,
  conversations,
  eq,
  events,
  jobQueue,
  principal,
  settings,
  slaPolicies,
  sql,
  user,
  workflowRunEvents,
  workflowRuns,
  workflows,
} from '@/lib/server/db'
import { runE2eSweep } from '@/lib/server/e2e-harness/sweeps'
import type { HandoffOrigin } from '@/lib/server/events/dispatch'
import { hydrateEvent } from '@/lib/server/events/outbox'
import { toLegacyEvent } from '@/lib/server/events/to-legacy-event'
import { claimById, completeJob } from '@/lib/server/jobs/job-queue'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { serviceActorFromApiAuth } from '../../api/service-actor'
import { runAssistantHandoff } from '../../conversation/assistant-handoff-queue'
import { listMessages } from '../../conversation/conversation.query'
import { sendAgentMessage, setConversationStatus } from '../../conversation/conversation.service'
import * as executor from '../action.executor'
import { ensureAssistantPrincipal } from '../../assistant/assistant.principal'
import {
  claimHandoff,
  deliverHandoff,
} from '../../conversation/__tests__/assistant-handoff-fixture'
import { dispatchWorkflowsForEvent } from '../event-trigger'
import { resumeWorkflowRun } from '../workflow.engine'
import { markReactivation } from '../workflow-pause'
import { runWorkflowWait, scheduleWorkflowResume, workflowWaitJobId } from '../workflow-wait-queue'
import { sweepExpiredInputWaits, sweepOrphanedWaitingRuns } from '../workflow-sweep'
import { logRunEvent } from '../workflow-run-events'

const lines = vi.hoisted(() => [] as string[])
vi.mock('@/lib/server/logger', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/server/logger')>()
  return {
    ...original,
    logger: original.createLogger({
      level: 'error',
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
vi.mock('../../settings/settings.assistant', () => ({
  getAssistantRuntimeConfig: async () => ({
    config: { identity: { name: 'Helper', avatarUrl: null } },
  }),
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationEvent: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishConversationUpdate: vi.fn(),
}))
vi.mock('../../conversation-attributes/ai-classification.service', () => ({
  classifyConversationAttributes: async () => [],
}))

let rejectNotice = false
const fixture = await createDbTestFixture({
  logger: {
    logQuery(_query, params) {
      if (rejectNotice && params.includes('system')) throw new Error('Notice unavailable')
    },
  },
})
beforeEach(fixture.begin)
afterEach(fixture.rollback)
afterAll(fixture.close)

const graph = {
  nodes: [
    { id: 'start', type: 'trigger' },
    { id: 'ask', type: 'let_assistant_answer' },
    { id: 'later', type: 'wait', seconds: 60 },
    {
      id: 'message',
      type: 'message',
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'We will follow up' }] }],
      },
    },
  ],
  edges: [
    { from: 'start', to: 'ask' },
    { from: 'ask', to: 'later', branch: 'escalated' },
    { from: 'later', to: 'message' },
  ],
}

async function waiting() {
  const [visitor] = await testDb
    .insert(principal)
    .values({ type: 'anonymous', role: 'user', createdAt: new Date() })
    .returning()
  const [chat] = await testDb
    .insert(conversations)
    .values({
      visitorPrincipalId: visitor.id,
      channel: 'messenger',
    })
    .returning()
  const [workflow] = await testDb
    .insert(workflows)
    .values({
      name: 'Check the order',
      class: 'customer_facing',
      status: 'live',
      triggerType: 'conversation.priority_changed',
      graph,
    })
    .returning()
  const startedAt = new Date(Date.now() - 60_000)
  const [run] = await testDb
    .insert(workflowRuns)
    .values({
      workflowId: workflow.id,
      conversationId: chat.id,
      subjectPrincipalId: visitor.id,
      customerFacing: true,
      state: 'waiting',
      graph,
      startedAt,
      cursor: {
        waitKind: 'assistant',
        resumeNodeId: 'ask',
        waitSeq: 1,
        visitedNodeIds: ['start'],
        waitStartedAt: startedAt.toISOString(),
        reminderReview: 'unnecessary',
      },
    })
    .returning()
  return { chat, run }
}

it.each([
  ['waiting', 'block_engaged'],
  ['claimed', 'block_engaged'],
  ['waiting', 'swept_assistant_expired'],
  ['claimed', 'swept_assistant_expired'],
] as const)(
  'keeps a closed chat closed on a %s v0.18.0 handoff timer after %s',
  async (state, kind) => {
    const { chat, run } = await waiting()
    await testDb.insert(assistantInvolvements).values({
      conversationId: chat.id,
      triggeredBy: 'first_touch',
      status: 'handed_off',
      handoffReason: 'explicit_request',
      endedAt: new Date(),
    })
    await logRunEvent(run.id, run.workflowId, run.subjectPrincipalId, kind)
    const timer = {
      waitKind: 'timer',
      resumeNodeId: 'message',
      waitSeconds: 60,
      waitSeq: 2,
      waitStartedAt: new Date().toISOString(),
    }
    const id = randomUUID()
    const payload = { runId: run.id, waitSeq: 2 }
    const claimed = state === 'claimed'
    await testDb.execute(sql`insert into job_queue (job_id,queue,status,attempts,max_attempts,payload)
    values (${id},'workflow-wait','pending',${claimed ? 1 : 0},3,${JSON.stringify(payload)}::jsonb)`)
    const job = await claimById(id, 30_000)
    const plan = {
      actions: [
        {
          type: 'send_block',
          nodeId: 'message',
          block: { kind: 'message', body: graph.nodes[3].body },
        },
      ],
      status: 'completed',
    }
    await testDb
      .update(workflowRuns)
      .set(
        claimed
          ? {
              state: 'running',
              cursor: {
                ...timer,
                resumedAt: new Date().toISOString(),
                checkpoint: { jobId: job!.id, token: randomUUID(), plan, next: 0 },
              },
            }
          : { cursor: timer }
      )
      .where(eq(workflowRuns.id, run.id))
    await testDb
      .update(conversations)
      .set({ status: 'closed' })
      .where(eq(conversations.id, chat.id))
    await runWorkflowWait(job!)
    const [finished] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
    expect(finished.state).toBe('done')
    const [after] = await testDb.select().from(conversations).where(eq(conversations.id, chat.id))
    expect(after.status).toBe('closed')
    expect(
      await testDb
        .select()
        .from(conversationMessages)
        .where(eq(conversationMessages.conversationId, chat.id))
    ).toHaveLength(0)
  }
)

it.each(['closed', 'open'] as const)(
  'recovers after the handoff SLA decision (chat %s)',
  async (status) => {
    const { chat, run } = await waiting()
    const [policy] = await testDb
      .insert(slaPolicies)
      .values({ name: 'Standard', timeToCloseTargetSecs: 3600 })
      .returning()
    await testDb.update(conversations).set({ status }).where(eq(conversations.id, chat.id))
    await testDb
      .update(workflowRuns)
      .set({
        graph: {
          nodes: [
            { id: 'policy', type: 'action', action: { type: 'apply_sla', policyId: policy.id } },
            graph.nodes[2],
          ],
          edges: [{ from: 'policy', to: 'later' }],
        },
        cursor: {
          waitKind: 'timer',
          waitSeq: 1,
          resumeNodeId: 'policy',
          fromAssistantHandoff: true,
        },
      })
      .where(eq(workflowRuns.id, run.id))
    const id = randomUUID()
    const payload = { runId: run.id, waitSeq: 1 }
    await testDb.execute(sql`insert into job_queue (job_id,queue,status,max_attempts,payload)
    values (${id},'workflow-wait','pending',3,${JSON.stringify(payload)}::jsonb)`)
    const job = await claimById(id, 30_000)
    const apply = executor.applyAction
    const barrier = vi
      .spyOn(executor, 'applyAction')
      .mockImplementationOnce(async (action, ctx) => {
        const result = await apply(action, ctx)
        // Another worker takes over after the policy transaction commits.
        await testDb.execute(
          sql`update job_queue set status='pending', lease_token=null, locked_until=null where job_id=${id}`
        )
        const retry = await claimById(id, 30_000)
        await runWorkflowWait(retry!)
        return result
      })
    try {
      await runWorkflowWait(job!)
    } finally {
      barrier.mockRestore()
    }
    const [after] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
    expect(after).toMatchObject({ state: 'waiting', cursor: { waitKind: 'timer', waitSeq: 2 } })
    const history = await testDb
      .select()
      .from(workflowRunEvents)
      .where(eq(workflowRunEvents.runId, run.id))
    expect(history.filter((e) => e.kind === 'sla_skipped:closed')).toHaveLength(
      status === 'closed' ? 1 : 0
    )
    const [saved] = await testDb.select().from(conversations).where(eq(conversations.id, chat.id))
    if (status === 'closed') expect(saved.slaApplied).toBeNull()
    else expect(saved.slaApplied).toMatchObject({ policyId: policy.id })
  }
)

it('does not escalate a later question after a transfer during a timer', async () => {
  const { chat, run } = await waiting()
  const assistant = await ensureAssistantPrincipal()
  await testDb
    .update(workflowRuns)
    .set({ cursor: { waitKind: 'timer', waitSeq: 2 } })
    .where(eq(workflowRuns.id, run.id))
  const job = await claimHandoff(chat.id, 'explicit_request', { principalId: assistant.id })
  await testDb
    .update(workflowRuns)
    .set({ cursor: { ...run.cursor, waitSeq: 3 } })
    .where(eq(workflowRuns.id, run.id))
  await dispatchWorkflowsForEvent({
    id: randomUUID(),
    type: 'assistant.handed_off',
    timestamp: new Date().toISOString(),
    actor: { type: 'service' },
    ...(job.payload.origin as HandoffOrigin),
    data: { conversationId: chat.id, reason: 'explicit_request' },
  })
  const [after] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
  expect(after).toMatchObject({ state: 'waiting', cursor: { waitKind: 'assistant', waitSeq: 3 } })
})

it('ignores a transfer made before the automatic assistant wait existed', async () => {
  const { chat, run } = await waiting()
  await dispatchWorkflowsForEvent({
    id: randomUUID(),
    type: 'assistant.handed_off',
    timestamp: new Date(run.startedAt.getTime() - 1000).toISOString(),
    actor: { type: 'service' },
    handoffRunId: null,
    data: { conversationId: chat.id, reason: 'explicit_request' },
  })
  const [after] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
  expect(after.cursor.waitKind).toBe('assistant')
})

async function teammate() {
  const [account] = await testDb.insert(user).values({ name: 'Alex' }).returning()
  const [agent] = await testDb
    .insert(principal)
    .values({
      type: 'user',
      role: 'admin',
      userId: account.id,
      createdAt: new Date(),
    })
    .returning()
  return {
    principalId: agent.id,
    principalType: 'user' as const,
    role: 'admin' as const,
    segmentIds: new Set<SegmentId>(),
  }
}

async function keyAuthor(kind: 'personal' | 'workspace') {
  const creator = kind === 'personal' ? (await teammate()).principalId : undefined
  const [key] = await testDb
    .insert(principal)
    .values({ type: 'service', role: 'admin', createdAt: new Date() })
    .returning()
  await testDb.insert(apiKeys).values({
    name: 'Test key',
    kind,
    keyHash: randomUUID().replaceAll('-', '').repeat(2),
    keyPrefix: 'qb_test',
    createdById: creator,
    principalId: key.id,
  })
  const actor = serviceActorFromApiAuth({
    principalId: key.id,
    scopePrincipalId: creator,
    role: 'admin',
    permissions: new Set([PERMISSIONS.CONVERSATION_VIEW, PERMISSIONS.CONVERSATION_REPLY]),
  })
  return { principalId: key.id, actor }
}

async function dispatchSaved(conversationId: ConversationId, type: string) {
  const saved = await testDb
    .select()
    .from(events)
    .where(and(eq(events.type, type), eq(events.entityId, conversationId)))
  expect(saved).toHaveLength(1)
  await dispatchWorkflowsForEvent(toLegacyEvent(hydrateEvent(saved[0]), 'workflow'))
}

it.each(['assistant.handed_off', 'message.created'])(
  'keeps the overlapping teammate reply and runs the background rule with %s first',
  async (first) => {
    const { chat, run } = await waiting()
    const actor = await teammate()
    const note = 'Handoff recorded separately.'
    const [background] = await testDb
      .insert(workflows)
      .values({
        name: 'Record transfer',
        class: 'background',
        status: 'live',
        triggerType: 'assistant.handed_off',
        graph: {
          nodes: [
            graph.nodes[0],
            { id: 'note', type: 'action', action: { type: 'add_note', body: note } },
          ],
          edges: [{ from: 'start', to: 'note' }],
        },
      })
      .returning()
    // The fixture transaction started before this wait, as a reply in flight would.
    const parked = new Date()
    await testDb
      .update(workflowRuns)
      .set({
        cursor: { ...run.cursor, waitStartedAt: parked.toISOString(), teammateRepliesAtWait: 0 },
        graph: {
          nodes: [
            graph.nodes[0],
            graph.nodes[1],
            {
              id: 'menu',
              type: 'reply_buttons',
              body: graph.nodes[3].body,
              allowTyping: false,
              options: [
                { key: 'billing', label: 'Billing' },
                { key: 'other', label: 'Other' },
              ],
            },
          ],
          edges: [graph.edges[0], { from: 'ask', branch: 'escalated', to: 'menu' }],
        },
      })
      .where(eq(workflowRuns.id, run.id))
    const assistant = await ensureAssistantPrincipal()
    await deliverHandoff(chat.id, 'system_error', { principalId: assistant.id })
    const answer = 'Your refund is on its way.'
    const { message } = await sendAgentMessage(chat.id, answer, actor, actor)
    expect(Date.parse(message.createdAt)).toBeGreaterThanOrEqual(parked.getTime())
    await dispatchSaved(chat.id, first)
    await dispatchSaved(
      chat.id,
      first === 'message.created' ? 'assistant.handed_off' : 'message.created'
    )
    const { messages } = await listMessages(chat.id)
    expect(messages.map((m) => m.content)).toEqual(['Connecting you to the team', answer])
    const runs = await testDb
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.conversationId, chat.id))
    expect(runs.filter((r) => r.id === run.id).map((r) => r.state)).toEqual(['interrupted'])
    expect(runs.filter((r) => r.workflowId === background.id).map((r) => r.state)).toEqual(['done'])
    const inbox = await listMessages(chat.id, { includeInternal: true })
    expect(inbox.messages.filter((m) => m.isInternal && m.content === note)).toHaveLength(1)
  }
)

it.each([
  'personal key',
  'early transfer',
  'no timestamp',
  'previous question',
  'no question',
] as const)('checks the saved transfer before dispatching a close (%s)', async (scenario) => {
  const { chat, run } = await waiting()
  const assistant = await ensureAssistantPrincipal()
  const early = scenario === 'early transfer'
  if (early || scenario === 'no question') {
    await testDb
      .update(workflowRuns)
      .set({ state: 'running', cursor: {} })
      .where(eq(workflowRuns.id, run.id))
  }
  const job = await claimHandoff(
    chat.id,
    'explicit_request',
    { principalId: assistant.id },
    early ? { runId: run.id, waitSeq: 1 } : undefined
  )
  const current = scenario !== 'previous question' && scenario !== 'no question'
  await testDb
    .update(workflowRuns)
    .set({
      state: 'waiting',
      cursor: {
        ...run.cursor,
        waitSeq: current ? 1 : 2,
        ...(scenario === 'no timestamp' ? { waitStartedAt: undefined } : {}),
        ...(early ? { waitStartedAt: new Date(Date.now() + 1).toISOString() } : {}),
      },
    })
    .where(eq(workflowRuns.id, run.id))
  const closer =
    scenario === 'personal key' ? (await keyAuthor('personal')).actor : await teammate()
  await setConversationStatus(chat.id, 'closed', closer)
  await dispatchSaved(chat.id, 'conversation.status_changed')
  const read = () => testDb.query.workflowRuns.findFirst({ where: eq(workflowRuns.id, run.id) })
  if (!current) {
    expect((await read())?.state).toBe('done')
    return
  }
  expect(await read()).toMatchObject({ state: 'waiting', cursor: { waitKind: 'assistant' } })
  await runAssistantHandoff(job)
  await dispatchSaved(chat.id, 'assistant.handed_off')
  expect(await read()).toMatchObject({ state: 'waiting', cursor: { waitKind: 'timer' } })
})

it.each([true, false])(
  'checks whether a fast transfer belongs to the expired question (%s)',
  async (matches) => {
    const { chat, run } = await waiting()
    const assistant = await ensureAssistantPrincipal()
    await testDb
      .update(workflowRuns)
      .set({ state: 'running', cursor: { waitSeq: 1 } })
      .where(eq(workflowRuns.id, run.id))
    await claimHandoff(
      chat.id,
      'explicit_request',
      { principalId: assistant.id },
      matches ? { runId: run.id, waitSeq: 2 } : undefined
    )
    await testDb
      .update(workflowRuns)
      .set({
        state: 'waiting',
        cursor: {
          ...run.cursor,
          waitSeq: 2,
          ...(matches ? { waitStartedAt: new Date(Date.now() + 1).toISOString() } : {}),
        },
      })
      .where(eq(workflowRuns.id, run.id))
    const resumed = await resumeWorkflowRun(run.id, {
      assistantOutcome: 'escalated',
      claimEvent: 'swept_assistant_expired',
    })
    expect(resumed?.cursor.waitKind).toBe('timer')
    expect(!!resumed?.cursor.resumedHandoff).toBe(matches)
    // Resuming the timer must not infer a different answer from the same transfer.
    const finished = await resumeWorkflowRun(run.id)
    expect(finished?.state).toBe('done')
    expect(!!finished?.cursor.resumedHandoff).toBe(matches)
  }
)

it('retries the entire expiry when the close notice cannot be saved', async () => {
  await testDb.insert(settings).values({ name: 'Support', slug: 'support', createdAt: new Date() })
  const { chat, run } = await waiting()
  const cursor = { waitKind: 'input', blockKind: 'buttons', expiresAt: run.startedAt.toISOString() }
  await testDb.update(workflowRuns).set({ cursor }).where(eq(workflowRuns.id, run.id))
  const state = async () =>
    testDb
      .select({ state: workflowRuns.state, status: conversations.status })
      .from(workflowRuns)
      .innerJoin(conversations, eq(conversations.id, workflowRuns.conversationId))
      .where(eq(workflowRuns.id, run.id))
  await testDb.insert(workflowRuns).values(
    Array.from({ length: 199 }, () => ({
      workflowId: run.workflowId,
      state: 'waiting' as const,
      cursor,
    }))
  )
  const other = await waiting()
  await testDb.insert(conversationMessages).values({
    conversationId: other.chat.id,
    senderType: 'visitor',
    content: 'Still here',
  })
  await testDb.update(workflowRuns).set({ cursor }).where(eq(workflowRuns.id, other.run.id))
  lines.length = 0
  rejectNotice = true
  try {
    expect(await sweepExpiredInputWaits(new Date())).toBe(200)
    expect(await sweepExpiredInputWaits(new Date())).toBe(0)
    const [last] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, other.run.id))
    expect(last.state).toBe('interrupted')
  } finally {
    rejectNotice = false
  }
  expect(lines.map((line) => JSON.parse(line))).toEqual([
    expect.objectContaining({ runId: run.id, conversationId: chat.id, level: 'error' }),
    expect.objectContaining({ runId: run.id, conversationId: chat.id, level: 'error' }),
  ])
  expect(lines.join('')).not.toContain('Notice unavailable')
  expect(await state()).toEqual([{ state: 'waiting', status: 'open' }])
  expect(await sweepExpiredInputWaits(new Date())).toBe(1)
  expect(await state()).toEqual([{ state: 'interrupted', status: 'closed' }])
  const [close] = await testDb
    .select()
    .from(events)
    .where(and(eq(events.entityId, chat.id), eq(events.type, 'conversation.status_changed')))
  expect(close.context).toEqual({
    depth: 0,
    correlationId: expect.any(String),
    dispatchJobId: expect.any(String),
    writtenAt: expect.any(String),
    closeReplies: 0,
  })
  expect(close.payload).not.toHaveProperty('closeReplies')
  expect(
    await testDb.select().from(workflowRunEvents).where(eq(workflowRunEvents.runId, run.id))
  ).toMatchObject([{ kind: 'swept_expired' }])
  expect(
    await testDb
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, chat.id))
  ).toMatchObject([{ metadata: { systemEvent: { kind: 'chat_ended' } } }])
})

async function personalReply(conversationId: ConversationId, createdAt: Date) {
  const key = await keyAuthor('personal')
  await testDb.insert(conversationMessages).values({
    conversationId,
    principalId: key.principalId,
    senderType: 'agent',
    content: 'Refund issued.',
    createdAt,
  })
  return key
}

it.each(['none', 'personal', 'personal before repair', 'teammate'] as const)(
  'compares an older reminder against its original reply count (new reply: %s)',
  async (reply) => {
    const answered = reply !== 'none'
    const { chat, run } = await waiting()
    const key = await personalReply(chat.id, new Date(run.startedAt.getTime() + 1000))
    await testDb
      .update(workflowRuns)
      .set({
        cursor: {
          ...run.cursor,
          waitKind: 'timer',
          resumeNodeId: 'message',
          waitStartedAt: new Date(run.startedAt.getTime() + 2000).toISOString(),
          silenceReplies: 0,
        },
      })
      .where(eq(workflowRuns.id, run.id))
    if (reply.startsWith('personal')) await sendAgentMessage(chat.id, 'All set.', key, key.actor)
    if (reply === 'personal before repair')
      expect(await sweepOrphanedWaitingRuns(new Date(Date.now() + 1000))).toBe(1)
    if (reply === 'teammate') {
      const agent = await teammate()
      await sendAgentMessage(chat.id, 'All set.', agent, agent)
    }
    expect((await resumeWorkflowRun(run.id))?.state).toBe(answered ? 'interrupted' : 'done')
    expect(
      (await listMessages(chat.id)).messages.filter((m) => m.content === 'We will follow up')
    ).toHaveLength(answered ? 0 : 1)
  }
)

it.each(['before', 'before manual', 'after'])(
  'checks personal replies on a pre-count wait (%s)',
  async (when) => {
    const { chat, run } = await waiting()
    await testDb
      .update(workflows)
      .set({
        triggerType: 'conversation.customer_unresponsive',
        updatedAt: new Date(run.startedAt.getTime() - 60000),
      })
      .where(eq(workflows.id, run.workflowId))
    await testDb
      .update(workflowRuns)
      .set({
        ...(when === 'before manual' ? { subjectPrincipalId: null } : {}),
        cursor: {
          waitKind: 'timer',
          resumeNodeId: 'message',
          waitSeq: 1,
          waitStartedAt: new Date(run.startedAt.getTime() + 2000).toISOString(),
        },
      })
      .where(eq(workflowRuns.id, run.id))
    await personalReply(
      chat.id,
      new Date(run.startedAt.getTime() + (when === 'after' ? 3000 : 1000))
    )
    await resumeWorkflowRun(run.id)
    const [after] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
    expect(after.state).toBe(when === 'after' ? 'interrupted' : 'done')
  }
)

it('counts earlier personal replies at an automated close for the immediate branch', async () => {
  const { chat, run } = await waiting()
  await personalReply(chat.id, new Date(run.startedAt.getTime() - 1000))
  await testDb
    .update(workflowRuns)
    .set({
      graph: {
        ...graph,
        edges: [graph.edges[0], { from: 'ask', to: 'message', branch: 'escalated' }],
      },
      cursor: { ...run.cursor, silenceReplies: 0 },
    })
    .where(eq(workflowRuns.id, run.id))
  await setConversationStatus(chat.id, 'closed', (await keyAuthor('workspace')).actor)
  await dispatchSaved(chat.id, 'conversation.status_changed')
  const [after] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
  expect(after.state).toBe('done')
  expect(
    (await listMessages(chat.id)).messages.filter((m) => m.content === 'We will follow up')
  ).toHaveLength(1)
})

it.each([
  ['paused', 'personal'],
  ['paused', 'workspace'],
  ['reminder', 'personal'],
  ['reminder', 'workspace'],
] as const)('checks a %s timer before the %s key reply dispatches', async (timer, kind) => {
  const { chat, run } = await waiting()
  const key = await keyAuthor(kind)
  await testDb
    .update(workflowRuns)
    .set({
      cursor: {
        ...run.cursor,
        waitKind: 'timer',
        resumeNodeId: 'message',
        ...(timer === 'reminder' ? { silenceReplies: 0, silenceReplyVersion: 2 } : {}),
      },
    })
    .where(eq(workflowRuns.id, run.id))
  await sendAgentMessage(chat.id, 'Refund issued.', key, key.actor)
  if (timer === 'paused') {
    await testDb.transaction(async (tx) => {
      const [live] = await tx
        .update(workflows)
        .set({ updatedAt: new Date() })
        .where(eq(workflows.id, run.workflowId))
        .returning()
      await markReactivation(tx, live)
    })
  }
  const after = await resumeWorkflowRun(run.id)
  expect(after?.state).toBe(kind === 'personal' ? 'interrupted' : 'done')
  const { messages } = await listMessages(chat.id)
  expect(messages.filter((m) => m.content === 'We will follow up')).toHaveLength(
    kind === 'personal' ? 0 : 1
  )
})

it('replaces an exhausted timer once and leaves the next timer pending', async () => {
  const { run } = await waiting()
  const cursor = {
    waitKind: 'timer',
    waitSeq: 1,
    waitStartedAt: new Date(Date.now() - 7_200_000).toISOString(),
    waitSeconds: 3600,
    resumeNodeId: 'later',
    visitedNodeIds: ['start', 'ask'],
    reminderReview: 'unnecessary',
    fromAssistantHandoff: true,
  }
  await testDb.update(workflowRuns).set({ cursor }).where(eq(workflowRuns.id, run.id))
  await scheduleWorkflowResume(run.id, 3600, 1)
  const key = workflowWaitJobId(run.id, 1)
  const [lost] = await testDb
    .update(jobQueue)
    .set({
      status: 'failed',
      attempts: sql`max_attempts`,
      finishedAt: new Date(),
    })
    .where(eq(jobQueue.dedupeKey, key))
    .returning()
  const jobs = () =>
    testDb
      .select()
      .from(jobQueue)
      .where(sql`payload->>'runId'=${run.id}`)
      .orderBy(jobQueue.id)
  const sweep = () => runE2eSweep({ job: 'workflow-sweep' })
  expect(await jobs()).toMatchObject([{ status: 'failed', dedupeKey: key }])
  expect(await sweep()).toMatchObject({ ok: true })
  const [replacement] = await jobs()
  expect(replacement.jobId).not.toBe(lost.jobId)
  expect(replacement.runAt.getTime()).toBeLessThanOrEqual(Date.now())
  expect(replacement).toMatchObject({ status: 'pending', attempts: 0, dedupeKey: key })
  // now() is fixed at the start of the fixture transaction.
  await testDb
    .update(jobQueue)
    .set({ runAt: sql`now()` })
    .where(eq(jobQueue.id, replacement.id))
  const job = await claimById(replacement.jobId, 30_000)
  expect(job).toBeTruthy()
  await runWorkflowWait(job!)
  expect(await completeJob(job!)).toBe(true)
  expect(await sweep()).toMatchObject({ ok: true })
  expect(await jobs()).toMatchObject([
    { status: 'succeeded', dedupeKey: key },
    { status: 'pending', payload: { waitSeq: 2 } },
  ])
  const history = await testDb
    .select()
    .from(workflowRunEvents)
    .where(eq(workflowRunEvents.runId, run.id))
  expect(history.filter((e) => e.kind === 'swept_rescheduled')).toHaveLength(1)
})
