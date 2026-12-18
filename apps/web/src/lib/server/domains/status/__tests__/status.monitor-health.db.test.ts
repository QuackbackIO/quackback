/**
 * The Monitors screens' reads against real Postgres, inside the fixture's
 * always-rolled-back transaction: state for display, last check, the open
 * downtime, uptime from rollups (probed) or from downtimes (heartbeat), the
 * hourly series and the downtimes list with the people named.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  principal,
  statusComponents,
  statusGroupDrafts,
  statusMonitorDowntimes,
  statusMonitorRollups,
  statusMonitorSourceState,
  statusMonitorState,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/config')>()),
  getBaseUrl: () => 'https://acme.example.com',
}))

import { getMonitorDetail, listMonitorHealth } from '../status.monitor-health'
import { listMonitorDowntimes } from '../status.monitor-downtimes'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: statusMonitorRollups.componentId }).from(statusMonitorRollups).limit(0)
  },
})
afterAll(() => fixture.close())

const HOUR = 3_600_000
const MINUTE = 60_000
/** On the hour plus 30 minutes, so the current hour is half gone. */
const NOW = new Date(Math.floor(Date.now() / HOUR) * HOUR + 30 * MINUTE)
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const hourStart = (hoursAgo: number) =>
  new Date(Math.floor(NOW.getTime() / HOUR) * HOUR - hoursAgo * HOUR)

async function monitor(values: Partial<typeof statusComponents.$inferInsert>) {
  const [row] = await testDb
    .insert(statusComponents)
    .values({ name: 'Monitor', checkType: 'http', intervalSeconds: 60, ...values })
    .returning({ id: statusComponents.id })
  return row.id as StatusComponentId
}

async function rollup(
  componentId: StatusComponentId,
  hoursAgo: number,
  checks: number,
  failures: number,
  latencySumMs: number
) {
  await testDb.insert(statusMonitorRollups).values({
    componentId,
    sourceId: 'builtin',
    granularity: 'hour',
    bucketStart: hourStart(hoursAgo),
    checks,
    failures,
    latencyCount: checks,
    latencySumMs,
  })
}

describe.skipIf(!fixture.available)('monitor health (real Postgres)', () => {
  beforeEach(() => fixture.begin())
  afterEach(() => fixture.rollback())

  it('reads state, last check, the open downtime and uptime from rollups', async () => {
    const api = await monitor({ name: 'API' })
    await testDb.insert(statusMonitorState).values({
      componentId: api,
      state: 'down',
      stateChangedAt: ago(5 * MINUTE),
    })
    await testDb.insert(statusMonitorSourceState).values({
      componentId: api,
      sourceId: 'builtin',
      lastCheckedAt: ago(MINUTE),
      lastLatencyMs: 4800,
      lastError: 'HTTP 503',
    })
    await rollup(api, 0, 30, 5, 30 * 200)
    await rollup(api, 2, 60, 0, 60 * 100)
    // Outside the day: counts for 7 days, not 24 hours.
    await rollup(api, 30, 60, 60, 60 * 100)
    await testDb.insert(statusMonitorDowntimes).values({
      componentId: api,
      startedAt: ago(7 * MINUTE),
      confirmedAt: ago(5 * MINUTE),
      state: 'not_posted',
      postAt: ago(-5 * MINUTE),
      postBlockedReason: 'never_up',
      rootCause: 'HTTP 503',
    })
    const manual = await monitor({ name: 'Desk', checkType: 'manual' })
    const paused = await monitor({ name: 'Staging', pausedAt: ago(3 * 86_400_000) })
    await testDb.insert(statusMonitorState).values({ componentId: paused, state: 'up' })

    const list = await listMonitorHealth(NOW)
    const ids = list.monitors.map((m) => m.componentId)
    expect(ids).toContain(api)
    expect(ids).not.toContain(manual)
    const health = list.monitors.find((m) => m.componentId === api)!
    expect(health).toMatchObject({
      state: 'down',
      // From the downtime's start, not from when the Down was confirmed.
      since: ago(7 * MINUTE).toISOString(),
      lastCheckedAt: ago(MINUTE).toISOString(),
      lastLatencyMs: 4800,
      lastError: 'HTTP 503',
      openDowntime: {
        state: 'not_posted',
        postAt: ago(-5 * MINUTE).toISOString(),
        postBlockedReason: 'never_up',
      },
    })
    expect(health.uptime24h).toBeCloseTo(85 / 90)
    expect(health.hours24h).toHaveLength(24)
    expect(health.hours24h[23]).toBe(true)
    expect(health.hours24h[21]).toBe(false)
    expect(health.hours24h[0]).toBeNull()
    expect(list.monitors.find((m) => m.componentId === paused)).toMatchObject({
      state: 'paused',
      uptime24h: null,
    })
    expect(list.limits.usedMonitors).toBeGreaterThanOrEqual(2)

    const detail = (await getMonitorDetail(api, NOW))!
    expect(detail.uptime.d1).toBeCloseTo(85 / 90)
    expect(detail.uptime.d7).toBeCloseTo(85 / 150)
    expect(detail.series).toHaveLength(24)
    expect(detail.series[23]).toMatchObject({ checks: 30, failures: 5, avgLatencyMs: 200 })
    expect(detail.avgLatency24h).toBe(Math.round((30 * 200 + 60 * 100) / 90))
    expect(detail.maskedPingUrl).toBeNull()
    expect(await getMonitorDetail(manual, NOW)).toBeNull()
  })

  it('reads a group member’s hold from the group draft, which holds it for the whole group', async () => {
    const [draft] = await testDb
      .insert(statusGroupDrafts)
      .values({ postBlockedReason: 'never_up', postAt: ago(-5 * MINUTE) })
      .returning({ id: statusGroupDrafts.id })
    const members = [await monitor({ name: 'Web' }), await monitor({ name: 'Api' })]
    for (const id of members) {
      await testDb
        .insert(statusMonitorState)
        .values({ componentId: id, state: 'down', stateChangedAt: ago(5 * MINUTE) })
      // The member's own row carries neither: the draft holds both.
      await testDb.insert(statusMonitorDowntimes).values({
        componentId: id,
        groupDraftId: draft.id,
        startedAt: ago(5 * MINUTE),
        confirmedAt: ago(4 * MINUTE),
        state: 'not_posted',
      })
    }

    const list = await listMonitorHealth(NOW)
    for (const id of members) {
      expect(list.monitors.find((m) => m.componentId === id)?.openDowntime).toMatchObject({
        postAt: ago(-5 * MINUTE).toISOString(),
        postBlockedReason: 'never_up',
      })
    }
  })

  it('says an open downtime that can only wait for a person is held, before the sweep stamps it', async () => {
    const solo = await monitor({ name: 'Solo' })
    const [draft] = await testDb
      .insert(statusGroupDrafts)
      .values({ postAt: ago(-5 * MINUTE) })
      .returning({ id: statusGroupDrafts.id })
    const members = [await monitor({ name: 'Web' }), await monitor({ name: 'Api' })]
    await testDb.insert(statusMonitorDowntimes).values([
      {
        componentId: solo,
        startedAt: ago(5 * MINUTE),
        state: 'not_posted',
        postAt: ago(-5 * MINUTE),
      },
      ...members.map((id) => ({
        componentId: id,
        groupDraftId: draft.id,
        startedAt: ago(5 * MINUTE),
        state: 'not_posted' as const,
      })),
    ])

    const list = await listMonitorHealth(NOW)
    for (const id of [solo, ...members]) {
      expect(list.monitors.find((m) => m.componentId === id)?.openDowntime).toMatchObject({
        postBlockedReason: 'never_up',
      })
    }
    expect((await getMonitorDetail(solo, NOW))!.health.openDowntime?.postBlockedReason).toBe(
      'never_up'
    )
  })

  it('gives a hidden monitor’s open downtime no post deadline, since it never posts', async () => {
    const hidden = await monitor({ name: 'Internal', visibility: 'hidden' })
    const shown = await monitor({ name: 'Public' })
    for (const id of [hidden, shown]) {
      await testDb.insert(statusMonitorDowntimes).values({
        componentId: id,
        startedAt: ago(5 * MINUTE),
        confirmedAt: ago(4 * MINUTE),
        state: 'not_posted',
        postAt: ago(MINUTE),
      })
    }

    const list = await listMonitorHealth(NOW)
    const open = (id: StatusComponentId) =>
      list.monitors.find((m) => m.componentId === id)?.openDowntime
    expect(open(hidden)).toMatchObject({ state: 'not_posted', postAt: null })
    expect(open(shown)).toMatchObject({ postAt: ago(MINUTE).toISOString() })
    expect((await getMonitorDetail(hidden, NOW))!.health.openDowntime?.postAt).toBeNull()
  })

  it('gives a hidden monitor’s open downtime no reason it was held back, since it never posts', async () => {
    // Both were Up before, so neither waits for a person by itself.
    const hidden = await monitor({ name: 'Internal', visibility: 'hidden', firstUpAt: ago(HOUR) })
    const shown = await monitor({ name: 'Public', firstUpAt: ago(HOUR) })
    // Both were held back while on the page; one was hidden afterwards.
    for (const id of [hidden, shown]) {
      await testDb.insert(statusMonitorDowntimes).values({
        componentId: id,
        startedAt: ago(5 * MINUTE),
        confirmedAt: ago(4 * MINUTE),
        state: 'not_posted',
        postAt: ago(MINUTE),
        postBlockedReason: 'maintenance',
      })
    }

    const list = await listMonitorHealth(NOW)
    const open = (id: StatusComponentId) =>
      list.monitors.find((m) => m.componentId === id)?.openDowntime
    expect(open(hidden)).toMatchObject({ postAt: null, postBlockedReason: null })
    expect(open(shown)).toMatchObject({ postBlockedReason: 'maintenance' })
    expect((await getMonitorDetail(hidden, NOW))!.health.openDowntime?.postBlockedReason).toBeNull()
    // The downtimes list (REST) says the same.
    const page = { offset: 0, limit: 10 }
    expect((await listMonitorDowntimes(hidden, page)).items[0]).toMatchObject({
      postAt: null,
      postBlockedReason: null,
    })
    expect((await listMonitorDowntimes(shown, page)).items[0]).toMatchObject({
      postAt: ago(MINUTE),
      postBlockedReason: 'maintenance',
    })
  })

  it('keeps the history of a hidden monitor’s ended downtimes', async () => {
    const hidden = await monitor({ name: 'Internal', visibility: 'hidden' })
    // Held back and ended while the monitor was still on the page.
    await testDb.insert(statusMonitorDowntimes).values({
      componentId: hidden,
      startedAt: ago(3 * HOUR),
      confirmedAt: ago(3 * HOUR - MINUTE),
      endedAt: ago(2 * HOUR),
      endReason: 'recovered',
      state: 'not_posted',
      postAt: ago(2 * HOUR + 10 * MINUTE),
      postBlockedReason: 'maintenance',
    })

    const { items } = await listMonitorDowntimes(hidden, { offset: 0, limit: 10 })
    expect(items.find((d) => d.endedAt !== null)).toMatchObject({
      postAt: ago(2 * HOUR + 10 * MINUTE),
      postBlockedReason: 'maintenance',
    })
  })

  it('does not count failed checks in hours a downtime dismissed as Not an outage covers', async () => {
    const api = await monitor({ name: 'API' })
    await testDb.insert(statusMonitorState).values({ componentId: api, state: 'up' })
    await rollup(api, 3, 60, 20, 60 * 100)
    await rollup(api, 1, 60, 6, 60 * 100)
    await testDb.insert(statusMonitorDowntimes).values({
      componentId: api,
      startedAt: new Date(hourStart(3).getTime() + 10 * MINUTE),
      confirmedAt: new Date(hourStart(3).getTime() + 11 * MINUTE),
      endedAt: new Date(hourStart(3).getTime() + 30 * MINUTE),
      state: 'dismissed',
    })
    const health = (await listMonitorHealth(NOW)).monitors.find((m) => m.componentId === api)!
    // Only the 6 failures outside the dismissed downtime count.
    expect(health.uptime24h).toBeCloseTo(114 / 120)
    expect((await getMonitorDetail(api, NOW))!.uptime.d7).toBeCloseTo(114 / 120)
  })

  it('reads Pending for a stored unknown and for a monitor with no state row', async () => {
    const fresh = await monitor({ name: 'Fresh' })
    const unsure = await monitor({ name: 'Unsure' })
    await testDb.insert(statusMonitorState).values({ componentId: unsure, state: 'unknown' })
    const list = await listMonitorHealth(NOW)
    for (const id of [fresh, unsure]) {
      expect(list.monitors.find((m) => m.componentId === id)?.state).toBe('pending')
    }
  })

  it('measures a heartbeat by time since its first Up, leaving out dismissed downtimes', async () => {
    const [person] = await testDb
      .insert(principal)
      .values({
        role: 'member',
        displayName: 'Priya',
        type: 'user',
        createdAt: NOW,
      } as typeof principal.$inferInsert)
      .returning({ id: principal.id })
    const job = await monitor({
      name: 'Nightly job',
      checkType: 'heartbeat',
      firstUpAt: ago(10 * HOUR),
    })
    await testDb
      .insert(statusMonitorState)
      .values({ componentId: job, state: 'up', lastPingAt: ago(MINUTE) })
    await testDb.insert(statusMonitorDowntimes).values([
      {
        componentId: job,
        startedAt: ago(2 * HOUR),
        endedAt: ago(HOUR),
        endReason: 'recovered',
        state: 'not_posted',
      },
      {
        componentId: job,
        startedAt: ago(5 * HOUR),
        endedAt: ago(4 * HOUR),
        endReason: 'recovered',
        state: 'dismissed',
        dismissedBy: person.id,
      },
    ])

    const detail = (await getMonitorDetail(job, NOW))!
    expect(detail.uptime.d1).toBeCloseTo(0.9)
    expect(detail.uptime.d30).toBeCloseTo(0.9)
    expect(detail.health.lastPingAt).toBe(ago(MINUTE).toISOString())
    expect(detail.maskedPingUrl).toMatch(
      /^https:\/\/acme\.example\.com\/api\/v1\/status\/heartbeat\/•+$/
    )
    expect(detail.downtimes.map((d) => [d.state, d.dismissedByName])).toEqual([
      ['not_posted', null],
      ['dismissed', 'Priya'],
    ])
  })
})
