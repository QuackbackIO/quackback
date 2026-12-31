/**
 * Real-DB coverage for the ticket-anchored TTR clock's two timer-driven
 * trigger scans (support platform §4.6): sweepApproachingTicketSlaBreaches /
 * sweepTicketSlaBreachTriggers, plus claimTicketSlaTimerTriggerMarker.
 * The scans leave the marker for the caller to claim per dispatched
 * candidate. The ticket-specific wrinkle: a BACK-OFFICE ticket (no linked
 * CUSTOMER conversation) is never returned as a candidate — its marker is
 * claimed INLINE instead, so later ticks stop re-scanning a candidate that
 * can never dispatch. See resolveTicketTriggerTarget in ticket-sla.sweep.ts.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import {
  createId,
  type PrincipalId,
  type UserId,
  type ConversationId,
  type TicketId,
  type TicketStatusId,
} from '@quackback/ids'

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  tickets,
  ticketStatuses,
  ticketConversations,
  conversations,
  slaEvents,
  slaPolicies,
  user,
  principal,
  eq,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const workspaceHours = vi.hoisted(() => ({
  schedule: {
    enabled: false,
    timezone: 'UTC',
    intervals: [] as { day: number; start: string; end: string }[],
  },
}))
vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: vi.fn(async () => workspaceHours.schedule),
}))

import { createSlaPolicy } from '../sla-policy.service'
import {
  applySlaToTicket,
  recordTicketResolution,
  pauseTicketSlaOnPending,
  resumeTicketSlaFromPending,
  type TicketSlaApplied,
} from '../ticket-sla.service'
import {
  claimTicketSlaTimerTriggerMarker,
  sweepApproachingTicketSlaBreaches,
  sweepTicketSlaBreachTriggers,
  sweepOverdueTicketSlaBreaches,
} from '../ticket-sla.sweep'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ slaApplied: tickets.slaApplied }).from(tickets).limit(0)
    await db.select({ ticketId: slaEvents.ticketId }).from(slaEvents).limit(0)
    await db.select({ ttr: slaPolicies.timeToResolveTargetSecs }).from(slaPolicies).limit(0)
  },
})
afterAll(() => fixture.close())

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

async function seedStatus(
  category: 'open' | 'pending' | 'closed' = 'open'
): Promise<TicketStatusId> {
  const [row] = await testDb
    .insert(ticketStatuses)
    .values({ name: `T-${category}-${suffix()}`, slug: `t_${category}_${suffix()}`, category })
    .returning()
  return row.id
}

/** Seed a ticket of the given type; when `linked` is true, also seed the
 *  conversation it is CUSTOMER-linked to and return both. */
async function seedTicket(opts?: {
  type?: 'customer' | 'back_office'
  linked?: boolean
}): Promise<{ ticketId: TicketId; conversationId: ConversationId | null }> {
  const statusId = await seedStatus()
  const [ticket] = await testDb
    .insert(tickets)
    .values({ type: opts?.type ?? 'customer', title: `Ticket-${suffix()}`, statusId })
    .returning()
  if (!opts?.linked) return { ticketId: ticket.id, conversationId: null }

  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: `Visitor-${suffix()}` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'member', type: 'user', createdAt: new Date() })
  const [conv] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: principalId, channel: 'messenger' })
    .returning()
  await testDb.insert(ticketConversations).values({
    ticketId: ticket.id,
    conversationId: conv.id,
    ticketType: 'customer',
  })
  return { ticketId: ticket.id, conversationId: conv.id }
}

async function loadStamp(ticketId: TicketId): Promise<TicketSlaApplied | null> {
  const [row] = await testDb
    .select({ slaApplied: tickets.slaApplied })
    .from(tickets)
    .where(eq(tickets.id, ticketId))
  return (row?.slaApplied as TicketSlaApplied | undefined) ?? null
}

/** The EventConversationRef a plain seeded conversation resolves to (status
 *  'open', channel 'messenger', priority 'none', unassigned). */
function conversationRef(conversationId: ConversationId) {
  return {
    id: conversationId,
    status: 'open',
    channel: 'messenger',
    priority: 'none',
    assignedTeamId: null,
  }
}

describe.skipIf(!fixture.available)('ticket SLA timer-trigger scans (real DB, rolled back)', () => {
  beforeEach(() => {
    workspaceHours.schedule = { enabled: false, timezone: 'UTC', intervals: [] }
    return fixture.begin()
  })
  afterEach(fixture.rollback)

  it.each(['warning', 'breach'] as const)(
    'leaves the ticket %s eligible after a failed transaction',
    async (marker) => {
      const { ticketId } = await seedTicket({ linked: true })
      const policy = await createSlaPolicy({ name: 'TTR', timeToResolveTargetSecs: 3600 })
      await applySlaToTicket(ticketId, policy.id, new Date('2026-01-05T10:00:00Z'))
      const warning = marker === 'warning'
      const now = new Date(warning ? '2026-01-05T10:50:00Z' : '2026-01-05T11:05:00Z')
      const scan = () =>
        warning ? sweepApproachingTicketSlaBreaches(15, now) : sweepTicketSlaBreachTriggers(now)
      const [candidate] = await scan()
      expect(candidate.ticketId).toBe(ticketId)
      await expect(
        testDb.transaction(async (tx) => {
          expect(await claimTicketSlaTimerTriggerMarker(candidate, marker, now, tx)).toBe(true)
          throw new Error('event unavailable')
        })
      ).rejects.toThrow('event unavailable')
      const field = warning ? 'resolutionWarningFiredAt' : 'resolutionBreachTriggerFiredAt'
      expect((await loadStamp(ticketId))?.[field]).toBeFalsy()
      expect(await scan()).toEqual([candidate])
    }
  )

  describe('sweepApproachingTicketSlaBreaches + claimTicketSlaTimerTriggerMarker(warning)', () => {
    it('rejects a stale warning when only the policy changed after the scan', async () => {
      const { ticketId } = await seedTicket({ linked: true })
      const applied = new Date('2026-01-05T10:00:00Z')
      const now = new Date('2026-01-05T10:50:00Z')
      const apply = async (name: string) => {
        const policy = await createSlaPolicy({ name, timeToResolveTargetSecs: 3600 })
        await applySlaToTicket(ticketId, policy.id, applied)
        return policy.id
      }
      await apply('First')
      const [old] = await sweepApproachingTicketSlaBreaches(15, now)
      const policyId = await apply('Replacement')
      expect(await claimTicketSlaTimerTriggerMarker(old, 'warning', now)).toBe(false)
      const [current] = await sweepApproachingTicketSlaBreaches(15, now)
      expect(current).toEqual({ ...old, policyId })
      expect(await claimTicketSlaTimerTriggerMarker(current, 'warning', now)).toBe(true)
    })

    it('scans a linked ticket whose TTR clock enters the lead window WITHOUT claiming; the claim then stamps the marker exactly once', async () => {
      const { ticketId, conversationId } = await seedTicket({ linked: true })
      const policy = await createSlaPolicy({ name: 'TTR', timeToResolveTargetSecs: 3600 })
      // Due 11:00. At 10:50, 10 minutes out — inside a 15-minute lead window.
      await applySlaToTicket(ticketId, policy.id, new Date('2026-01-05T10:00:00Z'))

      const first = await sweepApproachingTicketSlaBreaches(15, new Date('2026-01-05T10:50:00Z'))
      expect(first).toEqual([
        {
          conversationId,
          conversation: conversationRef(conversationId!),
          ticketId,
          ticket: {
            id: ticketId,
            number: expect.any(Number),
            type: 'customer',
            priority: 'none',
            assignedPrincipalId: null,
            assignedTeamId: null,
          },
          policyId: policy.id,
          clock: 'time_to_resolve',
          dueAt: '2026-01-05T11:00:00.000Z',
          appliedAt: '2026-01-05T10:00:00.000Z',
        },
      ])
      // Scan alone must not claim (claim-after-enqueue).
      expect((await loadStamp(ticketId))?.resolutionWarningFiredAt).toBeFalsy()

      expect(
        await claimTicketSlaTimerTriggerMarker(
          first[0],
          'warning',
          new Date('2026-01-05T10:50:00Z')
        )
      ).toBe(true)
      expect((await loadStamp(ticketId))?.resolutionWarningFiredAt).toBe('2026-01-05T10:50:00.000Z')
      // A sibling claim loses the CAS; a re-scan never returns the clock again.
      expect(
        await claimTicketSlaTimerTriggerMarker(
          first[0],
          'warning',
          new Date('2026-01-05T10:51:00Z')
        )
      ).toBe(false)
      expect(await sweepApproachingTicketSlaBreaches(15, new Date('2026-01-05T10:55:00Z'))).toEqual(
        []
      )
    })

    it('does not scan a clock still outside the lead window, or one already past due', async () => {
      const { ticketId } = await seedTicket({ linked: true })
      const policy = await createSlaPolicy({ name: 'TTR', timeToResolveTargetSecs: 3600 })
      await applySlaToTicket(ticketId, policy.id, new Date('2026-01-05T10:00:00Z'))

      // 30 minutes left, outside a 15-minute lead.
      expect(await sweepApproachingTicketSlaBreaches(15, new Date('2026-01-05T10:30:00Z'))).toEqual(
        []
      )
      // Past due — that is sla.breached's job, not a warning.
      expect(await sweepApproachingTicketSlaBreaches(15, new Date('2026-01-05T11:05:00Z'))).toEqual(
        []
      )
    })

    it('never scans a settled clock', async () => {
      const { ticketId } = await seedTicket({ linked: true })
      const policy = await createSlaPolicy({ name: 'TTR', timeToResolveTargetSecs: 3600 })
      await applySlaToTicket(ticketId, policy.id, new Date('2026-01-05T10:00:00Z'))
      await recordTicketResolution(ticketId, new Date('2026-01-05T10:45:00Z'))

      expect(await sweepApproachingTicketSlaBreaches(15, new Date('2026-01-05T10:50:00Z'))).toEqual(
        []
      )
    })

    it('a settle landing between scan and claim suppresses the claim (A2)', async () => {
      const { ticketId } = await seedTicket({ linked: true })
      const policy = await createSlaPolicy({ name: 'TTR', timeToResolveTargetSecs: 3600 })
      await applySlaToTicket(ticketId, policy.id, new Date('2026-01-05T10:00:00Z'))

      const [candidate] = await sweepApproachingTicketSlaBreaches(
        15,
        new Date('2026-01-05T10:50:00Z')
      )
      expect(candidate).toBeTruthy()
      // The close lands after the scan but before the claim: the claim's CAS
      // re-checks `resolvedAt`, so it misses and the marker stays truthful.
      await recordTicketResolution(ticketId, new Date('2026-01-05T10:52:00Z'))

      expect(
        await claimTicketSlaTimerTriggerMarker(
          candidate,
          'warning',
          new Date('2026-01-05T10:53:00Z')
        )
      ).toBe(false)
      expect((await loadStamp(ticketId))?.resolutionWarningFiredAt).toBeFalsy()
    })

    it('never scans a currently-paused clock, and scans against the pause-shifted deadline after a resume', async () => {
      const { ticketId, conversationId } = await seedTicket({ linked: true })
      const policy = await createSlaPolicy({ name: 'TTR', timeToResolveTargetSecs: 3600 })
      await applySlaToTicket(ticketId, policy.id, new Date('2026-01-05T10:00:00Z'))
      // Paused 10:20 -> 10:50 (30 min): due shifts from 11:00 to 11:30.
      await pauseTicketSlaOnPending(ticketId, new Date('2026-01-05T10:20:00Z'))

      // The stamped due date (11:00) is inside the lead window at 10:50, but paused.
      expect(await sweepApproachingTicketSlaBreaches(15, new Date('2026-01-05T10:50:00Z'))).toEqual(
        []
      )

      await resumeTicketSlaFromPending(ticketId, new Date('2026-01-05T10:50:00Z'))
      // Inside the shifted window (15 min before 11:30).
      const scanned = await sweepApproachingTicketSlaBreaches(15, new Date('2026-01-05T11:16:00Z'))
      expect(scanned).toEqual([
        expect.objectContaining({
          conversationId,
          ticketId,
          clock: 'time_to_resolve',
          dueAt: '2026-01-05T11:30:00.000Z',
        }),
      ])
    })

    it('does not block, or get blocked by, the per-minute breach-reporting sweep (distinct marker fields)', async () => {
      const { ticketId } = await seedTicket({ linked: true })
      const policy = await createSlaPolicy({ name: 'TTR', timeToResolveTargetSecs: 3600 })
      await applySlaToTicket(ticketId, policy.id, new Date('2026-01-05T10:00:00Z'))

      // Warning fires first (10:50), then the clock actually breaches (11:05) —
      // the reporting sweep's own claim must still succeed independently.
      const [candidate] = await sweepApproachingTicketSlaBreaches(
        15,
        new Date('2026-01-05T10:50:00Z')
      )
      expect(
        await claimTicketSlaTimerTriggerMarker(
          candidate,
          'warning',
          new Date('2026-01-05T10:50:00Z')
        )
      ).toBe(true)
      expect((await sweepOverdueTicketSlaBreaches(new Date('2026-01-05T11:05:00Z'))).recorded).toBe(
        1
      )
    })

    it("claims a back-office ticket's marker inline without returning a dispatch candidate (documented v1 limitation)", async () => {
      // A back-office ticket has no linked CUSTOMER conversation, so there is
      // no conversation context to run a workflow against — and no dispatch
      // to protect from loss, so the fire-once marker is claimed inline
      // (a later tick must not keep re-scanning it).
      const { ticketId } = await seedTicket({ type: 'back_office' })
      const policy = await createSlaPolicy({ name: 'TTR', timeToResolveTargetSecs: 3600 })
      await applySlaToTicket(ticketId, policy.id, new Date('2026-01-05T10:00:00Z'))

      expect(await sweepApproachingTicketSlaBreaches(15, new Date('2026-01-05T10:50:00Z'))).toEqual(
        []
      )
      // ...but the marker WAS claimed (fire-once holds without a dispatch).
      const stamp = await loadStamp(ticketId)
      expect(stamp?.resolutionWarningFiredAt).toBe('2026-01-05T10:50:00.000Z')
    })
  })

  describe('sweepTicketSlaBreachTriggers + claimTicketSlaTimerTriggerMarker(breach)', () => {
    it('scans an overdue, unsettled TTR clock; the claim stamps the trigger marker exactly once', async () => {
      const { ticketId, conversationId } = await seedTicket({ linked: true })
      const policy = await createSlaPolicy({ name: 'TTR', timeToResolveTargetSecs: 3600 })
      await applySlaToTicket(ticketId, policy.id, new Date('2026-01-05T10:00:00Z'))

      const first = await sweepTicketSlaBreachTriggers(new Date('2026-01-05T11:05:00Z'))
      expect(first).toEqual([
        {
          conversationId,
          conversation: conversationRef(conversationId!),
          ticketId,
          ticket: {
            id: ticketId,
            number: expect.any(Number),
            type: 'customer',
            priority: 'none',
            assignedPrincipalId: null,
            assignedTeamId: null,
          },
          policyId: policy.id,
          clock: 'time_to_resolve',
          dueAt: '2026-01-05T11:00:00.000Z',
          appliedAt: '2026-01-05T10:00:00.000Z',
        },
      ])
      expect((await loadStamp(ticketId))?.resolutionBreachTriggerFiredAt).toBeFalsy()

      expect(
        await claimTicketSlaTimerTriggerMarker(first[0], 'breach', new Date('2026-01-05T11:05:00Z'))
      ).toBe(true)
      expect((await loadStamp(ticketId))?.resolutionBreachTriggerFiredAt).toBe(
        '2026-01-05T11:05:00.000Z'
      )
      expect(await sweepTicketSlaBreachTriggers(new Date('2026-01-05T11:10:00Z'))).toEqual([])
    })

    it('does not scan a clock not yet due, a settled clock, or a paused one', async () => {
      const notDue = await seedTicket({ linked: true })
      const settled = await seedTicket({ linked: true })
      const paused = await seedTicket({ linked: true })
      const policy = await createSlaPolicy({ name: 'TTR', timeToResolveTargetSecs: 3600 })
      for (const { ticketId } of [notDue, settled, paused]) {
        await applySlaToTicket(ticketId, policy.id, new Date('2026-01-05T10:00:00Z'))
      }
      await recordTicketResolution(settled.ticketId, new Date('2026-01-05T10:45:00Z'))
      await pauseTicketSlaOnPending(paused.ticketId, new Date('2026-01-05T10:30:00Z'))

      expect(await sweepTicketSlaBreachTriggers(new Date('2026-01-05T10:45:00Z'))).toEqual([])
      expect(await sweepTicketSlaBreachTriggers(new Date('2026-01-05T11:05:00Z'))).toEqual([
        expect.objectContaining({ ticketId: notDue.ticketId }),
      ])
    })

    it('looks back one day: a clock that breached longer ago is left alone', async () => {
      const { ticketId } = await seedTicket({ linked: true })
      const policy = await createSlaPolicy({ name: 'TTR', timeToResolveTargetSecs: 3600 })
      await applySlaToTicket(ticketId, policy.id, new Date('2026-01-05T10:00:00Z'))

      // Due 11:00 on the 5th: still inside the lookback at 10:59 the next day,
      // outside it a minute after 11:00.
      expect(await sweepTicketSlaBreachTriggers(new Date('2026-01-06T10:59:00Z'))).toEqual([
        expect.objectContaining({ ticketId }),
      ])
      expect(await sweepTicketSlaBreachTriggers(new Date('2026-01-06T11:01:00Z'))).toEqual([])
    })

    it('a settle landing between scan and claim suppresses the claim (A2)', async () => {
      const { ticketId } = await seedTicket({ linked: true })
      const policy = await createSlaPolicy({ name: 'TTR', timeToResolveTargetSecs: 3600 })
      await applySlaToTicket(ticketId, policy.id, new Date('2026-01-05T10:00:00Z'))

      const [candidate] = await sweepTicketSlaBreachTriggers(new Date('2026-01-05T11:05:00Z'))
      expect(candidate).toBeTruthy()
      await recordTicketResolution(ticketId, new Date('2026-01-05T11:06:00Z'))

      expect(
        await claimTicketSlaTimerTriggerMarker(
          candidate,
          'breach',
          new Date('2026-01-05T11:07:00Z')
        )
      ).toBe(false)
      expect((await loadStamp(ticketId))?.resolutionBreachTriggerFiredAt).toBeFalsy()
    })

    it('is independent of the per-minute breach-reporting sweep having already claimed its own marker', async () => {
      const { ticketId } = await seedTicket({ linked: true })
      const policy = await createSlaPolicy({ name: 'TTR', timeToResolveTargetSecs: 3600 })
      await applySlaToTicket(ticketId, policy.id, new Date('2026-01-05T10:00:00Z'))

      // The per-minute reporting sweep claims its own marker first...
      expect((await sweepOverdueTicketSlaBreaches(new Date('2026-01-05T11:05:00Z'))).recorded).toBe(
        1
      )
      // ...but the trigger sweep still scans + claims once off its own,
      // distinct marker.
      const [candidate] = await sweepTicketSlaBreachTriggers(new Date('2026-01-05T11:06:00Z'))
      expect(candidate).toBeTruthy()
      expect(
        await claimTicketSlaTimerTriggerMarker(
          candidate,
          'breach',
          new Date('2026-01-05T11:06:00Z')
        )
      ).toBe(true)
      expect(await sweepTicketSlaBreachTriggers(new Date('2026-01-05T11:07:00Z'))).toEqual([])
    })

    it("claims a back-office ticket's marker inline without returning a dispatch candidate (documented v1 limitation)", async () => {
      const { ticketId } = await seedTicket({ type: 'back_office' })
      const policy = await createSlaPolicy({ name: 'TTR', timeToResolveTargetSecs: 3600 })
      await applySlaToTicket(ticketId, policy.id, new Date('2026-01-05T10:00:00Z'))

      expect(await sweepTicketSlaBreachTriggers(new Date('2026-01-05T11:05:00Z'))).toEqual([])
      const stamp = await loadStamp(ticketId)
      expect(stamp?.resolutionBreachTriggerFiredAt).toBe('2026-01-05T11:05:00.000Z')
      // And the breach itself is still recorded (the reporting axis needs no
      // conversation): the marker claim above doesn't consume the reporting
      // sweep's own, distinct marker.
      expect((await sweepOverdueTicketSlaBreaches(new Date('2026-01-05T11:06:00Z'))).recorded).toBe(
        1
      )
      const kinds = (
        await testDb.select().from(slaEvents).where(eq(slaEvents.ticketId, ticketId))
      ).map((e) => e.kind)
      expect(kinds).toContain('time_to_resolve_breached')
    })
  })
})
