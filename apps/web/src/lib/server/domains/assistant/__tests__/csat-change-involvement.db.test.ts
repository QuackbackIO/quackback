/**
 * A changed rating keeps the AI agent's record in step: the involvement's
 * outcome follows the same rule as a first rating (4 or 5 confirms a
 * resolution the agent answered; lower does not), and the rating mirrored
 * onto the involvement is the one on file, whatever order the calls land in.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type AssistantInvolvementId, type ConversationId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  assistantInvolvements,
  conversationMessages,
  conversations,
  events,
  principal,
  eq,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import {
  confirmResolutionFromCsat,
  reconcileResolutionAfterCsatChange,
} from '../assistant.involvement'
import { attributeCsatIfLastHandler } from '../assistant.orchestrator'
import { ensureAssistantPrincipal } from '../assistant.principal'

const fixture = await createDbTestFixture()

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
})
afterEach(fixture.rollback)
afterAll(fixture.close)

async function seedConversation(csatRating: number | null = null): Promise<ConversationId> {
  const [visitor] = await testDb
    .insert(principal)
    .values({ role: 'user', type: 'anonymous', createdAt: new Date() })
    .returning()
  const [conversation] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: visitor!.id, channel: 'messenger', status: 'closed', csatRating })
    .returning()
  return conversation!.id
}

async function seedInvolvement(conversationId: ConversationId) {
  const [row] = await testDb
    .insert(assistantInvolvements)
    .values({
      conversationId,
      triggeredBy: 'first_touch',
      lastAssistantAnswerAt: new Date(),
      createdAt: new Date(Date.now() - 60_000),
    })
    .returning()
  return row!
}

async function setRating(conversationId: ConversationId, csatRating: number) {
  await testDb.update(conversations).set({ csatRating }).where(eq(conversations.id, conversationId))
}

async function involvement(id: AssistantInvolvementId) {
  const [row] = await testDb
    .select({ status: assistantInvolvements.status, rating: assistantInvolvements.rating })
    .from(assistantInvolvements)
    .where(eq(assistantInvolvements.id, id))
  return row!
}

describe('a changed rating and the AI outcome', () => {
  it('a change to a low rating takes back a confirmed resolution', async () => {
    const conversationId = await seedConversation()
    const inv = await seedInvolvement(conversationId)
    const submittedAt = new Date()
    await confirmResolutionFromCsat(conversationId, 5, submittedAt)
    expect((await involvement(inv.id)).status).toBe('resolved_confirmed')

    await setRating(conversationId, 1)
    await reconcileResolutionAfterCsatChange(conversationId, 1, submittedAt)
    expect((await involvement(inv.id)).status).toBe('resolved_assumed')
  })

  it('a change back up leaves a taken-back resolution assumed', async () => {
    const conversationId = await seedConversation()
    const inv = await seedInvolvement(conversationId)
    const submittedAt = new Date()
    await confirmResolutionFromCsat(conversationId, 5, submittedAt)
    await setRating(conversationId, 1)
    await reconcileResolutionAfterCsatChange(conversationId, 1, submittedAt)
    await setRating(conversationId, 5)
    await reconcileResolutionAfterCsatChange(conversationId, 5, submittedAt)
    // Confirming again would raise assistant.resolved a second time.
    expect((await involvement(inv.id)).status).toBe('resolved_assumed')
  })

  it('an assumed resolution the rating never confirmed stays assumed on a low change', async () => {
    const conversationId = await seedConversation()
    const inv = await seedInvolvement(conversationId)
    await testDb
      .update(assistantInvolvements)
      .set({ status: 'resolved_assumed', endedAt: new Date() })
      .where(eq(assistantInvolvements.id, inv.id))
    await reconcileResolutionAfterCsatChange(conversationId, 1, new Date())
    expect((await involvement(inv.id)).status).toBe('resolved_assumed')
  })

  it('a late confirm from the first rating does not undo a change to a low one', async () => {
    // First rating 5, changed to 2 before the queued confirm ran: the queued
    // job still carries the 5, but the rating on file is what counts.
    const conversationId = await seedConversation(2)
    const inv = await seedInvolvement(conversationId)
    await confirmResolutionFromCsat(conversationId, 5, new Date())
    expect((await involvement(inv.id)).status).toBe('active')
  })

  it('a change to a high rating confirms, as a first high rating would', async () => {
    const conversationId = await seedConversation()
    const inv = await seedInvolvement(conversationId)
    const submittedAt = new Date()
    await confirmResolutionFromCsat(conversationId, 2, submittedAt)
    expect((await involvement(inv.id)).status).toBe('active')

    await reconcileResolutionAfterCsatChange(conversationId, 4, submittedAt)
    expect((await involvement(inv.id)).status).toBe('resolved_confirmed')
  })

  it('a change between low ratings leaves an active involvement active', async () => {
    const conversationId = await seedConversation()
    const inv = await seedInvolvement(conversationId)
    await reconcileResolutionAfterCsatChange(conversationId, 1, new Date())
    expect((await involvement(inv.id)).status).toBe('active')
  })
})

describe('a confirmation without a retained submission event', () => {
  for (const scenario of [
    'same answer',
    'later question',
    'later answer',
    'different survey',
  ] as const) {
    it(scenario, async () => {
      const chat = await seedConversation(5)
      const session = await seedInvolvement(chat)
      const submittedAt = new Date()
      const later = new Date(submittedAt.getTime() + 1000)
      const [conversation] = await testDb
        .update(conversations)
        .set({
          csatSubmittedAt: scenario === 'different survey' ? later : submittedAt,
        })
        .where(eq(conversations.id, chat))
        .returning()
      if (scenario === 'later question' || scenario === 'later answer') {
        const visitor = scenario === 'later question'
        await testDb.insert(conversationMessages).values({
          conversationId: chat,
          principalId: visitor
            ? conversation.visitorPrincipalId
            : (await ensureAssistantPrincipal(testDb)).id,
          senderType: visitor ? 'visitor' : 'agent',
          content: visitor ? 'And the second charge?' : 'Your second charge was refunded.',
          isInternal: false,
          createdAt: later,
        })
      }
      await confirmResolutionFromCsat(chat, 5, submittedAt)
      expect((await involvement(session.id)).status).toBe(
        scenario === 'same answer' ? 'resolved_confirmed' : 'active'
      )
    })
  }
})

describe('the count saved with the original survey', () => {
  it.each([
    ['a visible answer that finished reporting late', 1, 'resolved_confirmed'],
    ['a zero count followed by a reply', 0, 'active'],
    ['a decreased count', 2, 'active'],
    ['a malformed count', '1', 'active'],
    ['an older event without the count', undefined, 'resolved_confirmed'],
  ] as const)('%s', async (_, saved, expected) => {
    const chat = await seedConversation(5)
    const session = await seedInvolvement(chat)
    const assistant = await ensureAssistantPrincipal(testDb)
    const submittedAt = new Date()
    await testDb
      .update(conversations)
      .set({ csatSubmittedAt: submittedAt })
      .where(eq(conversations.id, chat))
    await testDb.insert(conversationMessages).values({
      conversationId: chat,
      principalId: assistant.id,
      senderType: 'agent',
      content: 'I refunded your subscription.',
      isInternal: false,
      createdAt: new Date(submittedAt.getTime() - 1000),
    })
    await testDb.insert(events).values({
      eventId: createId('event'),
      entityType: 'conversation',
      entityId: chat,
      type: 'conversation.csat_submitted',
      actorType: 'user',
      payload: { submittedAt: submittedAt.toISOString() },
      context: saved === undefined ? {} : { surveyMessageCount: saved },
    })
    if (saved === 1) {
      // The assistant sets its reporting clock separately after the message.
      await testDb
        .update(assistantInvolvements)
        .set({ lastAssistantAnswerAt: new Date(submittedAt.getTime() + 1000) })
        .where(eq(assistantInvolvements.id, session.id))
    }
    await confirmResolutionFromCsat(chat, 5, submittedAt)
    expect((await involvement(session.id)).status).toBe(expected)
  })
})

describe('the rating mirrored onto the involvement', () => {
  it('is the one on file, even when a late call carries an older rating', async () => {
    const conversationId = await seedConversation(1)
    const inv = await seedInvolvement(conversationId)
    const assistant = await ensureAssistantPrincipal(testDb)
    await testDb.insert(conversationMessages).values({
      conversationId,
      principalId: assistant.id,
      senderType: 'agent',
      content: 'Here is how to fix it',
      isInternal: false,
    })

    // The first submission's attribution lands after the change to 1.
    await attributeCsatIfLastHandler(conversationId, 5)

    expect((await involvement(inv.id)).rating).toBe(1)
  })
})
