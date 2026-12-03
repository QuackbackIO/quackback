/**
 * Monitor rollups against real Postgres, inside the fixture's always
 * rolled-back transaction: the fenced flush (written once, a retry not
 * counted twice, a stale epoch writing nothing), the per-monitor failure
 * cap, and retention rolling hours into days exactly.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  asc,
  eq,
  statusComponents,
  statusMonitorFailures,
  statusMonitorProberClaims,
  statusMonitorRollups,
  statusMonitorSourceState,
  statusMonitorState,
  events,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

import {
  nextMonitorRetentionAt,
  runMonitorRetention,
  writeFlushBatch,
} from '../status.monitor-rollups'
import {
  FAILURES_KEPT,
  FlushBuffer,
  HOUR_MS,
  emptyCounts,
  mergeCounts,
  type CheckRecord,
  type RollupCounts,
} from '../prober/prober-rollups'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select().from(statusMonitorRollups).limit(0)
  },
})

const SOURCE = 'builtin'
const EPOCH = 5
const DAY_MS = 24 * HOUR_MS
/** A fixed hour, far enough back that nothing in it is "now". */
const H0 = Date.UTC(2026, 10, 30, 9, 0, 0)

let monitor: StatusComponentId

async function addMonitor(): Promise<StatusComponentId> {
  const [row] = await testDb
    .insert(statusComponents)
    .values({
      name: 'Acme API',
      checkType: 'http',
      checkConfig: { url: 'https://example.com/health' },
      intervalSeconds: 60,
    })
    .returning({ id: statusComponents.id })
  return row.id
}

function check(at: number, failed = false, latencyMs = 100, id = monitor): CheckRecord {
  return {
    componentId: id,
    at,
    failed,
    latencyMs,
    statusCode: failed ? 503 : 200,
    rootCause: failed ? 'status_code: 503' : null,
    sample: null,
  }
}

function batch(checks: CheckRecord[], through: number, epoch = EPOCH) {
  const buffer = new FlushBuffer()
  for (const c of checks) buffer.record(c)
  return buffer.seal(epoch, new Date(through))!
}

async function rollups(granularity: 'hour' | 'day' = 'hour') {
  return testDb
    .select()
    .from(statusMonitorRollups)
    .where(
      and(
        eq(statusMonitorRollups.componentId, monitor),
        eq(statusMonitorRollups.granularity, granularity)
      )
    )
    .orderBy(asc(statusMonitorRollups.bucketStart))
}

async function flushedThrough() {
  const [row] = await testDb
    .select({ at: statusMonitorProberClaims.flushedThrough })
    .from(statusMonitorProberClaims)
    .where(eq(statusMonitorProberClaims.sourceId, SOURCE))
  return row?.at ?? null
}

function countsOf(row: Awaited<ReturnType<typeof rollups>>[number]): RollupCounts {
  return {
    checks: row.checks,
    failures: row.failures,
    latencyCount: row.latencyCount,
    latencySumMs: row.latencySumMs,
    latencyMaxMs: row.latencyMaxMs,
    latencyBuckets: row.latencyBuckets,
  }
}

describe.skipIf(!fixture.available)('monitor rollups (real Postgres)', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb
      .insert(statusMonitorProberClaims)
      .values({ sourceId: SOURCE, proberEpoch: EPOCH })
      .onConflictDoUpdate({
        target: statusMonitorProberClaims.sourceId,
        set: { proberEpoch: EPOCH, flushedThrough: null },
      })
    monitor = await addMonitor()
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  describe('flush', () => {
    it('writes hourly counts, failures and the last check, and advances flushed_through', async () => {
      const result = await writeFlushBatch(
        SOURCE,
        batch(
          [check(H0 + 1_000), check(H0 + 61_000, true, 900), check(H0 + HOUR_MS + 5)],
          H0 + 2 * HOUR_MS
        )
      )
      expect(result).toBe('written')
      const rows = await rollups()
      expect(
        rows.map((r) => [r.bucketStart.getTime(), r.checks, r.failures, r.latencyMaxMs])
      ).toEqual([
        [H0, 2, 1, 900],
        [H0 + HOUR_MS, 1, 0, 100],
      ])
      const failures = await testDb.select().from(statusMonitorFailures)
      expect(failures).toEqual([
        expect.objectContaining({
          componentId: monitor,
          sourceId: SOURCE,
          checkedAt: new Date(H0 + 61_000),
          statusCode: 503,
          rootCause: 'status_code: 503',
          latencyMs: 900,
        }),
      ])
      const [source] = await testDb.select().from(statusMonitorSourceState)
      expect(source).toMatchObject({
        verdict: 'unknown',
        lastCheckedAt: new Date(H0 + HOUR_MS + 5),
        lastLatencyMs: 100,
        lastError: null,
      })
      expect(await flushedThrough()).toEqual(new Date(H0 + 2 * HOUR_MS))
    })

    it('counts a retried batch once, and a flush mid-hour plus the rest of the hour exactly', async () => {
      const first = batch([check(H0 + 1_000), check(H0 + 2_000, true)], H0 + 15 * 60_000)
      expect(await writeFlushBatch(SOURCE, first)).toBe('written')
      // The reply was lost, so the same batch is sent again.
      expect(await writeFlushBatch(SOURCE, first, { retry: true })).toBe('already_flushed')
      const rest = batch([check(H0 + 20 * 60_000, false, 300)], H0 + 30 * 60_000)
      expect(await writeFlushBatch(SOURCE, rest)).toBe('written')
      expect(await writeFlushBatch(SOURCE, first, { retry: true })).toBe('already_flushed')
      expect(await writeFlushBatch(SOURCE, rest, { retry: true })).toBe('already_flushed')

      const [hour] = await rollups()
      expect(countsOf(hour)).toEqual(mergeCounts(first.rollups[0].counts, rest.rollups[0].counts))
      expect(hour.checks).toBe(3)
      expect(await testDb.select().from(statusMonitorFailures)).toHaveLength(1)
    })

    it('writes a first send even when another clock ran ahead, and a retry of it is skipped', async () => {
      // A previous owner, its clock ahead, flushed through H0 + 1 h.
      await testDb
        .update(statusMonitorProberClaims)
        .set({ flushedThrough: new Date(H0 + HOUR_MS) })
        .where(eq(statusMonitorProberClaims.sourceId, SOURCE))
      const behind = batch([check(H0 + 1_000)], H0 + 30 * 60_000)
      expect(await writeFlushBatch(SOURCE, behind)).toBe('written')
      expect((await flushedThrough())!.getTime()).toBe(H0 + HOUR_MS + 1)
      expect(await writeFlushBatch(SOURCE, behind, { retry: true })).toBe('already_flushed')
      expect((await rollups())[0].checks).toBe(1)
    })

    it("warns about the last check's certificate once written, and not for a stale epoch", async () => {
      await testDb
        .update(statusComponents)
        .set({ checkConfig: { url: 'https://example.com/health', certExpiryWarnDays: [14, 3] } })
        .where(eq(statusComponents.id, monitor))
      await testDb.insert(statusMonitorState).values({ componentId: monitor })
      const withCert = { ...check(H0 + 1_000), certExpiresAt: H0 + 2 * DAY_MS + 60_000 }
      const warnings = () =>
        testDb.select().from(events).where(eq(events.type, 'status.monitor_cert_expiring'))
      expect(await writeFlushBatch(SOURCE, batch([withCert], H0 + 60_000, EPOCH - 1))).toBe(
        'stale_epoch'
      )
      expect(await warnings()).toEqual([])
      expect(await writeFlushBatch(SOURCE, batch([withCert], H0 + 60_000))).toBe('written')
      expect((await warnings()).map((w) => w.payload)).toEqual([
        expect.objectContaining({ componentId: monitor, thresholdDays: 3, daysLeft: 2 }),
      ])
    })

    it('writes nothing for a stale epoch', async () => {
      const stale = batch([check(H0 + 1_000, true)], H0 + 15 * 60_000, EPOCH - 1)
      expect(await writeFlushBatch(SOURCE, stale)).toBe('stale_epoch')
      expect(await rollups()).toEqual([])
      expect(await testDb.select().from(statusMonitorFailures)).toEqual([])
      expect(await testDb.select().from(statusMonitorSourceState)).toEqual([])
      expect(await flushedThrough()).toBeNull()
    })

    it('leaves out a monitor deleted since its checks ran', async () => {
      const kept = monitor
      const gone = await addMonitor()
      await testDb
        .update(statusComponents)
        .set({ deletedAt: new Date() })
        .where(eq(statusComponents.id, gone))
      const result = await writeFlushBatch(
        SOURCE,
        batch([check(H0, false, 100, kept), check(H0, true, 100, gone)], H0 + HOUR_MS)
      )
      expect(result).toBe('written')
      const rows = await testDb.select().from(statusMonitorRollups)
      expect(rows.map((r) => r.componentId)).toEqual([kept])
      expect(await testDb.select().from(statusMonitorFailures)).toEqual([])
    })

    it('leaves out checks of a paused monitor from after its pause', async () => {
      // Paused 30 minutes into the second hour.
      await testDb
        .update(statusComponents)
        .set({ pausedAt: new Date(H0 + HOUR_MS + 30 * 60_000) })
        .where(eq(statusComponents.id, monitor))
      const result = await writeFlushBatch(
        SOURCE,
        batch(
          [check(H0, true), check(H0 + HOUR_MS + 31 * 60_000, true), check(H0 + 2 * HOUR_MS, true)],
          H0 + 3 * HOUR_MS
        )
      )
      expect(result).toBe('written')
      // The hour that started before the pause is kept; the one after is not.
      expect((await rollups()).map((r) => r.bucketStart.getTime())).toEqual([H0, H0 + HOUR_MS])
      const failures = await testDb.select().from(statusMonitorFailures)
      expect(failures.map((f) => f.checkedAt.getTime())).toEqual([H0])
      // The batch's last check came after the pause, so the last check shown stays as it was.
      expect(await testDb.select().from(statusMonitorSourceState)).toEqual([])
    })

    it(`keeps each monitor's last ${FAILURES_KEPT} failed checks`, async () => {
      const checks = Array.from({ length: 300 }, (_, i) => check(H0 + i * 1_000, true))
      expect(await writeFlushBatch(SOURCE, batch(checks, H0 + HOUR_MS))).toBe('written')
      const more = Array.from({ length: 300 }, (_, i) => check(H0 + HOUR_MS + i * 1_000, true))
      expect(await writeFlushBatch(SOURCE, batch(more, H0 + 2 * HOUR_MS))).toBe('written')
      const failures = await testDb
        .select({ at: statusMonitorFailures.checkedAt })
        .from(statusMonitorFailures)
        .orderBy(asc(statusMonitorFailures.checkedAt))
      expect(failures).toHaveLength(FAILURES_KEPT)
      expect(failures[0].at).toEqual(new Date(H0 + 100 * 1_000))
    })
  })

  describe('retention', () => {
    const now = new Date(Date.UTC(2026, 11, 2, 12, 0, 0))
    const dayStart = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS
    // The last UTC day that leaves the hourly window at `now`.
    const oldDay = dayStart(now.getTime()) - 91 * DAY_MS

    async function hour(at: number, checks: CheckRecord[]) {
      const sealed = batch(checks, at + HOUR_MS)
      await testDb.insert(statusMonitorRollups).values(
        sealed.rollups.map((r) => ({
          componentId: r.componentId,
          sourceId: SOURCE,
          granularity: 'hour' as const,
          bucketStart: r.bucketStart,
          ...r.counts,
        }))
      )
      return sealed.rollups[0].counts
    }

    it('rolls whole days older than 90 days into daily rows, exactly', async () => {
      let day = emptyCounts()
      for (let h = 0; h < 24; h++) {
        const at = oldDay + h * HOUR_MS
        const counts = await hour(at, [
          check(at, h % 5 === 0, 40 + h * 97),
          check(at + 60_000, false, 3_000 + h),
        ])
        day = mergeCounts(day, counts)
      }
      // The next day is not wholly outside the window yet: it stays hourly.
      await hour(oldDay + DAY_MS, [check(oldDay + DAY_MS)])
      // A daily row already there (an earlier pass, with a shorter histogram) merges.
      await testDb.insert(statusMonitorRollups).values({
        componentId: monitor,
        sourceId: SOURCE,
        granularity: 'day',
        bucketStart: new Date(oldDay),
        checks: 1,
        latencyCount: 1,
        latencySumMs: 20,
        latencyMaxMs: 20,
        latencyBuckets: [1],
      })

      const result = await runMonitorRetention(now)
      expect(result.rolledHours).toBe(24)
      const [daily] = await rollups('day')
      expect(daily.bucketStart).toEqual(new Date(oldDay))
      const existing: RollupCounts = {
        checks: 1,
        failures: 0,
        latencyCount: 1,
        latencySumMs: 20,
        latencyMaxMs: 20,
        latencyBuckets: [1],
      }
      expect(countsOf(daily)).toEqual(mergeCounts(existing, day))
      expect((await rollups('hour')).map((r) => r.bucketStart.getTime())).toEqual([oldDay + DAY_MS])

      // A second pass finds nothing more to roll.
      expect((await runMonitorRetention(now)).rolledHours).toBe(0)
      expect(countsOf((await rollups('day'))[0])).toEqual(mergeCounts(existing, day))
    })

    it('deletes daily rows older than a year', async () => {
      const day = (ms: number) => ({
        componentId: monitor,
        sourceId: SOURCE,
        granularity: 'day' as const,
        bucketStart: new Date(ms),
        checks: 1,
      })
      await testDb
        .insert(statusMonitorRollups)
        .values([day(now.getTime() - 366 * DAY_MS), day(now.getTime() - 364 * DAY_MS)])
      expect((await runMonitorRetention(now)).deletedDays).toBe(1)
      expect(await rollups('day')).toHaveLength(1)
    })

    it('trims failed checks to the last 500 per monitor', async () => {
      await testDb.insert(statusMonitorFailures).values(
        Array.from({ length: FAILURES_KEPT + 3 }, (_, i) => ({
          componentId: monitor,
          sourceId: SOURCE,
          checkedAt: new Date(H0 + i * 1_000),
        }))
      )
      expect((await runMonitorRetention(now)).trimmedFailures).toBe(3)
    })

    it('leaves the next deadline in the future after a pass at or after it', async () => {
      for (let d = 0; d < 3; d++) {
        await hour(oldDay - d * DAY_MS + 7 * HOUR_MS, [check(oldDay - d * DAY_MS + 7 * HOUR_MS)])
      }
      await testDb.insert(statusMonitorRollups).values({
        componentId: monitor,
        sourceId: SOURCE,
        granularity: 'day',
        bucketStart: new Date(now.getTime() - 365 * DAY_MS),
      })
      const due = (await nextMonitorRetentionAt())!
      expect(due.getTime()).toBeLessThanOrEqual(now.getTime())
      for (const at of [due, now]) {
        await runMonitorRetention(at)
        const next = await nextMonitorRetentionAt()
        expect(next === null || next.getTime() > at.getTime()).toBe(true)
      }
    })

    it('is due when the oldest hourly day leaves the window, and never without rollups', async () => {
      expect(await nextMonitorRetentionAt()).toBeNull()
      await hour(oldDay + 5 * HOUR_MS, [check(oldDay + 5 * HOUR_MS)])
      expect(await nextMonitorRetentionAt()).toEqual(new Date(oldDay + 91 * DAY_MS))
      await testDb.insert(statusMonitorRollups).values({
        componentId: monitor,
        sourceId: SOURCE,
        granularity: 'day',
        bucketStart: new Date(now.getTime() - 400 * DAY_MS),
      })
      expect(await nextMonitorRetentionAt()).toEqual(new Date(now.getTime() - 35 * DAY_MS))
    })
  })
})
