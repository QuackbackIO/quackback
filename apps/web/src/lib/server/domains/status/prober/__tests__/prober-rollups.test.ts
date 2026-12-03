/**
 * Check counters: the histogram, merging (hours into a day equals counting
 * the day directly), the percentile read helpers, and the flush buffer.
 */
import { describe, expect, it } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import {
  FAILURES_KEPT,
  FlushBuffer,
  HOUR_MS,
  LATENCY_BOUNDS_MS,
  LATENCY_BUCKETS,
  addCheck,
  emptyCounts,
  latencyBucket,
  latencyPercentile,
  latencySummary,
  mergeCounts,
  type RollupCounts,
} from '../prober-rollups'

const T0 = Date.UTC(2026, 11, 1, 9, 0, 0)
const ACME = 'status_comp_acme' as StatusComponentId
const OTHER = 'status_comp_other' as StatusComponentId

function counted(checks: Array<[failed: boolean, latencyMs: number]>): RollupCounts {
  const counts = emptyCounts()
  for (const [failed, ms] of checks) addCheck(counts, failed, ms)
  return counts
}

describe('counts', () => {
  it('puts a latency in the first bucket whose bound holds it, the overflow last', () => {
    expect(latencyBucket(0)).toBe(0)
    expect(latencyBucket(50)).toBe(0)
    expect(latencyBucket(51)).toBe(1)
    expect(latencyBucket(10_000)).toBe(LATENCY_BOUNDS_MS.length - 1)
    expect(latencyBucket(10_001)).toBe(LATENCY_BUCKETS - 1)
  })

  it('counts checks, failures and latency', () => {
    const counts = counted([
      [false, 40],
      [true, 10_000.4],
      [false, 120],
    ])
    expect(counts).toEqual({
      checks: 3,
      failures: 1,
      latencyCount: 3,
      latencySumMs: 10_160,
      latencyMaxMs: 10_000,
      latencyBuckets: [1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0],
    })
  })

  it('merges 24 hours into the same day as counting the day directly', () => {
    const all: Array<[boolean, number]> = []
    let day = emptyCounts()
    for (let hour = 0; hour < 24; hour++) {
      const checks: Array<[boolean, number]> = Array.from({ length: 60 }, (_, i) => [
        (hour * 60 + i) % 17 === 0,
        ((hour * 37 + i * 53) % 4000) + 1,
      ])
      all.push(...checks)
      day = mergeCounts(day, counted(checks))
    }
    expect(day).toEqual(counted(all))
    // In any order and grouping.
    const halves = mergeCounts(counted(all.slice(700)), counted(all.slice(0, 700)))
    expect(halves).toEqual(day)
  })

  it('pads a shorter histogram when merging', () => {
    const short = { ...counted([[false, 40]]), latencyBuckets: [1] }
    expect(mergeCounts(short, counted([[false, 20_000]])).latencyBuckets).toEqual([
      1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1,
    ])
  })
})

describe('latencyPercentile', () => {
  it('is null with nothing counted', () => {
    expect(latencyPercentile(emptyCounts(), 50)).toBeNull()
  })

  it('reads the bucket bound holding the rank, never above the slowest check', () => {
    // 100 checks: 50 at 40 ms, 45 at 180 ms, 5 at 900 ms.
    const counts = counted([
      ...Array.from({ length: 50 }, () => [false, 40] as [boolean, number]),
      ...Array.from({ length: 45 }, () => [false, 180] as [boolean, number]),
      ...Array.from({ length: 5 }, () => [false, 900] as [boolean, number]),
    ])
    expect(latencyPercentile(counts, 50)).toBe(50)
    expect(latencyPercentile(counts, 51)).toBe(200)
    expect(latencyPercentile(counts, 95)).toBe(200)
    expect(latencyPercentile(counts, 96)).toBe(900)
    expect(latencyPercentile(counts, 100)).toBe(900)
    expect(latencyPercentile(counts, 0)).toBe(50)
  })

  it('reads the overflow bucket as the slowest check', () => {
    const counts = counted([
      [false, 30_000],
      [false, 12_000],
    ])
    expect(latencyPercentile(counts, 95)).toBe(30_000)
  })

  it('summarises p50, p95, mean and max', () => {
    expect(
      latencySummary(
        counted([
          [false, 10],
          [false, 30],
          [true, 2_500],
        ])
      )
    ).toEqual({ p50: 50, p95: 2_500, meanMs: 847, maxMs: 2_500 })
    expect(latencySummary(emptyCounts())).toEqual({
      p50: null,
      p95: null,
      meanMs: null,
      maxMs: null,
    })
  })
})

describe('FlushBuffer', () => {
  const check = (componentId: StatusComponentId, at: number, failed = false) => ({
    componentId,
    at,
    failed,
    latencyMs: 100,
    statusCode: failed ? 503 : 200,
    rootCause: failed ? 'status_code: 503' : null,
    sample: null,
  })

  it('seals nothing when nothing was recorded', () => {
    expect(new FlushBuffer().seal(1, new Date(T0))).toBeNull()
  })

  it('counts per monitor and hour, keeps the newest check and every failure, then starts empty', () => {
    const buffer = new FlushBuffer()
    buffer.record(check(ACME, T0 + 10_000))
    buffer.record(check(ACME, T0 + HOUR_MS - 1, true))
    buffer.record(check(ACME, T0 + HOUR_MS + 5))
    buffer.record(check(OTHER, T0 + 20_000, true))
    const batch = buffer.seal(7, new Date(T0 + 2 * HOUR_MS))!
    expect(batch.epoch).toBe(7)
    expect(
      batch.rollups.map((r) => [r.componentId, r.bucketStart.getTime() - T0, r.counts.checks])
    ).toEqual([
      [ACME, 0, 2],
      [ACME, HOUR_MS, 1],
      [OTHER, 0, 1],
    ])
    expect(batch.lastChecks).toEqual([
      { componentId: ACME, checkedAt: new Date(T0 + HOUR_MS + 5), latencyMs: 100, error: null },
      {
        componentId: OTHER,
        checkedAt: new Date(T0 + 20_000),
        latencyMs: 100,
        error: 'status_code: 503',
      },
    ])
    expect(batch.failures.map((f) => f.componentId)).toEqual([ACME, OTHER])
    expect(buffer.empty).toBe(true)
    expect(buffer.seal(7, new Date(T0 + 3 * HOUR_MS))).toBeNull()
  })

  it('keeps at most the last 500 failures per monitor', () => {
    const buffer = new FlushBuffer()
    for (let i = 0; i < FAILURES_KEPT + 20; i++) buffer.record(check(ACME, T0 + i, true))
    const batch = buffer.seal(1, new Date(T0 + HOUR_MS))!
    expect(batch.failures).toHaveLength(FAILURES_KEPT)
    expect(batch.failures[0].checkedAt).toEqual(new Date(T0 + 20))
    expect(batch.rollups[0].counts.failures).toBe(FAILURES_KEPT + 20)
  })
})

describe('the certificate a check saw', () => {
  it('travels from the probe to the last check of the sealed batch', async () => {
    const { checkRecord } = await import('../prober-check')
    const expires = Date.UTC(2026, 11, 20)
    const record = checkRecord('status_component_acme' as never, {
      result: {
        outcome: 'up',
        cause: null,
        detail: null,
        statusCode: 200,
        statusLine: 'HTTP/1.1 200 OK',
        latencyMs: 80,
        certDaysLeft: 18,
        certExpiresAt: expires,
        redirects: 0,
        bodyTruncated: false,
        timings: { dnsMs: null, connectMs: null, tlsMs: null, firstByteMs: null, totalMs: 80 },
        sample: null as never,
      },
      startedMono: 0,
      startedAt: Date.UTC(2026, 11, 2),
    })
    const buffer = new FlushBuffer()
    buffer.record(record)
    const batch = buffer.seal(1, new Date(Date.UTC(2026, 11, 2, 1)))!
    expect(batch.lastChecks[0].certExpiresAt).toEqual(new Date(expires))
  })
})
