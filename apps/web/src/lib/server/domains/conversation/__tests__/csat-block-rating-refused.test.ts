/**
 * A rating sent in the thread is saved before publication. A failure in
 * the rating alone must not discard the visitor's reply.
 *
 * Real DB (rolled back). Realtime, the webhook bridge, notifications and the
 * assistant are spied, so no fire-and-forget write races the fixture's single
 * connection.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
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
vi.mock('@/lib/server/config', () => ({
  config: { s3PublicUrl: undefined, baseUrl: 'http://localhost:3000' },
  getBaseUrl: () => 'http://localhost:3000',
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishTicketEvent: vi.fn(),
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
  publishTyping: vi.fn(),
}))
vi.mock('../conversation.webhooks', () => ({
  emitConversationCreated: vi.fn().mockResolvedValue(undefined),
  recordVisitorEvents: vi.fn(),
  emitMessageCreated: vi.fn().mockResolvedValue(undefined),
  emitMessageNoteCreated: vi.fn().mockResolvedValue(undefined),
  emitMessageDeleted: vi.fn().mockResolvedValue(undefined),
  emitConversationStatusChanged: vi.fn().mockResolvedValue(undefined),
  emitConversationAssigned: vi.fn().mockResolvedValue(undefined),
  emitConversationPriorityChanged: vi.fn().mockResolvedValue(undefined),
  emitConversationCsatSubmitted: vi.fn().mockResolvedValue(undefined),
  emitConversationCsatCommentAdded: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../conversation.notify', () => ({
  notifyVisitorMessage: vi.fn().mockResolvedValue(undefined),
  notifyAgentReply: vi.fn().mockResolvedValue(undefined),
  notifyConversationStarted: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/server/domains/assistant/assistant.orchestrator', () => ({
  runAssistantTurnForConversation: vi.fn().mockResolvedValue(undefined),
  attributeCsatIfLastHandler: vi.fn().mockResolvedValue(undefined),
}))
const viewPolicy = vi.hoisted(() => ({ deny: false, failRead: false }))
vi.mock('../conversation-visibility', async (importOriginal) => {
  const real = await importOriginal<typeof import('../conversation-visibility')>()
  const { NotFoundError } = await import('@/lib/shared/errors')
  return {
    ...real,
    assertConversationVisible: async (
      ...args: Parameters<typeof real.assertConversationVisible>
    ) => {
      if (viewPolicy.deny)
        throw new NotFoundError('CONVERSATION_NOT_FOUND', 'Conversation not found')
      if (viewPolicy.failRead && args[2]) await args[2].execute(sql`select 1 / 0`)
      return real.assertConversationVisible(...args)
    },
  }
})

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { publishConversationMessage } from '@/lib/server/realtime/conversation-channels'
import { conversations, conversationMessages, principal, user, eq, sql } from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { sendVisitorMessage } from '../conversation.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: conversations.id }).from(conversations).limit(0)
  },
})
afterAll(() => fixture.close())

async function seed() {
  const userId = createId('user') as UserId
  const visitor = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: 'Visitor' })
  await testDb
    .insert(principal)
    .values({ id: visitor, userId, role: 'user', type: 'user', createdAt: new Date() })
  const conversationId = createId('conversation') as ConversationId
  await testDb
    .insert(conversations)
    // Open conversations refuse the whole send in csat-block-open-refusal.db.test.ts.
    .values({
      id: conversationId,
      visitorPrincipalId: visitor,
      channel: 'messenger',
      status: 'closed',
      resolvedAt: new Date(),
    })
  const [block] = await testDb
    .insert(conversationMessages)
    .values({
      conversationId,
      principalId: visitor,
      senderType: 'agent',
      content: 'How did we do?',
      metadata: {
        block: {
          v: 1,
          kind: 'csat',
          runId: 'run_x',
          nodeId: 'node_x',
          waiting: true,
          allowTypingInterrupt: true,
          commentPrompt: 'Anything else?',
        },
      },
    })
    .returning()
  return { visitor, conversationId, blockMessageId: block.id as ConversationMessageId }
}

describe.skipIf(!fixture.available)('a rating sent with a message', () => {
  beforeEach(fixture.begin)
  afterEach(() => {
    viewPolicy.deny = false
    viewPolicy.failRead = false
    vi.mocked(publishConversationMessage).mockReset()
    return fixture.rollback()
  })

  it.each([
    { when: 'access changes after the message commits', rating: 3 },
    { when: 'access is refused before the rating', rating: null },
    { when: 'the rating query fails', rating: null },
  ])('keeps the message and records $rating when $when', async ({ when, rating }) => {
    const { visitor, conversationId, blockMessageId } = await seed()
    const actor = {
      principalId: visitor,
      role: 'user',
      principalType: 'user',
      segmentIds: new Set(),
    } as Actor
    if (when === 'access changes after the message commits') {
      // The first message broadcast runs after commit. Losing access at
      // that point must not leave an answered survey without a score.
      vi.mocked(publishConversationMessage).mockImplementationOnce(() => {
        viewPolicy.deny = true
      })
    } else if (when === 'the rating query fails') {
      viewPolicy.failRead = true
    } else {
      viewPolicy.deny = true
    }

    const { message } = await sendVisitorMessage(
      {
        conversationId,
        content: '',
        blockReply: {
          kind: 'csat',
          inReplyToMessageId: blockMessageId,
          rating: 3,
          comment: 'Slow',
        },
      },
      { principalId: visitor, displayName: 'Visitor' },
      actor
    )

    const [stored] = await testDb
      .select({ id: conversationMessages.id })
      .from(conversationMessages)
      .where(eq(conversationMessages.id, message.id as ConversationMessageId))
    expect(stored).toBeDefined()
    if (rating !== null) expect(viewPolicy.deny).toBe(true)
    const [conversation] = await testDb
      .select({ rating: conversations.csatRating })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
    expect(conversation.rating).toBe(rating)
  })
})
