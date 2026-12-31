/**
 * Changing a rating from the emailed link: an explicit option on recordCsat,
 * used only by the link. Every other path (the widget's two unordered calls,
 * a workflow's record_csat) keeps the first score. The team sees the rating as
 * a word, each change, and each comment as internal notes in the thread.
 * */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ConversationId, type PrincipalId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'
import { createDbTestFixture, testDb as db } from '@/lib/server/__tests__/db-test-fixture'
import { conversations, conversationMessages, principal, eq } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const emit = vi.hoisted(() => ({ submitted: vi.fn(), commentAdded: vi.fn(), changed: vi.fn() }))
vi.mock('../conversation.webhooks', () => ({
  emitConversationCreated: vi.fn(),
  emitMessageCreated: vi.fn(),
  emitMessageNoteCreated: vi.fn(),
  emitMessageDeleted: vi.fn(),
  emitConversationStatusChanged: vi.fn(),
  emitConversationAssigned: vi.fn(),
  emitConversationPriorityChanged: vi.fn(),
  emitConversationCsatSubmitted: emit.submitted,
  emitConversationCsatCommentAdded: emit.commentAdded,
  emitConversationCsatChanged: emit.changed,
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
  publishTyping: vi.fn(),
}))
vi.mock('@/lib/server/domains/assistant/assistant.orchestrator', () => ({
  attributeCsatIfLastHandler: vi.fn(),
}))

import { ensureAssistantPrincipal } from '../../assistant/assistant.principal'
import { appendAssistantReply, recordCsat } from '../conversation.service'

const fixture = await createDbTestFixture()

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
})
afterEach(async () => {
  vi.clearAllMocks()
  await fixture.rollback()
})
afterAll(fixture.close)

async function closedConversation() {
  const principalId = createId('principal') as PrincipalId
  await db
    .insert(principal)
    .values({ id: principalId, type: 'anonymous', role: 'user', createdAt: new Date() })
  const [conv] = await db
    .insert(conversations)
    .values({ visitorPrincipalId: principalId, channel: 'email', status: 'closed' })
    .returning()
  const conversationId = conv!.id as ConversationId
  const actor: Actor = {
    principalId,
    role: null,
    principalType: 'anonymous',
    segmentIds: new Set(),
  }
  return { conversationId, actor }
}

async function stored(conversationId: ConversationId) {
  return db.query.conversations.findFirst({ where: eq(conversations.id, conversationId) })
}

async function notes(conversationId: ConversationId) {
  const rows = await db
    .select({ content: conversationMessages.content, internal: conversationMessages.isInternal })
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, conversationId))
    .orderBy(conversationMessages.createdAt, conversationMessages.id)
  return rows
}

it.each(['assistant', 'workflow'] as const)(
  'keeps a later %s reply after the rating in the inbox',
  async (kind) => {
    const { conversationId, actor } = await closedConversation()
    const assistant = await ensureAssistantPrincipal(db)
    // Both writes use savepoints. The reply transaction started before the
    // rating notice, as when the sender waits for the survey's chat lock.
    await recordCsat(conversationId, 4, undefined, actor)
    const content = 'Your next invoice is ready.'
    await appendAssistantReply(
      conversationId,
      content,
      { principalId: assistant.id },
      {
        waiting: false,
        answer: kind === 'assistant',
        metadata:
          kind === 'workflow'
            ? { block: { v: 1, kind: 'message', nodeId: 'update', runId: 'run', waiting: false } }
            : null,
      }
    )
    expect(await notes(conversationId)).toEqual([
      { content: 'The customer rated this conversation Good (4 out of 5)', internal: true },
      { content, internal: false },
    ])
  }
)

describe('changing a rating from the emailed link', () => {
  it('replaces the score, keeps the first submission time, and notes the change', async () => {
    const { conversationId, actor } = await closedConversation()
    await recordCsat(conversationId, 4, undefined, actor, { allowChange: true })
    const first = await stored(conversationId)
    await recordCsat(conversationId, 1, undefined, actor, { allowChange: true })

    const row = await stored(conversationId)
    expect(row?.csatRating).toBe(1)
    expect(row?.csatSubmittedAt).toEqual(first?.csatSubmittedAt)
    // The public event stays once per survey.
    expect(emit.submitted).toHaveBeenCalledTimes(1)
    expect(await notes(conversationId)).toEqual([
      { content: 'The customer rated this conversation Good (4 out of 5)', internal: true },
      {
        content: 'The customer changed their rating from Good to Very bad (1 out of 5)',
        internal: true,
      },
    ])
  })

  it('a change raises csat_changed once, with the rating it replaced', async () => {
    const { conversationId, actor } = await closedConversation()
    await recordCsat(conversationId, 4, undefined, actor, { allowChange: true })
    // The first rating is csat_submitted, never a change.
    expect(emit.changed).not.toHaveBeenCalled()

    await recordCsat(conversationId, 1, undefined, actor, { allowChange: true })
    expect(emit.changed).toHaveBeenCalledTimes(1)
    const [emittedActor, conversation, previousRating] = emit.changed.mock.calls[0]!
    expect(emittedActor).toBe(actor)
    expect(conversation).toMatchObject({ id: conversationId, csatRating: 1 })
    expect(previousRating).toBe(4)
  })

  it('no csat_changed when nothing changed or the change was not allowed', async () => {
    const { conversationId, actor } = await closedConversation()
    await recordCsat(conversationId, 5, undefined, actor, { allowChange: true })
    await recordCsat(conversationId, 5, undefined, actor, { allowChange: true })
    // Without the option (the widget, a workflow) the first score stands.
    await recordCsat(conversationId, 2, undefined, actor)
    // A comment never changes the rating.
    await recordCsat(conversationId, 1, 'slow', actor, { allowChange: true })
    expect(emit.changed).not.toHaveBeenCalled()
  })

  it('the same rating again changes nothing and notes nothing', async () => {
    const { conversationId, actor } = await closedConversation()
    await recordCsat(conversationId, 5, undefined, actor, { allowChange: true })
    await recordCsat(conversationId, 5, undefined, actor, { allowChange: true })
    expect((await stored(conversationId))?.csatRating).toBe(5)
    expect(await notes(conversationId)).toHaveLength(1)
  })

  it('without the option the first score stays, as the widget relies on', async () => {
    const { conversationId, actor } = await closedConversation()
    await recordCsat(conversationId, 4, undefined, actor)
    await recordCsat(conversationId, 1, undefined, actor)
    expect((await stored(conversationId))?.csatRating).toBe(4)
    expect(await notes(conversationId)).toHaveLength(1)
  })

  it('a comment never changes the rating, even one carrying a stale rating', async () => {
    const { conversationId, actor } = await closedConversation()
    await recordCsat(conversationId, 5, undefined, actor, { allowChange: true })
    // Changed elsewhere (another tab, or a second link from the email).
    await recordCsat(conversationId, 1, undefined, actor, { allowChange: true })
    // The first tab still thinks the rating is 5 and sends its comment.
    await recordCsat(conversationId, 5, 'Sorted in the end', actor, { allowChange: true })

    const row = await stored(conversationId)
    expect(row?.csatRating).toBe(1)
    expect(row?.csatComment).toBe('Sorted in the end')
    const changes = (await notes(conversationId)).filter((n) => n.content.includes('changed'))
    expect(changes.map((n) => n.content)).toEqual([
      'The customer changed their rating from Great to Very bad (1 out of 5)',
    ])
  })

  it('a comment-only call leaves the rating alone', async () => {
    const { conversationId, actor } = await closedConversation()
    await recordCsat(conversationId, 2, undefined, actor, { allowChange: true })
    await recordCsat(conversationId, undefined, 'Slow but fine', actor, { allowChange: true })
    const row = await stored(conversationId)
    expect(row?.csatRating).toBe(2)
    expect(row?.csatComment).toBe('Slow but fine')
  })

  it('a comment-only call needs a rating on file', async () => {
    const { conversationId, actor } = await closedConversation()
    await expect(
      recordCsat(conversationId, undefined, 'No rating yet', actor, { allowChange: true })
    ).rejects.toThrow()
    expect((await stored(conversationId))?.csatComment).toBeNull()
  })

  it('a comment lands in the thread for the team, once per new text', async () => {
    const { conversationId, actor } = await closedConversation()
    await recordCsat(conversationId, 2, undefined, actor, { allowChange: true })
    await recordCsat(conversationId, 2, 'The fix did not stick', actor, { allowChange: true })
    await recordCsat(conversationId, 2, 'The fix did not stick', actor, { allowChange: true })

    expect((await stored(conversationId))?.csatComment).toBe('The fix did not stick')
    expect(await notes(conversationId)).toEqual([
      { content: 'The customer rated this conversation Bad (2 out of 5)', internal: true },
      { content: 'The customer commented: "The fix did not stick"', internal: true },
    ])
  })
})
