import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  assistantInvolvements,
  conversationMessages,
  conversations,
  eq,
  events,
  principal,
} from '@/lib/server/db'
import { appendAssistantReply } from '../../conversation/conversation.service'
import { ensureAssistantPrincipal } from '../assistant.principal'
import {
  __resetAssistantPrincipalMemo,
  runAssistantTurnForConversation,
} from '../assistant.orchestrator'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('../assistant-liveness', () => ({ assistantLiveness: async () => 'live' }))
vi.mock('@/lib/server/domains/assistant', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/assistant')>()),
  runAssistantTurn: async () => ({
    status: 'answered',
    text: 'Look under Billing.',
    identity: { name: 'Helper', avatarUrl: null },
    citations: [
      { type: 'article', id: 'billing', title: 'Billing', url: 'https://example.invalid/billing' },
    ],
    proposedActions: [],
    trace: { toolCalls: [] },
  }),
}))
const failure = vi.hoisted(() => ({ name: 'Error' }))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationOnlyEventAsync: async () => true,
  publishConversationUpdate: async () => {
    const error = new Error('Stopped after commit')
    if (failure.name === 'AbortError') error.name = 'AbortError'
    throw error
  },
}))

const fixture = await createDbTestFixture()
beforeEach(fixture.begin)
afterEach(fixture.rollback)
afterAll(fixture.close)

async function question() {
  __resetAssistantPrincipalMemo()
  const [visitor] = await testDb
    .insert(principal)
    .values({ type: 'anonymous', role: 'user', createdAt: new Date() })
    .returning()
  const [chat] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: visitor.id, channel: 'messenger' })
    .returning()
  await testDb.insert(conversationMessages).values({
    conversationId: chat.id,
    principalId: visitor.id,
    senderType: 'visitor',
    content: 'Where is my receipt?',
  })
  return chat.id
}

it('commits the handoff message event before realtime publication', async () => {
  const id = await question()
  const assistant = await ensureAssistantPrincipal()
  await expect(
    appendAssistantReply(
      id,
      'I will ask the team.',
      { principalId: assistant.id, displayName: 'Helper' },
      { waiting: true, answer: true }
    )
  ).rejects.toThrow('Stopped after commit')
  const messages = await testDb
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, id))
  const answer = messages.find((m) => m.senderType === 'agent')
  expect(answer?.content).toBe('I will ask the team.')
  const saved = await testDb.select().from(events).where(eq(events.type, 'message.created'))
  expect(saved.map((row) => row.payload)).toContainEqual(
    expect.objectContaining({ message: expect.objectContaining({ id: answer!.id }) })
  )
})

it.each(['Error', 'AbortError'])(
  'keeps the committed answer and sources when realtime raises %s',
  async (name) => {
    failure.name = name
    const id = await question()
    await runAssistantTurnForConversation(id)
    const messages = await testDb
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, id))
    const answer = messages.find((m) => m.senderType === 'agent')
    expect(answer?.content).toBe('Look under Billing.')
    const [saved] = await testDb
      .select()
      .from(assistantInvolvements)
      .where(eq(assistantInvolvements.conversationId, id))
    expect(saved.status).toBe('active')
    expect(messages).toHaveLength(2)
    expect(saved.lastAssistantAnswerAt).toBeInstanceOf(Date)
    expect(saved.sources).toEqual(answer?.citations)
  }
)
