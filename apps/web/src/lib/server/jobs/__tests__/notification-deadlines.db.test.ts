import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { seedConversation, seedPerson, seedTicket } from '@/lib/server/__tests__/scope-seed'
import {
  changelogEntries,
  conversationMessages,
  conversations,
  eq,
  events,
  sql,
  ticketConversations,
  tickets,
  workflows,
} from '@/lib/server/db'
import { reconcileChangelogNotifications } from '@/lib/server/domains/changelog/changelog.service'
import { syncConversationMessageMentions } from '@/lib/server/domains/conversation/sync-conversation-mentions'
import { createSlaPolicy } from '@/lib/server/domains/sla/sla-policy.service'
import { sweepOverdueSlaBreaches } from '@/lib/server/domains/sla/sla.sweep'
import {
  SLA_BREACH_EVENTS_SINCE_KEY,
  sweepSlaTimerTriggers,
} from '@/lib/server/domains/workflows/workflow-sweep'
import { kvDel, kvGet, kvSet } from '@/lib/server/kv/pg-kv'
import {
  clockWakeLeadMs,
  earliestWorkspaceDeadline,
  queueDeadline,
  withinWakeLead,
} from '../deadlines'
import { JOB_DEFINITIONS } from '../definitions'
import '@/lib/server/domains/sla/sla-breach-sweep-queue'
import { workflowSlaDeadlineSql } from '@/lib/server/domains/workflows/workflow-sweep-queue'
import '@/lib/server/events/hook-job'
import { createOwnDatabase, dropOwnDatabase, OWN_DATABASE_TIMEOUT_MS } from './own-database'

// The deadlines and sweeps read whole tables, so this suite has a database of its own.
const own = await vi.hoisted(async () => {
  const { claimOwnDatabase } = await import('./own-database')
  const own = claimOwnDatabase('test_deadlines')
  // The transaction fixture reads the test database's address from here.
  process.env.TEST_DATABASE_URL = own.url
  return own
})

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

await createOwnDatabase(own)
const fixture = await createDbTestFixture()
beforeEach(fixture.begin)
afterEach(fixture.rollback)
afterAll(async () => {
  await fixture.close()
  await dropOwnDatabase(own)
}, OWN_DATABASE_TIMEOUT_MS)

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

  it('can read both warning and breach clocks on the unsettled indexes', async () => {
    await testDb.execute(sql`SET LOCAL enable_seqscan = off`)
    const plan = await testDb.execute(
      sql`EXPLAIN (FORMAT JSON) ${workflowSlaDeadlineSql(new Date())}`
    )
    expect(JSON.stringify(plan)).toContain('conversations_sla_unsettled_idx')
    expect(JSON.stringify(plan)).toContain('tickets_sla_unsettled_idx')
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
      }
      await testDb
        .update(tickets)
        .set({ slaApplied: stamp, deletedAt: now })
        .where(eq(tickets.id, ticket.id))
      expect(await queueDeadline('workflow-sweep')).toBeNull()
      expect(await earliestWorkspaceDeadline()).toBeNull()
      await testDb
        .update(tickets)
        .set({
          deletedAt: null,
          slaApplied: { ...stamp, resolutionBreachedAt: now.toISOString() },
        })
        .where(eq(tickets.id, ticket.id))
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

  it.each([
    ['firstResponseDueAt', 'firstResponseAt', 'firstResponseBreachedAt'],
    ['nextResponseDueAt', 'nextResponseAt', 'nextResponseBreachedAt'],
    ['timeToCloseDueAt', 'resolvedAt', 'resolutionBreachedAt'],
    ['timeToResolveDueAt', 'resolvedAt', 'resolutionBreachedAt'],
  ] as const)(
    'wakes before the warning for %s and parks until the breach',
    async (due, settled, breached) => {
      const { conversation, visitor } = await seedConversation({})
      const ticket = due === 'timeToResolveDueAt' ? await seedTicket({ requester: visitor }) : null
      const now = Date.now()
      const minute = 60_000
      const warning = now + 10 * minute
      const deadline = warning + 30 * minute
      const stamp = {
        policyId: createId('sla_policy'),
        appliedAt: new Date(now - minute).toISOString(),
        [due]: new Date(deadline).toISOString(),
      }
      const set = (fields: Record<string, string>) => {
        const slaApplied = { ...stamp, ...fields }
        return ticket
          ? testDb.update(tickets).set({ slaApplied }).where(eq(tickets.id, ticket.id))
          : testDb
              .update(conversations)
              .set({ slaApplied })
              .where(eq(conversations.id, conversation.id))
      }
      await kvDel(SLA_BREACH_EVENTS_SINCE_KEY)
      await set({})
      expect(await queueDeadline('workflow-sweep')).toEqual(new Date(deadline - 15 * minute))
      await testDb.insert(workflows).values({
        name: 'Early reply warning',
        class: 'background',
        status: 'live',
        triggerType: 'sla.approaching_breach',
        triggerSettings: { breachLeadMinutes: 30 },
      })
      expect(await queueDeadline('workflow-sweep')).toEqual(new Date(warning))
      const wake = await earliestWorkspaceDeadline()
      expect(withinWakeLead(wake!.getTime(), warning - 2 * minute, clockWakeLeadMs(minute))).toBe(
        true
      )
      expect(await kvGet(SLA_BREACH_EVENTS_SINCE_KEY)).toBeNull()
      await sweepSlaTimerTriggers(new Date(warning))
      expect(await eventsOfType('sla.approaching_breach')).toHaveLength(ticket ? 0 : 1)
      expect(await queueDeadline('workflow-sweep')).toBeNull()
      expect(await queueDeadline('sla-breach-sweep')).toEqual(new Date(deadline))
      const next = await earliestWorkspaceDeadline()
      expect(withinWakeLead(next!.getTime(), warning + minute, clockWakeLeadMs(minute))).toBe(false)

      const at = new Date(now).toISOString()
      for (const field of [settled, breached, 'pausedAt']) {
        await set({ [field]: at })
        expect(await earliestWorkspaceDeadline()).toBeNull()
      }
      await set({ [due]: new Date(now + minute).toISOString() })
      const inside = await queueDeadline('workflow-sweep')
      expect(inside?.getTime()).toBeGreaterThanOrEqual(now)
      expect(inside?.getTime()).toBeLessThanOrEqual(Date.now())
      if (ticket) {
        await testDb.update(tickets).set({ deletedAt: new Date() }).where(eq(tickets.id, ticket.id))
        expect(await earliestWorkspaceDeadline()).toBeNull()
      }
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
  const preview = 'a'.repeat(199) + '🦆'
  const entry = { title: 'Release', content: preview + ' more', notifyOnPublish: true, publishedAt }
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
  expect(await eventsOfType('changelog.published')).toMatchObject([
    { changelog: { id, contentPreview: preview } },
  ])
})

it('stops waking after 24 hours but still reconciles an old announcement when awake', async () => {
  await testDb.insert(changelogEntries).values({
    title: 'Release',
    content: 'Maps',
    publishedAt: new Date(Date.now() - 24 * 3_600_000 - 1),
    notifyOnPublish: true,
  })
  expect(await queueDeadline('events')).toBeNull()
  expect(await reconcileChangelogNotifications()).toBe(1)
  expect(await eventsOfType('changelog.published')).toHaveLength(1)
})

it('stores a note mention even when the preview ends at an emoji', async () => {
  const { conversation } = await seedConversation({})
  const author = await seedPerson('author', 'admin')
  const teammate = await seedPerson('reader', 'admin')
  const prefix = 'a'.repeat(136) + '🦆'
  const content = prefix + ' more'
  const [message] = await testDb
    .insert(conversationMessages)
    .values({
      conversationId: conversation.id,
      principalId: author.id,
      senderType: 'agent',
      isInternal: true,
      content,
    })
    .returning()
  await syncConversationMessageMentions({
    conversationMessageId: message.id,
    conversationId: conversation.id,
    authorPrincipalId: author.id,
    authorName: 'Author',
    mentionedIds: new Set([teammate.id]),
    content,
    contentJson: null,
  })
  expect(await eventsOfType('conversation.note_mentioned')).toMatchObject([
    { preview: prefix + '...' },
  ])
})
