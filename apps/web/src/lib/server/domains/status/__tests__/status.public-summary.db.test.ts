/**
 * The public status page's machine-readable reads against real Postgres:
 * `summary.json`, the badges and the response-time series.
 *
 * - The summary lists services by their Name on status page, with group and
 *   uptime, and posted incidents and maintenance.
 * - Nothing private leaks: a hidden monitor, a monitor narrowed to a segment
 *   the reader is not in, and a Down nobody has posted (monitor state and a
 *   Not posted downtime, with the public status still Operational) never show.
 * - A badge for any monitor a visitor cannot see reads exactly like one for a
 *   monitor that does not exist.
 * - Response time merges every location's histogram per hour and reads p50.
 *
 * Runs inside the fixture's always rolled-back transaction.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  statusComponentGroups,
  statusComponents,
  statusIncidentComponents,
  statusIncidents,
  statusMonitorDowntimes,
  statusMonitorRollups,
  statusMonitorState,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import {
  createId,
  type PrincipalId,
  type SegmentId,
  type StatusComponentGroupId,
  type StatusComponentId,
  type StatusIncidentId,
} from '@quackback/ids'
import { ANONYMOUS_ACTOR, type Actor } from '@/lib/server/policy/types'
import {
  getPublicStatusSummary,
  getStatusBadge,
  UNKNOWN_STATUS_BADGE,
} from '../status.public-summary'
import { getStatusPageSnapshot } from '../status.public'
import { readResponseTimeSeries, RESPONSE_TIME_HOURS } from '../status.response-time'
import { HOUR_MS, LATENCY_BUCKETS } from '../prober/prober-rollups'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: statusComponents.showResponseTime }).from(statusComponents).limit(0)
  },
})

const GROUP = createId('status_group') as StatusComponentGroupId
const API = createId('status_component') as StatusComponentId
const WEB = createId('status_component') as StatusComponentId
const HIDDEN = createId('status_component') as StatusComponentId
const GATED = createId('status_component') as StatusComponentId
const MANUAL = createId('status_component') as StatusComponentId
const OPEN = createId('status_incident') as StatusIncidentId
const GATED_INCIDENT = createId('status_incident') as StatusIncidentId
const SEGMENT = createId('segment') as SegmentId

const member: Actor = {
  principalId: createId('principal') as PrincipalId,
  role: 'user',
  principalType: 'user',
  segmentIds: new Set([SEGMENT]),
}

describe.skipIf(!fixture.available)('public status summary and badges (execution-level)', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb.insert(statusComponentGroups).values({ id: GROUP, name: 'Platform' })
    await testDb.insert(statusComponents).values([
      {
        id: API,
        name: 'Checkout API health',
        publicName: 'Checkout API',
        checkType: 'http',
        checkConfig: { url: 'https://example.com/health' },
        intervalSeconds: 60,
        groupId: GROUP,
        showResponseTime: true,
        position: 0,
      },
      { id: WEB, name: 'Website', status: 'partial_outage', showUptime: false, position: 1 },
      {
        id: HIDDEN,
        name: 'Internal queue',
        visibility: 'hidden',
        checkType: 'http',
        checkConfig: { url: 'https://example.com/queue' },
        intervalSeconds: 60,
        status: 'major_outage',
        position: 2,
      },
      {
        id: GATED,
        name: 'Partner API',
        visibility: 'segments',
        segmentIds: [SEGMENT],
        status: 'major_outage',
        position: 3,
      },
      // The chart switch on a monitor with no probed check charts nothing.
      { id: MANUAL, name: 'Docs', showResponseTime: true, position: 4 },
    ])

    // A Down on the checkout monitor that nobody has posted: the monitor's
    // state says Down and a Not posted downtime is open, but the public
    // status stays Operational until someone posts it.
    await testDb.insert(statusMonitorState).values({ componentId: API, state: 'down' })
    await testDb.insert(statusMonitorDowntimes).values({
      componentId: API,
      startedAt: new Date(Date.now() - 5 * 60_000),
      rootCause: 'status_code: 503',
    })

    await testDb.insert(statusIncidents).values([
      {
        id: OPEN,
        kind: 'incident',
        status: 'investigating',
        title: 'Website is slow',
        impact: 'minor',
        startedAt: new Date(Date.now() - 60_000),
      },
      {
        id: GATED_INCIDENT,
        kind: 'incident',
        status: 'investigating',
        title: 'Partner API is down',
        impact: 'major',
        startedAt: new Date(Date.now() - 60_000),
      },
    ])
    await testDb.insert(statusIncidentComponents).values([
      { incidentId: OPEN, componentId: WEB, componentStatus: 'partial_outage' },
      { incidentId: GATED_INCIDENT, componentId: GATED, componentStatus: 'major_outage' },
    ])
  })

  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  describe('summary', () => {
    it('lists the public services by their Name on status page, with group and uptime', async () => {
      const summary = await getPublicStatusSummary(ANONYMOUS_ACTOR)
      const mine = summary.components.filter((c) => [API, WEB, MANUAL].includes(c.id))
      // Services outside a group first, then each group's, as the page lists them.
      expect(mine.map((c) => [c.name, c.group, c.status])).toEqual([
        ['Website', null, 'partial_outage'],
        ['Docs', null, 'operational'],
        ['Checkout API', 'Platform', 'operational'],
      ])
      expect(summary.components.find((c) => c.id === API)?.uptime).not.toBeNull()
      // The Website's uptime bar is off, so the summary carries none either.
      expect(summary.components.find((c) => c.id === WEB)?.uptime).toBeNull()
      expect(summary.activeIncidents.map((i) => i.id)).toEqual([OPEN])
      expect(summary.status).toBe('partial_outage')
    })

    it('never shows a hidden monitor, a segment monitor, or a Down nobody posted', async () => {
      const summary = await getPublicStatusSummary(ANONYMOUS_ACTOR)
      const text = JSON.stringify(summary)
      expect(text).not.toContain(HIDDEN)
      expect(text).not.toContain('Internal queue')
      expect(text).not.toContain(GATED)
      expect(text).not.toContain(GATED_INCIDENT)
      expect(text).not.toContain('Checkout API health')
      expect(text).not.toContain('status_code')
      expect(summary.components.find((c) => c.id === API)?.status).toBe('operational')
    })

    it("shows a segment's monitor and incident to a visitor in that segment", async () => {
      const summary = await getPublicStatusSummary(member)
      expect(summary.components.map((c) => c.id)).toContain(GATED)
      expect(summary.activeIncidents.map((i) => i.id)).toEqual(
        expect.arrayContaining([OPEN, GATED_INCIDENT])
      )
      expect(JSON.stringify(summary)).not.toContain(HIDDEN)
    })
  })

  describe('badges', () => {
    it("reads the whole page's status for an anonymous visitor", async () => {
      // Website's partial outage is an issue; the segment monitor's major
      // outage and the hidden one's do not count for an anonymous visitor.
      expect(await getStatusBadge(null, null)).toEqual({
        label: 'status',
        state: 'issues',
        uptimePct: null,
      })
    })

    it('reads a public monitor by its Name on status page, Up while its Down is unposted', async () => {
      expect(await getStatusBadge(API, null)).toEqual({
        label: 'Checkout API',
        state: 'up',
        uptimePct: null,
      })
    })

    it('adds the uptime when asked, the same as the summary for one monitor, only where the bar is on', async () => {
      const summary = await getPublicStatusSummary(ANONYMOUS_ACTOR)
      const docs = summary.components.find((c) => c.id === MANUAL)
      expect(docs?.uptime?.d30).toEqual(expect.any(Number))
      expect((await getStatusBadge(MANUAL, 'd30')).uptimePct).toBe(docs?.uptime?.d30)
      expect((await getStatusBadge(MANUAL, null)).uptimePct).toBeNull()
      expect((await getStatusBadge(WEB, 'd30')).uptimePct).toBeNull()
      // One measured service: the weighted page figure is its own.
      expect((await getStatusBadge(null, 'd90')).uptimePct).toBe(summary.uptime.d90)
    })

    it('reads Down for a major outage', async () => {
      await testDb.insert(statusComponents).values({
        id: createId('status_component') as StatusComponentId,
        name: 'Search',
        status: 'major_outage',
      })
      expect((await getStatusBadge(null, null)).state).toBe('down')
    })

    it('reads a hidden, segment-only, missing or malformed monitor exactly as Unknown', async () => {
      for (const id of [HIDDEN, GATED, createId('status_component'), 'not-an-id', OPEN]) {
        expect(await getStatusBadge(id, 'd30')).toEqual(UNKNOWN_STATUS_BADGE)
      }
    })
  })

  describe('a monitor added minutes ago', () => {
    const FRESH = createId('status_component') as StatusComponentId
    const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length

    beforeEach(async () => {
      // Added 40 minutes ago, Up, then down for 20 minutes until it recovered.
      const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000)
      await testDb.insert(statusComponents).values({
        id: FRESH,
        name: 'New API',
        checkType: 'http',
        checkConfig: { url: 'https://example.com/new' },
        intervalSeconds: 60,
        createdAt: ago(40),
        firstUpAt: ago(40),
        position: 5,
      })
      await testDb.insert(statusMonitorDowntimes).values({
        componentId: FRESH,
        startedAt: ago(40),
        endedAt: ago(20),
        endReason: 'recovered',
      })
    })

    it('keeps its own figures but stays out of the headline', async () => {
      const summary = await getPublicStatusSummary(ANONYMOUS_ACTOR)
      const fresh = summary.components.find((c) => c.id === FRESH)?.uptime?.d90
      expect(fresh).toBeCloseTo(50, 0)
      const others = summary.components
        .filter((c) => c.id !== FRESH)
        .map((c) => c.uptime?.d90)
        .filter((v): v is number => typeof v === 'number')
      expect(others.length).toBeGreaterThan(0)
      expect(summary.uptime.d90).toBeCloseTo(mean(others), 9)
      expect(summary.uptime.h24).toBeCloseTo(
        mean(
          summary.components
            .filter((c) => c.id !== FRESH)
            .map((c) => c.uptime?.h24)
            .filter((v): v is number => typeof v === 'number')
        ),
        9
      )
    })

    it('weighs it in the badge by its 40 minutes of measured time', async () => {
      const summary = await getPublicStatusSummary(ANONYMOUS_ACTOR)
      const badge = (await getStatusBadge(null, 'd90')).uptimePct!
      // Below the headline, which leaves it out, but by a sliver of a point.
      expect(badge).toBeLessThan(summary.uptime.d90!)
      expect(summary.uptime.d90! - badge).toBeLessThan(0.05)
    })
  })

  describe('response time', () => {
    it('charts only probed monitors whose chart is turned on', async () => {
      const snapshot = await getStatusPageSnapshot(ANONYMOUS_ACTOR, { pageDescription: null })
      const all = [...snapshot.ungroupedComponents, ...snapshot.groups.flatMap((g) => g.components)]
      expect(all.find((c) => c.id === API)?.showResponseTime).toBe(true)
      expect(all.find((c) => c.id === MANUAL)?.showResponseTime).toBe(false)
      expect(all.find((c) => c.id === WEB)?.showResponseTime).toBe(false)
    })

    it("reads each hour's p50 with every location's counts merged", async () => {
      // No outage the team has not posted: its hours would stay blank.
      await testDb.delete(statusMonitorDowntimes)
      const now = new Date()
      const thisHour = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS
      const buckets = (bucket: number, n: number) => {
        const out = new Array<number>(LATENCY_BUCKETS).fill(0)
        out[bucket] = n
        return out
      }
      const row = (sourceId: string, at: number, bucket: number, n: number, maxMs: number) => ({
        componentId: API,
        sourceId,
        granularity: 'hour' as const,
        bucketStart: new Date(at),
        checks: n,
        latencyCount: n,
        latencySumMs: n * maxMs,
        latencyMaxMs: maxMs,
        latencyBuckets: buckets(bucket, n),
      })
      await testDb.insert(statusMonitorRollups).values([
        // This hour: 3 checks at <=100 ms from one location, 1 at <=500 ms
        // from another. Merged, the median is in the 100 ms bucket.
        row('builtin', thisHour, 1, 3, 90),
        row('second', thisHour, 4, 1, 450),
        // Two hours back, only the slow location: its median is 500 ms.
        row('second', thisHour - 2 * HOUR_MS, 4, 2, 480),
        // Older than the chart: never read.
        row('builtin', thisHour - 30 * HOUR_MS, 1, 5, 80),
      ])

      const [series] = await readResponseTimeSeries([API, WEB], now)
      expect(series.componentId).toBe(API)
      expect(series.points).toHaveLength(RESPONSE_TIME_HOURS)
      expect(series.points.at(-1)).toEqual({
        hourStart: new Date(thisHour).toISOString(),
        p50Ms: 100,
      })
      expect(series.points.at(-3)?.p50Ms).toBe(480)
      expect(series.points.filter((p) => p.p50Ms !== null)).toHaveLength(2)
      // A monitor with nothing measured has no series at all.
      expect(await readResponseTimeSeries([WEB], now)).toEqual([])
    })

    it('leaves out the hours of an outage visitors were not told about', async () => {
      const now = new Date()
      const thisHour = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS
      const latency = (at: number) => ({
        componentId: API,
        sourceId: 'builtin',
        granularity: 'hour' as const,
        bucketStart: new Date(at),
        checks: 4,
        latencyCount: 4,
        latencySumMs: 4 * 9000,
        latencyMaxMs: 9000,
        latencyBuckets: Object.assign(new Array<number>(LATENCY_BUCKETS).fill(0), { 11: 4 }),
      })
      await testDb
        .insert(statusMonitorRollups)
        .values([0, 1, 2, 3, 4, 5].map((h) => latency(thisHour - h * HOUR_MS)))
      // The open Not posted one began in the hour before: both hours stay blank.
      await testDb
        .update(statusMonitorDowntimes)
        .set({ startedAt: new Date(thisHour - HOUR_MS + 60_000) })
        .where(eq(statusMonitorDowntimes.componentId, API))
      await testDb.insert(statusMonitorDowntimes).values([
        // Closed unposted because the check was edited: blank too.
        {
          componentId: API,
          startedAt: new Date(thisHour - 3 * HOUR_MS + 60_000),
          endedAt: new Date(thisHour - 3 * HOUR_MS + 120_000),
          endReason: 'check_changed',
          state: 'not_posted',
        },
        // Posted: shown as it happened.
        {
          componentId: API,
          startedAt: new Date(thisHour - 4 * HOUR_MS + 60_000),
          endedAt: new Date(thisHour - 4 * HOUR_MS + 120_000),
          endReason: 'recovered',
          state: 'posted',
        },
      ])
      const [series] = await readResponseTimeSeries([API], now)
      const at = (hoursBack: number) => series.points.at(-1 - hoursBack)?.p50Ms
      expect(at(0)).toBeNull()
      expect(at(1)).toBeNull()
      expect(at(2)).not.toBeNull()
      expect(at(3)).toBeNull()
      expect(at(4)).not.toBeNull()
      expect(at(5)).not.toBeNull()
    })
  })
})
