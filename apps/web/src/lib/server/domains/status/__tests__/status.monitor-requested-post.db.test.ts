/**
 * Post from an API key or an AI assistant against real Postgres: no person is
 * looking, so it goes through the unattended post guard and a hold comes back
 * as a BLOCKED refusal naming why. Nothing is posted or emailed when held.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type StatusComponentId } from '@quackback/ids'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, events, statusMonitorDowntimes } from '@/lib/server/db'
import { setStatusMonitorPaused, updateStatusComponent } from '../status.monitors'
import { dismissDowntime, snoozeDowntime, undoDismissDowntime } from '../status.monitor-post'
import { MIN_HOLD_MS } from '../status.monitor-timing'
import { singleDatabaseSourceRegistry } from '../status.monitor-sources'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'
import {
  postDowntimeAsPastIncidentGuarded,
  postDowntimeGuarded,
} from '../status.monitor-requested-post'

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
  addMonitor,
  beginPostTest,
  deps,
  doubles,
  downtime,
  fixture,
  goDown,
  goUp,
  incidents,
  person,
} from './status-monitor-post-harness'

describe.skipIf(!fixture.available)('a Post from an API key or agent (real Postgres)', () => {
  let monitor: StatusComponentId

  beforeEach(async () => {
    await beginPostTest()
    monitor = await addMonitor()
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  describe('Post', () => {
    it('posts through the guard as an unattended post: auto-resolving, counted against the email cap', async () => {
      const dt = await goDown(monitor)
      const result = await postDowntimeGuarded(dt.id, {}, deps)
      expect(result).toMatchObject({ ok: true, emailed: true })
      const [incident] = await incidents()
      expect(incident.autoResolve).toBe(true)
      expect(incident.createdBy).toBeNull()
      const row = await downtime(dt.id)
      expect(row).toMatchObject({ state: 'posted', postedBy: null, autoEmailed: true })
    })

    it('a monitor never Up is BLOCKED (never_up): nothing posted, nothing emailed', async () => {
      monitor = await addMonitor({ firstUpAt: null })
      const dt = await goDown(monitor)
      const result = await postDowntimeGuarded(dt.id, {}, deps)
      expect(result).toMatchObject({ ok: false, code: 'BLOCKED', reason: 'never_up' })
      expect(await incidents()).toEqual([])
      expect((await downtime(dt.id)).state).toBe('not_posted')
    })

    it('a fresh check that passes is BLOCKED (check_passed)', async () => {
      const dt = await goDown(monitor)
      doubles.freshByUrl = { [URL_A]: 'up' }
      const result = await postDowntimeGuarded(dt.id, {}, deps)
      expect(result).toMatchObject({ ok: false, code: 'BLOCKED', reason: 'check_passed' })
      expect(await incidents()).toEqual([])
      // The request stands: it is due now and the sweep tries it each minute.
      expect(!result.ok && result.message).toContain('tried again each minute')
      expect((await downtime(dt.id)).postAt!.getTime()).toBeLessThanOrEqual(Date.now())
    })

    it('a lapsed source lease is BLOCKED (source_unavailable)', async () => {
      const dt = await goDown(monitor)
      doubles.liveSources = new Set()
      expect(await postDowntimeGuarded(dt.id, {}, deps)).toMatchObject({
        code: 'BLOCKED',
        reason: 'source_unavailable',
      })
      expect(await incidents()).toEqual([])
    })

    it("a workflow's update that emailed counts against the same daily cap", async () => {
      doubles.emailCap = 1
      await testDb.insert(events).values({
        eventId: createId('event'),
        type: 'status.incident_updated',
        entityType: 'status_incident',
        entityId: 'status_incident_x',
        actorType: 'service',
        payload: { notifySubscribers: true },
        context: { source: 'workflow' },
      })
      const dt = await goDown(monitor)
      expect(await postDowntimeGuarded(dt.id, {}, deps)).toMatchObject({ ok: true, emailed: false })
    })

    it('notifySubscribers false posts without the email', async () => {
      const dt = await goDown(monitor)
      expect(await postDowntimeGuarded(dt.id, { notifySubscribers: false }, deps)).toMatchObject({
        ok: true,
        emailed: false,
      })
      expect((await downtime(dt.id)).autoEmailed).toBe(false)
    })

    it("a person's Snooze still ahead is kept: BLOCKED as scheduled at the snooze", async () => {
      const dt = await goDown(monitor)
      const until = new Date(Date.now() + 60 * MIN)
      expect(await snoozeDowntime(dt.id, person, until)).toEqual({ ok: true })
      const result = await postDowntimeGuarded(dt.id, {}, deps)
      expect(result).toMatchObject({ ok: false, code: 'BLOCKED', reason: 'scheduled' })
      expect(await incidents()).toEqual([])
      expect((await downtime(dt.id)).postAt?.getTime()).toBe(until.getTime())
    })

    it("a workflow's own Snooze (no person) is not a hold: the Post goes ahead", async () => {
      const dt = await goDown(monitor)
      expect(await snoozeDowntime(dt.id, null, new Date(Date.now() + 60 * MIN))).toEqual({
        ok: true,
      })
      expect(await postDowntimeGuarded(dt.id, {}, deps)).toMatchObject({ ok: true })
    })

    it('the minimum hold after a dismissal is undone is kept: BLOCKED as scheduled', async () => {
      const dt = await goDown(monitor)
      // Due already; undoing the dismissal gives it the minimum hold from now.
      await testDb
        .update(statusMonitorDowntimes)
        .set({ postAt: new Date(Date.now() - MIN) })
        .where(eq(statusMonitorDowntimes.id, dt.id))
      expect(await dismissDowntime(dt.id, person)).toEqual({ ok: true })
      expect(await undoDismissDowntime(dt.id)).toEqual({ ok: true })
      expect((await downtime(dt.id)).postAt!.getTime()).toBeGreaterThan(
        Date.now() + MIN_HOLD_MS - MIN
      )
      expect(await postDowntimeGuarded(dt.id, {}, deps)).toMatchObject({
        code: 'BLOCKED',
        reason: 'scheduled',
      })
      expect(await incidents()).toEqual([])
    })

    it('a dismissal undone well before its posting time still gets the whole minimum hold', async () => {
      // Confirm first with a 10 minute window: the posting time is minutes away.
      const dt = await goDown(monitor)
      expect(dt.postAt!.getTime()).toBeGreaterThan(Date.now() + MIN_HOLD_MS)
      expect(await dismissDowntime(dt.id, person)).toEqual({ ok: true })
      const undoneAt = Date.now()
      expect(await undoDismissDowntime(dt.id)).toEqual({ ok: true })
      expect(await postDowntimeGuarded(dt.id, {}, deps)).toMatchObject({
        code: 'BLOCKED',
        reason: 'scheduled',
      })
      expect(await incidents()).toEqual([])
      // Brought forward only to the end of the hold, never sooner.
      const postAt = (await downtime(dt.id)).postAt!.getTime()
      expect(postAt).toBeGreaterThanOrEqual(undoneAt + MIN_HOLD_MS)
      expect(postAt).toBeLessThan(dt.postAt!.getTime())
    })

    it('a hidden monitor shown mid-outage gets the whole minimum hold', async () => {
      monitor = await addMonitor({ visibility: 'hidden' })
      const dt = await goDown(monitor)
      const shownAt = Date.now()
      await updateStatusComponent(
        monitor,
        { monitor: { visibility: 'everyone' } },
        { limits: async () => OSS_TIER_LIMITS, registry: singleDatabaseSourceRegistry }
      )
      expect(await postDowntimeGuarded(dt.id, {}, deps)).toMatchObject({
        code: 'BLOCKED',
        reason: 'scheduled',
      })
      expect((await downtime(dt.id)).postAt!.getTime()).toBeGreaterThanOrEqual(
        shownAt + MIN_HOLD_MS
      )
    })

    it('refuses as a person would once posted, dismissed or recovered', async () => {
      const dt = await goDown(monitor)
      await goUp(monitor)
      expect(await postDowntimeGuarded(dt.id, {}, deps)).toMatchObject({ code: 'RECOVERED' })
    })
  })

  describe('Post as past incident', () => {
    it('posts a measured recovery as a resolved incident, with no email by default', async () => {
      const dt = await goDown(monitor)
      await goUp(monitor)
      const result = await postDowntimeAsPastIncidentGuarded(dt.id, {}, deps)
      expect(result).toMatchObject({ ok: true, emailed: false })
      const [incident] = await incidents()
      expect(incident.status).toBe('resolved')
      expect(await downtime(dt.id)).toMatchObject({ state: 'posted', postedBy: null })
    })

    it('a downtime that ended because the monitor was paused is BLOCKED (paused)', async () => {
      const dt = await goDown(monitor)
      await setStatusMonitorPaused(monitor, true)
      expect((await downtime(dt.id)).endReason).toBe('paused')
      await setStatusMonitorPaused(monitor, false)
      expect(await postDowntimeAsPastIncidentGuarded(dt.id, {}, deps)).toMatchObject({
        ok: false,
        code: 'BLOCKED',
        reason: 'paused',
      })
      expect(await incidents()).toEqual([])
    })

    it('a monitor never Up before that Down is BLOCKED (never_up), though its recovery armed First Up', async () => {
      monitor = await addMonitor({ firstUpAt: null })
      const dt = await goDown(monitor)
      await goUp(monitor)
      expect(await postDowntimeAsPastIncidentGuarded(dt.id, {}, deps)).toMatchObject({
        code: 'BLOCKED',
        reason: 'never_up',
      })
      expect(await incidents()).toEqual([])
    })

    it('with the email asked for, it counts against the daily cap: none left, no email', async () => {
      doubles.emailCap = 0
      const dt = await goDown(monitor)
      await goUp(monitor)
      expect(
        await postDowntimeAsPastIncidentGuarded(dt.id, { notifySubscribers: true }, deps)
      ).toMatchObject({ ok: true, emailed: false })
      const [row] = await testDb
        .select({ autoEmailed: statusMonitorDowntimes.autoEmailed })
        .from(statusMonitorDowntimes)
        .where(eq(statusMonitorDowntimes.id, dt.id))
      expect(row.autoEmailed).toBe(false)
    })
  })
})
