import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, events, principal, sql, webhooks } from '@/lib/server/db'
import { hydrateEvent } from '../outbox'
import { webhookResolver } from '../resolvers/webhook.resolver'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const fixture = await createDbTestFixture()
afterAll(fixture.close)

describe.skipIf(!fixture.available)('webhook subscription time', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  for (const kind of ['outbox', 'legacy'] as const) {
    it('only filters outbox events older than the subscription (' + kind + ')', async () => {
      const [user] = await testDb
        .insert(principal)
        .values({ role: 'admin', type: 'anonymous', createdAt: new Date() })
        .returning()
      const [row] = await testDb
        .insert(events)
        .values({
          eventId: createId('event'),
          entityType: 'conversation',
          entityId: createId('conversation'),
          type: 'conversation.status_changed',
          actorType: 'user',
          payload: {},
          occurredAt: sql`'2026-06-01 09:00:00.000501+00'::timestamptz`,
        })
        .returning()
      const event = hydrateEvent(row)
      if (kind === 'legacy') event.seq = 0n
      const [hook] = await testDb
        .insert(webhooks)
        .values({
          createdById: user.id,
          url: 'https://hooks.example.invalid/test',
          secret: 'unused',
          events: [],
          createdAt: sql`(select occurred_at from events where id=${row.id})`,
        })
        .returning()
      // The subscription already existed at that instant. Preserve the current
      // selection, even if the subscribed event types have since changed.
      const matches = async () =>
        (await webhookResolver.resolve(event)).some((t) => t.deliveryKey === hook.id)
      expect(await matches()).toBe(false)
      await testDb
        .update(webhooks)
        .set({ events: [event.type] })
        .where(eq(webhooks.id, hook.id))
      expect(await matches()).toBe(true)
      await testDb
        .update(webhooks)
        .set({ createdAt: sql`created_at + interval '1 microsecond'` })
        .where(eq(webhooks.id, hook.id))
      expect(await matches()).toBe(kind === 'legacy')
      await testDb
        .update(webhooks)
        .set({ createdAt: sql`created_at - interval '2 microseconds'` })
        .where(eq(webhooks.id, hook.id))
      expect(await matches()).toBe(true)
      await testDb.update(webhooks).set({ deletedAt: new Date() }).where(eq(webhooks.id, hook.id))
      expect(await matches()).toBe(false)
    })
  }
})
