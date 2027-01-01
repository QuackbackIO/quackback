/**
 * The public uptime bars, read from the real tables: a checked monitor's day
 * is measured from its downtimes over the hours it was checked (by any
 * location, counted once), less posted maintenance, with downtimes dismissed
 * as Not an outage left out; the colour is its "When down, show as" status,
 * and the day counts the incidents open on it. A manual service keeps the
 * bars derived from its status events and the past incidents logged on it. A
 * hidden monitor gets no series.
 *
 * Runs inside the test-DB fixture's always-rolled-back transaction.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/plan-limits/plan-limits.service')
  >()),
  visibleStatusComponentIds: async () => null,
}))

import {
  statusComponentEvents,
  statusComponents,
  statusIncidentComponents,
  statusIncidents,
  statusMonitorDowntimes,
  statusMonitorRollups,
} from '@/lib/server/db'
import { createId, type StatusComponentId, type StatusIncidentId } from '@quackback/ids'
import { ANONYMOUS_ACTOR } from '@/lib/server/policy/types'
import { getUptimeSeries } from '../status.public'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
// A fixed midday, so today always has twelve checked hours behind it and no
// seed lands across UTC midnight. Only Date is faked: the driver's timers run.
const now = new Date(Date.UTC(2026, 5, 15, 12))
const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
const yesterday = todayStart - DAY
const YESTERDAY = new Date(yesterday).toISOString().slice(0, 10)
const at = (hour: number) => new Date(yesterday + hour * HOUR)

const MONITOR = createId('status_component') as StatusComponentId
const HIDDEN = createId('status_component') as StatusComponentId
const MANUAL = createId('status_component') as StatusComponentId
const MAINTENANCE = createId('status_incident') as StatusIncidentId
const INCIDENT = createId('status_incident') as StatusIncidentId

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: statusMonitorRollups.componentId }).from(statusMonitorRollups).limit(0)
  },
})

describe.skipIf(!fixture.available)('public uptime bars (execution-level)', () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'], now })
  })
  afterAll(() => {
    vi.useRealTimers()
  })
  beforeEach(async () => {
    await fixture.begin()
    const created = new Date(todayStart - 10 * DAY)
    await testDb.insert(statusComponents).values([
      {
        id: MONITOR,
        name: 'Checkout API health',
        checkType: 'http',
        downStatus: 'partial_outage',
        firstUpAt: created,
        createdAt: created,
      },
      { id: HIDDEN, name: 'Internal', checkType: 'http', visibility: 'hidden', createdAt: created },
      { id: MANUAL, name: 'Support desk', createdAt: created },
    ])
    // Yesterday, every hour, checked from two locations: each hour counts once.
    await testDb.insert(statusMonitorRollups).values(
      ['builtin', 'second'].flatMap((sourceId) =>
        Array.from({ length: 24 }, (_, hour) => ({
          componentId: MONITOR,
          sourceId,
          granularity: 'hour' as const,
          bucketStart: at(hour),
          checks: 60,
          failures: sourceId === 'second' ? 60 : 0,
        }))
      )
    )
    await testDb.insert(statusMonitorDowntimes).values([
      // Down 06:00-12:00, posted.
      {
        componentId: MONITOR,
        startedAt: at(6),
        endedAt: at(12),
        state: 'posted',
        endReason: 'recovered',
      },
      // Dismissed as Not an outage: never counts.
      {
        componentId: MONITOR,
        startedAt: at(13),
        endedAt: at(14),
        state: 'dismissed',
        endReason: 'recovered',
      },
      // Inside the maintenance window below: left out with it.
      {
        componentId: MONITOR,
        startedAt: at(18),
        endedAt: at(19),
        state: 'not_posted',
        endReason: 'recovered',
      },
    ])
    await testDb.insert(statusIncidents).values([
      {
        id: MAINTENANCE,
        kind: 'maintenance',
        title: 'Patching',
        status: 'completed',
        impact: 'maintenance',
        startedAt: at(18),
        resolvedAt: at(21),
      },
      {
        id: INCIDENT,
        kind: 'incident',
        title: 'Checkout is down',
        status: 'resolved',
        impact: 'major',
        startedAt: at(6),
        resolvedAt: at(12),
      },
    ])
    await testDb.insert(statusIncidentComponents).values([
      { incidentId: MAINTENANCE, componentId: MONITOR, componentStatus: 'under_maintenance' },
      { incidentId: INCIDENT, componentId: MONITOR, componentStatus: 'partial_outage' },
      { incidentId: INCIDENT, componentId: MANUAL, componentStatus: 'major_outage' },
    ])
    await testDb.insert(statusComponentEvents).values([
      { componentId: MANUAL, status: 'major_outage', source: 'incident', createdAt: at(6) },
      { componentId: MANUAL, status: 'operational', source: 'incident', createdAt: at(12) },
    ])
  })
  afterEach(() => fixture.rollback())
  afterAll(fixture.close)

  it('measures a checked monitor, derives a manual one, and never shows a hidden one', async () => {
    const series = await getUptimeSeries(ANONYMOUS_ACTOR, [MONITOR, HIDDEN, MANUAL], 3)
    expect(series.map((s) => s.componentId).sort()).toEqual([MANUAL, MONITOR].sort())

    const monitor = series.find((s) => s.componentId === MONITOR)!
    expect(monitor.days).toHaveLength(3)
    // 24 h checked less 3 h of maintenance = 21 h measured; 6 h down.
    expect(monitor.days.find((d) => d.date === YESTERDAY)).toEqual({
      date: YESTERDAY,
      worstStatus: 'partial_outage',
      uptimePct: Math.round((15 / 21) * 10000) / 100,
      incidents: 1,
    })
    // The day before: no checks, so no data.
    expect(monitor.days[0].uptimePct).toBeNull()

    const manual = series.find((s) => s.componentId === MANUAL)!
    expect(manual.days.find((d) => d.date === YESTERDAY)).toEqual({
      date: YESTERDAY,
      worstStatus: 'major_outage',
      uptimePct: 75,
      incidents: 1,
    })
    expect(manual.uptime.d90).toBeNull()
    expect(manual.uptime.d7).toBeNull()
    expect(manual.uptime.h24).not.toBeNull()
  })

  describe('an incident logged after it was over', () => {
    const OTHER = createId('status_component') as StatusComponentId
    const LOGGED = createId('status_incident') as StatusIncidentId

    /** Logged on a manual service and a checked monitor, 02:00-08:00 yesterday. */
    async function log(
      values: Partial<typeof statusIncidents.$inferInsert> = {},
      componentStatus: 'partial_outage' | 'under_maintenance' = 'partial_outage'
    ) {
      await testDb.insert(statusComponents).values({
        id: OTHER,
        name: 'Phone line',
        createdAt: new Date(todayStart - 10 * DAY),
      })
      await testDb.insert(statusIncidents).values({
        id: LOGGED,
        kind: 'incident',
        title: 'Phones were down',
        status: 'resolved',
        impact: 'major',
        startedAt: at(2),
        resolvedAt: at(8),
        backfilled: true,
        ...values,
      })
      await testDb.insert(statusIncidentComponents).values([
        { incidentId: LOGGED, componentId: OTHER, componentStatus },
        { incidentId: LOGGED, componentId: MONITOR, componentStatus: 'major_outage' },
      ])
    }
    const read = async (id: StatusComponentId) => {
      const [series] = await getUptimeSeries(ANONYMOUS_ACTOR, [id], 7)
      return { day: series.days.find((d) => d.date === YESTERDAY)!, uptime: series.uptime }
    }

    it('colours the day and counts as downtime on a manual service', async () => {
      await log()
      const { day, uptime } = await read(OTHER)
      expect(day).toEqual({
        date: YESTERDAY,
        worstStatus: 'partial_outage',
        uptimePct: 75,
        incidents: 1,
      })
      expect(uptime.d7).toBeLessThan(100)
    })

    it('shows logged maintenance, which is not downtime', async () => {
      await log(
        { kind: 'maintenance', status: 'completed', impact: 'maintenance' },
        'under_maintenance'
      )
      const { day, uptime } = await read(OTHER)
      expect(day).toMatchObject({ worstStatus: 'under_maintenance', uptimePct: 100, incidents: 0 })
      expect(uptime.d7).toBe(100)
    })

    it('leaves the bar once it is deleted', async () => {
      await log({ deletedAt: now })
      const { day, uptime } = await read(OTHER)
      expect(day).toMatchObject({ worstStatus: 'operational', uptimePct: 100, incidents: 0 })
      expect(uptime.d7).toBe(100)
    })

    it('leaves what a checked monitor measured', async () => {
      await log()
      const { day } = await read(MONITOR)
      expect(day).toMatchObject({
        worstStatus: 'partial_outage',
        uptimePct: Math.round((15 / 21) * 10000) / 100,
        incidents: 2,
      })
    })

    it('takes a live incident from the status log, not from its row', async () => {
      await log({ backfilled: false })
      const { day } = await read(OTHER)
      expect(day).toMatchObject({ worstStatus: 'operational', uptimePct: 100, incidents: 1 })
    })
  })

  describe('an outage today the team has not posted', () => {
    const TODAY_MONITOR = createId('status_component') as StatusComponentId
    const TODAY = new Date(todayStart).toISOString().slice(0, 10)

    /** A running monitor, checked every hour today, down for the last 30 minutes. */
    async function seed(
      state: 'not_posted' | 'posted',
      endedAt: Date | null,
      endReason: 'recovered' | 'check_changed' | 'paused' | 'deleted' = 'recovered',
      options: { admin?: boolean } = {}
    ) {
      const created = new Date(todayStart - 10 * DAY)
      await testDb.insert(statusComponents).values({
        id: TODAY_MONITOR,
        name: 'Search health',
        checkType: 'http',
        downStatus: 'major_outage',
        firstUpAt: created,
        createdAt: created,
      })
      const hours = (now.getTime() - todayStart) / HOUR
      await testDb.insert(statusMonitorRollups).values(
        Array.from({ length: hours }, (_, hour) => ({
          componentId: TODAY_MONITOR,
          sourceId: 'builtin',
          granularity: 'hour' as const,
          bucketStart: new Date(todayStart + hour * HOUR),
          checks: 60,
          failures: 0,
        }))
      )
      await testDb.insert(statusMonitorDowntimes).values({
        componentId: TODAY_MONITOR,
        startedAt: new Date(now.getTime() - 30 * 60_000),
        endedAt,
        endReason: endedAt ? endReason : null,
        state,
      })
      const [series] = await getUptimeSeries(ANONYMOUS_ACTOR, [TODAY_MONITOR], 7, options)
      return { day: series.days.find((d) => d.date === TODAY)!, uptime: series.uptime }
    }

    it('leaves the bar and uptime untouched while it is open and Not posted', async () => {
      const { day, uptime } = await seed('not_posted', null)
      expect(day).toMatchObject({ worstStatus: 'operational', uptimePct: 100 })
      expect(uptime.h24).toBe(100)
      expect(uptime.d7).toBe(100)
    })

    it('turns the day red once posted', async () => {
      const { day, uptime } = await seed('posted', null)
      expect(day.worstStatus).toBe('major_outage')
      expect(day.uptimePct).toBeLessThan(100)
      expect(uptime.h24).toBeLessThan(100)
    })

    it('counts it once it has recovered unposted', async () => {
      const { day } = await seed('not_posted', new Date(now.getTime() - 60_000))
      expect(day.worstStatus).toBe('major_outage')
      expect(day.uptimePct).toBeLessThan(100)
    })

    // Only a measured recovery is history: one closed because its check was
    // edited, or it was paused or deleted, was never shown to be an outage.
    for (const endReason of ['check_changed', 'paused', 'deleted'] as const) {
      it(`leaves it out once it ended unposted as ${endReason}`, async () => {
        const { day, uptime } = await seed(
          'not_posted',
          new Date(now.getTime() - 60_000),
          endReason
        )
        expect(day).toMatchObject({ worstStatus: 'operational', uptimePct: 100 })
        expect(uptime.h24).toBe(100)
      })
    }

    it('counts a posted one that ended as check_changed', async () => {
      const { day } = await seed('posted', new Date(now.getTime() - 60_000), 'check_changed')
      expect(day.uptimePct).toBeLessThan(100)
    })

    it("the admin's own strips still count every ended one", async () => {
      const { day } = await seed('not_posted', new Date(now.getTime() - 60_000), 'paused', {
        admin: true,
      })
      expect(day.uptimePct).toBeLessThan(100)
    })
  })
})
