/**
 * A refusal must leave the question answerable. Deny the rating's
 * visibility check after the normal send policy has allowed the message.
 * Then restore access and use the very same survey to retry.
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
}))
const viewPolicy = vi.hoisted(() => ({ deny: false }))
vi.mock('../conversation-visibility', async (importOriginal) => {
  const real = await importOriginal<typeof import('../conversation-visibility')>()
  const { NotFoundError } = await import('@/lib/shared/errors')
  return {
    ...real,
    assertConversationVisible: (...args: Parameters<typeof real.assertConversationVisible>) =>
      viewPolicy.deny
        ? Promise.reject(new NotFoundError('CONVERSATION_NOT_FOUND', 'Conversation not found'))
        : real.assertConversationVisible(...args),
  }
})

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { conversations, conversationMessages, principal, user, eq, sql } from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { sendVisitorMessage } from '../conversation.service'
import {
  emitConversationCsatCommentAdded,
  emitConversationCsatSubmitted,
  recordVisitorEvents,
} from '../conversation.webhooks'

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
    // Closed: a rating tapped on an open conversation is refused before the
    // send (csat-block-open-refusal.db.test.ts). Here only the rating is refused.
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

async function surveyReply() {
  const { visitor, conversationId, blockMessageId } = await seed()
  const actor = {
    principalId: visitor,
    role: 'user',
    principalType: 'user',
    segmentIds: new Set(),
  } as Actor
  const answer = () =>
    sendVisitorMessage(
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

  const replies = async () => {
    const messages = await testDb
      .select({ metadata: conversationMessages.metadata })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, conversationId))
    return messages.filter((m) => m.metadata?.blockReply?.kind === 'csat')
  }
  const score = async () => {
    const [row] = await testDb
      .select({ rating: conversations.csatRating, comment: conversations.csatComment })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
    return row
  }
  const notices = async () => {
    const rows = await testDb
      .select({ metadata: conversationMessages.metadata })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, conversationId))
    return rows.filter((row) => row.metadata?.systemEvent?.kind === 'csat_submitted')
  }

  return { conversationId, answer, replies, score, notices }
}

describe.skipIf(!fixture.available)('a rating from a chat reply', () => {
  beforeEach(fixture.begin)
  afterEach(() => {
    viewPolicy.deny = false
    return fixture.rollback()
  })

  it.each(['refusal', 'event failure', 'timeline failure'] as const)(
    'leaves no reply on %s and accepts a retry once',
    async (failure) => {
      const { answer, replies, score, notices } = await surveyReply()
      viewPolicy.deny = failure === 'refusal'
      if (failure === 'event failure')
        vi.mocked(emitConversationCsatSubmitted).mockRejectedValueOnce(
          new Error('Rating event failed')
        )

      if (failure === 'timeline failure') {
        vi.mocked(emitConversationCsatCommentAdded).mockImplementationOnce(async (_, _chat, tx) => {
          // At the last event the reply and the score are already written.
          // Hide the table from the notice INSERT only inside this transaction.
          if (!tx) throw new Error('Missing rating transaction')
          await tx.execute(sql`SET LOCAL search_path TO pg_catalog`)
        })
      }

      const reason = {
        refusal: 'Conversation not found',
        'event failure': 'Rating event failed',
        'timeline failure': /conversation_messages/i,
      }
      await expect(answer()).rejects.toThrow(reason[failure])
      expect(await replies()).toHaveLength(0)
      expect(await notices()).toHaveLength(0)
      expect(await score()).toMatchObject({ rating: null, comment: null })

      viewPolicy.deny = false
      await answer()
      expect(await replies()).toHaveLength(1)
      expect(await notices()).toHaveLength(1)
      expect(await score()).toMatchObject({ rating: 3, comment: 'Slow' })
    }
  )

  it('keeps a rated spam conversation closed without a message event', async () => {
    const { conversationId, answer, replies, score, notices } = await surveyReply()
    await testDb
      .update(conversations)
      .set({ endReason: 'spam' })
      .where(eq(conversations.id, conversationId))
    vi.mocked(recordVisitorEvents).mockClear()
    vi.mocked(emitConversationCsatSubmitted).mockClear()
    await answer()
    const [thread] = await testDb
      .select({ status: conversations.status, endReason: conversations.endReason })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
    expect(thread).toEqual({ status: 'closed', endReason: 'spam' })
    expect(await replies()).toHaveLength(1)
    expect(await score()).toEqual({ rating: 3, comment: 'Slow' })
    expect(await notices()).toHaveLength(1)
    expect(recordVisitorEvents).not.toHaveBeenCalled()
    expect(emitConversationCsatSubmitted).toHaveBeenCalledTimes(1)
    expect(vi.mocked(emitConversationCsatSubmitted).mock.calls[0][3]).toBeUndefined()
  })
})
