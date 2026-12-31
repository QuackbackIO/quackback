import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationMessages,
  conversations,
  eq,
  events,
  principal,
  sql,
  workflowRuns,
  workflows,
} from '@/lib/server/db'
import { hydrateEvent } from '@/lib/server/events/outbox'
import { toLegacyEvent } from '@/lib/server/events/to-legacy-event'
import { claimById } from '@/lib/server/jobs/job-queue'
import { runWorkflowWait } from '../workflow-wait-queue'
import { dispatchWorkflowsForEvent } from '../event-trigger'

import { runWorkflow } from '../workflow.engine'
import { makeConditionContext } from './workflow-test-utils'
import { claimedDispatch } from './dispatch-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: async () => ({ enabled: false, timezone: 'UTC', intervals: [] }),
}))

const config = vi.hoisted(() => vi.fn())
vi.mock('../../settings/settings.assistant', () => ({ getAssistantRuntimeConfig: config }))
vi.mock('../../settings/settings.workflows', () => ({
  getWorkflowAbandonedAutoCloseSettings: async () => ({ enabled: false }),
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationMessage: vi.fn(),
  publishConversationUpdate: vi.fn(),
}))

const fixture = await createDbTestFixture()
beforeEach(fixture.begin)
afterEach(fixture.rollback)
afterAll(fixture.close)

const graph = {
  nodes: [
    { id: 'start', type: 'trigger' },
    {
      id: 'ask',
      type: 'request_csat',
      body: { type: 'doc', content: [] },
      allowTypingInterrupt: false,
    },
    { id: 'later', type: 'wait', seconds: 60 },
  ],
  edges: [
    { from: 'start', to: 'ask' },
    { from: 'ask', to: 'later', branch: '5' },
  ],
}

async function ratedChat() {
  const [visitor] = await testDb
    .insert(principal)
    .values({ type: 'anonymous', role: 'user', createdAt: new Date() })
    .returning()
  const submittedAt = new Date()
  const [chat] = await testDb
    .insert(conversations)
    .values({
      visitorPrincipalId: visitor.id,
      channel: 'messenger',
      status: 'closed',
      resolvedAt: new Date(Date.now() - 60_000),
      csatRating: 5,
      csatSubmittedAt: submittedAt,
    })
    .returning()
  const [workflow] = await testDb
    .insert(workflows)
    .values({
      name: 'Ask for feedback',
      class: 'customer_facing',
      status: 'live',
      triggerType: 'conversation.status_changed',
      graph,
    })
    .returning()
  return { chat, workflow, submittedAt }
}

it('keeps the follow-up timer when a legacy rating message arrives second', async () => {
  const { chat, workflow, submittedAt } = await ratedChat()
  const [prompt] = await testDb
    .insert(conversationMessages)
    .values({
      conversationId: chat.id,
      senderType: 'agent',
      content: 'How was it?',
    })
    .returning()
  const [run] = await testDb
    .insert(workflowRuns)
    .values({
      workflowId: workflow.id,
      conversationId: chat.id,
      customerFacing: true,
      state: 'waiting',
      graph,
      cursor: {
        waitKind: 'input',
        blockKind: 'csat',
        blockMessageId: prompt.id,
        resumeNodeId: 'ask',
        waitSeq: 1,
        waitStartedAt: chat.resolvedAt!.toISOString(),
      },
    })
    .returning()
  const [reply] = await testDb
    .insert(conversationMessages)
    .values({
      conversationId: chat.id,
      senderType: 'visitor',
      principalId: chat.visitorPrincipalId,
      content: 'Great',
      createdAt: submittedAt,
      metadata: { blockReply: { kind: 'csat', rating: 5, inReplyToMessageId: prompt.id } },
    })
    .returning()
  const conversation = {
    id: chat.id,
    status: chat.status,
    channel: chat.channel,
    priority: chat.priority,
    assignedTeamId: null,
  }
  const author = { entityId: chat.id, actorType: 'user', actorId: chat.visitorPrincipalId }
  const [message, score] = await testDb
    .insert(events)
    .values([
      {
        ...author,
        eventId: createId('event'),
        type: 'message.created',
        entityType: 'conversation_message',
        payload: {
          conversation,
          message: {
            id: reply.id,
            conversationId: chat.id,
            senderType: 'visitor',
            content: reply.content,
            createdAt: reply.createdAt.toISOString(),
          },
          isFirstMessage: false,
        },
      },
      {
        ...author,
        eventId: createId('event'),
        type: 'conversation.csat_submitted',
        entityType: 'conversation',
        payload: { conversation, rating: 5, comment: null, submittedAt: submittedAt.toISOString() },
      },
    ])
    .returning()
  const read = async () =>
    (await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run.id)))[0]
  await dispatchWorkflowsForEvent(toLegacyEvent(hydrateEvent(score), 'workflow'))
  expect(await read()).toMatchObject({ state: 'waiting', cursor: { waitKind: 'timer' } })
  await dispatchWorkflowsForEvent(toLegacyEvent(hydrateEvent(message), 'workflow'))
  expect((await read()).state).toBe('waiting')
})

it('recovers a rating job interrupted after finding the score already stored', async () => {
  const { chat, workflow } = await ratedChat()
  const [run] = await testDb
    .insert(workflowRuns)
    .values({
      workflowId: workflow.id,
      conversationId: chat.id,
      customerFacing: true,
      state: 'running',
      graph,
    })
    .returning()
  const id = randomUUID()
  const payload = { runId: run.id, waitSeq: 1 }
  const [job] = await testDb.execute<{
    id: string
  }>(sql`insert into job_queue (job_id,queue,status,attempts,max_attempts,payload)
    values (${id},'workflow-rating','pending',1,3,${JSON.stringify(payload)}::jsonb) returning id::text`)
  const plan = {
    actions: [{ type: 'record_csat', rating: 5 }],
    status: 'waiting',
    waitKind: 'timer',
    waitSeconds: 60,
    resumeNodeId: null,
  }
  await testDb
    .update(workflowRuns)
    .set({
      cursor: {
        waitKind: 'input',
        blockKind: 'csat',
        waitSeq: 1,
        ratingOnFile: 5,
        resumedAt: new Date().toISOString(),
        checkpoint: { jobId: job.id, token: randomUUID(), plan, next: 0, inFlight: 'record_csat' },
      },
    })
    .where(eq(workflowRuns.id, run.id))
  const retry = await claimById(id, 30_000)
  expect(retry?.attempts).toBe(2)
  await runWorkflowWait(retry!)
  const [after] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
  expect(after).toMatchObject({ state: 'waiting', cursor: { waitKind: 'timer', waitSeq: 2 } })
})

const thanks = {
  id: 'thanks',
  type: 'message',
  body: {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Thank you' }] }],
  },
}
const identity = { config: { identity: { name: 'Helper', avatarUrl: null } } }

it.each([true, false])(
  'checks an existing score at the thank-you write (queued %s)',
  async (queued) => {
    const { chat, workflow } = await ratedChat()
    const rule = {
      ...workflow,
      graph: {
        nodes: [...graph.nodes.slice(0, 2), thanks],
        edges: [graph.edges[0], { from: 'ask', to: 'thanks', branch: '5' }],
      },
    }
    // The message is already selected, but has not taken the chat lock.
    config.mockImplementationOnce(async () => {
      await testDb.update(conversations).set({ csatRating: 1 }).where(eq(conversations.id, chat.id))
      return identity
    })
    const run = await runWorkflow(rule, makeConditionContext(), {
      conversationId: chat.id,
      progress: queued ? await (await claimedDispatch())() : undefined,
    })
    const messages = await testDb
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, chat.id))
    expect(messages.map((m) => m.content)).toEqual([])
    expect(run?.state).toBe('interrupted')
  }
)
