/**
 * SLA warning and breach events fire whether or not any workflow listens
 * (SLA-23). The events feed the SLA emails and the `sla.approaching_breach` /
 * `sla.breached` webhooks as well as workflows, so the 5-minute timer sweep
 * must scan and dispatch on every tick, using DEFAULT_BREACH_LEAD_MINUTES as
 * the warning lead unless a live workflow asks for a wider one.
 *
 * Runs the REAL scan (sla.sweep.ts), the REAL dispatch pipeline (dispatch.ts ->
 * process.ts -> outbox-dispatch.ts -> emit.ts) and the REAL fire-once claim on
 * a rolled-back database, and asserts on the durable `events` rows the
 * pipeline writes: the same rows the webhook relay, the email reaction and the
 * workflow reaction all read.
 */
import { randomUUID } from 'node:crypto'
import type { SlaApproachingBreachEvent } from '@/lib/server/events/types'
import { slaWarningSkipReason } from '@/lib/server/domains/sla/sla-warning-clock'
import { planWarnings, dueWarnings } from '../workflow-sla-warning'
import { claimedDispatch } from './dispatch-fixture'
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createId, type PrincipalId, type UserId, type ConversationId } from '@quackback/ids'

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { conversations, events, user, principal, workflows, eq, and, sql } from '@/lib/server/db'
import type { WorkflowGraph } from '@/lib/shared/workflows/graph'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: vi.fn(async () => ({ enabled: false, timezone: 'UTC', intervals: [] })),
}))

import { createSlaPolicy } from '@/lib/server/domains/sla/sla-policy.service'
import {
  claimSlaTimerTriggerMarker,
  sweepApproachingSlaBreaches,
} from '@/lib/server/domains/sla/sla.sweep'
import { applySlaToConversation } from '@/lib/server/domains/sla/sla.service'
import { createWorkflow, setWorkflowStatus } from '../workflow.service'
import { kvDel, kvSet } from '@/lib/server/kv/pg-kv'
import { SLA_BREACH_EVENTS_SINCE_KEY, sweepSlaTimerTriggers } from '../workflow-sweep'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: conversations.id }).from(conversations).limit(0)
    await db.select({ id: events.id }).from(events).limit(0)
    await db.select({ id: workflows.id }).from(workflows).limit(0)
  },
})
afterAll(() => fixture.close())

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
const emptyGraph: WorkflowGraph = { nodes: [], edges: [] }

function warningEvent(conversationId: ConversationId): SlaApproachingBreachEvent {
  return {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    actor: { type: 'service' },
    type: 'sla.approaching_breach',
    data: {
      conversationId,
      conversation: { id: conversationId, status: 'open', channel: 'messenger', priority: 'none' },
      clock: 'first_response',
      dueAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    },
  }
}

async function seedConversation(): Promise<ConversationId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: `Visitor-${suffix()}` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'member', type: 'user', createdAt: new Date() })
  const [row] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: principalId, channel: 'messenger' })
    .returning()
  return row.id
}

/** A conversation under a one-hour first-response SLA applied at 10:00, so
 *  its first-response clock is due at 11:00. */
async function seedDueAtEleven(): Promise<ConversationId> {
  const conversationId = await seedConversation()
  const policy = await createSlaPolicy({ name: `FR ${suffix()}`, firstResponseTargetSecs: 3600 })
  await applySlaToConversation(conversationId, policy.id, new Date('2026-01-05T10:00:00Z'))
  return conversationId
}

async function seedLiveWorkflow(triggerType: string, triggerSettings: Record<string, unknown>) {
  const wf = await createWorkflow({
    name: `sla always test ${suffix()}`,
    class: 'background',
    triggerType,
    triggerSettings,
    graph: emptyGraph,
  })
  return setWorkflowStatus(wf.id, 'live')
}

/** The durable events the dispatch pipeline wrote for one conversation. */
async function slaEventsFor(conversationId: ConversationId, type: string) {
  return testDb
    .select({ type: events.type, payload: events.payload })
    .from(events)
    .where(
      and(eq(events.type, type), sql`${events.payload} ->> 'conversationId' = ${conversationId}`)
    )
}

describe.skipIf(!fixture.available)('SLA timer events fire without a workflow (real DB)', () => {
  // A workspace long past its first tick on this build: breaches fire as they
  // happen. The first tick itself is covered below.
  beforeEach(async () => {
    await fixture.begin()
    await kvSet(SLA_BREACH_EVENTS_SINCE_KEY, '2025-01-01T00:00:00.000Z', 3600)
  })
  afterEach(fixture.rollback)

  it('keeps the original groups if the dispatch resumes after another lead passes', async () => {
    const chat = await seedConversation()
    const event = warningEvent(chat)
    const rules = await Promise.all(
      [60, 15, 5, 5].map((breachLeadMinutes) => seedLiveWorkflow(event.type, { breachLeadMinutes }))
    )
    const at = Date.parse(event.data.dueAt) - 15 * 60_000
    const { ready, timers } = planWarnings(event, rules, at)
    expect(ready).toEqual({ [rules[0].id]: 60, [rules[1].id]: 15 })
    expect(timers).toHaveLength(1)
    expect(timers[0]).toMatchObject({
      queue: 'workflow-sla-warning',
      runAt: new Date(Date.parse(event.data.dueAt) - 5 * 60_000),
      payload: { progress: { warningLeads: { [rules[2].id]: 5, [rules[3].id]: 5 } } },
    })

    const read = await claimedDispatch()
    const stale = await read(randomUUID())
    await expect(stale.scheduleWarnings(ready, timers)).rejects.toThrow('lease lost')
    expect((await read()).previous.warningLeads).toBeUndefined()
    await (await read()).scheduleWarnings(ready, timers)

    // The clock could already have advanced through the next threshold.
    // The first job must continue to exclude the later pair.
    expect(await dueWarnings(event, rules, await read())).toEqual(rules.slice(0, 2))
    // A changed lead cannot adopt a job scheduled for an older lead.
    const updated = { ...rules[0], triggerSettings: { breachLeadMinutes: 2 } }
    expect(await dueWarnings(event, [updated], await read())).toEqual([])
  })

  it.each([
    ['first_response', 'firstResponseDueAt', 'firstResponseAt', 'firstResponseBreachedAt'],
    ['next_response', 'nextResponseDueAt', 'nextResponseAt', 'nextResponseBreachedAt'],
    ['resolution', 'timeToCloseDueAt', 'resolvedAt', 'resolutionBreachedAt'],
  ] as const)(
    'rechecks the exact %s cycle before starting a workflow',
    async (clock, deadline, settlement, breach) => {
      const id = await seedConversation()
      const event = warningEvent(id)
      event.data.clock = clock
      const check = async (fields: Record<string, string>) => {
        const stamp = { appliedAt: event.timestamp, [deadline]: event.data.dueAt, ...fields }
        await testDb
          .update(conversations)
          .set({ slaApplied: stamp })
          .where(eq(conversations.id, id))
        return testDb.transaction((tx) => slaWarningSkipReason(tx, event))
      }
      expect(await check({})).toBeNull()
      expect(await check({ [settlement]: event.timestamp })).toBe('sla_settled')
      expect(await check({ [breach]: event.timestamp })).toBe('sla_expired')
      expect(await check({ pausedAt: event.timestamp })).toBe('sla_paused')
      expect(await check({ [deadline]: new Date(Date.now() + 60000).toISOString() })).toBe(
        'sla_changed'
      )
      if (clock === 'next_response') {
        expect(
          await check({ nextResponseCycleAt: new Date(Date.now() + 1000).toISOString() })
        ).toBe('sla_changed')
      }
      event.data.dueAt = new Date(Date.now() - 1).toISOString()
      expect(await check({})).toBe('sla_expired')
    }
  )

  it('fires the warning once at the default 15-minute lead when no workflow listens', async () => {
    const conversationId = await seedDueAtEleven()

    // 10:40 is 20 minutes out: outside the default lead.
    await sweepSlaTimerTriggers(new Date('2026-01-05T10:40:00Z'))
    expect(await slaEventsFor(conversationId, 'sla.approaching_breach')).toHaveLength(0)

    // 10:50 is 10 minutes out: inside it.
    await sweepSlaTimerTriggers(new Date('2026-01-05T10:50:00Z'))
    const warned = await slaEventsFor(conversationId, 'sla.approaching_breach')
    expect(warned).toHaveLength(1)
    expect(warned[0].payload).toMatchObject({
      conversationId,
      clock: 'first_response',
      dueAt: '2026-01-05T11:00:00.000Z',
    })

    // Later ticks inside the window never fire it again.
    await sweepSlaTimerTriggers(new Date('2026-01-05T10:55:00Z'))
    expect(await slaEventsFor(conversationId, 'sla.approaching_breach')).toHaveLength(1)
  })

  it('retries a conversation warning after a different unique constraint fails', async () => {
    const id = await seedDueAtEleven()
    const at = new Date('2026-01-05T10:50:00Z')
    const outbox = await import('@/lib/server/events/outbox-dispatch')
    const write = vi.spyOn(outbox, 'writeEventToOutbox').mockRejectedValueOnce(
      Object.assign(new Error('unrelated conflict'), {
        code: '23505',
        constraint_name: 'other_unique_key',
      })
    )
    try {
      await sweepSlaTimerTriggers(at)
      expect(write).toHaveBeenCalledTimes(1)
    } finally {
      write.mockRestore()
    }
    const [row] = await testDb
      .select({
        marker: sql<string | null>`${conversations.slaApplied}->>'firstResponseWarningFiredAt'`,
      })
      .from(conversations)
      .where(eq(conversations.id, id))
    expect(row.marker).toBeNull()
    expect(await slaEventsFor(id, 'sla.approaching_breach')).toHaveLength(0)
    await sweepSlaTimerTriggers(at)
    expect(await slaEventsFor(id, 'sla.approaching_breach')).toHaveLength(1)
  })

  it('recovers a missing marker when the warning event was already committed', async () => {
    const id = await seedDueAtEleven()
    const at = new Date('2026-01-05T10:50:00Z')
    await sweepSlaTimerTriggers(at)
    expect(await slaEventsFor(id, 'sla.approaching_breach')).toHaveLength(1)
    // Simulate a pre-upgrade stop between the event and the marker.
    await testDb
      .update(conversations)
      .set({ slaApplied: sql`${conversations.slaApplied} - 'firstResponseWarningFiredAt'` })
      .where(eq(conversations.id, id))
    await sweepSlaTimerTriggers(at)
    const [row] = await testDb
      .select({ marker: sql<string>`${conversations.slaApplied}->>'firstResponseWarningFiredAt'` })
      .from(conversations)
      .where(eq(conversations.id, id))
    expect(row.marker).toBe(at.toISOString())
    expect(await slaEventsFor(id, 'sla.approaching_breach')).toHaveLength(1)
  })

  for (const previous of [null, '2026-01-05T10:10:00.000Z']) {
    it(`rejects a scan of the previous question at the same deadline (cycle ${previous})`, async () => {
      const id = await seedDueAtEleven()
      const at = new Date('2026-01-05T10:50:00Z')
      const ask = (cycle: string | null) =>
        testDb
          .update(conversations)
          .set({
            slaApplied: sql`${conversations.slaApplied} || ${JSON.stringify({
              firstResponseAt: '2026-01-05T10:06:00.000Z',
              nextResponseCycleAt: cycle,
              nextResponseDueAt: '2026-01-05T11:00:00.000Z',
            })}::jsonb`,
          })
          .where(eq(conversations.id, id))

      await ask(previous)
      const [stale] = await sweepApproachingSlaBreaches(15, at)
      expect(stale.clock).toBe('next_response')
      await ask('2026-01-05T10:22:00.000Z')
      expect(await claimSlaTimerTriggerMarker(stale, 'warning', at)).toBe(false)
      await sweepSlaTimerTriggers(at)
      expect(await slaEventsFor(id, 'sla.approaching_breach')).toHaveLength(1)
    })
  }

  it('rolls back the marker on a failed replacement and reuses a committed retry', async () => {
    const id = await seedDueAtEleven()
    const at = new Date('2026-01-05T10:50:00Z')
    const previous = `timer:sla.approaching_breach:${id}:first_response:2026-01-05T11:00:00.000Z`
    await sweepSlaTimerTriggers(at)
    await testDb
      .update(events)
      .set({ occurredAt: new Date('2026-01-05T09:55:00Z') })
      .where(eq(events.dedupeKey, previous))
    const loseMarker = () =>
      testDb
        .update(conversations)
        .set({ slaApplied: sql`${conversations.slaApplied} - 'firstResponseWarningFiredAt'` })
        .where(eq(conversations.id, id))
    await loseMarker()
    const outbox = await import('@/lib/server/events/outbox-dispatch')
    const original = outbox.writeEventToOutbox
    const write = vi
      .spyOn(outbox, 'writeEventToOutbox')
      .mockImplementation(async (event, ...args) => {
        if (event.id.startsWith(previous + ':')) throw new Error('failed replacement event')
        return original(event, ...args)
      })
    try {
      await sweepSlaTimerTriggers(at)
      expect(write).toHaveBeenCalledTimes(2)
    } finally {
      write.mockRestore()
    }
    expect(await slaEventsFor(id, 'sla.approaching_breach')).toHaveLength(1)
    expect(await sweepApproachingSlaBreaches(15, at)).toHaveLength(1)
    await sweepSlaTimerTriggers(at)
    expect(await slaEventsFor(id, 'sla.approaching_breach')).toHaveLength(2)
    await loseMarker()
    await sweepSlaTimerTriggers(at)
    expect(await slaEventsFor(id, 'sla.approaching_breach')).toHaveLength(2)
    expect(await sweepApproachingSlaBreaches(15, at)).toHaveLength(0)
  })

  it('fires the breach once when no workflow listens', async () => {
    const conversationId = await seedDueAtEleven()

    await sweepSlaTimerTriggers(new Date('2026-01-05T11:05:00Z'))
    const breached = await slaEventsFor(conversationId, 'sla.breached')
    expect(breached).toHaveLength(1)
    expect(breached[0].payload).toMatchObject({ conversationId, clock: 'first_response' })

    await sweepSlaTimerTriggers(new Date('2026-01-05T11:10:00Z'))
    expect(await slaEventsFor(conversationId, 'sla.breached')).toHaveLength(1)
  })

  it('a workflow can widen the warning lead, and the event still fires only once', async () => {
    const conversationId = await seedDueAtEleven()
    await seedLiveWorkflow('sla.approaching_breach', { breachLeadMinutes: 30 })

    // 10:35 is 25 minutes out: inside the workflow's 30-minute lead.
    await sweepSlaTimerTriggers(new Date('2026-01-05T10:35:00Z'))
    expect(await slaEventsFor(conversationId, 'sla.approaching_breach')).toHaveLength(1)

    await sweepSlaTimerTriggers(new Date('2026-01-05T10:50:00Z'))
    expect(await slaEventsFor(conversationId, 'sla.approaching_breach')).toHaveLength(1)
  })

  it('a workflow cannot narrow the warning below the default lead', async () => {
    const conversationId = await seedDueAtEleven()
    await seedLiveWorkflow('sla.approaching_breach', { breachLeadMinutes: 5 })

    // 10 minutes out: inside the default 15 even though the workflow asked for 5.
    await sweepSlaTimerTriggers(new Date('2026-01-05T10:50:00Z'))
    expect(await slaEventsFor(conversationId, 'sla.approaching_breach')).toHaveLength(1)
  })

  it('a workflow on the breach trigger shares the one breach event', async () => {
    const conversationId = await seedDueAtEleven()
    await seedLiveWorkflow('sla.breached', {})

    await sweepSlaTimerTriggers(new Date('2026-01-05T11:05:00Z'))
    await sweepSlaTimerTriggers(new Date('2026-01-05T11:10:00Z'))
    expect(await slaEventsFor(conversationId, 'sla.breached')).toHaveLength(1)
  })

  it('does not fire for a breach older than a day (no backlog of old alerts)', async () => {
    const conversationId = await seedDueAtEleven()
    // A listening workflow, so the scan certainly runs: the bound under test
    // is the due-date lookback, not whether anyone listens.
    await seedLiveWorkflow('sla.breached', {})

    // Due 11:00 on the 5th; the first sweep to look runs two days later.
    await sweepSlaTimerTriggers(new Date('2026-01-07T11:05:00Z'))
    expect(await slaEventsFor(conversationId, 'sla.breached')).toHaveLength(0)
  })

  it('on its first tick after the upgrade, fires no backlog of breaches, then fires new ones', async () => {
    // The upgrade: this build has never ticked here, and no clock carries a
    // fire-once marker because the old build only fired for a listening workflow.
    await kvDel(SLA_BREACH_EVENTS_SINCE_KEY)
    const backlog = await seedDueAtEleven()

    // The first tick, five minutes after the 11:00 breach: nothing fires.
    await sweepSlaTimerTriggers(new Date('2026-01-05T11:05:00Z'))
    await sweepSlaTimerTriggers(new Date('2026-01-05T11:10:00Z'))
    expect(await slaEventsFor(backlog, 'sla.breached')).toHaveLength(0)

    // A clock that breaches after that first tick fires as usual.
    const fresh = await seedConversation()
    const policy = await createSlaPolicy({ name: `FR ${suffix()}`, firstResponseTargetSecs: 3600 })
    await applySlaToConversation(fresh, policy.id, new Date('2026-01-05T11:00:00Z'))
    await sweepSlaTimerTriggers(new Date('2026-01-05T12:05:00Z'))
    expect(await slaEventsFor(fresh, 'sla.breached')).toHaveLength(1)
    expect(await slaEventsFor(backlog, 'sla.breached')).toHaveLength(0)
  })
})
