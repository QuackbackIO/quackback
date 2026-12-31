/**
 * Retry timing for jobs that fail together.
 *
 * A database restart fails every running job in the fleet at the same moment.
 * On a fixed curve they all retry at the same moment too, and meet the same
 * overload again.
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RETRY_BACKOFF_MS,
  findJobDefinition,
  retryBackoffMs,
  type JobDefinition,
} from '../definitions'

const plain: JobDefinition = { name: 'plain', handler: async () => async () => {} }

describe('the default retry curve', () => {
  it('never retries sooner than the doubling curve', () => {
    for (const attempt of [1, 2, 3]) {
      const curve = DEFAULT_RETRY_BACKOFF_MS * 2 ** (attempt - 1)
      expect(retryBackoffMs(plain, attempt, () => 0)).toBe(curve)
    }
  })

  it('spreads jobs that failed together across half the delay again', () => {
    const delays = [0, 0.25, 0.5, 0.75, 0.999].map((r) => retryBackoffMs(plain, 2, () => r))
    const curve = DEFAULT_RETRY_BACKOFF_MS * 2
    expect(new Set(delays).size).toBe(delays.length)
    for (const delay of delays) {
      expect(delay).toBeGreaterThanOrEqual(curve)
      expect(delay).toBeLessThan(curve * 1.5)
    }
  })

  it('leaves a queue with its own curve on that curve', () => {
    const own: JobDefinition = { ...plain, backoffMs: (n) => n * 1_000 }
    expect(retryBackoffMs(own, 3, () => 0)).toBe(3_000)
    expect(retryBackoffMs(own, 3, () => 0.9)).toBe(3_000)
  })
})

describe('the analytics refresh', () => {
  it('retries after a database restart has had time to finish, not during it', () => {
    // A crash recovery takes about two minutes. Five and ten seconds land inside
    // it, so every retry fails and the attempts are spent before the database is
    // back; the next hourly slot covers anything a late retry misses.
    const def = findJobDefinition('analytics')
    expect(def).toBeDefined()
    expect(retryBackoffMs(def!, 1, () => 0)).toBeGreaterThanOrEqual(60_000)
  })
})

describe('the monitoring index sync', () => {
  // A workspace whose update is lost drops out of the index, and its monitors
  // go unchecked until the update lands or the next monitor change.
  const def = findJobDefinition('monitor-registry-sync')

  /** When each retry lands, in ms after the first failure. */
  function retryTimes(random: () => number): number[] {
    const times: number[] = []
    let at = 0
    for (let attempt = 1; attempt < def!.maxAttempts!; attempt++) {
      at += retryBackoffMs(def!, attempt, random)
      times.push(at)
    }
    return times
  }

  it('retries on a seconds-to-minutes ramp before the hourly tail', () => {
    expect(def).toBeDefined()
    const MINUTE = 60_000
    const HOUR = 60 * MINUTE
    const base = [5_000, 15_000, MINUTE, 5 * MINUTE, 15 * MINUTE, HOUR, 2 * HOUR, 4 * HOUR]
    expect(def!.maxAttempts).toBe(base.length + 1)
    for (const [i, delay] of base.entries()) {
      expect(retryBackoffMs(def!, i + 1, () => 0)).toBe(delay * 0.9)
      expect(retryBackoffMs(def!, i + 1, () => 0.5)).toBe(delay)
    }
  })

  it('retries within minutes after a registry blip of a minute or two', () => {
    // At the latest jitter, a retry still lands between 90 s and 10 min.
    const late = retryTimes(() => 0.999)
    expect(late.some((t) => t >= 90_000 && t <= 10 * 60_000)).toBe(true)
    const early = retryTimes(() => 0)
    expect(early.some((t) => t >= 90_000 && t <= 10 * 60_000)).toBe(true)
  })

  it('keeps retrying through a registry outage of several hours', () => {
    expect(retryTimes(() => 0).at(-1)).toBeGreaterThanOrEqual(6 * 60 * 60_000)
  })
})

describe("a person's deferred segment evaluation", () => {
  // The delay is how long after a full evaluation ends a person who changed
  // during it is settled, and the attempts are how long a full evaluation the
  // job outlasts. Both are promises made elsewhere, so both are pinned here.
  const def = findJobDefinition('segment-person-evaluation')

  it('retries after half a second, doubling to a flat five seconds', () => {
    expect(def).toBeDefined()
    const delays = [1, 2, 3, 4, 5, 6, 30, 59].map((n) => retryBackoffMs(def!, n, () => 0))
    expect(delays).toEqual([500, 1_000, 2_000, 4_000, 5_000, 5_000, 5_000, 5_000])
  })

  it('never waits more than half as long again', () => {
    for (const attempt of [1, 4, 5, 59]) {
      const curve = retryBackoffMs(def!, attempt, () => 0)
      expect(retryBackoffMs(def!, attempt, () => 0.999)).toBeLessThan(curve * 1.5)
    }
  })

  it('keeps trying for at least four minutes', () => {
    expect(def!.maxAttempts).toBe(60)
    let total = 0
    for (let attempt = 1; attempt < def!.maxAttempts!; attempt++) {
      total += retryBackoffMs(def!, attempt, () => 0)
    }
    expect(total).toBeGreaterThanOrEqual(4 * 60_000)
  })
})
