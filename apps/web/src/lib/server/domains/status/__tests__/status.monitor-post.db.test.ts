/**
 * Posting a monitor's Not posted incident against real Postgres, inside the
 * fixture's always-rolled-back transaction: no incident row before Post, the
 * escalation sweep and its unattended post guard, Post, Snooze, Not an outage
 * and its undo, Post as past incident, and edits that move the posting time.
 * Recovery, reopen and flap damping are in status.monitor-recovery.db.test.ts.
 *
 * The global `db` is the guarded fixture handle, so using it inside a
 * transaction (instead of the transaction handle) fails the test.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, statusComponents, statusMonitorDowntimes } from '@/lib/server/db'
import { MIN_HOLD_MS } from '../status.monitor-downtime'
import {
  dismissDowntime,
  postDowntime,
  postDowntimeAsPastIncident,
  snoozeDowntime,
  undoDismissDowntime,
} from '../status.monitor-post'
import {
  autoPostDowntime,
  nextEscalationAt,
  runEscalationSweep,
  type EscalationDeps,
} from '../status.monitor-escalation'
import { singleDatabaseSourceRegistry } from '../status.monitor-sources'
import { reconcileStatusNotifications } from '../status.service'
import { setStatusMonitorPaused, updateStatusComponent } from '../status.monitors'
import { createMaintenanceWindow } from '../status.maintenance-windows'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
}))

import {
  MIN,
  URL_A,
  URL_B,
  addHeartbeat,
  addMonitor,
  beginPostTest,
  component,
  deps,
  doubles,
  downtime,
  eventsOfType,
  fixture,
  goDown,
  goUp,
  heartbeatGoDown,
  incidents,
  person,
  setLastPing,
  sweepAt,
  updatesOf,
} from './status-monitor-post-harness'

describe.skipIf(!fixture.available)('posting monitor incidents (real Postgres)', () => {
  let monitor: StatusComponentId

  beforeEach(async () => {
    await beginPostTest()
    monitor = await addMonitor()
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  describe('no incident before Post', () => {
    it('a confirmed Down creates no status_incidents row, and the notify sweep finds nothing', async () => {
      const dt = await goDown(monitor)
      expect(dt.state).toBe('not_posted')
      expect(dt.draftTitle).toBe('Acme API is down')
      expect(dt.incidentId).toBeNull()
      expect(await incidents()).toEqual([])
      expect(await reconcileStatusNotifications()).toBe(0)
      expect((await component(monitor)).status).toBe('operational')
    })

    it('the sweep posts nothing before post_at, and its deadline is post_at', async () => {
      const dt = await goDown(monitor)
      expect((await nextEscalationAt())?.getTime()).toBe(dt.postAt!.getTime())
      const result = await runEscalationSweep(new Date(dt.postAt!.getTime() - 1_000), deps)
      expect(result).toEqual({ posted: 0, blocked: 0, rescheduled: 0, skipped: 0 })
      expect(doubles.probedUrls).toEqual([])
      expect(await incidents()).toEqual([])
    })
  })

  describe('the escalation sweep', () => {
    it('posts a due Confirm first incident once, dated at detection, and shows the outage', async () => {
      const dt = await goDown(monitor)
      expect(await sweepAt(dt.postAt)).toEqual({
        posted: 1,
        blocked: 0,
        rescheduled: 0,
        skipped: 0,
      })

      const [incident] = await incidents()
      expect(incident).toMatchObject({
        kind: 'incident',
        title: 'Acme API is down',
        status: 'investigating',
        source: 'monitor',
        autoResolve: true,
        createdBy: null,
        notifySubscribers: true,
        backfilled: false,
        impact: 'critical',
      })
      expect(incident.notifiedAt).toBeInstanceOf(Date)
      expect(incident.startedAt.getTime()).toBe(dt.startedAt.getTime())

      const posted = await downtime(dt.id)
      expect(posted).toMatchObject({
        state: 'posted',
        incidentId: incident.id,
        postedBy: null,
        autoEmailed: true,
      })
      const comp = await component(monitor)
      expect(comp.publishedCheckState).toBe('down')
      expect(comp.status).toBe('major_outage')

      const created = await eventsOfType('status.incident_created')
      expect(created).toHaveLength(1)
      const auto = await eventsOfType('status.monitor_auto_posted')
      expect(auto).toHaveLength(1)
      expect(auto[0].payload).toMatchObject({
        reopened: false,
        emailed: true,
        emailCapReached: false,
      })

      // A second sweep (or the same tick retried) posts nothing more.
      expect(await sweepAt(dt.postAt, 60_000)).toEqual({
        posted: 0,
        blocked: 0,
        rescheduled: 0,
        skipped: 0,
      })
      expect(await incidents()).toHaveLength(1)
      expect(await nextEscalationAt()).toBeNull()
    })

    it('a downtime read as due but posted by a person meanwhile is skipped by compare-and-set', async () => {
      const dt = await goDown(monitor)
      expect(await postDowntime(dt.id, person)).toMatchObject({ ok: true })
      expect(await autoPostDowntime(dt.id, new Date(dt.postAt!.getTime() + 1_000), deps)).toBe(
        'skipped'
      )
      expect(await incidents()).toHaveLength(1)
    })

    it('Post automatically is due at confirmation', async () => {
      monitor = await addMonitor({ publishMode: 'post_automatically' })
      const dt = await goDown(monitor)
      expect(dt.postAt!.getTime()).toBe(dt.confirmedAt!.getTime())
      expect(await sweepAt(dt.postAt)).toMatchObject({ posted: 1 })
    })

    it('a stale Down whose fresh check passes is not posted, and the team is told once', async () => {
      const dt = await goDown(monitor)
      doubles.freshByUrl[URL_A] = 'up'
      expect(await sweepAt(dt.postAt)).toEqual({
        posted: 0,
        blocked: 1,
        rescheduled: 0,
        skipped: 0,
      })
      expect(await sweepAt(dt.postAt, 61_000)).toEqual({
        posted: 0,
        blocked: 1,
        rescheduled: 0,
        skipped: 0,
      })
      expect(doubles.probedUrls).toEqual([URL_A, URL_A])
      expect(await incidents()).toEqual([])
      expect((await downtime(dt.id)).postBlockedReason).toBe('check_passed')
      const blocked = await eventsOfType('status.monitor_post_blocked')
      expect(blocked).toHaveLength(1)
      expect(blocked[0].payload).toMatchObject({ reason: 'check_passed', downtimeId: dt.id })
      // Still due: it is tried again each minute.
      expect((await nextEscalationAt())?.getTime()).toBe(dt.postAt!.getTime())

      // Failing again, it posts.
      doubles.freshByUrl[URL_A] = 'down'
      expect(await sweepAt(dt.postAt, 121_000)).toMatchObject({ posted: 1 })
      expect((await downtime(dt.id)).postBlockedReason).toBeNull()
    })

    it('a fresh check that could not run holds the post back', async () => {
      const dt = await goDown(monitor)
      doubles.freshByUrl[URL_A] = 'not_checked'
      expect(await sweepAt(dt.postAt)).toMatchObject({ posted: 0, blocked: 1 })
      expect((await downtime(dt.id)).postBlockedReason).toBe('not_checked')
    })

    it('a confirming source whose lease lapsed (the prober stopped) holds it back without a probe', async () => {
      const dt = await goDown(monitor)
      doubles.liveSources = new Set(['loc_other'])
      expect(await sweepAt(dt.postAt)).toMatchObject({ posted: 0, blocked: 1 })
      expect(doubles.probedUrls).toEqual([])
      expect((await downtime(dt.id)).postBlockedReason).toBe('source_unavailable')
    })

    it('once its sources can be trusted again it gets a fresh hold, then posts', async () => {
      const dt = await goDown(monitor)
      doubles.liveSources = new Set()
      expect(await sweepAt(dt.postAt)).toMatchObject({ blocked: 1 })

      // The prober is back: confirmed again now, so the team gets the minimum hold.
      doubles.liveSources = new Set(['loc_a'])
      const backAt = Date.now()
      expect(await sweepAt(dt.postAt, 61_000)).toMatchObject({ posted: 0, rescheduled: 1 })
      const moved = await downtime(dt.id)
      expect(moved.postBlockedReason).toBeNull()
      expect(moved.postAt!.getTime()).toBeGreaterThanOrEqual(backAt + MIN_HOLD_MS - 1_000)
      expect(await incidents()).toEqual([])
      expect(await sweepAt(moved.postAt)).toMatchObject({ posted: 1 })
    })

    it('on Post automatically it posts as soon as its sources can be trusted again', async () => {
      monitor = await addMonitor({ publishMode: 'post_automatically' })
      const dt = await goDown(monitor)
      doubles.liveSources = new Set()
      expect(await sweepAt(dt.postAt)).toMatchObject({ blocked: 1 })
      doubles.liveSources = new Set(['loc_a'])
      expect(await sweepAt(dt.postAt, 61_000)).toMatchObject({ posted: 1 })
    })

    it('maintenance that started on the monitor after it went Down holds it back', async () => {
      const dt = await goDown(monitor)
      const start = new Date(Math.floor((Date.now() - 5 * MIN) / MIN) * MIN)
      await createMaintenanceWindow(
        {
          title: 'Database patching',
          message: '',
          componentIds: [monitor],
          postOnStatusPage: false,
          startsOn: start.toISOString().slice(0, 10),
          startTime: start.toISOString().slice(11, 16),
          timezone: 'UTC',
          durationMinutes: 120,
          repeat: 'none',
          repeatDays: [],
        },
        { principalId: null }
      )
      expect(await sweepAt(dt.postAt)).toMatchObject({ posted: 0, blocked: 1 })
      expect((await downtime(dt.id)).postBlockedReason).toBe('maintenance')
      expect(await incidents()).toEqual([])
      expect(doubles.probedUrls).toEqual([])
    })

    it('a source lost while the fresh check ran holds it back', async () => {
      const dt = await goDown(monitor)
      const losing: EscalationDeps = {
        ...deps,
        freshCheck: async () => {
          doubles.liveSources = new Set()
          return 'down'
        },
      }
      expect(
        await runEscalationSweep(new Date(dt.postAt!.getTime() + 1_000), losing)
      ).toMatchObject({ posted: 0, blocked: 1 })
      expect((await downtime(dt.id)).postBlockedReason).toBe('source_unavailable')
    })

    it('an open breaker holds it back', async () => {
      const dt = await goDown(monitor)
      doubles.breakerOpenUntil = new Date(dt.postAt!.getTime() + 10 * MIN)
      expect(await sweepAt(dt.postAt)).toMatchObject({ posted: 0, blocked: 1 })
      expect((await downtime(dt.id)).postBlockedReason).toBe('source_unavailable')
      expect(doubles.probedUrls).toEqual([])
    })

    it('First Up guard: a monitor never Up is held back for good, and a person can still Post', async () => {
      monitor = await addMonitor({ firstUpAt: null })
      const dt = await goDown(monitor)
      expect(await sweepAt(dt.postAt)).toMatchObject({ posted: 0, blocked: 1 })
      expect((await downtime(dt.id)).postBlockedReason).toBe('never_up')
      expect(doubles.probedUrls).toEqual([])
      // Held for good: the workspace is not woken for it again.
      expect(await nextEscalationAt()).toBeNull()
      expect(await sweepAt(dt.postAt, 61_000)).toEqual({
        posted: 0,
        blocked: 0,
        rescheduled: 0,
        skipped: 0,
      })

      expect(await postDowntime(dt.id, person)).toMatchObject({ ok: true })
    })

    it('a monitor never Up that recovers and fails again minutes later is judged afresh', async () => {
      monitor = await addMonitor({ firstUpAt: null })
      const dt = await goDown(monitor)
      await sweepAt(dt.postAt)
      expect((await downtime(dt.id)).postBlockedReason).toBe('never_up')
      // Up once (which arms the First Up guard), then Down again inside the
      // resume window: the same downtime, no longer held for good.
      await goUp(monitor)
      const resumed = await goDown(monitor)
      expect(resumed.id).toBe(dt.id)
      expect(resumed.postBlockedReason).toBeNull()
      expect((await nextEscalationAt())?.getTime()).toBe(dt.postAt!.getTime())
      expect(await sweepAt(dt.postAt, 61_000)).toMatchObject({ posted: 1 })
    })

    describe('a heartbeat', () => {
      it('posts at post_at when still no ping has arrived, without probing', async () => {
        const lastPing = new Date(Date.now() - 10 * MIN)
        monitor = await addHeartbeat(lastPing)
        const dt = await heartbeatGoDown(monitor, lastPing)
        expect(dt.confirmingSources).toEqual(['heartbeat'])
        expect(await sweepAt(dt.postAt)).toMatchObject({ posted: 1, blocked: 0 })
        expect(doubles.probedUrls).toEqual([])
        const posted = await downtime(dt.id)
        expect(posted.state).toBe('posted')
        expect(posted.postBlockedReason).toBeNull()
        expect(await incidents()).toHaveLength(1)
      })

      it('a ping stored after the Down holds the post back', async () => {
        const lastPing = new Date(Date.now() - 10 * MIN)
        monitor = await addHeartbeat(lastPing)
        const dt = await heartbeatGoDown(monitor, lastPing)
        // A ping that was stored but whose Up did not land.
        await setLastPing(monitor, new Date(dt.confirmedAt!.getTime() + 1_000))
        expect(await sweepAt(dt.postAt)).toMatchObject({ posted: 0, blocked: 1 })
        expect((await downtime(dt.id)).postBlockedReason).toBe('check_passed')
        expect(await incidents()).toEqual([])
      })

      it('ingest not alive, or back only briefly, holds it as an unavailable source; then a fresh hold, then it posts', async () => {
        const lastPing = new Date(Date.now() - 10 * MIN)
        monitor = await addHeartbeat(lastPing)
        const dt = await heartbeatGoDown(monitor, lastPing)
        doubles.ingestAliveSince = null
        expect(await sweepAt(dt.postAt)).toMatchObject({ posted: 0, blocked: 1 })
        expect((await downtime(dt.id)).postBlockedReason).toBe('source_unavailable')
        // Still due: the sweep tries again.
        expect(await nextEscalationAt()).not.toBeNull()

        // Back, but only just: a ping sent while it was down may have been lost.
        const backAt = new Date(dt.postAt!.getTime() + MIN)
        doubles.ingestAliveSince = backAt
        expect(await sweepAt(backAt, 30_000)).toMatchObject({ posted: 0, blocked: 1 })
        expect((await downtime(dt.id)).postBlockedReason).toBe('source_unavailable')
        // One alert for the whole ingest outage.
        expect(await eventsOfType('status.monitor_post_blocked')).toHaveLength(1)
        expect(await incidents()).toEqual([])

        // Alive a whole period and grace since, with no ping: confirmed again,
        // so Confirm first gives the team the minimum hold before it posts.
        const trustedAt = new Date(backAt.getTime() + 2 * MIN)
        expect(await sweepAt(trustedAt, 0)).toMatchObject({ posted: 0, rescheduled: 1 })
        const moved = await downtime(dt.id)
        expect(moved.postBlockedReason).toBeNull()
        expect(await incidents()).toEqual([])
        const postAt = Math.max(moved.postAt!.getTime(), trustedAt.getTime())
        expect(await sweepAt(new Date(postAt))).toMatchObject({ posted: 1 })
      })

      it('on Post automatically it posts once ingest has been back a whole period and grace', async () => {
        const lastPing = new Date(Date.now() - 10 * MIN)
        monitor = await addHeartbeat(lastPing)
        await testDb
          .update(statusComponents)
          .set({ publishMode: 'post_automatically' })
          .where(eq(statusComponents.id, monitor))
        const dt = await heartbeatGoDown(monitor, lastPing)
        // Ingest restarted just after the Down was confirmed.
        const backAt = new Date(dt.postAt!.getTime() + 30_000)
        doubles.ingestAliveSince = backAt
        expect(await sweepAt(dt.postAt, MIN)).toMatchObject({ posted: 0, blocked: 1 })
        expect((await downtime(dt.id)).postBlockedReason).toBe('source_unavailable')
        expect(await sweepAt(backAt, 2 * MIN)).toMatchObject({ posted: 1 })
      })
    })

    it('a paused monitor is never posted (its Not posted downtime closed)', async () => {
      const dt = await goDown(monitor)
      await setStatusMonitorPaused(monitor, true)
      expect(await sweepAt(dt.postAt)).toEqual({
        posted: 0,
        blocked: 0,
        rescheduled: 0,
        skipped: 0,
      })
      expect(await incidents()).toEqual([])
    })

    it('a hidden monitor is never posted, by the sweep or a person', async () => {
      monitor = await addMonitor({ visibility: 'hidden' })
      const dt = await goDown(monitor)
      expect(await nextEscalationAt()).toBeNull()
      expect(await sweepAt(dt.postAt)).toEqual({
        posted: 0,
        blocked: 0,
        rescheduled: 0,
        skipped: 0,
      })
      expect(await postDowntime(dt.id, person)).toMatchObject({ ok: false, code: 'HIDDEN' })
      expect(await incidents()).toEqual([])
    })

    it('over the daily email cap it posts without the email and says so', async () => {
      doubles.emailCap = 1
      const other = await addMonitor({ checkConfig: { url: URL_B } })
      const first = await goDown(monitor)
      const second = await goDown(other)
      const at = new Date(Math.max(first.postAt!.getTime(), second.postAt!.getTime()) + 1_000)
      expect(await runEscalationSweep(at, deps)).toMatchObject({ posted: 2 })

      const rows = await incidents()
      expect(rows.map((r) => r.notifySubscribers).sort()).toEqual([false, true])
      // Each is claimed, emailed or not, so no sweep announces it again.
      expect(rows.every((r) => r.notifiedAt instanceof Date)).toBe(true)
      const auto = (await eventsOfType('status.monitor_auto_posted')).map((e) => e.payload)
      expect(auto).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ emailed: true, emailCapReached: false }),
          expect.objectContaining({ emailed: false, emailCapReached: true }),
        ])
      )
      const subscriberEvents = (await eventsOfType('status.incident_created')).map(
        (e) => (e.payload as { incident: { notifySubscribers: boolean } }).incident
      )
      expect(subscriberEvents.map((i) => i.notifySubscribers).sort()).toEqual([false, true])
    })

    it('one row failing does not stop the rest of the sweep', async () => {
      const other = await addMonitor({ checkConfig: { url: URL_B } })
      const first = await goDown(monitor)
      const second = await goDown(other)
      const failing: EscalationDeps = {
        ...deps,
        freshCheck: async (m) => {
          if ((m.checkConfig as { url: string }).url === URL_A) throw new Error('probe crashed')
          return 'down'
        },
      }
      const at = new Date(Math.max(first.postAt!.getTime(), second.postAt!.getTime()) + 1_000)
      expect(await runEscalationSweep(at, failing)).toMatchObject({ posted: 1 })
      expect((await downtime(first.id)).state).toBe('not_posted')
      expect((await downtime(second.id)).state).toBe('posted')
    })
  })

  describe('Snooze', () => {
    it('moves the deadline: nothing posts before it, and it posts at it', async () => {
      const dt = await goDown(monitor)
      const until = new Date(dt.postAt!.getTime() + 30 * MIN)
      expect(await snoozeDowntime(dt.id, person, until)).toEqual({ ok: true })

      const snoozed = await downtime(dt.id)
      expect(snoozed.postAt!.getTime()).toBe(until.getTime())
      expect(snoozed.snoozedUntil!.getTime()).toBe(until.getTime())
      expect(snoozed.snoozedBy).toBe(person)
      expect((await nextEscalationAt())?.getTime()).toBe(until.getTime())

      expect(await sweepAt(dt.postAt)).toEqual({
        posted: 0,
        blocked: 0,
        rescheduled: 0,
        skipped: 0,
      })
      expect(await runEscalationSweep(new Date(until.getTime() - 1_000), deps)).toMatchObject({
        posted: 0,
      })
      expect(await sweepAt(until)).toMatchObject({ posted: 1 })
    })

    it('is refused for one held until a person acts, and leaves the hold as it was', async () => {
      monitor = await addMonitor({ firstUpAt: null })
      const dt = await goDown(monitor)
      await sweepAt(dt.postAt)
      const held = await downtime(dt.id)
      expect(held.postBlockedReason).toBe('never_up')

      expect(await snoozeDowntime(dt.id, person, new Date(Date.now() + 30 * MIN))).toMatchObject({
        ok: false,
        code: 'HELD',
        reason: 'never_up',
      })
      const after = await downtime(dt.id)
      expect(after.postBlockedReason).toBe('never_up')
      expect(after.postAt).toEqual(held.postAt)
      expect(after.snoozedUntil).toBeNull()
      expect(after.snoozedBy).toBeNull()
      expect(await nextEscalationAt()).toBeNull()
    })

    it('is refused for a monitor never Up while its first hold still runs', async () => {
      monitor = await addMonitor({ firstUpAt: null })
      const dt = await goDown(monitor)
      expect(dt.postBlockedReason).toBeNull()
      expect(await snoozeDowntime(dt.id, person, new Date(Date.now() + 30 * MIN))).toMatchObject({
        ok: false,
        code: 'HELD',
        reason: 'never_up',
      })
      const after = await downtime(dt.id)
      expect(after.postAt).toEqual(dt.postAt)
      expect(after.snoozedUntil).toBeNull()
    })

    it('is refused for a hidden monitor, which never posts', async () => {
      monitor = await addMonitor({ visibility: 'hidden' })
      const dt = await goDown(monitor)
      expect(await snoozeDowntime(dt.id, person, new Date(Date.now() + 30 * MIN))).toMatchObject({
        ok: false,
        code: 'HIDDEN',
      })
      expect((await downtime(dt.id)).snoozedUntil).toBeNull()
    })

    it('still moves one held for a reason that clears by itself', async () => {
      const dt = await goDown(monitor)
      doubles.freshByUrl[URL_A] = 'not_checked'
      await sweepAt(dt.postAt)
      expect((await downtime(dt.id)).postBlockedReason).toBe('not_checked')

      const until = new Date(Date.now() + 30 * MIN)
      expect(await snoozeDowntime(dt.id, person, until)).toEqual({ ok: true })
      const snoozed = await downtime(dt.id)
      expect(snoozed.postBlockedReason).toBeNull()
      expect(snoozed.postAt).toEqual(until)
      doubles.freshByUrl[URL_A] = 'down'
      expect(await sweepAt(until)).toMatchObject({ posted: 1 })
    })

    it('refuses a time in the past or too far ahead', async () => {
      const dt = await goDown(monitor)
      expect(await snoozeDowntime(dt.id, person, new Date(Date.now() - 1_000))).toMatchObject({
        ok: false,
        code: 'INVALID_TIME',
      })
      expect(
        await snoozeDowntime(dt.id, person, new Date(Date.now() + 8 * 24 * 60 * MIN))
      ).toMatchObject({ ok: false, code: 'INVALID_TIME' })
    })

    it('a snooze committed after the sweep read the row wins: that tick posts nothing', async () => {
      const dt = await goDown(monitor)
      const due = new Date(dt.postAt!.getTime() + 1_000)
      const snoozing: EscalationDeps = {
        ...deps,
        freshCheck: async () => {
          await snoozeDowntime(dt.id, person, new Date(dt.postAt!.getTime() + 30 * MIN))
          return 'down'
        },
      }
      expect(await autoPostDowntime(dt.id, due, snoozing)).toBe('skipped')
      expect(await incidents()).toEqual([])
    })
  })

  describe('refusals after posting', () => {
    it('Post, Snooze, Not an outage and Post as past incident say when it posted', async () => {
      const dt = await goDown(monitor)
      expect(await sweepAt(dt.postAt)).toMatchObject({ posted: 1 })
      const postedAt = (await downtime(dt.id)).postedAt

      const already = { ok: false, code: 'ALREADY_POSTED', postedAt }
      expect(await postDowntime(dt.id, person)).toMatchObject(already)
      expect(await snoozeDowntime(dt.id, person, new Date(Date.now() + 30 * MIN))).toMatchObject(
        already
      )
      expect(await dismissDowntime(dt.id, person)).toMatchObject(already)
      expect(await postDowntimeAsPastIncident(dt.id, person)).toMatchObject(already)
      expect(await incidents()).toHaveLength(1)
    })
  })

  describe('Post by a person', () => {
    it('posts at once, skipping the guard, as theirs (no auto-resolve)', async () => {
      doubles.liveSources = new Set()
      doubles.freshByUrl[URL_A] = 'up'
      const dt = await goDown(monitor)
      const result = await postDowntime(dt.id, person)
      expect(result).toMatchObject({ ok: true, emailed: true })

      const [incident] = await incidents()
      expect(incident).toMatchObject({
        createdBy: person,
        autoResolve: false,
        source: 'monitor',
        notifySubscribers: true,
      })
      expect(await downtime(dt.id)).toMatchObject({ state: 'posted', postedBy: person })
      expect((await component(monitor)).status).toBe('major_outage')
      const posted = await eventsOfType('status.monitor_posted')
      expect(posted).toHaveLength(1)
      expect(posted[0].payload).toMatchObject({ postedBy: person, pastIncident: false })
    })

    it('can post without the email', async () => {
      const dt = await goDown(monitor)
      await postDowntime(dt.id, person, { notifySubscribers: false })
      const [incident] = await incidents()
      expect(incident.notifySubscribers).toBe(false)
      expect(incident.notifiedAt).toBeInstanceOf(Date)
    })
  })

  describe('Not an outage', () => {
    it('is never posted, then undo gives it a fresh hold', async () => {
      const dt = await goDown(monitor)
      expect(await dismissDowntime(dt.id, person)).toEqual({ ok: true })
      expect(await downtime(dt.id)).toMatchObject({ state: 'dismissed', dismissedBy: person })
      expect(await nextEscalationAt()).toBeNull()
      expect(await sweepAt(dt.postAt)).toEqual({
        posted: 0,
        blocked: 0,
        rescheduled: 0,
        skipped: 0,
      })
      expect(await postDowntime(dt.id, person)).toMatchObject({ ok: false, code: 'DISMISSED' })
      expect(await snoozeDowntime(dt.id, person, new Date(Date.now() + MIN))).toMatchObject({
        code: 'DISMISSED',
      })

      // Undone long after post_at, it does not post on the very next tick.
      const undoneAt = Date.now()
      expect(await undoDismissDowntime(dt.id)).toEqual({ ok: true })
      const undone = await downtime(dt.id)
      expect(undone).toMatchObject({ state: 'not_posted', dismissedBy: null, dismissedAt: null })
      expect(undone.postAt!.getTime()).toBeGreaterThanOrEqual(undoneAt + MIN_HOLD_MS - 1_000)
      expect(await undoDismissDowntime(dt.id)).toMatchObject({ code: 'NOT_DISMISSED' })
    })

    it('undo keeps a hold that only a person clears, so it promises no post', async () => {
      monitor = await addMonitor({ firstUpAt: null })
      const dt = await goDown(monitor)
      await sweepAt(dt.postAt)
      expect((await downtime(dt.id)).postBlockedReason).toBe('never_up')
      expect(await dismissDowntime(dt.id, person)).toEqual({ ok: true })

      expect(await undoDismissDowntime(dt.id)).toEqual({ ok: true })
      expect(await downtime(dt.id)).toMatchObject({
        state: 'not_posted',
        postBlockedReason: 'never_up',
      })
      expect(await snoozeDowntime(dt.id, person, new Date(Date.now() + 30 * MIN))).toMatchObject({
        code: 'HELD',
        reason: 'never_up',
      })
      expect(await nextEscalationAt()).toBeNull()
    })

    it('a recovered, dismissed one cannot be posted as a past incident', async () => {
      const dt = await goDown(monitor)
      await goUp(monitor)
      expect(await dismissDowntime(dt.id, person)).toEqual({ ok: true })
      expect(await postDowntimeAsPastIncident(dt.id, person)).toMatchObject({ code: 'DISMISSED' })
      expect(await incidents()).toEqual([])
    })
  })

  describe('recovery before post_at', () => {
    it('cancels the post; it stays Not posted and can be posted as a past incident', async () => {
      const dt = await goDown(monitor)
      await goUp(monitor)
      const ended = await downtime(dt.id)
      expect(ended).toMatchObject({ state: 'not_posted', endReason: 'recovered' })
      expect(await nextEscalationAt()).toBeNull()
      expect(await sweepAt(dt.postAt)).toEqual({
        posted: 0,
        blocked: 0,
        rescheduled: 0,
        skipped: 0,
      })
      expect(await postDowntime(dt.id, person)).toMatchObject({ ok: false, code: 'RECOVERED' })

      expect(await postDowntimeAsPastIncident(dt.id, person)).toMatchObject({
        ok: true,
        emailed: false,
      })
      const [incident] = await incidents()
      expect(incident).toMatchObject({
        status: 'resolved',
        backfilled: true,
        notifiedAt: null,
        createdBy: person,
      })
      expect(incident.startedAt.getTime()).toBe(ended.startedAt.getTime())
      expect(incident.resolvedAt!.getTime()).toBe(ended.endedAt!.getTime())
      expect(await eventsOfType('status.incident_created')).toEqual([])
      // Over already: the page is not touched.
      expect((await component(monitor)).status).toBe('operational')
      expect((await component(monitor)).publishedCheckState).not.toBe('down')
    })

    it('a past incident posted with the email is emailed as resolved, never as new', async () => {
      const dt = await goDown(monitor)
      await goUp(monitor)
      expect(
        await postDowntimeAsPastIncident(dt.id, person, { notifySubscribers: true })
      ).toMatchObject({ ok: true, emailed: true })
      const [incident] = await incidents()
      // The publish is quiet: no "new incident" email for something already over.
      expect(incident).toMatchObject({
        status: 'resolved',
        backfilled: false,
        notifySubscribers: false,
      })
      expect(incident.notifiedAt).toBeInstanceOf(Date)
      const created = await eventsOfType('status.incident_created')
      expect(created).toHaveLength(1)
      expect(created[0].payload).toMatchObject({ incident: { notifySubscribers: false } })
      // Its one update, the resolution, carries the email.
      const [update] = await updatesOf(incident.id)
      expect(update).toMatchObject({ status: 'resolved' })
      expect(update.notifiedAt).toBeInstanceOf(Date)
      const updated = await eventsOfType('status.incident_updated')
      expect(updated).toHaveLength(1)
      expect(updated[0].payload).toMatchObject({
        incidentId: incident.id,
        updateId: update.id,
        status: 'resolved',
        notifySubscribers: true,
      })
    })

    it('Post as past incident is refused while still down', async () => {
      const dt = await goDown(monitor)
      expect(await postDowntimeAsPastIncident(dt.id, person)).toMatchObject({
        code: 'NOT_RECOVERED',
      })
    })
  })

  describe('edits', () => {
    it('switching to Post automatically makes an open Not posted incident due now', async () => {
      const dt = await goDown(monitor)
      await updateStatusComponent(monitor, { monitor: { publishMode: 'post_automatically' } })
      const moved = await downtime(dt.id)
      expect(moved.postAt!.getTime()).toBe(dt.confirmedAt!.getTime())
    })

    it('a hidden monitor made visible mid-outage gets the minimum hold', async () => {
      monitor = await addMonitor({ visibility: 'hidden' })
      const dt = await goDown(monitor)
      // Long overdue by the time it is unhidden.
      await testDb
        .update(statusMonitorDowntimes)
        .set({ postAt: new Date(Date.now() - 30 * MIN) })
        .where(eq(statusMonitorDowntimes.id, dt.id))
      const unhiddenAt = Date.now()
      await updateStatusComponent(
        monitor,
        { monitor: { visibility: 'everyone' } },
        { limits: async () => OSS_TIER_LIMITS, registry: singleDatabaseSourceRegistry }
      )
      const after = await downtime(dt.id)
      expect(after.postAt!.getTime()).toBeGreaterThanOrEqual(unhiddenAt + MIN_HOLD_MS - 1_000)
    })

    it('a snoozed incident keeps its snooze through a publish mode edit', async () => {
      const dt = await goDown(monitor)
      const until = new Date(Date.now() + 40 * MIN)
      await snoozeDowntime(dt.id, person, until)
      await updateStatusComponent(monitor, { monitor: { publishMode: 'post_automatically' } })
      expect((await downtime(dt.id)).postAt!.getTime()).toBe(until.getTime())
    })
  })
})
