/**
 * Real-Postgres proof that both conversation exports (the interactive
 * /api/export/conversations route and the paged archive exporter) keep a
 * thread's messages in a stable order when their timestamps tie. Messages
 * written in one transaction share a created_at, and a sort on that column
 * alone leaves their order to the query plan.
 *
 * Today the (conversation_id, created_at, id) index happens to hand tied rows
 * back in id order, which hides the gap. Each test turns index scans off so
 * the rows come from the heap in the order they were written, the plan a
 * larger table or a changed index can pick on its own.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { conversations, conversationMessages, principal, user, gt, sql } from '@/lib/server/db'
import { conversationsExporter } from '@/lib/server/domains/export/entities/conversations'
import { listConversationsForExport } from '../conversation.export'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: conversationMessages.id }).from(conversationMessages).limit(0)
  },
})

// Later than any real row, so the capped newest-first route export returns
// this thread and the oldest-first archive export has it on its last page.
const CONVERSATION_CREATED_AT = new Date('2999-01-01T00:00:00Z')
const TIED_AT = new Date('2026-01-01T12:00:00Z')

/** One thread whose messages all share a timestamp, inserted newest id first. */
async function seedTiedThread() {
  const userId = createId('user')
  const visitorPrincipalId = createId('principal')
  await testDb.insert(user).values({ id: userId, name: 'Export visitor' })
  await testDb
    .insert(principal)
    .values({ id: visitorPrincipalId, userId, role: 'user', createdAt: new Date() })

  const conversationId = createId('conversation')
  await testDb.insert(conversations).values({
    id: conversationId,
    visitorPrincipalId,
    channel: 'messenger',
    createdAt: CONVERSATION_CREATED_AT,
  })

  const messageIds = Array.from({ length: 6 }, () => createId('conversation_message')).sort()
  // Reverse id order on disk: with no index to lean on, a sort on created_at
  // alone hands them back this way round.
  for (const id of [...messageIds].reverse()) {
    await testDb.insert(conversationMessages).values({
      id,
      conversationId,
      senderType: 'agent',
      content: `message ${messageIds.indexOf(id) + 1}`,
      createdAt: TIED_AT,
    })
  }
  await testDb.execute(sql`SET LOCAL enable_indexscan = off`)
  await testDb.execute(sql`SET LOCAL enable_indexonlyscan = off`)
  await testDb.execute(sql`SET LOCAL enable_bitmapscan = off`)
  return { conversationId, messageIds }
}

describe('conversation export message order when timestamps tie', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('the route export lists tied messages in id order', async () => {
    const { conversationId, messageIds } = await seedTiedThread()

    const exported = (await listConversationsForExport()).find((c) => c.id === conversationId)

    expect(exported?.messages.map((m) => m.id)).toEqual(messageIds)
  })

  it('the archive export lists tied messages in id order', async () => {
    const { conversationId, messageIds } = await seedTiedThread()
    const [{ later }] = await testDb
      .select({ later: sql<number>`count(*)::int` })
      .from(conversations)
      .where(gt(conversations.createdAt, CONVERSATION_CREATED_AT))
    const [{ total }] = await testDb
      .select({ total: sql<number>`count(*)::int` })
      .from(conversations)

    const page = await conversationsExporter.fetchPage(total - later - 1, 1)

    expect(page.map((c) => c.id)).toEqual([conversationId])
    expect(page[0].messages.map((m) => m.id)).toEqual(messageIds)
  })
})
