import { assert, describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { safeFetch } from '@/lib/server/content/ssrf-guard'
import {
  conversationMessages,
  conversations,
  eq,
  events,
  hookDeliveries,
  jobQueue,
  principal,
  sql,
  webhooks,
} from '@/lib/server/db'
import { snoozedSpans } from '@/lib/server/domains/sla/sla.pause-history'
import { conversationStatusChanged } from '../catalogue/conversation'
import { emit, emitTogether } from '../emit'
import { EVENT_DISPATCH_QUEUE } from '../event-dispatch-queue'
import { webhookHook } from '../handlers/webhook'
import { toLegacyEvent } from '../to-legacy-event'
import { hydrateEvent } from '../outbox'
import { webhookResolver } from '../resolvers/webhook.resolver'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@/lib/server/content/ssrf-guard', () => ({ safeFetch: vi.fn(async () => new Response()) }))
vi.mock('@/lib/server/domains/webhooks/encryption', () => ({ decryptWebhookSecret: () => 'test' }))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', () => ({
  isFeaturePaused: async () => false,
}))

const fixture = await createDbTestFixture()
afterAll(fixture.close)

describe.skipIf(!fixture.available)('webhook subscription time', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)

  it('ends the SLA pause when a visitor reply waited for the snooze to finish', async () => {
    const [visitor] = await testDb
      .insert(principal)
      .values({ role: 'member', type: 'anonymous', createdAt: new Date() })
      .returning()
    const [chat] = await testDb
      .insert(conversations)
      .values({ visitorPrincipalId: visitor.id, channel: 'messenger' })
      .returning()
    await testDb
      .update(conversations)
      .set({ status: 'snoozed' })
      .where(eq(conversations.id, chat.id))
    // The reply starts in a later millisecond, then waits on the locked conversation.
    const [reply] = await testDb
      .select({ startedAt: sql<string>`clock_timestamp()::text` })
      .from(sql`pg_sleep(0.002)`)
    await emit(testDb, conversationStatusChanged, {
      entityId: chat.id,
      actor: { type: 'system' },
      payload: {
        conversation: {
          id: chat.id,
          status: 'snoozed',
          channel: chat.channel,
          priority: chat.priority,
        },
        previousStatus: 'open',
        newStatus: 'snoozed',
      },
    })
    const [message] = await testDb
      .insert(conversationMessages)
      .values({
        conversationId: chat.id,
        principalId: visitor.id,
        senderType: 'visitor',
        content: 'Hello',
        createdAt: sql`${reply.startedAt}::timestamptz`,
      })
      .returning()
    await testDb.update(conversations).set({ status: 'open' }).where(eq(conversations.id, chat.id))
    expect(await snoozedSpans(chat.id, chat.createdAt)).toEqual([
      { from: chat.createdAt, until: message.createdAt },
    ])
  })

  it.each(['single', 'batch', 'explicit time'])(
    'delivers a close to a mid-transaction subscription and keeps its write time private (%s)',
    async (kind) => {
      const [user] = await testDb
        .insert(principal)
        .values({ role: 'admin', type: 'anonymous', createdAt: new Date() })
        .returning()
      // Model a subscription made while the closing transaction waits for a lock.
      const [hook] = await testDb
        .insert(webhooks)
        .values({
          createdById: user.id,
          url: 'https://hooks.example.invalid/test',
          secret: 'unused',
          events: [conversationStatusChanged.type],
          createdAt: sql`clock_timestamp()`,
        })
        .returning({
          id: webhooks.id,
          afterStart: sql<boolean>`created_at > now()`,
          transactionStart: sql`now()`.mapWith(webhooks.createdAt),
        })
      expect(hook.afterStart).toBe(true)
      const entityId = createId('conversation')
      const occurredAt = kind === 'explicit time' ? new Date('2026-01-01T00:00:00Z') : undefined
      const input = {
        entityId,
        occurredAt,
        actor: { type: 'user' as const, id: user.id },
        payload: {
          conversation: { id: entityId, status: 'closed', channel: 'chat', priority: 'normal' },
          previousStatus: 'open',
          newStatus: 'closed',
        },
      }
      if (kind === 'single') await emit(testDb, conversationStatusChanged, input)
      else
        await testDb.transaction((tx) =>
          emitTogether(tx, [{ def: conversationStatusChanged, input }])
        )
      const [row] = await testDb.select().from(events).where(eq(events.entityId, entityId))
      const event = hydrateEvent(row)
      const targets = await webhookResolver.resolve(event)
      expect.soft(targets.map((t) => t.deliveryKey)).toContain(hook.id)
      const legacy = toLegacyEvent(event)
      vi.mocked(safeFetch).mockClear()
      await webhookHook.run(legacy, {}, { webhookId: hook.id })
      const body = vi.mocked(safeFetch).mock.calls[0]?.[1]?.body
      assert(body, 'expected a webhook delivery')
      const timestamp = (occurredAt ?? hook.transactionStart).toISOString()
      expect.soft(legacy).toEqual({
        id: row.eventId,
        type: row.type,
        timestamp,
        actor: { type: 'user', principalId: user.id },
        data: input.payload,
      })
      expect.soft(JSON.parse(body)).toEqual({
        id: row.eventId,
        type: row.type,
        createdAt: timestamp,
        data: input.payload,
      })
      const [dispatch] = await testDb
        .select({ jobId: jobQueue.jobId })
        .from(jobQueue)
        .where(eq(jobQueue.dedupeKey, `${EVENT_DISPATCH_QUEUE}:${row.eventId}`))
      expect(row.context).toMatchObject({
        writtenAt: expect.any(String),
        dispatchJobId: dispatch.jobId,
      })
    }
  )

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
      const deliver = async () => {
        await webhookHook.run(toLegacyEvent(event), {}, { webhookId: hook.id })
        return (await testDb.query.webhooks.findFirst({ where: eq(webhooks.id, hook.id) }))
          ?.lastTriggeredAt
      }
      if (kind === 'outbox') {
        expect(await deliver()).toBeNull()
        const jobId = event.eventId + ':webhook:' + hook.id
        const retry = () =>
          webhookHook.run(toLegacyEvent(event), {}, { webhookId: hook.id }, { jobId })
        await testDb.update(webhooks).set({ status: 'disabled' }).where(eq(webhooks.id, hook.id))
        expect.soft(await retry()).toEqual({ success: true })
        // An older worker may have recorded a failure before losing the job.
        await testDb
          .insert(hookDeliveries)
          .values({ jobId, hookType: 'webhook', outcome: 'failed' })
        expect(await retry()).toEqual({ success: true })
      }
      await testDb
        .update(webhooks)
        .set({ status: 'active', createdAt: sql`created_at - interval '2 microseconds'` })
        .where(eq(webhooks.id, hook.id))
      expect(await matches()).toBe(true)
      if (kind === 'outbox') expect(await deliver()).toBeInstanceOf(Date)
      await testDb.update(webhooks).set({ deletedAt: new Date() }).where(eq(webhooks.id, hook.id))
      expect(await matches()).toBe(false)
    })
  }
})
