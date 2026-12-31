/**
 * The flush scheduler on a fake clock: each workspace at its own point in
 * the interval, a few at a time, a failed batch resent unchanged before the
 * next, a stale epoch dropping what is pending, a workspace parked while
 * its lease is re-claimed, and the final flush.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import { SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import type { FlushResult } from '../../status.monitor-rollups'
import { FLUSH_CONCURRENCY, FlushScheduler, flushIntervalMs, flushOffsetMs } from '../prober-flush'
import type { FlushBatch } from '../prober-rollups'

const MIN = 60_000
const T0 = Date.UTC(2026, 11, 1, 9, 0, 0)
const ACME = 'status_comp_acme' as StatusComponentId

function check(at: number) {
  return {
    componentId: ACME,
    at,
    failed: false,
    latencyMs: 80,
    statusCode: 200,
    rootCause: null,
    sample: null,
  }
}

function scheduler(
  write: (key: string, batch: FlushBatch, retry: boolean) => Promise<FlushResult>
) {
  const epochs = new Map<string, number | null>()
  const flusher = new FlushScheduler({
    write,
    clock: { now: () => Date.now(), monotonic: () => Date.now() - T0 },
    epochOf: (key) => epochs.get(key) ?? null,
    intervalMs: 15 * MIN,
  })
  return { flusher, epochs }
}

describe('flush interval', () => {
  it('is 15 minutes by default, kept between 10 and 60', () => {
    expect(flushIntervalMs({})).toBe(15 * MIN)
    expect(flushIntervalMs({ QUACKBACK_MONITOR_FLUSH_MINUTES: '30' })).toBe(30 * MIN)
    expect(flushIntervalMs({ QUACKBACK_MONITOR_FLUSH_MINUTES: '5' })).toBe(10 * MIN)
    expect(flushIntervalMs({ QUACKBACK_MONITOR_FLUSH_MINUTES: '600' })).toBe(60 * MIN)
    expect(flushIntervalMs({ QUACKBACK_MONITOR_FLUSH_MINUTES: 'often' })).toBe(15 * MIN)
  })

  it('puts a single workspace on the quarter hour and spreads a fleet stably', () => {
    expect(flushOffsetMs(SINGLE_WORKSPACE_KEY, 15 * MIN)).toBe(0)
    const offsets = ['ws_a', 'ws_b', 'ws_c', 'ws_d'].map((k) => flushOffsetMs(k, 15 * MIN))
    for (const offset of offsets) {
      expect(offset).toBeGreaterThanOrEqual(0)
      expect(offset).toBeLessThan(15 * MIN)
    }
    expect(new Set(offsets).size).toBeGreaterThan(1)
    expect(flushOffsetMs('ws_a', 15 * MIN)).toBe(offsets[0])
  })

  it('has a point inside every allowed interval', () => {
    for (let minutes = 10; minutes <= 60; minutes++) {
      const offset = flushOffsetMs('ws_a', minutes * MIN)
      expect(offset).toBeGreaterThanOrEqual(0)
      expect(offset).toBeLessThan(minutes * MIN)
    }
  })
})

describe('FlushScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(T0 + 1_000)
  })
  afterEach(() => vi.useRealTimers())

  it('flushes each workspace at its slot, every interval, and skips one it may not write to', async () => {
    const writes: Array<[string, number, number]> = []
    const { flusher, epochs } = scheduler(async (key, batch) => {
      writes.push([key, Date.now(), batch.rollups[0].counts.checks])
      return 'written'
    })
    const key = SINGLE_WORKSPACE_KEY
    epochs.set(key, 3)
    flusher.track(key, 1)
    flusher.record(key, check(Date.now()))
    flusher.record(key, check(Date.now()))
    await vi.advanceTimersByTimeAsync(15 * MIN)
    expect(writes).toEqual([[key, T0 + 15 * MIN, 2]])

    // An interval with nothing checked writes nothing.
    await vi.advanceTimersByTimeAsync(15 * MIN)
    expect(writes).toHaveLength(1)

    // The lease is gone: the counts wait.
    flusher.record(key, check(Date.now()))
    epochs.set(key, null)
    await vi.advanceTimersByTimeAsync(15 * MIN)
    expect(writes).toHaveLength(1)
    epochs.set(key, 3)
    await vi.advanceTimersByTimeAsync(15 * MIN)
    expect(writes).toEqual([
      [key, T0 + 15 * MIN, 2],
      [key, T0 + 60 * MIN, 1],
    ])
  })

  it(`writes at most ${FLUSH_CONCURRENCY} workspaces at a time`, async () => {
    let active = 0
    let peak = 0
    const done: string[] = []
    const { flusher, epochs } = scheduler(async (key) => {
      active++
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      active--
      done.push(key)
      return 'written'
    })
    const keys = Array.from({ length: 8 }, (_, i) => `ws_${i}`)
    for (const key of keys) {
      epochs.set(key, 1)
      flusher.track(key, 1)
      flusher.record(key, check(Date.now()))
    }
    await vi.advanceTimersByTimeAsync(30 * MIN)
    expect(done.sort()).toEqual([...keys].sort())
    expect(peak).toBeLessThanOrEqual(FLUSH_CONCURRENCY)
  })

  it('resends a failed batch unchanged before the next one', async () => {
    const batches: FlushBatch[] = []
    const write = vi.fn(
      async (_key: string, batch: FlushBatch, _retry: boolean): Promise<FlushResult> => {
        batches.push(batch)
        return 'written'
      }
    )
    write.mockRejectedValueOnce(new Error('connection reset'))
    const { flusher, epochs } = scheduler(write)
    epochs.set('ws_a', 2)
    flusher.track('ws_a', 1)
    flusher.record('ws_a', check(Date.now()))
    await flusher.flushNow('ws_a', 2)
    expect(write).toHaveBeenCalledTimes(1)

    // More checks arrive; they go into a new batch, never into the failed one.
    flusher.record('ws_a', check(Date.now()))
    flusher.record('ws_a', check(Date.now()))
    await flusher.flushNow('ws_a', 2)
    const [failed] = write.mock.calls[0]
    expect(failed).toBe('ws_a')
    expect(batches).toHaveLength(2)
    expect(batches[0]).toBe(write.mock.calls[0][1])
    expect(batches[0].rollups[0].counts.checks).toBe(1)
    expect(batches[1].rollups[0].counts.checks).toBe(2)
    expect(batches[1].through.getTime()).toBeGreaterThan(batches[0].through.getTime())
    // Marked as a resend, so the write may skip it if the first send landed.
    expect(write.mock.calls.map((c) => c[2])).toEqual([false, true, false])
  })

  it('never seals a batch at or before the last one, even when the clock steps back', async () => {
    const batches: FlushBatch[] = []
    const { flusher } = scheduler(async (_key, batch) => {
      batches.push(batch)
      return 'written'
    })
    flusher.track('ws_a', 1)
    flusher.record('ws_a', check(Date.now()))
    await flusher.flushNow('ws_a', 1)
    vi.setSystemTime(Date.now() - 10 * MIN)
    flusher.record('ws_a', check(Date.now()))
    await flusher.flushNow('ws_a', 1)
    expect(batches[1].through.getTime()).toBeGreaterThan(batches[0].through.getTime())
  })

  it('lets a released workspace go at once, so tracking it again starts afresh', async () => {
    let finish!: () => void
    const write = vi.fn(
      (_key: string, _batch: FlushBatch, _retry: boolean) =>
        new Promise<FlushResult>((resolve) => {
          finish = () => resolve('written')
        })
    )
    const { flusher, epochs } = scheduler(write)
    flusher.track('ws_a', 1)
    flusher.record('ws_a', check(Date.now()))
    const released = flusher.release('ws_a', 1)
    await vi.advanceTimersByTimeAsync(0)
    // Tracked again while the release's flush is still writing.
    flusher.track('ws_a', 1)
    epochs.set('ws_a', 2)
    finish()
    await released
    flusher.record('ws_a', check(Date.now()))
    await vi.advanceTimersByTimeAsync(15 * MIN)
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(write.mock.calls.map((c) => c[1].epoch)).toEqual([1, 2])
  })

  it('drops what is pending when another prober owns the workspace', async () => {
    const write = vi.fn(async (): Promise<FlushResult> => 'stale_epoch')
    const { flusher } = scheduler(write)
    flusher.track('ws_a', 1)
    flusher.record('ws_a', check(Date.now()))
    await flusher.flushNow('ws_a', 2)
    await flusher.flushNow('ws_a', 2)
    expect(write).toHaveBeenCalledTimes(1)
  })

  describe('a workspace whose lease lapsed', () => {
    const grant = (epoch: number, shard = 0) => ({ shard, epoch, token: `tok-${epoch}` })
    const lapsed = { shard: 0, epoch: 1 }

    function parkedAfterOneCheck(write: Parameters<typeof scheduler>[0]) {
      const { flusher } = scheduler(write)
      flusher.claimed([grant(1)], [grant(1)])
      flusher.track('ws_a', 1)
      flusher.record('ws_a', check(Date.now()))
      flusher.letGo('ws_a', lapsed)
      return flusher
    }

    const sent = (write: ReturnType<typeof vi.fn>) =>
      (write.mock.calls as unknown as Array<[string, FlushBatch, boolean]>).map(([, b, retry]) => [
        b.epoch,
        b.rollups[0].counts.checks,
        retry,
      ])

    it('writes nothing while parked, then resumes under the next epoch, a resent batch still marked as one', async () => {
      const write = vi.fn(async (_k: string, _b: FlushBatch, _r: boolean): Promise<FlushResult> => {
        return 'written'
      })
      write.mockRejectedValueOnce(new Error('connection reset'))
      const { flusher } = scheduler(write)
      flusher.claimed([grant(1)], [grant(1)])
      flusher.track('ws_a', 1)
      flusher.record('ws_a', check(Date.now()))
      // Sent once under epoch 1; the reply was lost, so it may have landed.
      await flusher.flushNow('ws_a', 1)
      flusher.record('ws_a', check(Date.now()))
      flusher.letGo('ws_a', lapsed)
      await flusher.flushNow('ws_a', 1)
      await vi.advanceTimersByTimeAsync(5 * MIN)
      expect(write).toHaveBeenCalledTimes(1)

      flusher.claimed([grant(2)], [grant(2)])
      flusher.track('ws_a', 2)
      await flusher.flushNow('ws_a', 2)
      expect(sent(write)).toEqual([
        [1, 1, false],
        [2, 1, true],
        [2, 1, false],
      ])
    })

    it('carries over a second lapse that comes before the workspace is loaded again', async () => {
      const write = vi.fn(async (_k: string, _b: FlushBatch, _r: boolean): Promise<FlushResult> => {
        return 'written'
      })
      const flusher = parkedAfterOneCheck(write)
      flusher.claimed([grant(2)], [grant(2)])
      // Another shard claimed meanwhile leaves it waiting for its load.
      flusher.claimed([grant(3, 1)], [grant(2), grant(3, 1)])
      // Lost again, and claimed again by this process.
      flusher.claimed([grant(4)], [grant(3, 1), grant(4)])
      flusher.track('ws_a', 4)
      await flusher.flushNow('ws_a', 4)
      expect(sent(write)).toEqual([[4, 1, false]])
    })

    it('drops the counts when another owner claimed in between', async () => {
      const write = vi.fn(async (_k: string, _b: FlushBatch, _r: boolean): Promise<FlushResult> => {
        return 'written'
      })
      const flusher = parkedAfterOneCheck(write)
      // Epoch 2 went to someone else.
      flusher.claimed([grant(3)], [grant(3)])
      flusher.track('ws_a', 3)
      await flusher.flushNow('ws_a', 3)
      expect(write).not.toHaveBeenCalled()
    })

    it('drops the counts when a claim comes back without the shard', async () => {
      const write = vi.fn(async (_k: string, _b: FlushBatch, _r: boolean): Promise<FlushResult> => {
        return 'written'
      })
      const flusher = parkedAfterOneCheck(write)
      flusher.claimed([], [])
      flusher.claimed([grant(2)], [grant(2)])
      flusher.track('ws_a', 2)
      await flusher.flushNow('ws_a', 2)
      expect(write).not.toHaveBeenCalled()
    })

    it('drops the counts when the workspace is loaded at another epoch, or not within an interval', async () => {
      const write = vi.fn(async (_k: string, _b: FlushBatch, _r: boolean): Promise<FlushResult> => {
        return 'written'
      })
      const flusher = parkedAfterOneCheck(write)
      flusher.claimed([grant(2)], [grant(2)])
      flusher.track('ws_a', 5)
      await flusher.flushNow('ws_a', 5)
      expect(write).not.toHaveBeenCalled()

      flusher.record('ws_b', check(Date.now()))
      flusher.track('ws_b', 2)
      flusher.record('ws_b', check(Date.now()))
      flusher.letGo('ws_b', { shard: 0, epoch: 2 })
      flusher.claimed([grant(3)], [grant(3)])
      await vi.advanceTimersByTimeAsync(15 * MIN)
      flusher.track('ws_b', 3)
      await flusher.flushNow('ws_b', 3)
      expect(write).not.toHaveBeenCalled()
    })

    it('writes counts carried over to a held epoch at shutdown, and drops the rest', async () => {
      const write = vi.fn(async (_k: string, _b: FlushBatch, _r: boolean): Promise<FlushResult> => {
        return 'written'
      })
      const flusher = parkedAfterOneCheck(write)
      // Re-stamped to epoch 2 and waiting for its load when the process stops.
      flusher.claimed([grant(2)], [grant(2)])
      // Parked on a shard lost for good: never carried over.
      flusher.claimed([grant(3, 1)], [grant(2), grant(3, 1)])
      flusher.track('ws_b', 3)
      flusher.record('ws_b', check(Date.now()))
      flusher.letGo('ws_b', { shard: 1, epoch: 3 })
      await flusher.flushAll([], [grant(2)])
      expect(write.mock.calls.map(([key, batch]) => [key, batch.epoch])).toEqual([['ws_a', 2]])
      await vi.advanceTimersByTimeAsync(60 * MIN)
      expect(write).toHaveBeenCalledTimes(1)
    })

    it('drops parked counts at shutdown when their epoch is not held', async () => {
      const write = vi.fn(async (_k: string, _b: FlushBatch, _r: boolean): Promise<FlushResult> => {
        return 'written'
      })
      const flusher = parkedAfterOneCheck(write)
      // Not claimed again before the stop: still under the lapsed epoch.
      await flusher.flushAll([], [grant(5, 1)])
      expect(write).not.toHaveBeenCalled()
    })

    it('drops parked counts at shutdown when their shard is held under another epoch', async () => {
      const write = vi.fn(async (_k: string, _b: FlushBatch, _r: boolean): Promise<FlushResult> => {
        return 'written'
      })
      const flusher = parkedAfterOneCheck(write)
      await flusher.flushAll([], [grant(5)])
      expect(write).not.toHaveBeenCalled()
    })

    it("resends a batch refused while it was re-stamped for this process's own re-claim", async () => {
      let refuse!: () => void
      const write = vi.fn(
        (_key: string, batch: FlushBatch, _retry: boolean): Promise<FlushResult> =>
          batch.epoch === 1
            ? new Promise((resolve) => (refuse = () => resolve('stale_epoch')))
            : Promise.resolve('written')
      )
      const { flusher } = scheduler(write)
      flusher.claimed([grant(1)], [grant(1)])
      flusher.track('ws_a', 1)
      flusher.record('ws_a', check(Date.now()))
      const inFlight = flusher.flushNow('ws_a', 1)
      await vi.advanceTimersByTimeAsync(0)
      // The lease lapses and is claimed again while that write waits; the
      // new claim's stamp is why it is refused.
      flusher.letGo('ws_a', lapsed)
      flusher.claimed([grant(2)], [grant(2)])
      flusher.track('ws_a', 2)
      refuse()
      await inFlight
      await flusher.flushNow('ws_a', 2)
      expect(write.mock.calls.map(([, batch, retry]) => [batch.epoch, retry])).toEqual([
        [1, false],
        [2, false],
      ])
    })
  })

  it('flushes every workspace with the epoch it held, then stops', async () => {
    const write = vi.fn(async (_key: string, _batch: FlushBatch): Promise<FlushResult> => 'written')
    const { flusher } = scheduler(write)
    for (const key of ['ws_a', 'ws_b']) {
      flusher.track(key, 1)
      flusher.record(key, check(Date.now()))
    }
    await flusher.flushAll([
      { key: 'ws_a', epoch: 4 },
      { key: 'ws_b', epoch: 5 },
    ])
    expect(write.mock.calls.map(([key, batch]) => [key, batch.epoch])).toEqual([
      ['ws_a', 4],
      ['ws_b', 5],
    ])
    await vi.advanceTimersByTimeAsync(60 * MIN)
    expect(write).toHaveBeenCalledTimes(2)
  })
})
