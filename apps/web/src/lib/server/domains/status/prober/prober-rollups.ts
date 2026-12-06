/**
 * Check counters, as the prober buffers them between flushes and as
 * `status_monitor_rollups` stores them.
 *
 * Every field is additive (`max` merges by maximum), and latency goes into
 * fixed histogram buckets, so two partial counts of one hour merge exactly,
 * hours merge into a day exactly, and p50/p95 are read from the buckets
 * (`latencyPercentile`). Uptime is not counted here: it comes from the
 * monitor's state transitions.
 *
 * The buffer (`FlushBuffer`) holds one workspace's counts per monitor and
 * hour, its last check per monitor, and its recent failed checks. `seal`
 * hands everything recorded so far over as a batch covering up to `through`
 * and starts a new buffer, so a batch never changes once it may have been
 * written: a retried flush resends the same batch, and the flush skips it
 * when `flushed_through` already covers it.
 */
import type { StatusComponentId } from '@quackback/ids'
import type { StatusCheckSample } from '@/lib/server/db'

/** Upper bounds (ms) of the latency buckets; one more bucket holds everything slower. */
export const LATENCY_BOUNDS_MS = [50, 100, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000]
export const LATENCY_BUCKETS = LATENCY_BOUNDS_MS.length + 1
/** The most recent failed checks kept per monitor. */
export const FAILURES_KEPT = 500
export const HOUR_MS = 3_600_000

export interface RollupCounts {
  checks: number
  failures: number
  latencyCount: number
  latencySumMs: number
  latencyMaxMs: number
  /** One count per bucket of `LATENCY_BOUNDS_MS`, plus the overflow bucket. */
  latencyBuckets: number[]
}

export function emptyCounts(): RollupCounts {
  return {
    checks: 0,
    failures: 0,
    latencyCount: 0,
    latencySumMs: 0,
    latencyMaxMs: 0,
    latencyBuckets: new Array<number>(LATENCY_BUCKETS).fill(0),
  }
}

export function latencyBucket(latencyMs: number): number {
  const i = LATENCY_BOUNDS_MS.findIndex((bound) => latencyMs <= bound)
  return i === -1 ? LATENCY_BOUNDS_MS.length : i
}

/** Count one check into `counts` (mutates it). */
export function addCheck(counts: RollupCounts, failed: boolean, latencyMs: number): void {
  const ms = Math.max(0, Math.round(latencyMs))
  counts.checks += 1
  if (failed) counts.failures += 1
  counts.latencyCount += 1
  counts.latencySumMs += ms
  counts.latencyMaxMs = Math.max(counts.latencyMaxMs, ms)
  counts.latencyBuckets[latencyBucket(ms)] += 1
}

/** `a` and `b` merged, as the database merges them. Buckets of unequal length are padded. */
export function mergeCounts(a: RollupCounts, b: RollupCounts): RollupCounts {
  const length = Math.max(a.latencyBuckets.length, b.latencyBuckets.length)
  return {
    checks: a.checks + b.checks,
    failures: a.failures + b.failures,
    latencyCount: a.latencyCount + b.latencyCount,
    latencySumMs: a.latencySumMs + b.latencySumMs,
    latencyMaxMs: Math.max(a.latencyMaxMs, b.latencyMaxMs),
    latencyBuckets: Array.from(
      { length },
      (_, i) => (a.latencyBuckets[i] ?? 0) + (b.latencyBuckets[i] ?? 0)
    ),
  }
}

/**
 * The latency at percentile `p` (0 to 100), read from the histogram: the
 * upper bound of the bucket that holds that rank, never more than the
 * slowest check. Null with no latency counted.
 */
export function latencyPercentile(
  counts: Pick<RollupCounts, 'latencyBuckets' | 'latencyMaxMs'>,
  p: number
): number | null {
  const total = counts.latencyBuckets.reduce((sum, n) => sum + n, 0)
  if (total === 0) return null
  const rank = Math.max(1, Math.ceil((Math.min(100, Math.max(0, p)) / 100) * total))
  let seen = 0
  for (let i = 0; i < counts.latencyBuckets.length; i++) {
    seen += counts.latencyBuckets[i]
    if (seen >= rank) {
      const bound = LATENCY_BOUNDS_MS[i]
      return bound === undefined ? counts.latencyMaxMs : Math.min(bound, counts.latencyMaxMs)
    }
  }
  return counts.latencyMaxMs
}

/** p50, p95 and the mean, for display. */
export function latencySummary(counts: RollupCounts) {
  return {
    p50: latencyPercentile(counts, 50),
    p95: latencyPercentile(counts, 95),
    meanMs: counts.latencyCount > 0 ? Math.round(counts.latencySumMs / counts.latencyCount) : null,
    maxMs: counts.latencyCount > 0 ? counts.latencyMaxMs : null,
  }
}

export function hourStart(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS
}

/** One counted check, as the runtime hands it to the buffer. */
export interface CheckRecord {
  componentId: StatusComponentId
  /** When the check started (epoch ms). */
  at: number
  failed: boolean
  latencyMs: number
  statusCode: number | null
  rootCause: string | null
  sample: StatusCheckSample | null
  /** When the target's certificate expires (epoch ms), for its expiry warning. */
  certExpiresAt?: number | null
}

export interface FlushBatch {
  /** The epoch the workspace was stamped with when this batch was sealed. */
  epoch: number
  /** Everything up to this instant; `flushed_through` advances to it. */
  through: Date
  rollups: Array<{ componentId: StatusComponentId; bucketStart: Date; counts: RollupCounts }>
  lastChecks: Array<{
    componentId: StatusComponentId
    checkedAt: Date
    latencyMs: number
    error: string | null
    /** The certificate the last check saw expires then; null or absent without one. */
    certExpiresAt?: Date | null
  }>
  failures: Array<Omit<CheckRecord, 'failed' | 'at'> & { checkedAt: Date }>
}

export class FlushBuffer {
  private counts = new Map<
    string,
    { componentId: StatusComponentId; hour: number; counts: RollupCounts }
  >()
  private last = new Map<StatusComponentId, CheckRecord>()
  private failed = new Map<StatusComponentId, CheckRecord[]>()

  get empty(): boolean {
    return this.last.size === 0
  }

  record(check: CheckRecord): void {
    const hour = hourStart(check.at)
    const key = `${check.componentId}:${hour}`
    let bucket = this.counts.get(key)
    if (!bucket) {
      bucket = { componentId: check.componentId, hour, counts: emptyCounts() }
      this.counts.set(key, bucket)
    }
    addCheck(bucket.counts, check.failed, check.latencyMs)
    const previous = this.last.get(check.componentId)
    if (!previous || previous.at <= check.at) this.last.set(check.componentId, check)
    if (check.failed) {
      const list = this.failed.get(check.componentId) ?? []
      list.push(check)
      if (list.length > FAILURES_KEPT) list.splice(0, list.length - FAILURES_KEPT)
      this.failed.set(check.componentId, list)
    }
  }

  /** Hand what is buffered over as a batch and start empty. Null when nothing was recorded. */
  seal(epoch: number, through: Date): FlushBatch | null {
    if (this.empty) return null
    const batch: FlushBatch = {
      epoch,
      through,
      rollups: [...this.counts.values()].map((b) => ({
        componentId: b.componentId,
        bucketStart: new Date(b.hour),
        counts: b.counts,
      })),
      lastChecks: [...this.last.values()].map((c) => ({
        componentId: c.componentId,
        checkedAt: new Date(c.at),
        latencyMs: Math.max(0, Math.round(c.latencyMs)),
        error: c.failed ? c.rootCause : null,
        ...(c.certExpiresAt ? { certExpiresAt: new Date(c.certExpiresAt) } : {}),
      })),
      failures: [...this.failed.values()].flat().map((c) => ({
        componentId: c.componentId,
        checkedAt: new Date(c.at),
        latencyMs: c.latencyMs,
        statusCode: c.statusCode,
        rootCause: c.rootCause,
        sample: c.sample,
      })),
    }
    this.counts = new Map()
    this.last = new Map()
    this.failed = new Map()
    return batch
  }
}
