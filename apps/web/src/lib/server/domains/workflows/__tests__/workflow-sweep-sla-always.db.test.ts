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
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import type { SlaApproachingBreachEvent } from '@/lib/server/events/types'
import { postponedWarning, slaWarningSkipReason } from '@/lib/server/domains/sla/sla-warning-clock'
import {
  PAUSED_WARNING_PREFIX,
  shiftWarningTimers,
} from '@/lib/server/domains/sla/sla-warning-timers'
import { hydrateEvent } from '@/lib/server/events/outbox'
import { toLegacyEvent } from '@/lib/server/events/to-legacy-event'
import { dispatchWorkflowsForEvent } from '../event-trigger'
import { planWarnings, dueWarnings } from '../workflow-sla-warning'
import { claimedDispatch } from './dispatch-fixture'
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createId, type PrincipalId, type UserId, type ConversationId } from '@quackback/ids'

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationMessages,
  conversations,
  slaEvents,
  events,
  user,
  principal,
  workflows,
  workflowRuns,
  ticketConversations,
  tickets,
  ticketStatuses,
  eq,
  and,
  sql,
} from '@/lib/server/db'
import type { WorkflowGraph } from '@/lib/shared/workflows/graph'

vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
}))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: vi.fn(async () => ({ enabled: false, timezone: 'UTC', intervals: [] })),
}))

import { setConversationStatus } from '../../conversation/conversation.service'
import type { Actor } from '@/lib/server/policy/types'
import { createSlaPolicy } from '@/lib/server/domains/sla/sla-policy.service'
import {
  claimSlaTimerTriggerMarker,
  sweepApproachingSlaBreaches,
  sweepOverdueSlaBreaches,
} from '@/lib/server/domains/sla/sla.sweep'
import { applySlaToConversation, loadSlaApplied } from '@/lib/server/domains/sla/sla.service'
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

async function seedTicket(chat: ConversationId) {
  const [open] = await testDb
    .insert(ticketStatuses)
    .values({ name: 'Open', slug: 'open-' + suffix(), category: 'open' })
    .returning()
  const [row] = await testDb.select().from(conversations).where(eq(conversations.id, chat))
  const [ticket] = await testDb
    .insert(tickets)
    .values({
      title: 'Receipt',
      statusId: open.id,
      type: 'customer',
      requesterPrincipalId: row.visitorPrincipalId,
    })
    .returning()
  await testDb
    .insert(ticketConversations)
    .values({ ticketId: ticket.id, conversationId: chat, ticketType: 'customer' })
  return ticket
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

  it('keeps both reminders when a snooze shifts the early one to the old time of the later one', async () => {
    const chat = await seedConversation()
    const event = warningEvent(chat)
    const now = Date.now()
    const iso = (mins: number) => new Date(now + mins * 60000).toISOString()
    const [early, late] = await Promise.all(
      [45, 30].map((breachLeadMinutes) => seedLiveWorkflow(event.type, { breachLeadMinutes }))
    )
    event.data.dueAt = iso(40)
    const first = planWarnings(event, [early, late], now)
    const again = planWarnings(event, [early], now, iso(55))
    expect(first.timers).toHaveLength(1)
    expect(again.timers).toHaveLength(1)
    expect(first.timers[0].runAt).toEqual(again.timers[0].runAt)
    const lease = await (await claimedDispatch())()
    for (const plan of [first, again]) {
      await testDb.transaction((tx) => lease.scheduleWarnings(tx, plan.ready, plan.timers))
    }
    const pending = getExecuteRows(
      await testDb.execute(sql`
      SELECT (payload->>'leadMinutes')::int AS minutes FROM job_queue
      WHERE queue='workflow-sla-warning' AND payload #>> '{event,id}'=${event.id}
      ORDER BY minutes DESC`)
    )
    expect(pending).toEqual([{ minutes: 45 }, { minutes: 30 }])
  })

  it('schedules a ready lead once if another snooze pushes it back into the future', async () => {
    const chat = await seedConversation()
    const event = warningEvent(chat)
    const now = Date.now()
    const iso = (minutes: number) => new Date(now + minutes * 60_000).toISOString()
    event.timestamp = iso(-70)
    event.data.dueAt = iso(5)
    const rules = [await seedLiveWorkflow(event.type, { breachLeadMinutes: 45 })]
    const read = await claimedDispatch()
    const job = await read()
    await testDb.execute(
      sql`UPDATE job_queue SET payload=jsonb_build_object('event',${JSON.stringify(event)}::jsonb) WHERE id=${job.jobId}`
    )
    const spans = [{ from: iso(-60), until: iso(-30) }]
    const update = async (minutes: number) => {
      await testDb
        .update(conversations)
        .set({
          slaApplied: {
            appliedAt: iso(-75),
            firstResponseDueAt: iso(minutes),
            pausedSpans: spans,
          },
        })
        .where(eq(conversations.id, chat))
    }
    await update(35)
    expect((await dueWarnings(event, rules, job)).pending).toEqual(rules)
    spans.push({ from: iso(-20), until: iso(0) })
    await update(55)
    for (let n = 0; n < 2; n++) {
      const retry = await read()
      expect((await dueWarnings(event, rules, retry)).pending).toEqual([])
      const timers = getExecuteRows(
        await testDb.execute(sql`
        SELECT (payload->>'leadMinutes')::int AS lead, run_at=${iso(10)}::timestamptz AS scheduled
        FROM job_queue WHERE queue='workflow-sla-warning' AND payload #>> '{event,id}'=${event.id}
      `)
      )
      expect(timers).toEqual([{ lead: 45, scheduled: true }])
    }
  })

  it('carries only unstarted warning decisions through a second pause and a split', async () => {
    const chat = await seedConversation()
    const event = warningEvent(chat)
    const now = Date.now()
    const iso = (minutes: number) => new Date(now + minutes * 60_000).toISOString()
    event.timestamp = iso(-70)
    event.data.dueAt = iso(5)
    const rules = await Promise.all(
      [60, 60, 45, 15].map((breachLeadMinutes) =>
        seedLiveWorkflow(event.type, { breachLeadMinutes })
      )
    )
    const [finished, ready, later, skipped] = rules
    const read = await claimedDispatch()
    const job = await read()
    const owners = { team: null, agent: null }
    const winners = { team: finished.id }
    job.originalOwners = owners
    job.decideFor(ready.id)(() => false)
    job.decideFor(later.id)(() => true)
    job.selectBackground(rules)
    await testDb.transaction(async (tx) => {
      await job.scheduleWarnings(tx, planWarnings(event, rules, now).ready, [])
      await job.recordStart(tx, finished, createId('workflow_run'))
      await job.recordWinners(tx, winners)
      await job.skipWarning(tx, skipped.id, 'sla_settled')
    })
    // The next rule was interrupted during admission. A reclaimed
    // worker must not commit the transfer under an old lease.
    const stale = await read(randomUUID())
    stale.recheckWarning = event
    await expect(stale.finish()).rejects.toThrow('leased warning')
    expect((await read()).complete).toBe(false)
    job.recheckWarning = event
    await job.finish()
    expect((await read()).complete).toBe(true)
    const [saved] = getExecuteRows<{ payload: Record<string, unknown> }>(
      await testDb.execute(sql`
     SELECT payload FROM job_queue WHERE queue='workflow-dispatch'
       AND dedupe_key=${PAUSED_WARNING_PREFIX + job.jobId}`)
    )
    const key = PAUSED_WARNING_PREFIX + randomUUID()
    const reload = await claimedDispatch(key)
    const next = await reload()
    await testDb.execute(
      sql`UPDATE job_queue SET payload=${JSON.stringify(saved.payload)}::jsonb WHERE id=${next.jobId}`
    )
    const parked = await reload()
    expect(parked.previous.runs).toBeUndefined()
    expect(parked.pending(rules)).toEqual([ready, later])
    expect(parked.pending([{ ...ready, updatedAt: new Date(0) }])).toEqual([])
    const before = parked.previous.remaining
    expect(before?.[ready.id]?.choices).toEqual([false])
    expect(before?.[later.id]?.choices).toEqual([true])
    await testDb
      .update(conversations)
      .set({
        slaApplied: {
          appliedAt: iso(-80),
          firstResponseDueAt: iso(55),
          pausedSpans: [
            { from: iso(-60), until: iso(-30) },
            { from: iso(-25), until: iso(-5) },
          ],
        },
      })
      .where(eq(conversations.id, chat))
    expect((await dueWarnings(event, parked.pending(rules), parked)).pending).toEqual([ready])
    const timers = getExecuteRows<{ p: unknown }>(
      await testDb.execute(sql`
     SELECT payload->'progress' AS p FROM job_queue WHERE queue='workflow-sla-warning'
     AND payload #>> '{event,id}'=${event.id}`)
    )
    expect(timers).toEqual([
      {
        p: {
          warningLeads: { [later.id]: 45 },
          remaining: { [later.id]: before?.[later.id] },
          originalOwners: owners,
          winners,
        },
      },
    ])

    // A later snooze still moves the split timer, even though it has
    // inherited decisions. Only its own first start freezes the date.
    const shift = (from: number, to: number) =>
      testDb.transaction((tx) =>
        shiftWarningTimers(
          tx,
          { conversationId: chat },
          { appliedAt: iso(-80), firstResponseDueAt: iso(from) },
          { firstResponseDueAt: iso(to) }
        )
      )
    const moved = async () =>
      getExecuteRows(
        await testDb.execute(sql`
      SELECT run_at = ${iso(25)}::timestamptz AS moved FROM job_queue
      WHERE queue='workflow-sla-warning' AND payload #>> '{event,id}'=${event.id}
    `)
      )
    await shift(55, 70)
    expect(await moved()).toEqual([{ moved: true }])
    await testDb.execute(sql`UPDATE job_queue
      SET payload=jsonb_set(payload, '{progress,wait}', '"handled"'::jsonb)
      WHERE queue='workflow-sla-warning' AND payload #>> '{event,id}'=${event.id}`)
    await shift(70, 85)
    expect(await moved()).toEqual([{ moved: true }])
  })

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
    await expect(
      testDb.transaction((tx) => stale.scheduleWarnings(tx, ready, timers))
    ).rejects.toThrow('lease lost')
    expect((await read()).previous.warningLeads).toBeUndefined()
    const lease = await read()
    await testDb.transaction((tx) => lease.scheduleWarnings(tx, ready, timers))

    // The clock could already have advanced through the next threshold.
    // The first job must continue to exclude the later pair.
    expect((await dueWarnings(event, rules, await read())).pending).toEqual(rules.slice(0, 2))
    // A changed lead cannot adopt a job scheduled for an older lead.
    const updated = { ...rules[0], triggerSettings: { breachLeadMinutes: 2 } }
    expect((await dueWarnings(event, [updated], await read())).pending).toEqual([])
  })

  it.each([
    ['first_response', 'firstResponseDueAt'],
    ['next_response', 'nextResponseDueAt'],
    ['resolution', 'timeToCloseDueAt'],
  ] as const)(
    'plans the queued %s warning on the verified clock after a long snooze',
    async (clock, field) => {
      const chat = await seedConversation()
      const event = warningEvent(chat)
      event.data.clock = clock
      const now = Date.now()
      const iso = (offset: number) => new Date(now + offset * 60_000).toISOString()
      event.timestamp = iso(-40)
      event.data.dueAt = iso(5)
      const revised = iso(35)
      const stamp = {
        appliedAt: iso(-50),
        [field]: revised,
        pausedSpans: [{ from: iso(-30), until: iso(0) }],
      }
      await testDb
        .update(conversations)
        .set({ slaApplied: stamp })
        .where(eq(conversations.id, chat))
      // Also take the path through the private batch woken by resume.
      // Both customer-facing rules were due when the worker first stopped.
      const parked = clock === 'first_response'
      const rules = await Promise.all(
        [60, 45, 15].map(async (breachLeadMinutes) => {
          const rule = await seedLiveWorkflow(event.type, { breachLeadMinutes })
          return parked ? { ...rule, class: 'customer_facing' as const } : rule
        })
      )
      const read = await claimedDispatch(parked ? PAUSED_WARNING_PREFIX + randomUUID() : null)
      const job = await read()
      await testDb.execute(
        sql`UPDATE job_queue SET payload=jsonb_build_object('event',${JSON.stringify(event)}::jsonb) WHERE id=${job.jobId}`
      )
      const leaseLost = await read(randomUUID())
      await expect(dueWarnings(event, rules, leaseLost)).rejects.toThrow('lease lost')
      const { pending, warning } = await dueWarnings(event, rules, job)
      expect(event.data.dueAt).toBe(iso(5))
      expect(warning.data.dueAt).toBe(revised)
      expect(pending).toEqual(rules.slice(0, 2))
      const saved = async () =>
        getExecuteRows<{ event: SlaApproachingBreachEvent }>(
          await testDb.execute(
            sql`SELECT payload->'event' AS event FROM job_queue WHERE id=${job.jobId}`
          )
        )[0].event
      expect(await saved()).toEqual(event)
      const retry = await read()
      expect(await dueWarnings(await saved(), rules, retry)).toEqual({ pending, warning })
      // A decision freezes the verified date before another worker can
      // recover a sibling. A failed transaction has no such effect.
      await expect(
        testDb.transaction(async (tx) => {
          await retry.recordStart(tx, rules[0])
          throw new Error('rollback')
        })
      ).rejects.toThrow('rollback')
      expect(await saved()).toEqual(event)
      if (clock === 'next_response') {
        await testDb.transaction((tx) => retry.skipWarning(tx, rules[0].id, 'sla_paused'))
      } else {
        await testDb.transaction((tx) => retry.recordStart(tx, rules[0]))
      }
      if (parked) {
        const afterStart = await read()
        expect(afterStart.pending(rules)).toEqual([])
      }
      const committed = await saved()
      expect(committed).toEqual(warning)
      expect(await testDb.transaction((tx) => slaWarningSkipReason(tx, committed))).toBeNull()
      const timers = getExecuteRows(
        await testDb.execute(sql`
      SELECT payload,run_at=${iso(20)}::timestamptz AS scheduled
      FROM job_queue WHERE queue='workflow-sla-warning' AND payload #>> '{event,id}'=${event.id}
    `)
      )
      expect(timers).toMatchObject([
        {
          scheduled: true,
          payload: {
            originalDueAt: iso(5),
            event: warning,
            leadMinutes: 15,
          },
        },
      ])
    }
  )

  it.each([
    ['first_response', 'firstResponseDueAt'],
    ['resolution', 'timeToCloseDueAt'],
  ] as const)(
    'counts only snoozes after application for a queued %s warning',
    async (clock, field) => {
      const id = await seedConversation()
      const event = warningEvent(id)
      const now = Date.now()
      const iso = (min: number) => new Date(now + min * 60_000).toISOString()
      event.data.clock = clock
      event.timestamp = iso(-10)
      event.data.dueAt = iso(5)
      const stamp = {
        appliedAt: iso(-55),
        [field]: iso(19),
        // Handoff can retain earlier pauses for a next-response clock.
        pausedSpans: [
          { from: iso(-73), until: iso(-66) },
          { from: iso(-47), until: iso(-33) },
        ],
      }
      await testDb.update(conversations).set({ slaApplied: stamp }).where(eq(conversations.id, id))
      const move = (at: string) => testDb.transaction((tx) => postponedWarning(tx, event, 45, at))
      expect(await move(event.data.dueAt)).toMatchObject({ deadline: iso(19) })
      expect(await move(iso(-2))).toBeNull()
    }
  )

  it('follows a ticket through Pending changes that were still queued at scan time', async () => {
    const chat = await seedConversation()
    const [open] = await testDb
      .insert(ticketStatuses)
      .values({ name: 'Acme open', slug: `op-${suffix()}`, category: 'open' })
      .returning()
    const [row] = await testDb.select().from(conversations).where(eq(conversations.id, chat))
    const now = Date.now()
    const iso = (min: number) => new Date(now + min * 60_000).toISOString()
    const revised = iso(25)
    const stamp = {
      appliedAt: iso(-90),
      timeToResolveDueAt: revised,
      pausedSpans: [
        { from: iso(-40), until: iso(-25) },
        { from: iso(-20), until: iso(-15) },
      ],
    }
    const [ticket] = await testDb
      .insert(tickets)
      .values({
        title: 'Missing invoice',
        statusId: open.id,
        type: 'customer',
        requesterPrincipalId: row.visitorPrincipalId,
      })
      .returning()
    await testDb
      .insert(ticketConversations)
      .values({ ticketId: ticket.id, conversationId: chat, ticketType: 'customer' })
    const set = (fields: Record<string, unknown>) =>
      testDb
        .update(tickets)
        .set({ slaApplied: { ...stamp, ...fields } })
        .where(eq(tickets.id, ticket.id))
    const event = warningEvent(chat)
    event.data.clock = 'time_to_resolve'
    event.data.ticketId = ticket.id
    const move = (scanned: string, original: string) => {
      event.timestamp = scanned
      event.data.dueAt = original
      return testDb.transaction((tx) => postponedWarning(tx, event, 45, original))
    }
    await set({})
    // Scanned inside the first pause, before the ledger knew about it.
    expect(await move(iso(-30), iso(5))).toMatchObject({ deadline: revised, paused: false })
    // Scanned after both pauses, with both updates still queued.
    expect(await move(iso(-10), iso(5))).toMatchObject({ deadline: revised, paused: false })
    // Only the second update was still queued.
    expect(await move(iso(-10), iso(20))).toMatchObject({ deadline: revised, paused: false })
    // A date no pause explains is a different clock.
    expect(await move(iso(-10), iso(10))).toBeNull()
    expect(await move(iso(-10), iso(-4))).toBeNull()
    await set({ pausedAt: iso(-5) })
    expect(await move(iso(-10), iso(5))).toMatchObject({ deadline: revised, paused: true })
    await set({ appliedAt: iso(-5) })
    expect(await move(iso(-10), iso(5))).toBeNull()
    await set({ resolvedAt: iso(-5) })
    expect(await move(iso(-10), iso(5))).toBeNull()
  })

  it('accepts only complete outstanding shifts on the same question at scan time', async () => {
    const id = await seedConversation()
    const event = warningEvent(id)
    const now = Date.now()
    const iso = (min: number) => new Date(now + min * 60_000).toISOString()
    event.data.clock = 'next_response'
    event.timestamp = iso(-16)
    const revised = iso(25)
    // The question opened during the first pause. Only 15 of its 24
    // minutes shift this deadline. A second complete pause adds five.
    const stamp = {
      appliedAt: iso(-90),
      nextResponseCycleAt: iso(-65),
      nextResponseDueAt: revised,
      pausedSpans: [
        { from: iso(-74), until: iso(-50) },
        { from: iso(-45), until: iso(-40) },
      ],
    }
    const set = (fields: Record<string, unknown>) =>
      testDb
        .update(conversations)
        .set({ slaApplied: { ...stamp, ...fields } })
        .where(eq(conversations.id, id))
    const move = (original: string) => {
      event.data.dueAt = original
      return testDb.transaction((tx) => postponedWarning(tx, event, 45, original))
    }
    await set({})
    expect(await move(iso(5))).toMatchObject({ deadline: revised, paused: false })
    expect(await move(iso(20))).toMatchObject({ deadline: revised, paused: false })
    expect(await move(new Date(now + 5 * 60_000 + 1).toISOString())).toBeNull()
    expect(await move(iso(-4))).toBeNull()
    expect(await move(iso(10))).toBeNull()
    await set({ pausedAt: iso(-20) })
    expect(await move(iso(5))).toMatchObject({ deadline: revised, paused: true })
    await set({ appliedAt: iso(-10) })
    expect(await move(iso(5))).toBeNull()
    await set({ nextResponseCycleAt: iso(-10) })
    expect(await move(iso(5))).toBeNull()
    await set({ nextResponseAt: iso(-10) })
    expect(await move(iso(5))).toBeNull()
    // A handoff can keep this exact cycle through a later application.
    await set({ appliedAt: iso(-10), nextResponseWarningOrigin: stamp.appliedAt })
    expect(await move(iso(5))).toMatchObject({ deadline: revised })
  })

  const actor: Actor = {
    principalId: null,
    role: 'admin',
    principalType: 'service',
    segmentIds: new Set(),
  }

  it('moves a queued next response warning exactly once for each snooze before reactions', async () => {
    const chat = await seedDueAtEleven()
    const type = 'sla.approaching_breach'
    const note = 'Due in 45 minutes'
    await testDb.insert(workflows).values({
      name: 'Warn the team',
      class: 'background',
      status: 'live',
      triggerType: type,
      triggerSettings: { breachLeadMinutes: 45 },
      graph: {
        nodes: [
          { id: 'start', type: 'trigger' },
          { id: 'warn', type: 'action', action: { type: 'add_note', body: note } },
        ],
        edges: [{ from: 'start', to: 'warn' }],
      },
    })
    await testDb
      .update(conversations)
      .set({
        slaApplied: {
          ...(await loadSlaApplied(chat)),
          firstResponseAt: '2026-01-05T10:06:00.000Z',
          nextResponseCycleAt: '2026-01-05T10:10:00.000Z',
          nextResponseDueAt: '2026-01-05T11:00:00.000Z',
        },
      })
      .where(eq(conversations.id, chat))
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-01-05T10:30:00Z'))
      await sweepSlaTimerTriggers(new Date())
      const [row] = await testDb
        .select()
        .from(events)
        .where(and(eq(events.type, type), sql`${events.payload}->>'conversationId' = ${chat}`))
      const event = toLegacyEvent(hydrateEvent(row)) as SlaApproachingBreachEvent
      expect(event.data.clock).toBe('next_response')
      let deadline = Date.parse(event.data.dueAt)
      for (const [minute, duration] of [
        [31, 1501],
        [38, 2713],
      ]) {
        vi.setSystemTime(new Date('2026-01-05T10:' + minute + ':00.123Z'))
        await setConversationStatus(chat, 'snoozed', actor)
        expect((await loadSlaApplied(chat))?.pausedAt).toBe(new Date().toISOString())
        await sweepSlaTimerTriggers(new Date())
        vi.setSystemTime(new Date(Date.now() + duration))
        await setConversationStatus(chat, 'open', actor)
        deadline += duration
        expect(await loadSlaApplied(chat)).toMatchObject({
          pausedAt: null,
          nextResponseDueAt: new Date(deadline).toISOString(),
        })
      }
      const messages = () =>
        testDb
          .select()
          .from(conversationMessages)
          .where(eq(conversationMessages.conversationId, chat))
      const read = await claimedDispatch()
      await dispatchWorkflowsForEvent(event, await read())
      const sent = await messages()
      expect(sent).toMatchObject([{ content: note, isInternal: true }])
      await sweepSlaTimerTriggers(new Date())
      await dispatchWorkflowsForEvent(event, await read())
      expect(await slaEventsFor(chat, type)).toHaveLength(1)
      expect(await messages()).toEqual(sent)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a short warning and measures overdue time from the moved deadline', async () => {
    const id = await seedDueAtEleven()
    const event = warningEvent(id)
    event.timestamp = '2026-01-05T10:45:00.000Z'
    event.data.dueAt = '2026-01-05T11:00:00.000Z'
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-01-05T10:58:00Z'))
      await setConversationStatus(id, 'snoozed', actor)
      vi.setSystemTime(new Date('2026-01-05T11:01:00Z'))
      const move = () =>
        testDb.transaction((tx) => postponedWarning(tx, event, 1, event.data.dueAt))
      expect.soft(await move()).toMatchObject({ paused: true, deadline: event.data.dueAt })
      expect.soft(await sweepOverdueSlaBreaches(new Date(), [id])).toEqual({ recorded: 0 })
      await setConversationStatus(id, 'open', actor)
      expect.soft(await sweepOverdueSlaBreaches(new Date(), [id])).toEqual({ recorded: 0 })
      await sweepSlaTimerTriggers(new Date())
      expect.soft(await slaEventsFor(id, 'sla.breached')).toHaveLength(0)
      const dueAt = '2026-01-05T11:03:00.000Z'
      expect.soft(await move()).toMatchObject({ paused: false, deadline: dueAt })
      vi.setSystemTime(new Date('2026-01-05T11:04:00Z'))
      expect.soft(await sweepOverdueSlaBreaches(new Date(), [id])).toEqual({ recorded: 1 })
      await sweepSlaTimerTriggers(new Date())
      expect(await slaEventsFor(id, 'sla.breached')).toMatchObject([{ payload: { dueAt } }])
      const [breach] = await testDb
        .select()
        .from(slaEvents)
        .where(and(eq(slaEvents.conversationId, id), eq(slaEvents.kind, 'first_response_breached')))
      expect(breach.meta).toMatchObject({ dueAt, overdueSecs: 60 })
      expect(await move()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports a breach that predates a snooze once the clock resumes', async () => {
    const id = await seedDueAtEleven()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-01-05T11:01:00Z'))
      await setConversationStatus(id, 'snoozed', actor)
      vi.setSystemTime(new Date('2026-01-05T11:02:00Z'))
      await setConversationStatus(id, 'open', actor)
      expect(await sweepOverdueSlaBreaches(new Date(), [id])).toEqual({ recorded: 1 })
      await sweepSlaTimerTriggers(new Date())
      expect(await slaEventsFor(id, 'sla.breached')).toMatchObject([
        { payload: { dueAt: '2026-01-05T11:01:00.000Z' } },
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('requires the exact deadline before a snooze that contains the warning scan', async () => {
    const id = await seedConversation()
    const event = warningEvent(id)
    const now = Date.now()
    const iso = (offset: number) => new Date(now + offset * 60_000).toISOString()
    event.data.clock = 'next_response'
    event.timestamp = iso(-30)
    event.data.dueAt = iso(5)
    const revised = iso(35)
    const stamp = {
      appliedAt: iso(-55),
      nextResponseCycleAt: iso(-50),
      nextResponseDueAt: revised,
      pausedSpans: [
        { from: iso(-40), until: iso(-20) },
        { from: iso(-15), until: iso(-5) },
      ],
    }
    const set = (fields: Record<string, string>) =>
      testDb
        .update(conversations)
        .set({ slaApplied: { ...stamp, ...fields } })
        .where(eq(conversations.id, id))
    const move = (original = event.data.dueAt) =>
      testDb.transaction((tx) => postponedWarning(tx, event, 45, original))
    await set({})
    expect(await move()).toMatchObject({ deadline: revised, paused: false })
    expect(await move(iso(6))).toBeNull()
    await set({ nextResponseCycleAt: iso(-25) })
    expect(await move()).toBeNull()
    await set({ nextResponseAt: iso(-3) })
    expect(await move()).toBeNull()
    await set({ appliedAt: iso(-25) })
    expect(await move()).toBeNull()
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

  it('does not publish a breach if the clock settles between scan and claim', async () => {
    const id = await seedDueAtEleven()
    const at = new Date('2026-01-05T11:05:00Z')
    const sweep = await import('@/lib/server/domains/sla/sla.sweep')
    const candidates = (await sweep.sweepSlaBreachTriggers(at)).filter(
      (c) => c.conversationId === id
    )
    expect(candidates).toHaveLength(1)
    await testDb
      .update(conversations)
      .set({
        slaApplied: sql`${conversations.slaApplied} || '{"firstResponseAt":"2026-01-05T10:59:00.000Z"}'::jsonb`,
      })
      .where(eq(conversations.id, id))

    const scan = vi.spyOn(sweep, 'sweepSlaBreachTriggers').mockResolvedValueOnce(candidates)
    try {
      await sweepSlaTimerTriggers(at)
      expect(scan).toHaveBeenCalledTimes(1)
    } finally {
      scan.mockRestore()
    }
    expect(await slaEventsFor(id, 'sla.breached')).toHaveLength(0)
  })

  it('rolls back a failed breach, then repairs a missing marker without repeating the event', async () => {
    const id = await seedDueAtEleven()
    const at = new Date('2026-01-05T11:05:00Z')
    const marker = async () => {
      const [row] = await testDb
        .select({
          value: sql<
            string | null
          >`${conversations.slaApplied}->>'firstResponseBreachTriggerFiredAt'`,
        })
        .from(conversations)
        .where(eq(conversations.id, id))
      return row.value
    }
    const outbox = await import('@/lib/server/events/outbox-dispatch')
    const write = vi
      .spyOn(outbox, 'writeEventToOutbox')
      .mockRejectedValueOnce(new Error('outbox unavailable'))
    try {
      await sweepSlaTimerTriggers(at)
      expect(write).toHaveBeenCalledTimes(1)
    } finally {
      write.mockRestore()
    }
    expect(await marker()).toBeNull()
    expect(await slaEventsFor(id, 'sla.breached')).toHaveLength(0)
    await sweepSlaTimerTriggers(at)
    expect(await marker()).toBe(at.toISOString())
    expect(await slaEventsFor(id, 'sla.breached')).toHaveLength(1)

    // Older workers could stop between these two writes.
    await testDb
      .update(conversations)
      .set({ slaApplied: sql`${conversations.slaApplied} - 'firstResponseBreachTriggerFiredAt'` })
      .where(eq(conversations.id, id))
    await sweepSlaTimerTriggers(at)
    expect(await marker()).toBe(at.toISOString())
    expect(await slaEventsFor(id, 'sla.breached')).toHaveLength(1)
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

  it.each(['conversation', 'ticket', 'already queued ticket'])(
    'only runs the replacement warning for the same deadline (%s)',
    async (subject) => {
      const chat = await seedConversation()
      const type = 'sla.approaching_breach'
      const [workflow] = await testDb
        .insert(workflows)
        .values({
          name: 'Follow up',
          class: 'background',
          status: 'live',
          triggerType: type,
          triggerSettings: { breachLeadMinutes: 15 },
          graph: {
            nodes: [
              { id: 'start', type: 'trigger' },
              { id: 'pause', type: 'wait', seconds: 60 },
            ],
            edges: [{ from: 'start', to: 'pause' }],
          },
        })
        .returning()
      const now = Date.now()
      const iso = (minutes: number) => new Date(now + minutes * 60_000).toISOString()
      const dueAt = iso(10)
      const ticket = subject === 'conversation' ? null : await seedTicket(chat)
      const publish = async (appliedAt: string) => {
        const stamp = { policyId: createId('sla_policy'), appliedAt }
        if (ticket) {
          await testDb
            .update(tickets)
            .set({ slaApplied: { ...stamp, timeToResolveDueAt: dueAt } })
            .where(eq(tickets.id, ticket.id))
        } else {
          await testDb
            .update(conversations)
            .set({ slaApplied: { ...stamp, firstResponseDueAt: dueAt } })
            .where(eq(conversations.id, chat))
        }
        await sweepSlaTimerTriggers(new Date(now))
      }
      await publish(iso(-50))
      await publish(iso(-1))
      const warnings = await testDb
        .select()
        .from(events)
        .where(and(eq(events.type, type), sql`${events.payload}->>'conversationId' = ${chat}`))
        .orderBy(events.id)
      expect(warnings).toHaveLength(2)
      const runs = () =>
        testDb.select().from(workflowRuns).where(eq(workflowRuns.workflowId, workflow.id))
      for (const [index, row] of warnings.entries()) {
        const event = hydrateEvent(row)
        expect(toLegacyEvent(event)).not.toHaveProperty('slaPolicyId')
        // The previous relay omitted private context from the queued job.
        const queued = subject === 'already queued ticket' && index === 0
        await dispatchWorkflowsForEvent(toLegacyEvent(event, queued ? undefined : 'workflow'))
        expect.soft(await runs()).toHaveLength(index)
      }
    }
  )

  it.each(['2026-01-05T10:55:00.000Z', '2026-01-05T10:49:00.000Z'])(
    'warns again for a replacement ticket policy with the same deadline (applied %s)',
    async (replacement) => {
      const chat = await seedConversation()
      const ticket = await seedTicket(chat)
      const at = new Date('2026-01-05T10:50:00Z')
      const type = 'sla.approaching_breach'
      for (const appliedAt of ['2026-01-05T10:00:00.000Z', replacement]) {
        const policyId = createId('sla_policy')
        await testDb
          .update(tickets)
          .set({
            slaApplied: {
              policyId,
              appliedAt,
              timeToResolveDueAt: '2026-01-05T11:00:00.000Z',
            },
          })
          .where(eq(tickets.id, ticket.id))
        await sweepSlaTimerTriggers(new Date(Math.max(at.getTime(), Date.parse(appliedAt))))
        if (appliedAt !== replacement) {
          expect(await slaEventsFor(chat, type)).toHaveLength(1)
          await testDb
            .update(events)
            .set({ occurredAt: at })
            .where(and(eq(events.type, type), sql`${events.payload}->>'ticketId' = ${ticket.id}`))
        }
      }
      await sweepSlaTimerTriggers(new Date('2026-01-05T10:56:00Z'))
      expect(await slaEventsFor(chat, type)).toHaveLength(2)
    }
  )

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
