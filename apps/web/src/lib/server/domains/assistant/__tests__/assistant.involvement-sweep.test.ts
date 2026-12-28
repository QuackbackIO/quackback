import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type AssistantInvolvementId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  assistantInvolvements,
  conversationMessages,
  conversations,
  eq,
  notExists,
  principal,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/db')>()
  return {
    ...actual,
    db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
    notExists: vi.fn(actual.notExists),
  }
})

const mockClassifyConversationAttributes = vi.fn()
vi.mock('@/lib/server/domains/conversation-attributes/ai-classification.service', () => ({
  classifyConversationAttributes: (...args: unknown[]) =>
    mockClassifyConversationAttributes(...args),
}))

import { finalizeStaleAssistantInvolvements } from '../assistant.involvement'
import { ensureAssistantPrincipal } from '../assistant.principal'

/**
 * A minimal drizzle-shaped executor: the correlated NOT EXISTS subquery is built
 * via select().from().where() (not awaited), and the sweep's set-based UPDATE
 * resolves through update().set().where().returning() to `resolvedRows`.
 */
function makeExec(resolvedRows: Array<{ id: string; conversationId: string }>) {
  return {
    select: () => ({ from: () => ({ where: () => ({ limit: () => ({}) }) }) }),
    update: () => ({
      set: () => ({ where: () => ({ returning: async () => resolvedRows }) }),
    }),
  } as never
}

beforeEach(() => {
  vi.clearAllMocks()
  mockClassifyConversationAttributes.mockResolvedValue([])
})

describe('finalizeStaleAssistantInvolvements', () => {
  it('resolves in one set-based UPDATE, returning the count of rows it flipped', async () => {
    const exec = makeExec([
      { id: 'assistant_involvement_1', conversationId: 'conversation_1' },
      { id: 'assistant_involvement_2', conversationId: 'conversation_2' },
    ])
    const { resolved } = await finalizeStaleAssistantInvolvements(10, exec)
    expect(resolved).toBe(2)
    // The "customer returned" guard rides a correlated NOT EXISTS subquery.
    expect(notExists).toHaveBeenCalledTimes(1)
  })

  it('is 0 when nothing is stale (the UPDATE matches no rows)', async () => {
    const exec = makeExec([])
    const { resolved } = await finalizeStaleAssistantInvolvements(10, exec)
    expect(resolved).toBe(0)
  })

  it('classifies attributes (trigger inactivity) for every conversation resolved this sweep', async () => {
    const exec = makeExec([
      { id: 'assistant_involvement_1', conversationId: 'conversation_1' },
      { id: 'assistant_involvement_2', conversationId: 'conversation_2' },
    ])
    await finalizeStaleAssistantInvolvements(10, exec)
    // Fire-and-forget: give the un-awaited classify calls a tick to fire.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mockClassifyConversationAttributes).toHaveBeenCalledWith('conversation_1', {
      trigger: 'inactivity',
    })
    expect(mockClassifyConversationAttributes).toHaveBeenCalledWith('conversation_2', {
      trigger: 'inactivity',
    })
  })

  it('does not classify anything when no involvement was resolved', async () => {
    const exec = makeExec([])
    await finalizeStaleAssistantInvolvements(10, exec)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mockClassifyConversationAttributes).not.toHaveBeenCalled()
  })

  it('never lets a classification failure affect the sweep result', async () => {
    mockClassifyConversationAttributes.mockRejectedValue(new Error('classifier exploded'))
    const exec = makeExec([{ id: 'assistant_involvement_1', conversationId: 'conversation_1' }])
    const { resolved } = await finalizeStaleAssistantInvolvements(10, exec)
    expect(resolved).toBe(1)
  })
})

const fixture = await createDbTestFixture()

describe('visible replies at the inactivity sweep', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  const at = (minute: number) => new Date(Date.UTC(2026, 0, 5, 10, minute))

  async function seedChat() {
    const assistant = await ensureAssistantPrincipal(testDb)
    const [visitor] = await testDb
      .insert(principal)
      .values({ role: 'user', type: 'anonymous', createdAt: at(0) })
      .returning()
    const [chat] = await testDb
      .insert(conversations)
      .values({ visitorPrincipalId: visitor.id, channel: 'messenger' })
      .returning()
    const [current] = await testDb
      .insert(assistantInvolvements)
      .values({
        conversationId: chat.id,
        triggeredBy: 'first_touch',
        createdAt: at(5),
        lastAssistantAnswerAt: at(8),
      })
      .returning()
    const answer = {
      conversationId: chat.id,
      principalId: assistant.id,
      senderType: 'agent',
      content: 'The invoice is under Billing.',
      createdAt: at(7),
    } as const
    return { current, answer, visitor }
  }

  async function sweep(id: AssistantInvolvementId) {
    await finalizeStaleAssistantInvolvements(10, testDb, at(19))
    const [row] = await testDb
      .select({ status: assistantInvolvements.status })
      .from(assistantInvolvements)
      .where(eq(assistantInvolvements.id, id))
    return row.status
  }

  it('leaves a chat active when its only answer was deleted', async () => {
    const { current, answer } = await seedChat()
    await testDb.insert(conversationMessages).values({ ...answer, deletedAt: at(9) })
    expect(await sweep(current.id)).toBe('active')
  })

  it('credits a visible answer', async () => {
    const { current, answer } = await seedChat()
    await testDb.insert(conversationMessages).values(answer)
    expect(await sweep(current.id)).toBe('resolved_assumed')
  })

  it('ignores an answer in another conversation', async () => {
    const { current } = await seedChat()
    const { answer } = await seedChat()
    await testDb.insert(conversationMessages).values(answer)
    expect(await sweep(current.id)).toBe('active')
  })

  it('credits an earlier visible answer when the latest was deleted', async () => {
    const { current, answer } = await seedChat()
    await testDb.insert(conversationMessages).values([
      { ...answer, createdAt: at(6) },
      { ...answer, deletedAt: at(9) },
    ])
    expect(await sweep(current.id)).toBe('resolved_assumed')
  })

  it('does not borrow an answer from an earlier involvement', async () => {
    const { current, answer } = await seedChat()
    await testDb.insert(assistantInvolvements).values({
      conversationId: current.conversationId,
      triggeredBy: 'first_touch',
      status: 'handed_off',
      createdAt: at(0),
      lastAssistantAnswerAt: at(2),
      endedAt: at(3),
    })
    await testDb.insert(conversationMessages).values([
      { ...answer, createdAt: at(1) },
      { ...answer, deletedAt: at(9) },
    ])
    expect(await sweep(current.id)).toBe('active')
  })

  it.each([
    ['internal note', { isInternal: true }],
    ['incident copy', { metadata: { statusIncidentLinkId: 'link' } }],
    ['tracker copy', { metadata: { repliedAllFromTicketId: createId('ticket') } }],
    [
      'workflow prompt',
      {
        metadata: {
          block: { v: 1, kind: 'message', nodeId: 'thanks', runId: 'run', waiting: false },
        },
      },
    ],
  ] as const)('does not count the remaining message (%s)', async (_, fields) => {
    const { current, answer } = await seedChat()
    await testDb.insert(conversationMessages).values([
      { ...answer, deletedAt: at(9) },
      { ...answer, ...fields, createdAt: at(6) },
    ])
    expect(await sweep(current.id)).toBe('active')
  })

  it('does not credit a reply from another principal', async () => {
    const { current, answer, visitor } = await seedChat()
    await testDb.insert(conversationMessages).values({ ...answer, principalId: visitor.id })
    expect(await sweep(current.id)).toBe('active')
  })
})
