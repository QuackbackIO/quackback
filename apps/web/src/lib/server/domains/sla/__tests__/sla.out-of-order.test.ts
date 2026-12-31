/**
 * The SLA reaction runs from a queued job per event, and those jobs can run
 * out of order: a retry is requeued behind later jobs, two worker processes
 * can each run one, a crashed job re-runs once its lease lapses, and a queue
 * drained after a rollback replays old jobs late. The conversation's messages
 * never reorder, so the next-response clock is derived from them:
 *
 * - a customer message whose reply already exists arms its cycle and settles
 *   it at the earliest such reply, in one write;
 * - a customer message never arms a cycle over one the clock has already
 *   moved past (the first reply, a settled reply, or a later message's cycle);
 * - a customer message never ends a snooze that began after it.
 *
 * Real DB (rolled back) and the real reaction (`recordSlaFromEvent`), fed the
 * same `message.created` shape the event carries. The event's own timestamp is
 * set to the time the job runs, as a late job would see it; the clock goes by
 * the message's time.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import {
  createId,
  type ConversationId,
  type ConversationMessageId,
  type PrincipalId,
  type UserId,
} from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  assistantInvolvements,
  conversationMessages,
  conversations,
  jobQueue,
  officeHoursSchedules,
  principal,
  slaEvents,
  user,
  workflows,
  eq,
  sql,
} from '@/lib/server/db'
import type { EventData } from '@/lib/server/events/types'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
// No workspace office hours: the clocks run 24/7.
vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: vi.fn(async () => ({ enabled: false, timezone: 'UTC', intervals: [] })),
}))

import { createSlaPolicy, updateSlaPolicy } from '../sla-policy.service'
import * as slaService from '../sla.service'
import {
  applySlaToConversation,
  pauseSlaOnSnooze,
  recordFirstResponse,
  resumeSlaFromSnooze,
  type SlaApplied,
} from '../sla.service'
import {
  claimSlaTimerTriggerMarker,
  sweepApproachingSlaBreaches,
  sweepOverdueSlaBreaches,
} from '../sla.sweep'
import { slaWarningSkipReason } from '../sla-warning-clock'
import { recordSlaFromEvent } from '../sla.event-hooks'
import { reconcileSnoozePauses } from '../sla.pause-reconcile'
import { PAUSED_WARNING_PREFIX } from '../sla-warning-timers'
import { claimById, completeJob } from '@/lib/server/jobs/job-queue'
import { runWorkflowSlaWarning } from '../../workflows/workflow-sla-warning-queue'
import { claimedDispatch } from '../../workflows/__tests__/dispatch-fixture'
import { dueWarnings, planWarnings } from '../../workflows/workflow-sla-warning'
import { recordStatusChange } from './status-history'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: conversations.id }).from(conversations).limit(0)
    await db.select({ id: slaEvents.id }).from(slaEvents).limit(0)
  },
})
afterAll(() => fixture.close())

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
/** 2026-01-05 (a Monday) at the given UTC time. */
const at = (hhmm: string) => new Date(`2026-01-05T${hhmm}:00.000Z`)
const iso = (hhmm: string) => at(hhmm).toISOString()

async function seedPrincipal(): Promise<PrincipalId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: `U-${suffix()}` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'member', type: 'user', createdAt: new Date() })
  return principalId
}

interface Thread {
  conversationId: ConversationId
  customer: PrincipalId
  agent: PrincipalId
}

/** A conversation under a 1h first-response / 2h next-response policy, applied at 10:00. */
async function seedThread(): Promise<Thread> {
  const customer = await seedPrincipal()
  const agent = await seedPrincipal()
  const [row] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: customer, channel: 'messenger' })
    .returning()
  const conversationId = row.id as ConversationId
  const policy = await createSlaPolicy({
    name: `FR+NR ${suffix()}`,
    firstResponseTargetSecs: 3600,
    nextResponseTargetSecs: 2 * 3600,
  })
  await applySlaToConversation(conversationId, policy.id, at('10:00'))
  return { conversationId, customer, agent }
}

/** The same thread with its first response already settled at 10:30. */
async function seedAnsweredThread(): Promise<Thread> {
  const thread = await seedThread()
  await write(thread, 'agent', '10:30')
  await recordFirstResponse(thread.conversationId, at('10:30'))
  return thread
}

/** A message row, written at `hhmm`. Returns the `message.created` its reaction reads. */
async function write(thread: Thread, senderType: 'visitor' | 'agent', hhmm: string) {
  const principalId = senderType === 'visitor' ? thread.customer : thread.agent
  const [row] = await testDb
    .insert(conversationMessages)
    .values({
      conversationId: thread.conversationId,
      principalId,
      senderType,
      content: `${senderType} at ${hhmm}`,
      createdAt: at(hhmm),
    })
    .returning()
  return {
    type: 'message.created',
    id: createId('event'),
    // A late job runs long after the message; the clock must not use this.
    timestamp: new Date().toISOString(),
    actor: { type: 'user', principalId },
    data: {
      message: {
        id: row.id,
        conversationId: thread.conversationId,
        senderType,
        authorPrincipalId: principalId,
        authorName: senderType,
        authorEmail: null,
        content: row.content,
        createdAt: at(hhmm).toISOString(),
      },
      conversation: {
        id: thread.conversationId,
        status: 'open',
        channel: 'messenger',
        priority: 'medium',
        assignedTeamId: null,
      },
      isFirstMessage: false,
    },
  } as unknown as EventData
}

async function stampOf(conversationId: ConversationId): Promise<SlaApplied> {
  const [row] = await testDb
    .select({ slaApplied: conversations.slaApplied })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
  return row.slaApplied as SlaApplied
}

/** The next-response events logged for the thread once the sweep has run, late in the day. */
async function nextResponseEvents(conversationId: ConversationId) {
  await sweepOverdueSlaBreaches(at('23:00'))
  return (
    (await testDb.select().from(slaEvents).where(eq(slaEvents.conversationId, conversationId)))
      .filter((event) => event.kind.startsWith('next_response'))
      .map((event) => ({ kind: event.kind, dueAt: event.meta.dueAt, at: event.meta.at }))
      // The select has no order, so put the events in the order they happened.
      .sort((a, b) => String(a.at).localeCompare(String(b.at)))
  )
}

describe.skipIf(!fixture.available)('next-response clock from reactions run out of order', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)

  it('in order, a customer message arms the cycle and the reply settles it', async () => {
    const thread = await seedAnsweredThread()
    await recordSlaFromEvent(await write(thread, 'visitor', '10:40'))
    expect(await stampOf(thread.conversationId)).toMatchObject({
      nextResponseDueAt: iso('12:40'),
      nextResponseAt: null,
    })

    await recordSlaFromEvent(await write(thread, 'agent', '11:40'))

    expect(await nextResponseEvents(thread.conversationId)).toEqual([
      { kind: 'next_response_met', dueAt: iso('12:40'), at: iso('11:40') },
    ])
  })

  it('a customer message reacted to after its reply arms and settles the cycle at that reply', async () => {
    const thread = await seedAnsweredThread()
    const customer = await write(thread, 'visitor', '10:40')
    const reply = await write(thread, 'agent', '11:40')

    await recordSlaFromEvent(reply)
    await recordSlaFromEvent(customer)

    expect(await stampOf(thread.conversationId)).toMatchObject({
      nextResponseDueAt: iso('12:40'),
      nextResponseAt: iso('11:40'),
    })
    expect(await nextResponseEvents(thread.conversationId)).toEqual([
      { kind: 'next_response_met', dueAt: iso('12:40'), at: iso('11:40') },
    ])
  })

  it('a customer message the first reply answered never arms a cycle', async () => {
    const thread = await seedThread()
    const customer = await write(thread, 'visitor', '10:10')
    await recordSlaFromEvent(await write(thread, 'agent', '10:30'))

    // The customer's reaction runs after the first reply settled.
    await recordSlaFromEvent(customer)

    expect((await stampOf(thread.conversationId)).nextResponseDueAt ?? null).toBeNull()
    expect(await nextResponseEvents(thread.conversationId)).toEqual([])
  })

  it("a stale customer message never moves a later message's deadline back", async () => {
    const thread = await seedAnsweredThread()
    const first = await write(thread, 'visitor', '10:40')
    const second = await write(thread, 'visitor', '11:00')

    await recordSlaFromEvent(second)
    await recordSlaFromEvent(first)

    expect(await stampOf(thread.conversationId)).toMatchObject({
      nextResponseDueAt: iso('13:00'),
      nextResponseAt: null,
    })
  })

  it('a customer message followed by another before the reply measures the cycle from the later one', async () => {
    const thread = await seedAnsweredThread()
    const first = await write(thread, 'visitor', '10:40')
    const second = await write(thread, 'visitor', '11:00')
    const reply = await write(thread, 'agent', '12:50')

    await recordSlaFromEvent(reply)
    await recordSlaFromEvent(first)
    await recordSlaFromEvent(second)

    // Due 13:00 from the later message, so the 12:50 reply met it.
    expect(await nextResponseEvents(thread.conversationId)).toEqual([
      { kind: 'next_response_met', dueAt: iso('13:00'), at: iso('12:50') },
    ])
  })

  it('a customer message never ends a snooze that began after it', async () => {
    const thread = await seedAnsweredThread()
    const customer = await write(thread, 'visitor', '10:40')
    // The agent snoozes the conversation at 11:00, and only then does the
    // customer's reaction run.
    await pauseSlaOnSnooze(thread.conversationId, at('11:00'))

    await recordSlaFromEvent(customer)

    expect((await stampOf(thread.conversationId)).pausedAt).toBe(iso('11:00'))
  })
})

describe.skipIf(!fixture.available)('response clocks from replies reacted to out of order', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)

  const firstResponseEvents = async (conversationId: ConversationId) =>
    (await testDb.select().from(slaEvents).where(eq(slaEvents.conversationId, conversationId)))
      .filter((event) => event.kind.startsWith('first_response'))
      .map((event) => ({ kind: event.kind, at: event.meta.at }))
      .sort((a, b) => String(a.at).localeCompare(String(b.at)))

  it('two replies reacted to in reverse settle the cycle at the first of them', async () => {
    const thread = await seedAnsweredThread()
    await recordSlaFromEvent(await write(thread, 'visitor', '10:40')) // due 12:40
    const first = await write(thread, 'agent', '11:00')
    const second = await write(thread, 'agent', '13:00')

    await recordSlaFromEvent(second)
    await recordSlaFromEvent(first)

    expect(await nextResponseEvents(thread.conversationId)).toEqual([
      { kind: 'next_response_met', dueAt: iso('12:40'), at: iso('11:00') },
    ])
  })

  it("a reply reacted to before the customer message it answers settles that message's cycle", async () => {
    const thread = await seedAnsweredThread()
    await recordSlaFromEvent(await write(thread, 'visitor', '10:40')) // due 12:40
    const followUp = await write(thread, 'visitor', '12:00') // due 14:00
    const reply = await write(thread, 'agent', '13:00')

    await recordSlaFromEvent(reply)
    await recordSlaFromEvent(followUp)

    // In order, the 12:00 follow-up re-armed the clock to 14:00 before the
    // reply, so the reply met it. It is not judged against 12:40.
    expect(await nextResponseEvents(thread.conversationId)).toEqual([
      { kind: 'next_response_met', dueAt: iso('14:00'), at: iso('13:00') },
    ])
  })

  it('two first replies reacted to in reverse settle the first response at the first of them', async () => {
    const thread = await seedThread() // first response due 11:00
    const first = await write(thread, 'agent', '10:55')
    const second = await write(thread, 'agent', '11:05')

    await recordSlaFromEvent(second)
    await recordSlaFromEvent(first)

    expect(await firstResponseEvents(thread.conversationId)).toEqual([
      { kind: 'first_response_met', at: iso('10:55') },
    ])
  })

  it("a reply retried after the next customer message never settles that message's cycle", async () => {
    const thread = await seedAnsweredThread()
    await recordSlaFromEvent(await write(thread, 'visitor', '10:40')) // due 12:40
    const reply = await write(thread, 'agent', '11:00') // its reaction fails, and is retried
    await recordSlaFromEvent(await write(thread, 'visitor', '11:30')) // re-armed, due 13:30

    await recordSlaFromEvent(reply)
    await recordSlaFromEvent(reply) // a second retry, or a replay

    // The 11:00 reply answered the 10:40 message, not the 11:30 one: the
    // 11:30 cycle stays open (and breaches), and the 10:40 cycle's outcome is
    // logged once.
    expect(await stampOf(thread.conversationId)).toMatchObject({
      nextResponseDueAt: iso('13:30'),
      nextResponseAt: null,
    })
    expect(await nextResponseEvents(thread.conversationId)).toEqual([
      { kind: 'next_response_met', dueAt: iso('12:40'), at: iso('11:00') },
      { kind: 'next_response_breached', dueAt: iso('13:30'), at: iso('23:00') },
    ])
  })

  it('a late reply for a cycle the sweep already breached logs no second outcome', async () => {
    const thread = await seedAnsweredThread()
    await recordSlaFromEvent(await write(thread, 'visitor', '10:40')) // due 12:40
    const reply = await write(thread, 'agent', '11:00') // its reaction runs late
    await sweepOverdueSlaBreaches(at('12:45')) // records the 10:40 cycle's breach
    // The customer wrote again at 12:30; that reaction runs after the sweep.
    await recordSlaFromEvent(await write(thread, 'visitor', '12:30')) // due 14:30

    await recordSlaFromEvent(reply)

    expect(await nextResponseEvents(thread.conversationId)).toEqual([
      { kind: 'next_response_breached', dueAt: iso('12:40'), at: iso('12:45') },
      { kind: 'next_response_breached', dueAt: iso('14:30'), at: iso('23:00') },
    ])
  })

  it('a cycle armed before its opener was recorded still settles at the reply', async () => {
    const thread = await seedAnsweredThread()
    await recordSlaFromEvent(await write(thread, 'visitor', '10:40')) // due 12:40
    // A stamp armed by a build that did not record the cycle's opener.
    await testDb
      .update(conversations)
      .set({ slaApplied: sql`${conversations.slaApplied} - 'nextResponseCycleAt'` })
      .where(eq(conversations.id, thread.conversationId))

    await recordSlaFromEvent(await write(thread, 'agent', '11:00'))

    expect((await stampOf(thread.conversationId)).nextResponseAt).toBe(iso('11:00'))
  })
})

/**
 * Leave the stamp as an earlier build writes it: the cycle's deadline (and its
 * reply, once answered), with no record of the message that opened the cycle
 * and no pause ledger.
 */
async function armedByEarlierBuild(
  conversationId: ConversationId,
  cycle: { nextResponseDueAt: string; nextResponseAt?: string } & Record<string, unknown>
) {
  await testDb
    .update(conversations)
    .set({
      slaApplied: sql`(${conversations.slaApplied} - 'nextResponseCycleAt' - 'pausedSpans' - 'pauseRevision') || ${JSON.stringify(
        { nextResponseAt: null, ...cycle }
      )}::jsonb`,
    })
    .where(eq(conversations.id, conversationId))
}

describe.skipIf(!fixture.available)('a cycle an earlier build armed', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)

  it('a reply after a sweep breach settles it after the breach, as the earlier build did', async () => {
    const thread = await seedAnsweredThread()
    await write(thread, 'visitor', '11:00')
    await armedByEarlierBuild(thread.conversationId, { nextResponseDueAt: iso('13:00') })
    // After the upgrade the sweep notes the breach, then the reply is written.
    await sweepOverdueSlaBreaches(at('13:05'))

    await recordSlaFromEvent(await write(thread, 'agent', '13:10'))

    expect(await stampOf(thread.conversationId)).toMatchObject({
      nextResponseCycleAt: iso('11:00'),
      nextResponseAt: iso('13:10'),
      nextResponseBreachedAt: iso('13:05'),
    })
    expect(await nextResponseEvents(thread.conversationId)).toEqual([
      { kind: 'next_response_breached', dueAt: iso('13:00'), at: iso('13:05') },
      { kind: 'next_response_settled_after_breach', dueAt: iso('13:00'), at: iso('13:10') },
    ])
  })

  it('a customer message after the upgrade restarts the wait from itself', async () => {
    const thread = await seedAnsweredThread()
    await write(thread, 'visitor', '11:00')
    await armedByEarlierBuild(thread.conversationId, { nextResponseDueAt: iso('13:00') })

    await recordSlaFromEvent(await write(thread, 'visitor', '11:30'))

    // The earlier build armed 11:00; this message is the latest, so the wait
    // runs from it, as it would have on the earlier build.
    expect(await stampOf(thread.conversationId)).toMatchObject({
      nextResponseCycleAt: iso('11:30'),
      nextResponseDueAt: iso('13:30'),
      nextResponseAt: null,
    })
  })

  it('under office hours, a message after the upgrade that gives the same deadline still restarts the wait', async () => {
    const thread = await seedAnsweredThread()
    await write(thread, 'visitor', '18:00')
    // The earlier build armed 18:00 on weekday hours (due Tuesday 11:00) and
    // paused at a snooze at 18:30.
    await recordStatusChange('conversation', thread.conversationId, 'open', 'snoozed', at('18:30'))
    await armedByEarlierBuild(thread.conversationId, {
      nextResponseDueAt: '2026-01-06T11:00:00.000Z',
      pausedAt: iso('18:30'),
      scheduleSnapshot: {
        timezone: 'UTC',
        intervals: [1, 2, 3, 4, 5].map((day) => ({ day, start: '09:00', end: '17:00' })),
        holidays: [],
      },
    })

    // The customer writes at 19:00, which wakes the snooze. This message gives
    // the same deadline as the 18:00 one, and the earlier build would have
    // restarted the wait from it: due Tuesday 11:00, not the 18:00 cycle's
    // deadline pushed out by the half-hour snooze.
    await recordSlaFromEvent(await write(thread, 'visitor', '19:00'))

    expect(await stampOf(thread.conversationId)).toMatchObject({
      nextResponseCycleAt: iso('19:00'),
      nextResponseDueAt: '2026-01-06T11:00:00.000Z',
      pausedAt: null,
    })
  })

  it('the outcome the earlier build logged for an answered cycle is not logged again', async () => {
    const thread = await seedAnsweredThread()
    await write(thread, 'visitor', '11:00')
    await write(thread, 'agent', '11:30')
    await armedByEarlierBuild(thread.conversationId, {
      nextResponseDueAt: iso('13:00'),
      nextResponseAt: iso('11:30'),
    })
    // The outcome the earlier build logged, without naming its cycle.
    await testDb.insert(slaEvents).values({
      conversationId: thread.conversationId,
      policyId: (await stampOf(thread.conversationId)).policyId,
      kind: 'next_response_met',
      meta: { dueAt: iso('13:00'), at: iso('11:30'), overdueSecs: 0 },
    })

    await recordSlaFromEvent(await write(thread, 'visitor', '12:00'))

    expect((await stampOf(thread.conversationId)).nextResponseCycleAt).toBe(iso('12:00'))
    expect(await nextResponseEvents(thread.conversationId)).toEqual([
      { kind: 'next_response_met', dueAt: iso('13:00'), at: iso('11:30') },
      // The 12:00 cycle, unanswered, breaches at the 23:00 sweep.
      { kind: 'next_response_breached', dueAt: iso('14:00'), at: iso('23:00') },
    ])
  })
})

describe.skipIf(!fixture.available)('a conversation policy applied by a delayed AI handoff', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)

  async function handoff(thread: Thread, hhmm = '10:20') {
    await testDb.insert(assistantInvolvements).values({
      conversationId: thread.conversationId,
      triggeredBy: 'first_touch',
      status: 'handed_off',
      createdAt: at('10:05'),
      endedAt: at(hhmm),
    })
  }

  async function apply(thread: Thread, first = true, next = true, pause = true) {
    const policy = await createSlaPolicy({
      name: 'Handoff ' + suffix(),
      firstResponseTargetSecs: first ? 7200 : null,
      nextResponseTargetSecs: next ? 3600 : null,
      timeToCloseTargetSecs: 14400,
      pauseOnSnooze: pause,
    })
    return applySlaToConversation(thread.conversationId, policy.id, at('11:00'), {
      fromAssistantHandoff: true,
    })
  }

  async function remove(event: EventData, hhmm: string) {
    if (event.type !== 'message.created') throw new Error('Expected a message')
    await testDb
      .update(conversationMessages)
      .set({ deletedAt: at(hhmm) })
      .where(eq(conversationMessages.id, event.data.message.id as ConversationMessageId))
  }

  async function warning(
    thread: Thread,
    clock: 'first_response' | 'next_response' | 'resolution',
    dueAt: string,
    scanned = '11:10',
    checked = '11:15'
  ) {
    const id = thread.conversationId
    const now = vi.spyOn(Date, 'now').mockReturnValue(at(checked).getTime())
    try {
      return await testDb.transaction((tx) =>
        slaWarningSkipReason(tx, {
          id: createId('event'),
          type: 'sla.approaching_breach',
          timestamp: iso(scanned),
          actor: { type: 'service' },
          data: {
            conversationId: id,
            conversation: { id, status: 'open', channel: 'messenger', priority: 'none' },
            clock,
            dueAt,
          },
        })
      )
    } finally {
      now.mockRestore()
    }
  }

  async function automaticMessage(thread: Thread, hhmm: string) {
    const agent = createId('principal') as PrincipalId
    await testDb.insert(principal).values({
      id: agent,
      role: 'member',
      type: 'service',
      createdAt: new Date(),
    })
    const event = await write({ ...thread, agent }, 'agent', hhmm)
    if (event.type !== 'message.created') throw new Error('Expected a message')
    return { ...event, actor: { type: 'service' as const, principalId: agent } }
  }

  it('keeps a customer question and its warning through an earlier automated update', async () => {
    const thread = await seedThread()
    await handoff(thread)
    const answer = await write(thread, 'agent', '10:30')
    const question = await write(thread, 'visitor', '10:40')
    const update = await automaticMessage(thread, '10:45')
    await apply(thread)
    expect((await stampOf(thread.conversationId)).handoffExcludedMessageIds).toEqual([
      update.data.message.id,
    ])
    for (const job of [update, answer, question]) await recordSlaFromEvent(job)
    expect(await stampOf(thread.conversationId)).toMatchObject({
      firstResponseAt: iso('10:30'),
      nextResponseCycleAt: iso('10:40'),
      nextResponseDueAt: iso('11:40'),
    })
    expect(await warning(thread, 'next_response', iso('11:40'))).toBeNull()
  })

  it('suppresses a warning for a customer question superseded by a late update', async () => {
    const thread = await seedThread()
    await handoff(thread)
    await write(thread, 'agent', '10:30')
    await write(thread, 'visitor', '10:40')
    await apply(thread)
    expect(await warning(thread, 'next_response', iso('11:40'))).toBeNull()
    // A pre-existing transaction can commit a public update after the
    // policy starts. Its reaction is still queued at the warning check.
    await automaticMessage(thread, '10:45')
    expect(await warning(thread, 'next_response', iso('11:40'))).toBe('sla_changed')
  })

  it('checks the original message if a late update has no usable message time', async () => {
    const thread = await seedThread()
    await handoff(thread)
    await write(thread, 'agent', '10:30')
    const update = await automaticMessage(thread, '10:45')
    await apply(thread)
    update.timestamp = iso('11:20')
    update.data.message.createdAt = ''
    await recordSlaFromEvent(update)
    const stamp = await stampOf(thread.conversationId)
    expect(stamp.nextResponseCycleAt ?? null).toBeNull()
    expect(stamp.nextResponseDueAt ?? null).toBeNull()
  })

  it('keeps a visitor question written at the same time as the automated update', async () => {
    const thread = await seedThread()
    await handoff(thread)
    await write(thread, 'agent', '10:30')
    const update = await automaticMessage(thread, '10:45')
    await write(thread, 'visitor', '10:45')
    await apply(thread)
    await recordSlaFromEvent(update)
    expect((await stampOf(thread.conversationId)).nextResponseDueAt).toBe(iso('11:45'))
  })

  it('keeps the existing rule for service messages after policy application', async () => {
    const thread = await seedThread()
    await handoff(thread)
    await write(thread, 'agent', '10:30')
    await apply(thread)
    await recordSlaFromEvent(await automaticMessage(thread, '11:10'))
    expect((await stampOf(thread.conversationId)).nextResponseDueAt).toBe(iso('12:10'))
  })

  async function reminder(lead: number) {
    const [rule] = await testDb
      .insert(workflows)
      .values({
        name: 'Reminder',
        class: 'background',
        triggerType: 'sla.approaching_breach',
        status: 'live',
        graph: {
          nodes: [
            { id: 'start', type: 'trigger' },
            {
              id: 'warn',
              type: 'action',
              action: { type: 'add_note', body: `Due in ${lead} minutes` },
            },
          ],
          edges: [{ from: 'start', to: 'warn' }],
        },
        triggerSettings: { breachLeadMinutes: lead },
      })
      .returning()

    return rule
  }

  function warningEvent(
    id: ConversationId,
    clock: 'first_response' | 'resolution' | 'next_response',
    scanned: string,
    due: string
  ) {
    return {
      id: createId('event'),
      type: 'sla.approaching_breach',
      timestamp: iso(scanned),
      actor: { type: 'service' },
      data: {
        conversationId: id,
        conversation: { id, status: 'open', channel: 'messenger', priority: 'none' },
        clock,
        dueAt: iso(due),
      },
    } as const
  }

  async function parkWarning(event: ReturnType<typeof warningEvent>, lead: number) {
    const rule = await reminder(lead)
    const job = await (await claimedDispatch())()
    const plan = await dueWarnings(event, [rule], job)
    expect(plan.pending).toEqual([])
    const batch = () =>
      testDb
        .select({
          status: jobQueue.status,
          ready: sql<boolean>`run_at <= now()`,
        })
        .from(jobQueue)
        .where(eq(jobQueue.dedupeKey, PAUSED_WARNING_PREFIX + job.jobId))
    expect(await batch()).toEqual([{ status: 'pending', ready: false }])
    return batch
  }

  it.each([
    ['ordinary', 'first_response'],
    ['ordinary', 'resolution'],
    ['handoff', 'first_response'],
    ['handoff', 'resolution'],
  ] as const)('wakes the parked %s %s warning with an unchanged deadline', async (mode, clock) => {
    const thread = await seedThread()
    const id = thread.conversationId
    const [schedule] = await testDb
      .insert(officeHoursSchedules)
      .values({
        timezone: 'UTC',
        intervals: [{ day: 1, start: '11:00', end: '17:00' }],
        holidays: [],
      })
      .returning()
    const policy = await createSlaPolicy({
      officeHoursScheduleId: schedule.id,
      name: 'Refunds ' + suffix(),
      firstResponseTargetSecs: clock === 'first_response' ? 600 : null,
      timeToCloseTargetSecs: clock === 'resolution' ? 600 : null,
      pauseOnSnooze: true,
    })
    if (mode === 'handoff') await handoff(thread)
    const reapply = (when: string) =>
      mode === 'handoff'
        ? applySlaToConversation(id, policy.id, at(when), { fromAssistantHandoff: true })
        : applySlaToConversation(id, policy.id, at(when))
    await reapply('10:30')
    const [due] = await sweepApproachingSlaBreaches(60, at('10:35'))
    expect(due.clock).toBe(clock)
    expect(await claimSlaTimerTriggerMarker(due, 'warning', at('10:35'))).toBe(true)
    const event = warningEvent(id, clock, '10:35', '11:10')
    const later = await reminder(15)
    const { timers, ready } = planWarnings(event, [later], at('10:35').getTime())
    const dispatch = await (await claimedDispatch())()
    await testDb.transaction((tx) => dispatch.scheduleWarnings(tx, ready, timers))

    await recordStatusChange('conversation', id, 'open', 'snoozed', at('10:36'))
    await testDb.update(conversations).set({ status: 'snoozed' }).where(eq(conversations.id, id))
    const check = (when: string) => warning(thread, clock, iso('11:10'), '10:35', when)
    expect(await check('10:37')).toBe('sla_paused')

    const pending = () =>
      testDb
        .select({ jobId: jobQueue.jobId, runAt: jobQueue.runAt })
        .from(jobQueue)
        .where(
          sql`queue='workflow-sla-warning' AND status='pending' AND payload #>> '{event,id}'=${event.id}`
        )
    const fire = async (time: number) => {
      const [row] = await pending()
      const job = await claimById(row.jobId, 60_000)
      if (!job) throw new Error('Expected a claimable reminder')
      const now = vi.spyOn(Date, 'now').mockReturnValue(time)
      try {
        await runWorkflowSlaWarning(job)
        await completeJob(job)
      } finally {
        now.mockRestore()
      }
    }
    // The private timer fires before the pause reaction, then during the pause.
    const retry = at('10:55').getTime() + 10_000
    await fire(at('10:55').getTime())
    expect.soft(await pending()).toMatchObject([{ runAt: new Date(retry) }])
    await reconcileSnoozePauses(id, at('10:36'))
    const batch = await parkWarning(event, 60)
    await fire(retry)
    expect(await pending()).toMatchObject([{ runAt: new Date(retry + 86_400_000) }])

    // Reapply outside office hours before the Resume reaction sees the pause.
    await recordStatusChange('conversation', id, 'snoozed', 'open', at('10:56'))
    await testDb.update(conversations).set({ status: 'open' }).where(eq(conversations.id, id))
    await reapply('10:57')
    await reconcileSnoozePauses(id, at('10:56'))
    expect(await sweepApproachingSlaBreaches(60, at('10:57'))).toEqual([])
    expect(await batch()).toEqual([{ status: 'pending', ready: true }])
    expect(await pending()).toMatchObject([{ runAt: at('10:55') }])
    await fire(at('10:57').getTime())
    await reapply('10:58')
    expect(await pending()).toEqual([])
    expect(await sweepApproachingSlaBreaches(60, at('10:59'))).toEqual([])
    expect(await check('10:59')).toBeNull()
    const notes = await testDb
      .select({ content: conversationMessages.content })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, id))
    expect(notes).toEqual([{ content: 'Due in 15 minutes' }])
  })

  it('wakes a parked warning when the same handoff policy is reapplied before Resume', async () => {
    const thread = await seedThread()
    const id = thread.conversationId
    await handoff(thread)
    await write(thread, 'agent', '10:30')
    await write(thread, 'visitor', '10:40')
    const stamp = await apply(thread)
    const [clock] = await sweepApproachingSlaBreaches(30, at('11:10'))
    expect(clock.clock).toBe('next_response')
    expect(await claimSlaTimerTriggerMarker(clock, 'warning', at('11:10'))).toBe(true)
    await recordStatusChange('conversation', id, 'open', 'snoozed', at('11:11'))
    await testDb.update(conversations).set({ status: 'snoozed' }).where(eq(conversations.id, id))
    await reconcileSnoozePauses(id, at('11:11'))
    const batch = await parkWarning(warningEvent(id, 'next_response', '11:10', '11:40'), 30)

    // The status change has committed, but its SLA reaction is still queued.
    await recordStatusChange('conversation', id, 'snoozed', 'open', at('11:13'))
    await testDb.update(conversations).set({ status: 'open' }).where(eq(conversations.id, id))
    await applySlaToConversation(id, stamp!.policyId, at('11:14'), { fromAssistantHandoff: true })
    await reconcileSnoozePauses(id, at('11:13'))
    expect(await warning(thread, 'next_response', iso('11:42'))).toBeNull()
    expect(await sweepApproachingSlaBreaches(30, at('11:15'))).toEqual([])
    expect(await batch()).toEqual([{ status: 'pending', ready: true }])
  })

  it('keeps a clock already started by an update through repeated applications and a snooze', async () => {
    const thread = await seedThread()
    const id = thread.conversationId
    await handoff(thread)
    await write(thread, 'agent', '10:30')
    await write(thread, 'visitor', '10:40')
    await apply(thread)
    const policy = (await stampOf(id)).policyId
    const reapply = (when: string) =>
      applySlaToConversation(id, policy, at(when), { fromAssistantHandoff: true })
    await recordSlaFromEvent(await automaticMessage(thread, '11:10'))
    expect((await stampOf(id)).nextResponseDueAt).toBe(iso('12:10'))

    await reapply('11:20')
    expect((await stampOf(id)).nextResponseDueAt).toBe(iso('12:10'))
    await recordStatusChange('conversation', id, 'open', 'snoozed', at('11:25'))
    await testDb.update(conversations).set({ status: 'snoozed' }).where(eq(conversations.id, id))
    await pauseSlaOnSnooze(id, at('11:25'))
    await reapply('11:30')
    await recordStatusChange('conversation', id, 'snoozed', 'open', at('11:35'))
    await testDb.update(conversations).set({ status: 'open' }).where(eq(conversations.id, id))
    await resumeSlaFromSnooze(id, at('11:35'))
    await reapply('11:45')
    expect(await stampOf(id)).toMatchObject({
      nextResponseWarningOrigin: iso('11:00'),
      nextResponseCycleAt: iso('11:10'),
      nextResponseDueAt: iso('12:20'),
    })
  })

  it.each(['removed', 'answered', 'replaced', 'new question', 'pending job'] as const)(
    'rechecks a later update when applying the policy again (%s)',
    async (scenario) => {
      const thread = await seedThread()
      const id = thread.conversationId
      await handoff(thread)
      await write(thread, 'agent', '10:30')
      await apply(thread)
      const policy = (await stampOf(id)).policyId
      const update = await automaticMessage(thread, '11:10')
      if (scenario !== 'pending job') await recordSlaFromEvent(update)
      if (scenario !== 'pending job')
        expect((await stampOf(id)).nextResponseDueAt).toBe(iso('12:10'))
      if (scenario === 'removed') await remove(update, '11:15')
      if (scenario === 'answered') await write(thread, 'agent', '11:10')
      if (scenario === 'new question') await write(thread, 'visitor', '11:15')
      const nextPolicy =
        scenario === 'replaced'
          ? (
              await createSlaPolicy({
                name: 'Replacement ' + suffix(),
                firstResponseTargetSecs: 7200,
                nextResponseTargetSecs: 3600,
              })
            ).id
          : policy
      await applySlaToConversation(id, nextPolicy, at('11:20'), { fromAssistantHandoff: true })
      await recordSlaFromEvent(update)
      const stamp = await stampOf(id)
      expect(stamp.nextResponseWarningOrigin).toBeFalsy()
      expect(stamp.nextResponseDueAt ?? null).toBe(
        scenario === 'new question'
          ? iso('12:15')
          : scenario === 'pending job'
            ? iso('12:10')
            : null
      )
    }
  )

  it('does not restart a settled update after its answer was removed', async () => {
    const thread = await seedThread()
    const id = thread.conversationId
    await handoff(thread)
    await write(thread, 'agent', '10:30')
    await apply(thread)
    await recordSlaFromEvent(await automaticMessage(thread, '11:10'))
    const reply = await write(thread, 'agent', '11:12')
    await recordSlaFromEvent(reply)
    expect((await stampOf(id)).nextResponseAt).toBe(iso('11:12'))
    await remove(reply, '11:15')
    await applySlaToConversation(id, (await stampOf(id)).policyId, at('11:20'), {
      fromAssistantHandoff: true,
    })
    expect((await stampOf(id)).nextResponseDueAt ?? null).toBeNull()
  })

  it.each(['earlier handoff', 'ordinary policy'])(
    'starts a new snapshot after switching from a previous %s',
    async (source) => {
      const thread = await seedThread()
      const id = thread.conversationId
      if (source === 'earlier handoff') {
        await handoff(thread)
        await write(thread, 'agent', '10:30')
        await apply(thread)
      }
      await handoff(thread, '11:05')
      await recordSlaFromEvent(await write(thread, 'agent', '11:06'))
      const update = await automaticMessage(thread, '11:10')
      await recordSlaFromEvent(update)
      const active = await stampOf(id)
      expect(active.nextResponseCycleAt).toBe(iso('11:10'))
      await applySlaToConversation(id, active.policyId, at('11:20'), { fromAssistantHandoff: true })
      await recordSlaFromEvent(update)
      const current = await stampOf(id)
      expect(current.firstResponseAt).toBe(iso('11:06'))
      expect(current.nextResponseDueAt ?? null).toBeNull()
    }
  )

  it('matches the stored millisecond even when PostgreSQL kept more precision', async () => {
    const thread = await seedThread()
    const id = thread.conversationId
    await handoff(thread)
    await write(thread, 'agent', '10:30')
    await apply(thread)
    const update = await automaticMessage(thread, '11:10')
    await testDb
      .update(conversationMessages)
      .set({ createdAt: sql`${conversationMessages.createdAt} + interval '379 microseconds'` })
      .where(eq(conversationMessages.id, update.data.message.id as ConversationMessageId))
    await recordSlaFromEvent(update)
    const active = await stampOf(id)
    expect(active.nextResponseCycleAt).toBe(iso('11:10'))
    await applySlaToConversation(id, active.policyId, at('11:20'), { fromAssistantHandoff: true })
    expect((await stampOf(id)).nextResponseDueAt).toBe(iso('12:10'))
  })

  it('keeps automated openers under an ordinary policy', async () => {
    const thread = await seedAnsweredThread()
    await recordSlaFromEvent(await automaticMessage(thread, '11:10'))
    expect((await stampOf(thread.conversationId)).nextResponseDueAt).toBe(iso('13:10'))
  })

  it('uses visibility at the first application when two updates have the same timestamp', async () => {
    const thread = await seedThread()
    const id = thread.conversationId
    await handoff(thread)
    await write(thread, 'agent', '10:30')
    const early = await automaticMessage(thread, '10:50')
    await apply(thread)
    const policy = (await stampOf(id)).policyId
    // A transaction can commit after application with an earlier createdAt.
    const late = await automaticMessage(thread, '10:50')
    await recordSlaFromEvent(early)
    expect((await stampOf(id)).nextResponseDueAt ?? null).toBeNull()
    await recordSlaFromEvent(late)
    expect((await stampOf(id)).nextResponseDueAt).toBe(iso('11:50'))
    await applySlaToConversation(id, policy, at('11:20'), { fromAssistantHandoff: true })
    expect(await stampOf(id)).toMatchObject({
      handoffExcludedMessageIds: [early.data.message.id],
      nextResponseCycleAt: iso('10:50'),
      nextResponseDueAt: iso('11:50'),
    })
  })

  it('still suppresses a warning when a reply was removed after policy application', async () => {
    const thread = await seedThread()
    await handoff(thread)
    await apply(thread)
    // An in-flight reply arrives before the warning, but its reaction
    // hasn't settled the stamp yet.
    const answer = await write(thread, 'agent', '10:55')
    await remove(answer, '11:05')
    expect(await warning(thread, 'first_response', iso('13:00'))).toBe('sla_settled')
  })

  it('keeps the first visible answer when a later reaction reads the thread again', async () => {
    const thread = await seedThread()
    await handoff(thread)
    const removed = await write(thread, 'agent', '10:30')
    await remove(removed, '10:35')
    await apply(thread)
    await recordSlaFromEvent(removed)
    expect((await stampOf(thread.conversationId)).firstResponseAt).toBeNull()
    expect(await warning(thread, 'first_response', iso('13:00'))).toBeNull()
    await recordSlaFromEvent(await write(thread, 'agent', '11:15'))
    expect((await stampOf(thread.conversationId)).firstResponseAt).toBe(iso('11:15'))
  })

  it.each([
    { question: '10:40', prior: false },
    { question: '10:45', prior: false },
    { question: '10:45', prior: true },
  ])(
    'keeps the answer visible at handoff when a withdrawal finishes later ($question, earlier question $prior)',
    async ({ question, prior }) => {
      const thread = await seedThread()
      await handoff(thread)
      await write(thread, 'agent', '10:25')
      if (prior) {
        await write(thread, 'visitor', '10:30')
        await write(thread, 'agent', '10:35')
      }
      const delayed = await write(thread, 'visitor', question)
      const reply = await write(thread, 'agent', '10:45')
      await apply(thread)
      // A removal started at 10:55 but its UPDATE committed after the
      // policy observed the reply. Replaying the opener must not arm it.
      await remove(reply, '10:55')
      await recordSlaFromEvent(delayed)
      const stamp = await stampOf(thread.conversationId)
      expect(stamp.nextResponseDueAt ?? null).toBeNull()
      expect(stamp.nextResponseAt).toBe(iso('10:45'))
      expect(await nextResponseEvents(thread.conversationId)).toEqual([])
    }
  )

  it('can receive a new question before the earlier answer is withdrawn', async () => {
    const thread = await seedThread()
    await handoff(thread)
    await write(thread, 'agent', '10:25')
    const delayed = await write(thread, 'visitor', '10:40')
    const reply = await write(thread, 'agent', '10:45')
    await apply(thread)
    await recordSlaFromEvent(await write(thread, 'visitor', '11:10'))
    await remove(reply, '10:55')
    await recordSlaFromEvent(delayed)
    const stamp = await stampOf(thread.conversationId)
    expect(stamp.nextResponseCycleAt).toBe(iso('11:10'))
    expect(stamp.nextResponseAt ?? null).toBeNull()
    expect(stamp.nextResponseDueAt).toBe(iso('12:10'))
    expect(await nextResponseEvents(thread.conversationId)).toEqual([
      expect.objectContaining({ kind: 'next_response_breached', dueAt: iso('12:10') }),
    ])
  })

  it('does not record a follow-up answer when a teammate adds a second reply without a question', async () => {
    const thread = await seedThread()
    await handoff(thread)
    await write(thread, 'agent', '10:25')
    await write(thread, 'agent', '10:45')
    await apply(thread)
    const stamp = await stampOf(thread.conversationId)
    expect(stamp.firstResponseAt).toBe(iso('10:25'))
    expect(stamp.nextResponseAt ?? null).toBeNull()
    expect(await nextResponseEvents(thread.conversationId)).toEqual([])
  })

  it('keeps the outstanding question when a newer one and its answer were withdrawn', async () => {
    const thread = await seedThread()
    await handoff(thread)
    await write(thread, 'agent', '10:30')
    const question = await write(thread, 'visitor', '10:35')
    const removed = await write(thread, 'visitor', '10:40')
    const withdrawn = await write(thread, 'agent', '10:42')
    await remove(removed, '10:45')
    await remove(withdrawn, '10:50')
    await apply(thread)
    for (const job of [withdrawn, removed, question]) await recordSlaFromEvent(job)
    const stamp = await stampOf(thread.conversationId)
    expect(stamp.nextResponseCycleAt).toBe(iso('10:35'))
    expect(stamp.nextResponseDueAt).toBe(iso('11:35'))
    expect(stamp.nextResponseAt ?? null).toBeNull()
    expect(await warning(thread, 'next_response', iso('11:35'))).toBeNull()
  })

  it('distinguishes replies written at the same time and honours a later removal', async () => {
    const thread = await seedThread()
    await handoff(thread)
    const removed = await write(thread, 'agent', '10:30')
    await remove(removed, '10:40')
    await apply(thread)
    // The other answer was in flight during application. Its reaction
    // reaches the worker after a teammate removes it.
    const visible = await write(thread, 'agent', '10:30')
    await remove(visible, '11:05')
    await recordSlaFromEvent(removed)
    expect((await stampOf(thread.conversationId)).firstResponseAt).toBeNull()
    await recordSlaFromEvent(visible)
    expect((await stampOf(thread.conversationId)).firstResponseAt).toBe(iso('10:30'))
  })

  it.each(['reply', 'close', 'handoff'] as const)(
    'checks saved replies and closes before keeping a warning marker (%s)',
    async (action) => {
      const thread = await seedThread()
      const id = thread.conversationId
      const [schedule] = await testDb
        .insert(officeHoursSchedules)
        .values({
          timezone: 'UTC',
          intervals: [{ day: 1, start: '11:00', end: '17:00' }],
          holidays: [],
        })
        .returning()
      const policy = await createSlaPolicy({
        officeHoursScheduleId: schedule.id,
        name: 'Refunds ' + suffix(),
        firstResponseTargetSecs: 600,
        timeToCloseTargetSecs: 900,
      })
      if (action === 'handoff') await handoff(thread)
      const apply = (when: string) =>
        action === 'handoff'
          ? applySlaToConversation(id, policy.id, at(when), { fromAssistantHandoff: true })
          : applySlaToConversation(id, policy.id, at(when))
      await apply('10:30')
      const scanned = await sweepApproachingSlaBreaches(60, at('10:35'))
      expect(scanned).toHaveLength(2)
      for (const c of scanned) {
        expect(await claimSlaTimerTriggerMarker(c, 'warning', at('10:35'))).toBe(true)
      }

      // Reapply twice. Neither the first nor the more recent application
      // time should replace the earlier warning on a continuing clock.
      await apply('10:40')
      if (action === 'reply') await write(thread, 'agent', '10:45')
      if (action === 'close') {
        await recordStatusChange('conversation', id, 'open', 'closed', at('10:45'))
        await recordStatusChange('conversation', id, 'closed', 'open', at('10:46'))
      }
      await apply('10:50')
      const current = await stampOf(id)
      expect(current.appliedAt).toBe(iso('10:50'))
      expect(current.firstResponseWarningOrigin).toBe(action === 'reply' ? undefined : iso('10:30'))
      expect(current.resolutionWarningOrigin).toBe(action === 'close' ? undefined : iso('10:30'))
      const newWarnings = await sweepApproachingSlaBreaches(60, at('10:51'))
      expect(newWarnings.map((c) => c.clock)).toEqual(
        action === 'reply' ? ['first_response'] : action === 'close' ? ['resolution'] : []
      )
      for (const c of scanned) {
        expect(await claimSlaTimerTriggerMarker(c, 'warning', at('10:52'))).toBe(false)
      }
    }
  )

  it('ignores replies before the latest handoff and keeps the actual application time', async () => {
    const thread = await seedThread()
    await handoff(thread)
    const prior = await write(thread, 'agent', '10:30')
    await handoff(thread, '10:40')
    await apply(thread)
    await recordSlaFromEvent(prior)
    expect(await stampOf(thread.conversationId)).toMatchObject({
      responsesSince: iso('10:40'),
      appliedAt: iso('11:00'),
      firstResponseAt: null,
      firstResponseDueAt: iso('13:00'),
      timeToCloseDueAt: iso('15:00'),
    })
  })

  it('falls back to the ordinary application when there is no handoff record', async () => {
    const thread = await seedAnsweredThread()
    const stamp = await apply(thread)
    expect(stamp?.responsesSince).toBeUndefined()
    expect(stamp?.firstResponseAt).toBeNull()
  })

  it.each([true, false])(
    'only arms the outstanding question and counts snooze once (pause %s)',
    async (pause) => {
      const thread = await seedThread()
      const id = thread.conversationId
      await handoff(thread)
      const first = await write(thread, 'agent', '10:25')
      const earlier = await write(thread, 'visitor', '10:30')
      const second = await write(thread, 'agent', '10:35')
      const latest = await write(thread, 'visitor', '10:40')
      await recordStatusChange('conversation', id, 'open', 'snoozed', at('10:45'))
      await recordStatusChange('conversation', id, 'snoozed', 'open', at('10:55'))
      await apply(thread, true, true, pause)
      for (const message of [latest, second, earlier, first]) await recordSlaFromEvent(message)
      const dueAt = iso(pause ? '11:50' : '11:40')
      expect(await stampOf(id)).toMatchObject({
        firstResponseAt: iso('10:25'),
        nextResponseCycleAt: iso('10:40'),
        nextResponseDueAt: dueAt,
        timeToCloseDueAt: iso('15:00'),
      })
      expect(await nextResponseEvents(id)).toEqual([
        expect.objectContaining({ kind: 'next_response_breached', dueAt }),
      ])
    }
  )

  it('avoids recording a second outcome for an already answered question', async () => {
    const thread = await seedAnsweredThread()
    await handoff(thread)
    const question = await write(thread, 'visitor', '10:35')
    const reply = await write(thread, 'agent', '10:40')
    await recordSlaFromEvent(question)
    await recordSlaFromEvent(reply)
    await apply(thread)
    await recordSlaFromEvent(reply)
    await recordSlaFromEvent(question)
    const stamp = await stampOf(thread.conversationId)
    expect(stamp.firstResponseAt).toBe(iso('10:30'))
    expect(!!stamp.nextResponseDueAt && !stamp.nextResponseAt).toBe(false)
    expect(await nextResponseEvents(thread.conversationId)).toEqual([
      expect.objectContaining({ kind: 'next_response_met', at: iso('10:40') }),
    ])
  })

  it.each([true, false])(
    'keeps the existing one-clock policy rules (first response %s)',
    async (first) => {
      const thread = await seedThread()
      await handoff(thread)
      const reply = await write(thread, 'agent', '10:25')
      const question = await write(thread, 'visitor', '10:30')
      await apply(thread, first, !first)
      await recordSlaFromEvent(reply)
      await recordSlaFromEvent(question)
      const stamp = await stampOf(thread.conversationId)
      expect(stamp.firstResponseAt).toBe(first ? iso('10:25') : null)
      expect(stamp.nextResponseDueAt ?? null).toBeNull()
    }
  )

  it.each(['before', 'after'] as const)(
    'does not charge an old answer to the new policy when it commits %s application',
    async (order) => {
      const thread = await seedThread()
      const id = thread.conversationId
      await handoff(thread)
      await write(thread, 'agent', '10:21')
      await write(thread, 'visitor', '10:26')
      const policy = await createSlaPolicy({
        name: 'Delayed ' + suffix(),
        firstResponseTargetSecs: 7200,
        nextResponseTargetSecs: 600,
      })
      const install = () =>
        applySlaToConversation(id, policy.id, at('11:00'), { fromAssistantHandoff: true })
      if (order === 'after') await install()
      const reply = await write(thread, 'agent', '10:50')
      if (order === 'before') await install()
      await recordSlaFromEvent(reply)
      await recordSlaFromEvent(await write(thread, 'agent', '11:05'))
      const stamp = await stampOf(id)
      expect(stamp.nextResponseBreachedAt ?? null).toBeNull()
      expect(!!stamp.nextResponseDueAt && !stamp.nextResponseAt).toBe(false)
      expect(await nextResponseEvents(id)).toEqual([])
    }
  )

  it.each(['same', 'different policy', 'different handoff', 'removed earlier'] as const)(
    'reconciles a withdrawn first answer and a pending question (%s)',
    async (mode) => {
      const thread = await seedThread()
      const id = thread.conversationId
      await handoff(thread)
      const reply = await write(thread, 'agent', '10:25')
      const question = await write(thread, 'visitor', '10:40')
      if (mode === 'removed earlier') await remove(reply, '10:50')
      await apply(thread)
      const first = await stampOf(id)
      if (mode !== 'removed earlier') await remove(reply, '11:01')
      if (mode === 'different handoff') await handoff(thread, '11:02')
      const policy =
        mode === 'different policy'
          ? (
              await createSlaPolicy({
                name: 'New ' + suffix(),
                firstResponseTargetSecs: 7200,
                nextResponseTargetSecs: 3600,
              })
            ).id
          : first.policyId
      for (const time of ['11:03', '11:04']) {
        await applySlaToConversation(id, policy, at(time), { fromAssistantHandoff: true })
      }
      await recordSlaFromEvent(question)
      const stamp = await stampOf(id)
      if (mode === 'same') {
        expect(stamp.firstResponseAt).toBe(iso('10:25'))
        expect(stamp.nextResponseCycleAt).toBe(iso('10:40'))
        expect(stamp.nextResponseDueAt).toBe(iso('11:40'))
        expect(stamp.nextResponseWarningOrigin).toBe(first.appliedAt)
      } else {
        expect(stamp.firstResponseAt).toBeNull()
        expect(stamp.nextResponseDueAt ?? null).toBeNull()
      }
    }
  )

  it('checks a delayed reply at the original cutoff and a removed question at the latest one', async () => {
    const thread = await seedThread()
    const id = thread.conversationId
    await handoff(thread)
    await apply(thread)
    const original = await stampOf(id)
    const repeat = (when: string) =>
      applySlaToConversation(id, original.policyId, at(when), { fromAssistantHandoff: true })
    await repeat('11:02')
    await repeat('11:05')
    expect(await stampOf(id)).toMatchObject({
      appliedAt: iso('11:05'),
      handoffReplyCutoff: original.appliedAt,
    })
    // These writes began during the first application and are visible
    // only after its two repeats. Neither reaction has run yet.
    const reply = await write(thread, 'agent', '11:01')
    await remove(reply, '11:03')
    const question = await write(thread, 'visitor', '11:02')
    await remove(question, '11:04')
    expect(await warning(thread, 'first_response', iso('13:05'))).toBe('sla_settled')
    for (const e of [question, reply]) await recordSlaFromEvent(e)
    const final = await stampOf(id)
    expect(final.firstResponseAt).toBe(iso('11:01'))
    expect(final.nextResponseDueAt ?? null).toBeNull()
    expect(await nextResponseEvents(id)).toEqual([])
  })

  it('suppresses the follow-up warning and credits a delayed answer once after a repeat', async () => {
    const thread = await seedThread()
    const id = thread.conversationId
    await handoff(thread)
    await write(thread, 'agent', '10:25')
    await write(thread, 'visitor', '10:40')
    await apply(thread)
    const { policyId } = await stampOf(id)
    await applySlaToConversation(id, policyId, at('11:05'), { fromAssistantHandoff: true })
    expect(await warning(thread, 'next_response', iso('11:40'))).toBeNull()

    // The query used for reapplication did not see this in-flight
    // reply. Its timestamps put the withdrawal between applications.
    const reply = await write(thread, 'agent', '11:01')
    await remove(reply, '11:03')
    expect(await warning(thread, 'next_response', iso('11:40'))).toBe('sla_settled')
    await recordSlaFromEvent(reply)
    await recordSlaFromEvent(reply)
    expect((await stampOf(id)).nextResponseAt).toBe(iso('11:01'))

    await recordSlaFromEvent(await write(thread, 'visitor', '11:08'))
    expect(await stampOf(id)).toMatchObject({
      nextResponseCycleAt: iso('11:08'),
      nextResponseAt: null,
      nextResponseDueAt: iso('12:08'),
    })
    expect(await warning(thread, 'next_response', iso('12:08'))).toBeNull()
    await recordSlaFromEvent(await write(thread, 'agent', '11:12'))
    // A reply sent before reapplication settles its question but
    // doesn't log an outcome against the reapplied policy.
    expect(await nextResponseEvents(id)).toEqual([
      { kind: 'next_response_met', dueAt: iso('12:08'), at: iso('11:12') },
    ])
  })

  it('uses the first handoff cutoff for a withdrawn reply still waiting for its reaction', async () => {
    const thread = await seedThread()
    const id = thread.conversationId
    await handoff(thread)
    await write(thread, 'agent', '10:25')
    await write(thread, 'visitor', '10:30')
    await apply(thread)
    const original = await stampOf(id)
    expect(original.nextResponseDueAt).toBe(iso('11:30'))
    const reply = await write(thread, 'agent', '11:01')
    await remove(reply, '11:02')
    await applySlaToConversation(id, original.policyId, at('11:03'), { fromAssistantHandoff: true })
    const repeated = await stampOf(id)
    expect(repeated.nextResponseAt).toBe(iso('11:01'))
    expect(repeated.nextResponseDueAt).toBeFalsy()
    expect(await nextResponseEvents(id)).toEqual([])
  })

  it('keeps a withdrawn answer settled and the automated update excluded on repeat', async () => {
    const thread = await seedThread()
    const id = thread.conversationId
    await handoff(thread)
    await write(thread, 'agent', '10:25')
    await write(thread, 'visitor', '10:30')
    const reply = await write(thread, 'agent', '10:40')
    const update = await automaticMessage(thread, '10:45')
    await apply(thread)
    const original = await stampOf(id)
    expect(original.nextResponseAt).toBe(iso('10:40'))

    await remove(reply, '11:01')
    await applySlaToConversation(id, original.policyId, at('11:02'), { fromAssistantHandoff: true })
    const repeated = await stampOf(id)
    expect(repeated).toMatchObject({
      firstResponseAt: iso('10:25'),
      nextResponseAt: iso('10:40'),
      handoffReplyCutoff: iso('11:00'),
      handoffExcludedMessageIds: [update.data.message.id],
    })
    expect(repeated.nextResponseDueAt ?? null).toBeNull()
    expect(await nextResponseEvents(id)).toEqual([])
  })

  it('keeps a withdrawn follow-up settled through a delayed reaction, then arms the next question', async () => {
    const thread = await seedThread()
    const id = thread.conversationId
    await handoff(thread)
    await write(thread, 'agent', '10:25')
    const oldQuestion = await write(thread, 'visitor', '10:40')
    const reply = await write(thread, 'agent', '10:45')
    await apply(thread)
    const { policyId } = await stampOf(id)
    await remove(reply, '11:01')
    await applySlaToConversation(id, policyId, at('11:02'), { fromAssistantHandoff: true })
    await recordSlaFromEvent(oldQuestion)
    const current = await stampOf(id)
    expect(current.nextResponseAt).toBe(iso('10:45'))
    expect(current.nextResponseDueAt ?? null).toBeNull()
    expect(await nextResponseEvents(id)).toEqual([])
    await recordSlaFromEvent(await write(thread, 'visitor', '11:06'))
    expect(await stampOf(id)).toMatchObject({
      nextResponseCycleAt: iso('11:06'),
      nextResponseAt: null,
      nextResponseDueAt: iso('12:06'),
    })
  })

  it.each([
    'snoozed',
    'older worker',
    'warning',
    'report',
    'notification',
    'unmarked',
    'new question',
    'answered',
    'changed policy',
  ] as const)(
    'keeps only the customer clock through two automated updates (%s)',
    async (scenario) => {
      const thread = await seedThread()
      const id = thread.conversationId
      const policy = () =>
        createSlaPolicy({
          name: 'Receipt ' + suffix(),
          firstResponseTargetSecs: 7200,
          nextResponseTargetSecs: scenario === 'snoozed' ? 7200 : 3600,
          pauseOnSnooze: true,
        })
      const original = await policy()
      await applySlaToConversation(id, original.id, at('10:05'))
      await handoff(thread)
      await recordSlaFromEvent(await write(thread, 'agent', '10:25'))
      await recordSlaFromEvent(await write(thread, 'visitor', '10:30'))
      const mark = async (fields: Partial<SlaApplied>) => {
        await testDb
          .update(conversations)
          .set({ slaApplied: sql`${conversations.slaApplied} || ${JSON.stringify(fields)}::jsonb` })
          .where(eq(conversations.id, id))
      }
      // Reporting and workflow delivery are separate sweeps.
      if (scenario === 'report') await sweepOverdueSlaBreaches(at('11:31'))
      else if (scenario === 'notification')
        await mark({ nextResponseBreachTriggerFiredAt: iso('11:31') })
      else if (scenario !== 'unmarked') await mark({ nextResponseWarningFiredAt: iso('10:50') })
      // An older worker replaces the question but doesn't know it
      // needs to clear a prior displacement.
      if (scenario === 'older worker')
        await mark({
          displacedNextResponse: {
            nextResponseCycleAt: iso('10:27'),
            nextResponseDueAt: iso('11:27'),
            nextResponseWarningOrigin: iso('10:05'),
            nextResponseWarningFiredAt: null,
            nextResponseBreachTriggerFiredAt: null,
            nextResponseBreachedAt: null,
          },
        })
      const originalClock = await stampOf(id)
      const reminder = 'job_' + suffix()
      if (scenario === 'snoozed') {
        await testDb.insert(jobQueue).values({
          jobId: reminder,
          queue: 'workflow-sla-warning',
          runAt: at('12:15'),
          payload: {
            progress: {},
            leadMinutes: 15,
            event: {
              type: 'sla.approaching_breach',
              timestamp: iso('10:50'),
              data: {
                clock: 'next_response',
                conversationId: id,
                dueAt: originalClock.nextResponseDueAt,
              },
            },
          },
        })
      }
      if (scenario === 'report') expect(originalClock.nextResponseBreachedAt).toBeTruthy()
      await recordSlaFromEvent(await automaticMessage(thread, '11:35'))
      await recordSlaFromEvent(await automaticMessage(thread, '11:36'))
      // The ordinary policy still follows the latest update.
      expect(await stampOf(id)).toMatchObject({
        nextResponseCycleAt: iso('11:36'),
        nextResponseDueAt: iso(scenario === 'snoozed' ? '13:36' : '12:36'),
        nextResponseWarningFiredAt: null,
      })
      // Never copy the update's own reminder onto the customer question.
      await mark({ nextResponseWarningFiredAt: iso('11:37') })
      if (scenario === 'new question')
        await recordSlaFromEvent(await write(thread, 'visitor', '11:38'))
      if (scenario === 'answered') await recordSlaFromEvent(await write(thread, 'agent', '11:38'))
      if (scenario === 'snoozed') {
        await recordStatusChange('conversation', id, 'open', 'snoozed', at('11:37'))
        await testDb
          .update(conversations)
          .set({ status: 'snoozed' })
          .where(eq(conversations.id, id))
        await pauseSlaOnSnooze(id, at('11:37'))
        await recordStatusChange('conversation', id, 'snoozed', 'open', at('11:39'))
        await testDb.update(conversations).set({ status: 'open' }).where(eq(conversations.id, id))
        await resumeSlaFromSnooze(id, at('11:39'))
      }
      const current = scenario === 'changed policy' ? await policy() : original
      await applySlaToConversation(id, current.id, at('11:40'), { fromAssistantHandoff: true })
      const restored = await stampOf(id)
      expect(restored.displacedNextResponse).toBeUndefined()
      if (scenario === 'snoozed') {
        const [job] = await testDb.select().from(jobQueue).where(eq(jobQueue.jobId, reminder))
        expect(job.runAt).toEqual(at('12:17'))
        expect(job.payload).toMatchObject({ event: { data: { dueAt: iso('12:32') } } })
      }
      if (scenario === 'answered' || scenario === 'changed policy' || scenario === 'new question') {
        expect(restored.nextResponseWarningFiredAt).toBeFalsy()
        if (scenario === 'answered') expect(restored.nextResponseDueAt).toBeFalsy()
        if (scenario === 'new question') expect(restored.nextResponseCycleAt).toBe(iso('11:38'))
        if (scenario === 'changed policy') {
          expect(restored.policyId).toBe(current.id)
          expect(restored.nextResponseCycleAt).toBe(iso('10:30'))
          expect(restored.nextResponseDueAt).toBe(iso('11:30'))
          expect(restored.nextResponseWarningOrigin).toBeUndefined()
        }
        return
      }
      expect(restored).toMatchObject({
        nextResponseCycleAt: iso('10:30'),
        nextResponseDueAt: iso(scenario === 'snoozed' ? '12:32' : '11:30'),
        nextResponseWarningOrigin: iso('10:05'),
        nextResponseWarningFiredAt: originalClock.nextResponseWarningFiredAt ?? null,
        nextResponseBreachedAt: originalClock.nextResponseBreachedAt ?? null,
        nextResponseBreachTriggerFiredAt: originalClock.nextResponseBreachTriggerFiredAt ?? null,
      })
    }
  )

  it.each(['first application', 'removed update on repeat', 'withdrawn reply'] as const)(
    'reports a displaced question only once after handoff (%s)',
    async (scenario) => {
      const thread = await seedThread()
      const id = thread.conversationId
      const { policyId } = await stampOf(id)
      const reapply = (when: string) =>
        applySlaToConversation(id, policyId, at(when), { fromAssistantHandoff: true })
      await handoff(thread)
      await recordSlaFromEvent(await write(thread, 'agent', '10:25'))
      await recordSlaFromEvent(await write(thread, 'visitor', '10:30'))
      if (scenario === 'removed update on repeat') await reapply('10:35')
      await sweepOverdueSlaBreaches(at('12:31'))
      expect((await stampOf(id)).nextResponseBreachedAt).toBe(iso('12:31'))

      const update = await automaticMessage(thread, '12:35')
      await recordSlaFromEvent(update)
      expect(await stampOf(id)).toMatchObject({
        nextResponseCycleAt: iso('12:35'),
        displacedNextResponse: {
          nextResponseCycleAt: iso('10:30'),
          nextResponseBreachedAt: iso('12:31'),
        },
      })

      if (scenario === 'removed update on repeat') {
        await reapply('12:36')
        const repeated = await stampOf(id)
        expect(repeated.nextResponseCycleAt).toBe(iso('12:35'))
        expect(repeated.nextResponseBreachedAt).toBeFalsy()
        await remove(update, '12:38')
      }
      if (scenario === 'withdrawn reply') {
        const reply = await write(thread, 'agent', '12:36')
        await recordSlaFromEvent(reply)
        expect((await stampOf(id)).nextResponseAt).toBe(iso('12:36'))
        await remove(reply, '12:38')
      }

      await reapply('12:40')
      const restored = await stampOf(id)
      expect(restored.nextResponseCycleAt).toBe(iso('10:30'))
      expect(restored.nextResponseAt ?? null).toBeNull()
      const breaches = (await nextResponseEvents(id)).filter(
        (e) => e.kind === 'next_response_breached'
      )
      expect(breaches).toEqual([
        { kind: 'next_response_breached', dueAt: iso('12:30'), at: iso('12:31') },
      ])
      expect(restored.nextResponseBreachedAt).toBe(iso('12:31'))
      expect(restored.nextResponseWarningOrigin).toBe(iso('10:00'))
      expect(restored.displacedNextResponse).toBeUndefined()
    }
  )

  it.each(['cycle', 'policy'])(
    'rejects an overdue claim when the %s changes but the office-hours deadline stays the same',
    async (change) => {
      const thread = await seedThread()
      const id = thread.conversationId
      const [schedule] = await testDb
        .insert(officeHoursSchedules)
        .values({
          timezone: 'UTC',
          intervals: [1, 2, 3, 4, 5].map((day) => ({ day, start: '09:00', end: '17:00' })),
        })
        .returning()
      const policy = () =>
        createSlaPolicy({
          name: 'Weekdays ' + suffix(),
          officeHoursScheduleId: schedule.id,
          firstResponseTargetSecs: 3600,
          nextResponseTargetSecs: 7200,
        })
      await handoff(thread)
      await write(thread, 'agent', '10:25')
      await write(thread, 'visitor', '18:00')
      const applyPolicy = async () =>
        applySlaToConversation(id, (await policy()).id, at('18:05'), { fromAssistantHandoff: true })
      await applyPolicy()
      const dueAt = '2026-01-06T11:00:00.000Z'
      expect(await stampOf(id)).toMatchObject({
        nextResponseCycleAt: iso('18:00'),
        nextResponseDueAt: dueAt,
      })

      // Run the competing write after the scan, then execute the real guarded update.
      const commit = slaService.commitStamp
      const claim = vi.spyOn(slaService, 'commitStamp').mockImplementationOnce(async (...args) => {
        if (change === 'cycle') await recordSlaFromEvent(await automaticMessage(thread, '19:00'))
        else await applyPolicy()
        return commit(...args)
      })
      const now = new Date('2026-01-06T11:01:00.000Z')
      try {
        expect(await sweepOverdueSlaBreaches(now, [id])).toEqual({ recorded: 0 })
      } finally {
        claim.mockRestore()
      }
      const current = await stampOf(id)
      const cycleAt = iso(change === 'cycle' ? '19:00' : '18:00')
      expect(current).toMatchObject({ nextResponseCycleAt: cycleAt, nextResponseDueAt: dueAt })
      expect(current.nextResponseBreachedAt).toBeFalsy()
      expect(await sweepOverdueSlaBreaches(now, [id])).toEqual({ recorded: 1 })
      const events = await testDb.select().from(slaEvents).where(eq(slaEvents.conversationId, id))
      expect(events.filter((event) => event.kind === 'next_response_breached')).toEqual([
        expect.objectContaining({
          policyId: current.policyId,
          meta: expect.objectContaining({ cycleAt, dueAt }),
        }),
      ])
    }
  )

  it.each(['customer first', 'update first'])(
    'keeps the customer markers when an update shares its millisecond (%s)',
    async (order) => {
      const thread = await seedThread()
      const id = thread.conversationId
      await handoff(thread)
      await recordSlaFromEvent(await write(thread, 'agent', '10:25'))
      const question = async () => recordSlaFromEvent(await write(thread, 'visitor', '10:30'))
      const update = async () => recordSlaFromEvent(await automaticMessage(thread, '10:30'))
      if (order === 'customer first') {
        await question()
        await update()
      } else {
        await update()
        await question()
      }
      const { policyId, appliedAt } = await stampOf(id)
      const candidate = {
        conversationId: id,
        appliedAt,
        policyId,
        warning: { origin: appliedAt, cycle: iso('10:30') },
        clock: 'next_response' as const,
        dueAt: iso('12:30'),
      }
      expect(await claimSlaTimerTriggerMarker(candidate, 'warning', at('12:15'))).toBe(true)
      await sweepOverdueSlaBreaches(at('12:31'), [id])
      expect(await claimSlaTimerTriggerMarker(candidate, 'breach', at('12:32'))).toBe(true)
      await recordSlaFromEvent(await automaticMessage(thread, '12:35'))
      expect((await stampOf(id)).nextResponseCycleAt).toBe(iso('12:35'))

      await applySlaToConversation(id, policyId, at('12:40'), { fromAssistantHandoff: true })
      expect(await stampOf(id)).toMatchObject({
        nextResponseCycleAt: iso('10:30'),
        nextResponseDueAt: iso('12:30'),
        nextResponseWarningOrigin: appliedAt,
        nextResponseWarningFiredAt: iso('12:15'),
        nextResponseBreachedAt: iso('12:31'),
        nextResponseBreachTriggerFiredAt: iso('12:32'),
      })
    }
  )

  it.each(['removed question', 'ordinary application', 'different policy', 'update breach'])(
    'restores only the breach of the reconstructed question (%s)',
    async (scenario) => {
      const thread = await seedThread()
      const id = thread.conversationId
      const { policyId } = await stampOf(id)
      await handoff(thread)
      await recordSlaFromEvent(await write(thread, 'agent', '10:25'))
      await recordSlaFromEvent(await write(thread, 'visitor', '10:30'))
      if (scenario !== 'update breach') await sweepOverdueSlaBreaches(at('12:31'), [id])
      await recordSlaFromEvent(await automaticMessage(thread, '12:35'))
      expect((await stampOf(id)).displacedNextResponse?.nextResponseCycleAt).toBe(iso('10:30'))

      if (scenario === 'removed question') {
        const newer = await write(thread, 'visitor', '12:36')
        await recordSlaFromEvent(newer)
        expect((await stampOf(id)).nextResponseCycleAt).toBe(iso('12:36'))
        await remove(newer, '12:38')
      } else {
        if (scenario === 'update breach') await sweepOverdueSlaBreaches(at('14:36'), [id])
        await applySlaToConversation(id, policyId, at('14:37'))
      }
      expect((await stampOf(id)).displacedNextResponse).toBeFalsy()

      const different = scenario === 'different policy'
      const policy = different
        ? await createSlaPolicy({
            name: 'Replacement ' + suffix(),
            firstResponseTargetSecs: 3600,
            nextResponseTargetSecs: 7200,
          })
        : { id: policyId }
      await applySlaToConversation(id, policy.id, at('14:40'), { fromAssistantHandoff: true })
      const restored = await stampOf(id)
      expect(restored.nextResponseCycleAt).toBe(iso('10:30'))
      expect(restored.nextResponseWarningFiredAt).toBeFalsy()
      expect(restored.nextResponseBreachTriggerFiredAt).toBeFalsy()
      const breaches = (await nextResponseEvents(id)).filter(
        (event) => event.kind === 'next_response_breached'
      )
      const update = scenario === 'update breach'
      expect(breaches).toEqual([
        {
          kind: 'next_response_breached',
          dueAt: iso(update ? '14:35' : '12:30'),
          at: iso(update ? '14:36' : '12:31'),
        },
        ...(different || update
          ? [{ kind: 'next_response_breached', dueAt: iso('12:30'), at: iso('23:00') }]
          : []),
      ])
      if (different || update) expect(restored.nextResponseBreachedAt).toBeFalsy()
      else expect(restored.nextResponseBreachedAt).toBe(iso('12:31'))
    }
  )

  it.each(['first', 'second', 'second after removal'])(
    'saves the warned question when a repeat beats an automatic update reaction (%s)',
    async (pending) => {
      const thread = await seedThread()
      const id = thread.conversationId
      const { policyId } = await stampOf(id)
      const repeat = (when: string) =>
        applySlaToConversation(id, policyId, at(when), { fromAssistantHandoff: true })
      await handoff(thread)
      await write(thread, 'agent', '10:25')
      await write(thread, 'visitor', '10:30')
      await repeat('10:35')
      const warning = {
        conversationId: id,
        appliedAt: iso('10:35'),
        policyId,
        warning: { origin: iso('10:35'), cycle: iso('10:30') },
        clock: 'next_response' as const,
        dueAt: iso('12:30'),
      }
      expect(await claimSlaTimerTriggerMarker(warning, 'warning', at('12:10'))).toBe(true)
      const first = await automaticMessage(thread, '12:11')
      if (pending !== 'first') await recordSlaFromEvent(first)
      const update = pending === 'first' ? first : await automaticMessage(thread, '12:12')
      if (pending === 'second after removal') await remove(first, '12:12')
      await repeat('12:13')
      const active = await stampOf(id)
      expect(active.nextResponseCycleAt).toBe(update.data.message.createdAt)
      expect(active.nextResponseWarningFiredAt).toBeFalsy()
      await recordSlaFromEvent(update)
      await remove(update, '12:14')
      if (pending === 'second') await remove(first, '12:15')
      await repeat('12:16')
      expect(await stampOf(id)).toMatchObject({
        nextResponseCycleAt: iso('10:30'),
        nextResponseDueAt: iso('12:30'),
        nextResponseWarningFiredAt: iso('12:10'),
        nextResponseWarningOrigin: iso('10:35'),
      })
      const warnings = await sweepApproachingSlaBreaches(20, at('12:17'))
      expect(warnings.filter((candidate) => candidate.conversationId === id)).toEqual([])
    }
  )

  async function breachedQuestion() {
    const thread = await seedThread()
    const id = thread.conversationId
    const { policyId } = await stampOf(id)
    await handoff(thread)
    await recordSlaFromEvent(await write(thread, 'agent', '10:25'))
    await recordSlaFromEvent(await write(thread, 'visitor', '10:30'))
    expect(await sweepOverdueSlaBreaches(at('12:31'), [id])).toEqual({ recorded: 1 })
    const rebuild = async (ordinary: string, handoffAt: string) => {
      await applySlaToConversation(id, policyId, at(ordinary))
      await applySlaToConversation(id, policyId, at(handoffAt), { fromAssistantHandoff: true })
      return stampOf(id)
    }
    return { thread, id, policyId, rebuild }
  }

  it('credits an in-time reply after the next-response target is raised in place', async () => {
    const { thread, id, policyId, rebuild } = await breachedQuestion()
    await updateSlaPolicy(policyId, { nextResponseTargetSecs: 8 * 3600 })
    const restored = await rebuild('12:40', '12:45')
    expect(restored.nextResponseDueAt).toBe(iso('18:30'))
    expect.soft(restored.nextResponseBreachedAt).toBeFalsy()
    await recordSlaFromEvent(await write(thread, 'agent', '13:00'))
    expect(await nextResponseEvents(id)).toEqual([
      { kind: 'next_response_breached', at: iso('12:31'), dueAt: iso('12:30') },
      { kind: 'next_response_met', at: iso('13:00'), dueAt: iso('18:30') },
    ])
  })

  it('warns and reports the extended deadline, then restores that breach through a snooze', async () => {
    const { id, policyId, rebuild } = await breachedQuestion()
    await updateSlaPolicy(policyId, { nextResponseTargetSecs: 8 * 3600 })
    const restored = await rebuild('12:40', '12:45')
    expect.soft(restored.nextResponseBreachedAt).toBeFalsy()
    const now = at('18:10')
    const warning = (await sweepApproachingSlaBreaches(20, now)).find(
      (candidate) => candidate.conversationId === id && candidate.clock === 'next_response'
    )
    expect.soft(warning).toMatchObject({ dueAt: iso('18:30') })
    if (warning) expect(await claimSlaTimerTriggerMarker(warning, 'warning', now)).toBe(true)
    expect.soft(await sweepOverdueSlaBreaches(at('18:31'), [id])).toEqual({ recorded: 1 })

    // Both reports name the same cycle. A subsequent snooze moves the
    // deadline past even the second report, but it was overdue at 18:31.
    await recordStatusChange('conversation', id, 'open', 'snoozed', at('18:35'))
    await recordStatusChange('conversation', id, 'snoozed', 'open', at('18:45'))
    expect(await rebuild('18:50', '18:55')).toMatchObject({
      nextResponseDueAt: iso('18:40'),
      nextResponseBreachedAt: iso('18:31'),
    })
    expect(await nextResponseEvents(id)).toEqual([
      { kind: 'next_response_breached', at: iso('12:31'), dueAt: iso('12:30') },
      { kind: 'next_response_breached', at: iso('18:31'), dueAt: iso('18:30') },
    ])
  })

  it('keeps a valid breach under unchanged or shorter terms but rechecks edited office hours', async () => {
    const { id, policyId, rebuild } = await breachedQuestion()
    expect((await rebuild('12:32', '12:33')).nextResponseBreachedAt).toBe(iso('12:31'))
    await updateSlaPolicy(policyId, { nextResponseTargetSecs: 3600 })
    expect(await rebuild('12:34', '12:35')).toMatchObject({
      nextResponseDueAt: iso('11:30'),
      nextResponseBreachedAt: iso('12:31'),
    })
    const [schedule] = await testDb
      .insert(officeHoursSchedules)
      .values({ timezone: 'UTC', intervals: [{ day: 1, start: '13:00', end: '17:00' }] })
      .returning()
    await updateSlaPolicy(policyId, { officeHoursScheduleId: schedule.id })
    const restored = await rebuild('12:40', '12:45')
    expect(restored.nextResponseDueAt).toBe(iso('14:00'))
    expect(restored.nextResponseBreachedAt).toBeFalsy()
    expect(await sweepOverdueSlaBreaches(at('14:01'), [id])).toEqual({ recorded: 1 })
  })

  it('keeps a pending warning through repeated handoffs only for the original clock', async () => {
    const thread = await seedThread()
    const id = thread.conversationId
    const policy = () =>
      createSlaPolicy({
        name: 'Follow-up ' + suffix(),
        firstResponseTargetSecs: 7200,
        nextResponseTargetSecs: 3600,
      })
    const first = await policy()
    const other = await policy()
    const reapply = (p: typeof first, when: string) =>
      applySlaToConversation(id, p.id, at(when), { fromAssistantHandoff: true })
    await applySlaToConversation(id, first.id, at('10:05'))
    await handoff(thread)
    await recordSlaFromEvent(await write(thread, 'agent', '10:25'))
    await recordSlaFromEvent(await write(thread, 'visitor', '10:30'))
    const original = await stampOf(id)
    expect(original.nextResponseWarningOrigin).toBeUndefined()
    expect(original.nextResponseWarningFiredAt).toBeFalsy()

    await reapply(first, '10:35')
    await reapply(first, '10:40')
    expect(await stampOf(id)).toMatchObject({
      appliedAt: iso('10:40'),
      nextResponseWarningOrigin: iso('10:05'),
      nextResponseDueAt: original.nextResponseDueAt,
    })

    // Identical targets, but this is a replacement. Returning to the
    // first policy must not bring its earlier warnings back.
    await reapply(other, '10:45')
    expect((await stampOf(id)).nextResponseWarningOrigin).toBeUndefined()
    expect((await stampOf(id)).handoffReplyCutoff).toBeUndefined()
    await reapply(first, '10:50')
    expect((await stampOf(id)).nextResponseWarningOrigin).toBeUndefined()
    await reapply(first, '10:55')
    expect((await stampOf(id)).nextResponseWarningOrigin).toBe(iso('10:50'))
    await recordSlaFromEvent(await write(thread, 'visitor', '11:00'))
    const next = await stampOf(id)
    expect(next.nextResponseCycleAt).toBe(iso('11:00'))
    expect(next.nextResponseWarningOrigin).toBeFalsy()
  })

  it.each(['same', 'changed'] as const)(
    'only carries breach markers for the same question and deadline (%s policy)',
    async (mode) => {
      const thread = await seedThread()
      const id = thread.conversationId
      const current = await createSlaPolicy({
        name: 'Short ' + suffix(),
        firstResponseTargetSecs: 7200,
        nextResponseTargetSecs: 600,
      })
      await applySlaToConversation(id, current.id, at('10:05'))
      await handoff(thread)
      await recordSlaFromEvent(await write(thread, 'agent', '10:25'))
      await recordSlaFromEvent(await write(thread, 'visitor', '10:30'))
      await sweepOverdueSlaBreaches(at('10:45'))
      const breached = await stampOf(id)
      expect(breached.nextResponseBreachedAt).toBeTruthy()
      if (mode === 'same') {
        await applySlaToConversation(id, current.id, at('11:00'), { fromAssistantHandoff: true })
        expect((await stampOf(id)).nextResponseBreachedAt).toBe(breached.nextResponseBreachedAt)
        expect(await nextResponseEvents(id)).toHaveLength(1)
        return
      }
      const later = await createSlaPolicy({
        name: 'Long ' + suffix(),
        firstResponseTargetSecs: 7200,
        nextResponseTargetSecs: 14400,
      })
      await recordStatusChange('conversation', id, 'open', 'snoozed', at('10:50'))
      await testDb.update(conversations).set({ status: 'snoozed' }).where(eq(conversations.id, id))
      await applySlaToConversation(id, later.id, at('11:00'), { fromAssistantHandoff: true })
      await recordStatusChange('conversation', id, 'snoozed', 'open', at('11:10'))
      await testDb.update(conversations).set({ status: 'open' }).where(eq(conversations.id, id))
      await resumeSlaFromSnooze(id, at('11:10'))
      const stamp = await stampOf(id)
      expect(stamp.nextResponseDueAt).toBe(iso('14:50'))
      expect(stamp.nextResponseBreachedAt ?? null).toBeNull()
      await recordSlaFromEvent(await write(thread, 'agent', '11:15'))
      expect((await nextResponseEvents(id)).map((event) => event.kind)).toEqual([
        'next_response_breached',
        'next_response_met',
      ])
    }
  )

  it.each([false, true])(
    'does not repeat a breach when the same policy is applied mid-snooze (office hours %s)',
    async (pinned) => {
      const thread = await seedThread()
      const id = thread.conversationId
      const [schedule] = pinned
        ? await testDb
            .insert(officeHoursSchedules)
            .values({
              timezone: 'Europe/London',
              intervals: [1, 2, 3, 4, 5].map((day) => ({ day, start: '09:00', end: '17:00' })),
              holidays: [{ date: '2026-01-06', name: 'Winter break' }],
            })
            .returning()
        : []
      const policy = await createSlaPolicy({
        officeHoursScheduleId: schedule?.id ?? null,
        name: 'Snooze ' + suffix(),
        firstResponseTargetSecs: 7200,
        nextResponseTargetSecs: 600,
      })
      await applySlaToConversation(id, policy.id, at('10:05'))
      await handoff(thread)
      await recordSlaFromEvent(await write(thread, 'agent', '10:25'))
      await recordSlaFromEvent(await write(thread, 'visitor', '10:30'))
      await sweepOverdueSlaBreaches(at('10:45'))
      const breach = (await stampOf(id)).nextResponseBreachedAt
      expect(breach).toBeTruthy()
      await recordStatusChange('conversation', id, 'open', 'snoozed', at('10:50'))
      await testDb.update(conversations).set({ status: 'snoozed' }).where(eq(conversations.id, id))
      await pauseSlaOnSnooze(id, at('10:50'))
      await applySlaToConversation(id, policy.id, at('11:00'), { fromAssistantHandoff: true })
      await recordStatusChange('conversation', id, 'snoozed', 'open', at('11:10'))
      await testDb.update(conversations).set({ status: 'open' }).where(eq(conversations.id, id))
      await resumeSlaFromSnooze(id, at('11:10'))
      expect(await stampOf(id)).toMatchObject({
        nextResponseBreachedAt: breach,
        nextResponseDueAt: iso('11:00'),
      })
      expect(await nextResponseEvents(id)).toHaveLength(1)
    }
  )

  it('settles a follow-up and reply that both commit after the policy', async () => {
    const thread = await seedThread()
    await handoff(thread)
    await write(thread, 'agent', '10:25')
    await write(thread, 'visitor', '10:30')
    await apply(thread)
    const next = await write(thread, 'visitor', '10:55')
    const reply = await write(thread, 'agent', '10:56')
    await recordSlaFromEvent(reply)
    await recordSlaFromEvent(next)
    expect(await nextResponseEvents(thread.conversationId)).toHaveLength(0)
    const stamp = await stampOf(thread.conversationId)
    expect(!!stamp.nextResponseDueAt && !stamp.nextResponseAt).toBe(false)
  })
})
