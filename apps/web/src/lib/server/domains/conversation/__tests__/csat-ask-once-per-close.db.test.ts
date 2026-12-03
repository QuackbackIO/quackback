/**
 * One rating ask per close. The close email's rating links and a workflow's
 * rating step both ask the customer to rate; whichever asks first during a
 * close wins, and the other stays quiet. Both claim the same per-close mark
 * under the conversation row lock, so the order they run in decides nothing
 * but who asks.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ConversationId, type PrincipalId } from '@quackback/ids'
import { createDbTestFixture, testDb as db } from '@/lib/server/__tests__/db-test-fixture'
import { conversations, emailLog, principal, eq } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import { claimCloseEmailRatingAsk, mayAskForCsat, releaseRatingAsk } from '../csat-request.service'

const fixture = await createDbTestFixture()

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
})
afterEach(fixture.rollback)
afterAll(fixture.close)

async function closedConversation(): Promise<ConversationId> {
  const principalId = createId('principal') as PrincipalId
  await db
    .insert(principal)
    .values({ id: principalId, type: 'anonymous', role: 'user', createdAt: new Date() })
  const [conv] = await db
    .insert(conversations)
    .values({
      visitorPrincipalId: principalId,
      channel: 'email',
      status: 'closed',
      resolvedAt: new Date(),
    })
    .returning()
  return conv!.id as ConversationId
}

/** The workflow's ask, as the rating step runs it: on a transaction that holds the row. */
function workflowMayAsk(conversationId: ConversationId): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .for('update')
    return mayAskForCsat(conversationId)(tx)
  })
}

async function closeAgain(conversationId: ConversationId) {
  await db
    .update(conversations)
    .set({ resolvedAt: new Date(Date.now() + 60_000) })
    .where(eq(conversations.id, conversationId))
}

describe('one rating ask per close', () => {
  it('the close email asks first: the workflow rating step does not ask', async () => {
    const id = await closedConversation()
    expect(await claimCloseEmailRatingAsk(id)).not.toBeNull()
    expect(await workflowMayAsk(id)).toBe(false)
  })

  it('the workflow rating step asks first: the close email carries no links', async () => {
    const id = await closedConversation()
    expect(await workflowMayAsk(id)).toBe(true)
    expect(await claimCloseEmailRatingAsk(id)).toBeNull()
  })

  it('a second workflow run on the same close (a late event) does not ask again', async () => {
    const id = await closedConversation()
    expect(await workflowMayAsk(id)).toBe(true)
    expect(await workflowMayAsk(id)).toBe(false)
  })

  it('the close email asks once per close, so a later close may ask again', async () => {
    const id = await closedConversation()
    expect(await claimCloseEmailRatingAsk(id)).not.toBeNull()
    expect(await claimCloseEmailRatingAsk(id)).toBeNull()
    await closeAgain(id)
    expect(await claimCloseEmailRatingAsk(id)).not.toBeNull()
  })

  it('a close email that did not go out gives the ask back', async () => {
    const id = await closedConversation()
    const claim = await claimCloseEmailRatingAsk(id)
    expect(claim).not.toBeNull()
    await releaseRatingAsk(claim!)
    expect(await workflowMayAsk(id)).toBe(true)
  })

  it('the close email never asks on a rated conversation, or after a rating email', async () => {
    const rated = await closedConversation()
    await db
      .update(conversations)
      .set({ csatRating: 4, csatSubmittedAt: new Date() })
      .where(eq(conversations.id, rated))
    expect(await claimCloseEmailRatingAsk(rated)).toBeNull()

    const emailed = await closedConversation()
    await db.insert(emailLog).values({
      direction: 'outbound',
      emailType: 'CsatRequestEmail',
      address: 'someone@example.com',
      status: 'sent',
      conversationId: emailed,
    })
    expect(await claimCloseEmailRatingAsk(emailed)).toBeNull()
  })

  it('an open conversation is never asked by the close email', async () => {
    const id = await closedConversation()
    await db.update(conversations).set({ status: 'open' }).where(eq(conversations.id, id))
    expect(await claimCloseEmailRatingAsk(id)).toBeNull()
  })
})
