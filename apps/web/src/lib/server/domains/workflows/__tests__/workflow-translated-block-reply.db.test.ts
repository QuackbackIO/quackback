/**
 * Real-Postgres proof that a translated button block still answers by its
 * keys: the workflow posts the block in French (the AI call is mocked), the
 * visitor taps a button by its key, and the stored reply carries that key
 * with the French label as its echo.
 *
 * Realtime, notifications, webhooks and the assistant are stubbed.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createId,
  type ConversationId,
  type ConversationMessageId,
  type PrincipalId,
  type UserId,
} from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
// The provider URL and key the adapter is built with; the call itself is mocked.
vi.mock('@/lib/server/config', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/server/config')>()
  return {
    ...original,
    config: new Proxy(original.config, {
      get(target, prop) {
        if (prop === 'openaiApiKey') return 'test-key'
        if (prop === 'openaiBaseUrl') return 'http://localhost:9999/v1'
        return Reflect.get(target, prop)
      },
    }),
  }
})
vi.mock('@/lib/server/domains/ai/config', () => ({
  isAiClientConfigured: () => true,
  structuredOutputProviderOptions: () => ({}),
}))
vi.mock('@/lib/server/domains/ai/models', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/ai/models')>()),
  getChatModel: () => 'gpt-test',
}))
vi.mock('@/lib/server/domains/ai/ai-budget', () => ({
  getAiBudgetStatus: async () => ({
    cap: 1000,
    used: 0,
    exhausted: false,
    window: { kind: 'month', start: new Date(), end: new Date() },
  }),
}))
vi.mock('@/lib/server/domains/ai/usage-middleware', () => ({
  createUsageLoggingMiddleware: () => ({ name: 'usage', settled: async () => {} }),
}))
const mockChat = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/ai', () => ({ chat: (...args: unknown[]) => mockChat(...args) }))
vi.mock('@tanstack/ai-openai/compatible', () => ({ openaiCompatibleText: () => ({}) }))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishTicketEvent: vi.fn(),
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
  publishTyping: vi.fn(),
}))
vi.mock('@/lib/server/domains/conversation/conversation.notify', () => ({
  notifyVisitorMessage: vi.fn().mockResolvedValue(undefined),
  notifyAgentReply: vi.fn().mockResolvedValue(undefined),
  notifyConversationStarted: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/server/domains/conversation/conversation.webhooks', () => ({
  emitConversationCreated: vi.fn(),
  recordVisitorEvents: vi.fn(),
  emitMessageCreated: vi.fn(),
  emitMessageNoteCreated: vi.fn(),
  emitMessageDeleted: vi.fn(),
  emitConversationStatusChanged: vi.fn(),
  emitConversationAssigned: vi.fn(),
  emitConversationPriorityChanged: vi.fn(),
  emitConversationCsatSubmitted: vi.fn(),
  emitConversationCsatCommentAdded: vi.fn(),
}))
vi.mock('@/lib/server/domains/assistant/assistant.orchestrator', () => ({
  runAssistantTurnForConversation: vi.fn().mockResolvedValue(undefined),
  attributeCsatIfLastHandler: vi.fn().mockResolvedValue(undefined),
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversations,
  conversationMessages,
  principal,
  settings,
  user,
  and,
  eq,
  type TiptapContent,
} from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { ensureAssistantPrincipal } from '@/lib/server/domains/assistant/assistant.principal'
import { sendVisitorMessage } from '@/lib/server/domains/conversation/conversation.service'
import { applyAction } from '../action.executor'
import { createWorkflow } from '../workflow.service'
import { resolveWorkflowVariables } from '../workflow-variables'

const fixture = await createDbTestFixture()
afterAll(() => fixture.close())

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
const doc = (text: string): TiptapContent => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})

let visitor: PrincipalId
let conversationId: ConversationId

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  mockChat.mockReset()
  await testDb
    .insert(settings)
    .values({ name: 'Acme', slug: `acme_${suffix()}`, createdAt: new Date() })
  const userId = createId('user') as UserId
  visitor = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: `V-${suffix()}` })
  await testDb
    .insert(principal)
    .values({ id: visitor, userId, role: 'user', type: 'user', createdAt: new Date() })
  conversationId = createId('conversation') as ConversationId
  await testDb.insert(conversations).values({
    id: conversationId,
    visitorPrincipalId: visitor,
    channel: 'messenger',
    status: 'open',
  })
})
afterEach(fixture.rollback)

const workflowActor = {
  principalId: createId('principal') as PrincipalId,
  role: 'admin',
  principalType: 'service',
  segmentIds: new Set(),
} as unknown as Actor

describe('a translated button block', () => {
  it('posts French labels under the same keys, and a tap by key stores that key with the French echo', async () => {
    mockChat.mockResolvedValue({
      body: 'Comment pouvons-nous aider ?',
      labels: ['Facturation', 'Panne'],
    })
    const wf = await createWorkflow({
      name: 'Welcome',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      graph: { nodes: [{ id: 't', type: 'trigger' }], edges: [] },
    })
    await applyAction(
      {
        type: 'send_block',
        nodeId: 'ask',
        block: {
          kind: 'buttons',
          body: doc('How can we help?'),
          options: [
            { key: 'billing', label: 'Billing' },
            { key: 'bug', label: 'Bug' },
          ],
          allowTyping: false,
        },
      },
      {
        conversationId,
        actor: workflowActor,
        runId: 'run_translated_block',
        resolvedBlockDeps: {
          variables: await resolveWorkflowVariables(conversationId),
          assistant: await ensureAssistantPrincipal(),
          translation: { workflowId: wf.id, sourceLocale: 'en', targetLocale: 'fr' },
        },
      }
    )

    const [ask] = await testDb
      .select()
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.conversationId, conversationId),
          eq(conversationMessages.senderType, 'agent')
        )
      )
    expect(ask.content).toContain('Comment pouvons-nous aider ?')
    expect(ask.metadata?.block).toMatchObject({
      kind: 'buttons',
      options: [
        { key: 'billing', label: 'Facturation' },
        { key: 'bug', label: 'Panne' },
      ],
    })

    await sendVisitorMessage(
      {
        conversationId,
        content: '',
        blockReply: {
          kind: 'buttons',
          inReplyToMessageId: ask.id as ConversationMessageId,
          buttonKey: 'billing',
        },
      },
      { principalId: visitor, displayName: 'Visitor' },
      { principalId: visitor, role: 'user', principalType: 'user', segmentIds: new Set() } as Actor
    )

    const [tap] = await testDb
      .select()
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.conversationId, conversationId),
          eq(conversationMessages.senderType, 'visitor')
        )
      )
    expect(tap.content).toBe('Facturation')
    expect(tap.metadata?.blockReply).toEqual({
      kind: 'buttons',
      inReplyToMessageId: ask.id,
      buttonKey: 'billing',
    })
  })
})
