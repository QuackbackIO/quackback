/**
 * The flush scheduler on a fake clock: each workspace at its own point in
 * the interval, a few at a time, a failed batch resent unchanged before the
 * next, a stale epoch dropping what is pending, and the final flush.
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
    flusher.track(key)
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
      flusher.track(key)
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
    flusher.track('ws_a')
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
    flusher.track('ws_a')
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
    flusher.track('ws_a')
    flusher.record('ws_a', check(Date.now()))
    const released = flusher.release('ws_a', 1)
    await vi.advanceTimersByTimeAsync(0)
    // Tracked again while the release's flush is still writing.
    flusher.track('ws_a')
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
    flusher.track('ws_a')
    flusher.record('ws_a', check(Date.now()))
    await flusher.flushNow('ws_a', 2)
    await flusher.flushNow('ws_a', 2)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('flushes every workspace with the epoch it held, then stops', async () => {
    const write = vi.fn(async (_key: string, _batch: FlushBatch): Promise<FlushResult> => 'written')
    const { flusher } = scheduler(write)
    for (const key of ['ws_a', 'ws_b']) {
      flusher.track(key)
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
