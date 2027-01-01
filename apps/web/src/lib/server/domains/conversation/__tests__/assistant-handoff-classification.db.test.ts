import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  conversationAttributeDefinitions,
  conversationMessages,
  conversations,
  eq,
  events,
  principal,
  settings,
  ticketConversations,
  ticketStatuses,
  tickets,
} from '@/lib/server/db'
import { classifyConversationAttributes } from '../../conversation-attributes/ai-classification.service'
import { completeJob } from '@/lib/server/jobs/job-queue'
import { ensureAssistantPrincipal } from '../../assistant/assistant.principal'
import { createConversationAttribute } from '../../conversation-attributes/conversation-attribute.service'
import { runAssistantHandoff } from '../assistant-handoff-queue'
import { claimHandoff } from './assistant-handoff-fixture'
import { publishTicketEvent } from '@/lib/server/realtime/conversation-channels'

vi.mock('@/lib/server/realtime/conversation-channels', async (original) => ({
  ...(await original<typeof import('@/lib/server/realtime/conversation-channels')>()),
  publishTicketEvent: vi.fn(),
}))

const crash = vi.hoisted(() => ({ afterCommit: undefined as (() => Promise<void>) | undefined }))
vi.mock('@/lib/server/db', async (original) => {
  const { guardedTestDb } = await import('@/lib/server/__tests__/db-test-fixture')
  const { runInAfterCommitFrame } = await import('@/lib/server/workspaces/after-commit')
  return {
    ...(await original<typeof import('@/lib/server/db')>()),
    db: new Proxy(guardedTestDb, {
      get(db, key) {
        if (key !== 'transaction') return Reflect.get(db, key)
        // Keep callbacks pending until the crash point after the savepoint commits.
        const transaction = db.transaction
        return (run: Parameters<typeof db.transaction>[0]) =>
          runInAfterCommitFrame(async () => {
            const result = await transaction(run)
            await crash.afterCommit?.()
            return result
          })
      },
    }),
  }
})
vi.mock('@/lib/server/domains/settings/settings.assistant', () => ({
  getAssistantRuntimeConfig: async () => ({ config: { identity: { name: 'Helper' } } }),
}))
vi.mock('@/lib/server/config', () => ({
  config: {
    openaiBaseUrl: 'https://model.invalid/v1',
    openaiApiKey: 'test',
    aiClassificationModel: 'test',
  },
}))
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({
  enforceAiTokenBudget: async () => {},
}))
vi.mock('@tanstack/ai-openai/compatible', () => ({ openaiCompatibleText: () => ({}) }))
const chat = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/ai', async (original) => ({
  ...(await original<typeof import('@tanstack/ai')>()),
  chat,
}))

const fixture = await createDbTestFixture()
beforeEach(fixture.begin)
afterEach(async () => {
  crash.afterCommit = undefined
  vi.useRealTimers()
  await fixture.rollback()
})
afterAll(fixture.close)

async function handoff() {
  const assistant = await ensureAssistantPrincipal()
  const [visitor] = await testDb
    .insert(principal)
    .values({ type: 'anonymous', role: 'user', createdAt: new Date() })
    .returning()
  const [conversation] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: visitor.id, channel: 'messenger' })
    .returning()
  const conversationId = conversation.id
  await testDb.insert(conversationMessages).values({
    conversationId,
    principalId: visitor.id,
    senderType: 'visitor',
    content: 'Where is my receipt?',
  })
  const definition = await createConversationAttribute({
    key: 'topic',
    label: 'Topic',
    fieldType: 'select',
    options: [{ label: 'Receipts' }, { label: 'Other' }],
  })
  const optionId = definition.options![0].id
  const answer = { results: [{ key: 'topic', optionId, reasoning: 'Asked for a receipt.' }] }
  const job = await claimHandoff(conversationId, 'explicit_request', { principalId: assistant.id })
  const announcements = () =>
    testDb
      .select()
      .from(events)
      .where(and(eq(events.type, 'assistant.handed_off'), eq(events.entityId, conversationId)))
  const topic = async () => {
    const [row] = await testDb
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId))
    return row.customAttributes?.topic
  }
  return { job, answer, optionId, announcements, topic, conversationId }
}

it.each(['snoozed', 'closed'] as const)(
  'records the escalation reason even when the chat was %s before delivery',
  async (status) => {
    const { conversationId, job, announcements } = await handoff()
    await testDb.update(conversations).set({ status }).where(eq(conversations.id, conversationId))
    await runAssistantHandoff(job)
    expect(await announcements()).toHaveLength(1)
    const [chat] = await testDb
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId))
    expect(chat).toMatchObject({
      status,
      assignedTeamId: null,
      customAttributes: { assistant_escalation_reason: { v: 'explicit_request', src: 'ai' } },
    })
  }
)

it('records one change and note when live and handoff classifications agree', async () => {
  const { conversationId, answer, topic, optionId } = await handoff()
  const started = Promise.withResolvers<void>()
  const liveAnswer = Promise.withResolvers<typeof answer>()
  chat
    .mockImplementationOnce(() => {
      started.resolve()
      return liveAnswer.promise
    })
    .mockResolvedValueOnce(answer)
  const live = classifyConversationAttributes(conversationId, { trigger: 'live_recheck' })
  await started.promise
  const transfer = await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
  liveAnswer.resolve(answer)
  const delayed = await live
  expect(await topic()).toMatchObject({ v: optionId, src: 'ai' })
  expect(transfer).toHaveLength(1)
  expect.soft(delayed).toHaveLength(0)
  expect
    .soft(
      await testDb
        .select()
        .from(events)
        .where(
          and(
            eq(events.entityId, conversationId),
            eq(events.type, 'conversation.attribute_changed')
          )
        )
    )
    .toHaveLength(1)
  expect(
    await testDb
      .select()
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.conversationId, conversationId),
          eq(conversationMessages.isInternal, true)
        )
      )
  ).toHaveLength(1)
})

it('keeps the spam event, note and close after a crash at classification commit', async () => {
  const { conversationId } = await handoff()
  await testDb.insert(settings).values({
    name: 'Support',
    slug: 'support',
    createdAt: new Date(),
    metadata: JSON.stringify({ workflowCloseSpam: { enabled: true } }),
  })
  const optionId = 'unsolicited'
  const options = [
    { id: optionId, label: 'Spam' },
    { id: 'other', label: 'Other' },
  ]
  await testDb
    .insert(conversationAttributeDefinitions)
    .values({
      key: 'spam',
      label: 'Spam',
      fieldType: 'select',
      options,
      aiDetect: true,
    })
    .onConflictDoUpdate({
      target: conversationAttributeDefinitions.key,
      set: { options, aiDetect: true, archivedAt: null },
    })
  const response = { results: [{ key: 'spam', optionId, reasoning: 'Unwanted offer.' }] }
  chat.mockResolvedValueOnce(response).mockResolvedValueOnce(response)
  const read = () =>
    testDb.query.conversations.findFirst({ where: eq(conversations.id, conversationId) })
  crash.afterCommit = async () => {
    if (!(await read())?.customAttributes.spam) return
    crash.afterCommit = undefined
    throw new Error('Worker stopped after saving spam')
  }
  const classify = () => classifyConversationAttributes(conversationId, { trigger: 'handoff' })
  await classify()
  expect(crash.afterCommit).toBeUndefined()
  expect((await read())?.customAttributes.spam).toMatchObject({ v: optionId, src: 'ai' })
  await classify()
  const changes = await testDb
    .select()
    .from(events)
    .where(
      and(eq(events.entityId, conversationId), eq(events.type, 'conversation.attribute_changed'))
    )
  expect.soft(changes).toHaveLength(1)
  const messages = await testDb
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, conversationId))
  expect
    .soft(messages.filter((m) => m.isInternal && m.content.includes('Unwanted offer.')))
    .toHaveLength(1)
  expect((await read())?.status).toBe('closed')
  expect(
    messages.filter((m) => !m.isInternal && m.metadata?.systemEvent?.kind === 'chat_ended')
  ).toHaveLength(1)
})

it.each(['hung', 'late'])(
  'aborts a %s provider after 30 seconds and announces once',
  async (outcome) => {
    const { job, answer, announcements, topic } = await handoff()
    const started = Promise.withResolvers<AbortSignal | undefined>()
    const late = Promise.withResolvers<typeof answer>()
    chat.mockImplementationOnce(({ abortController }) => {
      started.resolve(abortController?.signal)
      return late.promise
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const running = runAssistantHandoff(job)
    const signal = await Promise.race([
      started.promise,
      running.then(() => {
        throw new Error('Provider was not called')
      }),
    ])
    await vi.advanceTimersByTimeAsync(29_999)
    expect(await announcements()).toHaveLength(0)
    expect.soft(signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    if (outcome === 'late') late.resolve(answer)
    else expect(signal?.aborted).toBe(true)
    await running
    expect(await announcements()).toHaveLength(1)
    await runAssistantHandoff(job)
    await completeJob(job)
    expect(await announcements()).toHaveLength(1)
    expect(await topic()).toBeUndefined()
  }
)

it.each(['fast', 'failed'])('finishes the handoff with a %s provider', async (outcome) => {
  const { job, answer, optionId, announcements, topic } = await handoff()
  if (outcome === 'fast') chat.mockResolvedValueOnce(answer)
  else chat.mockRejectedValueOnce(new Error('Provider unavailable'))
  await runAssistantHandoff(job)
  await completeJob(job)
  expect(await announcements()).toHaveLength(1)
  if (outcome === 'fast') expect(await topic()).toMatchObject({ v: optionId, src: 'ai' })
  else expect(await topic()).toBeUndefined()
})

it('pushes the classification note to an open paired ticket', async () => {
  const { conversationId, answer } = await handoff()
  const [status] = await testDb
    .insert(ticketStatuses)
    .values({ name: 'Open', slug: 'open' })
    .returning()
  const [ticket] = await testDb
    .insert(tickets)
    .values({ title: 'Receipt', type: 'customer', statusId: status.id })
    .returning()
  await testDb
    .insert(ticketConversations)
    .values({ conversationId, ticketId: ticket.id, ticketType: 'customer' })
  chat.mockResolvedValueOnce(answer)
  await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
  const [note] = await testDb
    .select()
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.isInternal, true)
      )
    )
  expect(publishTicketEvent).toHaveBeenCalledWith(ticket.id, {
    kind: 'ticket_message',
    ticketId: ticket.id,
    message: expect.objectContaining({ id: note.id, isInternal: true }),
  })
})
