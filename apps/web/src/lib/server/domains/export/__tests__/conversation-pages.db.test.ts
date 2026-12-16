import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { conversations, conversationMessages, principal, user, lt, sql } from '@/lib/server/db'
import { conversationsExporter } from '../entities/conversations'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: conversationMessages.id }).from(conversationMessages).limit(0)
  },
})

describe('conversation archive pages', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('exports every tied thread once and keeps its live messages in chronological order', async () => {
    const visitorPrincipalId = createId('principal')
    const userId = createId('user')
    const email = userId + '@example.test'
    await testDb.insert(user).values({ id: userId, name: 'Export visitor', email })
    await testDb
      .insert(principal)
      .values({ id: visitorPrincipalId, userId, role: 'user', createdAt: new Date() })

    const createdAt = new Date('1920-01-01T12:30:00Z')
    const [{ offset }] = await testDb
      .select({ offset: sql<number>`count(*)::int` })
      .from(conversations)
      .where(lt(conversations.createdAt, createdAt))
    const ids = Array.from({ length: 5 }, () => createId('conversation'))
      .sort()
      .reverse()
    await testDb.insert(conversations).values(
      [...ids].reverse().map((id) => ({
        id,
        visitorPrincipalId,
        channel: 'messenger' as const,
        createdAt,
      }))
    )
    const thread = { conversationId: ids[2], senderType: 'agent' as const }
    await testDb.insert(conversationMessages).values([
      { ...thread, content: 'Later', isInternal: true, createdAt: new Date('2026-01-02') },
      { ...thread, content: 'Removed', deletedAt: new Date() },
      { ...thread, content: 'Earlier', createdAt: new Date('2026-01-01') },
    ])

    const pages = [
      ...(await conversationsExporter.fetchPage(offset, 2)),
      ...(await conversationsExporter.fetchPage(offset + 2, 2)),
      ...(await conversationsExporter.fetchPage(offset + 4, 1)),
    ]
    expect(pages.map((c) => c.id)).toEqual(ids)
    expect(pages.map((c) => c.messages.length)).toEqual([0, 0, 2, 0, 0])
    const exported = JSON.parse(conversationsExporter.serialize(pages[2]))
    expect(exported.visitorEmail).toBe(email)
    expect(exported.messages).toEqual([
      expect.objectContaining({ content: 'Earlier', isInternal: false }),
      expect.objectContaining({ content: 'Later', isInternal: true }),
    ])
  })
})
