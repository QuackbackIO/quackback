/**
 * The public uptime series is built at most once a window per process, and
 * a badge reads only the days its range covers, against real Postgres.
 *
 * - With the cache on, concurrent public reads share one build; a status
 *   change written since shows once the window has passed, not before.
 * - Which components a visitor sees is never cached: a hidden one drops out
 *   at once. Pausing a monitor builds its series again.
 * - The team's own strips and a failed build are never kept.
 * - A 24-hour, 7-day or 30-day badge reads two, 7 or 30 days, and gives the
 *   same uptime as the page's 90-day series.
 *
 * Runs inside the fixture's always rolled-back transaction.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  statusComponentEvents,
  statusComponents,
  statusMonitorDowntimes,
} from '@/lib/server/db'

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
// The real build, counted.
vi.mock('../status.uptime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../status.uptime')>()
  return { ...actual, readUptimeSeries: vi.fn(actual.readUptimeSeries) }
})

import { createId, type StatusComponentId } from '@quackback/ids'
import { ANONYMOUS_ACTOR } from '@/lib/server/policy/types'
import { readUptimeSeries } from '../status.uptime'
import { getUptimeSeries } from '../status.public'
import { getStatusBadge } from '../status.public-summary'
import { UPTIME_CACHE_TTL_MS } from '../status.uptime-cache'

const build = vi.mocked(readUptimeSeries)

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
// A fixed midday, so today's share of the heartbeat outage stays put while
// the clock runs. Only Date is faked: the driver's timers run.
const NOW = Date.UTC(2026, 5, 15, 12)

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: statusComponents.id }).from(statusComponents).limit(0)
  },
})

describe.skipIf(!fixture.available)('public uptime cache (execution-level)', () => {
  // Fresh ids per test, so no test reads another's cached series.
  let manual: StatusComponentId
  let heartbeat: StatusComponentId
  let todayStart: number

  beforeEach(async () => {
    await fixture.begin()
    build.mockClear()
    manual = createId('status_component') as StatusComponentId
    heartbeat = createId('status_component') as StatusComponentId
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    todayStart = Date.UTC(2026, 5, 15)
    const created = new Date(todayStart - 40 * DAY)
    await testDb.insert(statusComponents).values([
      { id: manual, name: 'Support desk', createdAt: created },
      {
        id: heartbeat,
        name: 'Nightly job',
        checkType: 'heartbeat',
        downStatus: 'major_outage',
        firstUpAt: created,
        createdAt: created,
      },
    ])
    // Down from 22:00 yesterday to 01:00 today: across the UTC midnight a
    // 24-hour badge's window starts before.
    await testDb.insert(statusMonitorDowntimes).values({
      componentId: heartbeat,
      startedAt: new Date(todayStart - 2 * HOUR),
      endedAt: new Date(todayStart + HOUR),
      state: 'posted',
      endReason: 'recovered',
    })
    // 12 days ago, Major outage from 06:00 to 12:00.
    await testDb.insert(statusComponentEvents).values([
      {
        componentId: manual,
        status: 'major_outage',
        source: 'manual',
        createdAt: new Date(todayStart - 12 * DAY + 6 * HOUR),
      },
      {
        componentId: manual,
        status: 'operational',
        source: 'manual',
        createdAt: new Date(todayStart - 12 * DAY + 12 * HOUR),
      },
    ])
  })
  afterEach(async () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await fixture.rollback()
  })
  afterAll(fixture.close)

  const cacheOn = () => vi.stubEnv('QUACKBACK_STATUS_UPTIME_CACHE_MS', String(UPTIME_CACHE_TTL_MS))
  const yesterdayDown = () =>
    testDb.insert(statusComponentEvents).values([
      {
        componentId: manual,
        status: 'major_outage',
        source: 'manual',
        createdAt: new Date(todayStart - DAY + 6 * HOUR),
      },
      {
        componentId: manual,
        status: 'operational',
        source: 'manual',
        createdAt: new Date(todayStart - DAY + 12 * HOUR),
      },
    ])
  // By date, so a test that moves the clock past midnight reads the same day.
  const yesterdayOf = (series: Awaited<ReturnType<typeof getUptimeSeries>>) => {
    const date = new Date(todayStart - DAY).toISOString().slice(0, 10)
    return series[0].days.find((d) => d.date === date)?.uptimePct
  }

  it('shares one build between concurrent public reads', async () => {
    cacheOn()
    const reads = await Promise.all(
      Array.from({ length: 5 }, () => getUptimeSeries(ANONYMOUS_ACTOR, [manual, heartbeat]))
    )

    expect(build).toHaveBeenCalledTimes(1)
    for (const read of reads) expect(read).toEqual(reads[0])
    expect(reads[0].map((s) => s.componentId)).toEqual([manual, heartbeat])
    // A different request order still reuses both cached series.
    const reversed = await getUptimeSeries(ANONYMOUS_ACTOR, [heartbeat, manual])
    expect(reversed.map((s) => s.componentId)).toEqual([heartbeat, manual])
    // A subset is served from the same build.
    await getUptimeSeries(ANONYMOUS_ACTOR, [heartbeat])
    expect(build).toHaveBeenCalledTimes(1)
  })

  it('shows a status change written since once the window has passed, not before', async () => {
    cacheOn()
    expect(yesterdayOf(await getUptimeSeries(ANONYMOUS_ACTOR, [manual]))).toBe(100)

    await yesterdayDown()
    expect(yesterdayOf(await getUptimeSeries(ANONYMOUS_ACTOR, [manual]))).toBe(100)

    vi.setSystemTime(Date.now() + UPTIME_CACHE_TTL_MS + 1)
    expect(yesterdayOf(await getUptimeSeries(ANONYMOUS_ACTOR, [manual]))).toBe(75)
    expect(build).toHaveBeenCalledTimes(2)
  })

  it('drops a hidden component at once, and builds a paused monitor again', async () => {
    cacheOn()
    await getUptimeSeries(ANONYMOUS_ACTOR, [manual, heartbeat])

    await testDb
      .update(statusComponents)
      .set({ visibility: 'hidden' })
      .where(eq(statusComponents.id, manual))
    const afterHide = await getUptimeSeries(ANONYMOUS_ACTOR, [manual, heartbeat])
    expect(afterHide.map((s) => s.componentId)).toEqual([heartbeat])
    expect(build).toHaveBeenCalledTimes(1)

    await testDb
      .update(statusComponents)
      .set({ pausedAt: new Date(Date.now() - HOUR) })
      .where(eq(statusComponents.id, heartbeat))
    await getUptimeSeries(ANONYMOUS_ACTOR, [heartbeat])
    expect(build).toHaveBeenCalledTimes(2)
  })

  it("never keeps the team's strips", async () => {
    cacheOn()
    const team = () => getUptimeSeries(ANONYMOUS_ACTOR, [manual], 90, { admin: true })
    expect(yesterdayOf(await team())).toBe(100)
    await yesterdayDown()
    expect(yesterdayOf(await team())).toBe(75)
  })

  it('shares a build that outlasts the window instead of starting another', async () => {
    cacheOn()
    const real = build.getMockImplementation()!
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    build.mockImplementationOnce(async (...args) => {
      await held
      return real(...args)
    })

    const first = getUptimeSeries(ANONYMOUS_ACTOR, [manual])
    await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(1))
    vi.setSystemTime(Date.now() + UPTIME_CACHE_TTL_MS + 1)
    const second = getUptimeSeries(ANONYMOUS_ACTOR, [manual])
    release()

    expect(await second).toEqual(await first)
    expect(build).toHaveBeenCalledTimes(1)
  })

  it('does not keep a failed build', async () => {
    cacheOn()
    build.mockRejectedValueOnce(new Error('database unavailable'))
    await expect(getUptimeSeries(ANONYMOUS_ACTOR, [manual])).rejects.toThrow('database unavailable')

    const series = await getUptimeSeries(ANONYMOUS_ACTOR, [manual])
    expect(series[0].componentId).toBe(manual)
    expect(build).toHaveBeenCalledTimes(2)
  })

  it('cuts a shorter window from a longer build exactly', async () => {
    const direct = await getUptimeSeries(ANONYMOUS_ACTOR, [manual, heartbeat], 14)
    cacheOn()
    const cut = await getUptimeSeries(ANONYMOUS_ACTOR, [manual, heartbeat], 14)

    expect(build).toHaveBeenLastCalledWith(expect.anything(), 30, expect.any(Date), 'public')
    expect(cut).toEqual(direct)
    expect(cut[0].days).toHaveLength(14)
    expect(cut[0].uptime.d30).toBeNull()
  })

  it.each([
    ['h24', 2],
    ['d7', 7],
    ['d30', 30],
    ['d90', 90],
  ] as const)('a %s badge reads %i days and matches the page', async (range, days) => {
    const [page] = await getUptimeSeries(ANONYMOUS_ACTOR, [heartbeat])
    build.mockClear()

    const badge = await getStatusBadge(heartbeat, range)
    expect(build).toHaveBeenCalledTimes(1)
    expect(build.mock.calls[0][1]).toBe(days)
    expect(badge.uptimePct).toBe(page.uptime[range])

    const pageWide = await getStatusBadge(null, range)
    expect(build.mock.calls[1][1]).toBe(days)
    expect(pageWide.uptimePct).not.toBeNull()
  })
})
