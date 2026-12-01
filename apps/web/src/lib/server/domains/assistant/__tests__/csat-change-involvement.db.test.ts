/**
 * A changed rating keeps the AI agent's record in step: the involvement's
 * outcome follows the same rule as a first rating (4 or 5 confirms a
 * resolution the agent answered; lower does not), and the rating mirrored
 * onto the involvement is the one on file, whatever order the calls land in.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantInvolvementId, ConversationId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  assistantInvolvements,
  conversationMessages,
  conversations,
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

    await reconcileResolutionAfterCsatChange(conversationId, 1, submittedAt)
    expect((await involvement(inv.id)).status).toBe('resolved_assumed')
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
