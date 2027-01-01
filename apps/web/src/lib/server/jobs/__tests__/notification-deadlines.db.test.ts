import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { seedConversation, seedTicket } from '@/lib/server/__tests__/scope-seed'
import {
  changelogEntries,
  conversations,
  eq,
  events,
  ticketConversations,
  tickets,
} from '@/lib/server/db'
import { reconcileChangelogNotifications } from '@/lib/server/domains/changelog/changelog.service'
import { createSlaPolicy } from '@/lib/server/domains/sla/sla-policy.service'
import { sweepOverdueSlaBreaches } from '@/lib/server/domains/sla/sla.sweep'
import {
  SLA_BREACH_EVENTS_SINCE_KEY,
  sweepSlaTimerTriggers,
} from '@/lib/server/domains/workflows/workflow-sweep'
import { kvDel, kvGet, kvSet } from '@/lib/server/kv/pg-kv'
import { earliestWorkspaceDeadline, queueDeadline } from '../deadlines'
import { JOB_DEFINITIONS } from '../definitions'
import '@/lib/server/domains/sla/sla-breach-sweep-queue'
import '@/lib/server/domains/workflows/workflow-sweep-queue'
import '@/lib/server/events/hook-job'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/changelog/changelog-upkeep', () => ({
  queueChangelogDrafts: vi.fn(),
}))
vi.mock('@/lib/server/domains/changelog/changelog-embedding.service', () => ({
  embedChangelogEntryOnPublish: vi.fn(),
}))

const fixture = await createDbTestFixture()
beforeEach(fixture.begin)
afterEach(fixture.rollback)
afterAll(fixture.close)

async function eventsOfType(type: string) {
  const rows = await testDb
    .select({ payload: events.payload })
    .from(events)
    .where(eq(events.type, type))
  return rows.map((row) => row.payload)
}

describe('workflow sweep deadline', () => {
  beforeEach(async () => {
    await kvSet(SLA_BREACH_EVENTS_SINCE_KEY, new Date(0).toISOString(), 3600)
  })

  it.each([
    ['first_response', 'firstResponseDueAt', 'firstResponseAt'],
    ['next_response', 'nextResponseDueAt', 'nextResponseAt'],
    ['resolution', 'timeToCloseDueAt', 'resolvedAt'],
  ] as const)(
    'keeps a reported %s breach awake until its event commits',
    async (clock, due, settled) => {
      const { conversation } = await seedConversation({})
      const { id } = conversation
      const now = new Date()
      const dueAt = new Date(now.getTime() - 60_000).toISOString()
      const policy = await createSlaPolicy({ name: 'Reply', firstResponseTargetSecs: 60 })
      const stamp = {
        appliedAt: new Date(now.getTime() - 120_000).toISOString(),
        policyId: policy.id,
        [due]: dueAt,
      }
      const set = (fields: Record<string, string>) =>
        testDb
          .update(conversations)
          .set({ slaApplied: { ...stamp, ...fields } })
          .where(eq(conversations.id, id))
      await set({})
      expect(await sweepOverdueSlaBreaches(now, [id])).toEqual({ recorded: 1 })
      expect(await queueDeadline('sla-breach-sweep')).toBeNull()
      expect((await earliestWorkspaceDeadline())?.getTime()).toBeLessThanOrEqual(
        Date.now() + 60_000
      )
      expect((await queueDeadline('workflow-sweep'))?.getTime()).toBeLessThanOrEqual(Date.now())
      await sweepSlaTimerTriggers(now)
      const breached = await eventsOfType('sla.breached')
      expect(breached).toHaveLength(1)
      expect(breached[0]).toMatchObject({ conversationId: id, clock })
      expect(await queueDeadline('workflow-sweep')).toBeNull()

      await set({ [settled]: dueAt })
      expect(await queueDeadline('workflow-sweep')).toBeNull()
      await set({ pausedAt: dueAt })
      expect(await queueDeadline('workflow-sweep')).toBeNull()
      await set({ [due]: new Date(now.getTime() - 86_400_001).toISOString() })
      expect(await queueDeadline('workflow-sweep')).toBeNull()
    }
  )

  it.each([true, false])(
    'keeps a ticket breach awake until marked (customer link %s)',
    async (linked) => {
      const { conversation, visitor } = await seedConversation({})
      const ticket = await seedTicket({
        requester: visitor,
        type: linked ? 'customer' : 'back_office',
      })
      if (linked) {
        await testDb.insert(ticketConversations).values({
          ticketId: ticket.id,
          conversationId: conversation.id,
          ticketType: 'customer',
        })
      }
      const now = new Date()
      const stamp = {
        appliedAt: new Date(now.getTime() - 120_000).toISOString(),
        policyId: createId('sla_policy'),
        timeToResolveDueAt: new Date(now.getTime() - 60_000).toISOString(),
        resolutionBreachedAt: now.toISOString(),
      }
      await testDb
        .update(tickets)
        .set({ slaApplied: stamp, deletedAt: now })
        .where(eq(tickets.id, ticket.id))
      expect(await queueDeadline('workflow-sweep')).toBeNull()
      await testDb.update(tickets).set({ deletedAt: null }).where(eq(tickets.id, ticket.id))
      expect((await earliestWorkspaceDeadline())?.getTime()).toBeLessThanOrEqual(
        Date.now() + 60_000
      )
      expect((await queueDeadline('workflow-sweep'))?.getTime()).toBeLessThanOrEqual(Date.now())
      await sweepSlaTimerTriggers(now)
      expect(await eventsOfType('sla.breached')).toHaveLength(linked ? 1 : 0)
      const [saved] = await testDb.select().from(tickets).where(eq(tickets.id, ticket.id))
      expect(saved.slaApplied).toMatchObject({ resolutionBreachTriggerFiredAt: now.toISOString() })
      expect(await queueDeadline('workflow-sweep')).toBeNull()
    }
  )

  it('respects the first workflow sweep without starting the breach window or gating other work', async () => {
    const { conversation } = await seedConversation({})
    const { id } = conversation
    const now = new Date()
    const dueAt = new Date(now.getTime() - 60_000).toISOString()
    await testDb
      .update(conversations)
      .set({ slaApplied: { firstResponseDueAt: dueAt } })
      .where(eq(conversations.id, id))
    await kvDel(SLA_BREACH_EVENTS_SINCE_KEY)
    expect(await queueDeadline('workflow-sweep')).toBeNull()
    expect(await kvGet(SLA_BREACH_EVENTS_SINCE_KEY)).toBeNull()
    await kvSet(SLA_BREACH_EVENTS_SINCE_KEY, now.toISOString(), 3600)
    expect(await queueDeadline('workflow-sweep')).toBeNull()
    await kvSet(SLA_BREACH_EVENTS_SINCE_KEY, dueAt, 3600)
    expect(await queueDeadline('workflow-sweep')).toBeInstanceOf(Date)
    expect(JOB_DEFINITIONS.find((d) => d.name === 'workflow-sweep')?.cronEnabled).toBeUndefined()
  })
})

it('wakes for a scheduled announcement without a publish job until reconciliation announces it', async () => {
  const id = createId('changelog')
  const publishedAt = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 3_600_000)
  const entry = { title: 'Release', content: 'Offline maps', notifyOnPublish: true, publishedAt }
  await testDb.insert(changelogEntries).values([
    { ...entry, id },
    { ...entry, publishedAt: null },
    { ...entry, publishedAt: new Date(), deletedAt: new Date() },
    { ...entry, publishedAt: new Date(), notifiedAt: new Date() },
    { ...entry, publishedAt: new Date(), notifyOnPublish: null },
    { ...entry, publishedAt: new Date(), notifyOnPublish: false },
  ])
  expect(await earliestWorkspaceDeadline()).toEqual(new Date(publishedAt.getTime() + 60_000))
  expect(await queueDeadline('events')).toEqual(publishedAt)
  const live = new Date(Date.now() - 60_000)
  await testDb
    .update(changelogEntries)
    .set({ publishedAt: live })
    .where(eq(changelogEntries.id, id))
  expect(await queueDeadline('events')).toEqual(live)
  expect(await reconcileChangelogNotifications()).toBe(1)
  expect(await queueDeadline('events')).toBeNull()
  expect(await eventsOfType('changelog.published')).toMatchObject([{ changelog: { id } }])
})
