import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LagMonitor, LAG_LIMIT_MS } from '../prober-lag'

describe('event loop lag', () => {
  let now = 0
  const clock = { monotonic: () => now }
  beforeEach(() => {
    vi.useFakeTimers()
    now = 0
  })
  afterEach(() => vi.useRealTimers())

  function tick(ms: number) {
    now += ms
    vi.advanceTimersByTime(ms)
  }

  it('is quiet while the timer fires on time', () => {
    const lag = new LagMonitor(clock, 100)
    lag.start()
    for (let i = 0; i < 20; i++) tick(100)
    expect(lag.stalledSince(0)).toBe(false)
    lag.stop()
  })

  it('reports a stall that overlaps the window, measured when the timer fires late', () => {
    const lag = new LagMonitor(clock, 100)
    lag.start()
    tick(100)
    const checkStarted = now
    // The loop is blocked for 800 ms: the clock moves, the timer cannot fire.
    now += 800
    // While blocked, the overdue timer itself says the loop is stalled.
    expect(lag.stalledSince(checkStarted)).toBe(true)
    vi.advanceTimersByTime(800)
    expect(lag.stalledSince(checkStarted)).toBe(true)
    // A window that starts after the stall ended is clean.
    tick(100)
    expect(lag.stalledSince(now)).toBe(false)
    lag.stop()
  })

  it('ignores lag at or under the limit', () => {
    const lag = new LagMonitor(clock, 100)
    lag.start()
    now += 100 + LAG_LIMIT_MS
    vi.advanceTimersByTime(100)
    expect(lag.stalledSince(0)).toBe(false)
    lag.stop()
  })

  it('reads clean when it is not running', () => {
    const lag = new LagMonitor(clock, 100)
    now = 10_000
    expect(lag.stalledSince(0)).toBe(false)
  })
})
