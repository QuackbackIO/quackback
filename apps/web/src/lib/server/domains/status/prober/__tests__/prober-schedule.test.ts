import { describe, expect, it } from 'vitest'
import { checkOffsetMs, nextRunAt, shardForWorkspace } from '../prober-schedule'
import {
  applyCheck,
  commitVerdict,
  initialThresholdState,
  type SourceThresholdState,
} from '../prober-thresholds'

describe('check offsets', () => {
  it('is stable for a monitor and inside its interval', () => {
    const a = checkOffsetMs('builtin', 'comp_1', 60_000)
    expect(checkOffsetMs('builtin', 'comp_1', 60_000)).toBe(a)
    expect(a).toBeGreaterThanOrEqual(0)
    expect(a).toBeLessThan(60_000)
  })

  it('spreads monitors across the interval', () => {
    const offsets = new Set<number>()
    for (let i = 0; i < 200; i++) offsets.add(checkOffsetMs('builtin', `comp_${i}`, 60_000))
    expect(offsets.size).toBeGreaterThan(150)
    const early = [...offsets].filter((o) => o < 30_000).length
    expect(early).toBeGreaterThan(60)
    expect(early).toBeLessThan(140)
  })

  it('differs by source, so locations check at different moments', () => {
    const same = Array.from({ length: 20 }, (_, i) => `comp_${i}`).filter(
      (id) => checkOffsetMs('builtin', id, 60_000) === checkOffsetMs('other', id, 60_000)
    )
    expect(same.length).toBeLessThan(3)
  })

  it('runs at the next slot after now on the monitor offset', () => {
    expect(nextRunAt(0, 60_000, 15_000)).toBe(15_000)
    expect(nextRunAt(15_000, 60_000, 15_000)).toBe(75_000)
    expect(nextRunAt(15_001, 60_000, 15_000)).toBe(75_000)
    expect(nextRunAt(74_999, 60_000, 15_000)).toBe(75_000)
    expect(nextRunAt(1_000_000, 30_000, 0)).toBe(1_020_000)
    // Successive slots are exactly one interval apart.
    let at = nextRunAt(123_456, 45_000, 7_000)
    for (let i = 0; i < 5; i++) {
      const next = nextRunAt(at, 45_000, 7_000)
      expect(next - at).toBe(45_000)
      at = next
    }
  })

  it('maps a workspace to one shard, stable, in range', () => {
    expect(shardForWorkspace('ws_a', 1)).toBe(0)
    const s = shardForWorkspace('ws_a', 4)
    expect(s).toBe(shardForWorkspace('ws_a', 4))
    expect(s).toBeGreaterThanOrEqual(0)
    expect(s).toBeLessThan(4)
    expect(shardForWorkspace('ws_a', 0)).toBe(0)
  })
})

describe('per-source thresholds', () => {
  function run(state: SourceThresholdState, results: boolean[], start = 0) {
    const flips: Array<'up' | 'down' | null> = []
    let at = start
    for (const passed of results) {
      const out = applyCheck(state, passed, at)
      state = out.state
      flips.push(out.flip)
      // The caller commits a flip before the next check.
      if (out.flip) state = commitVerdict(state, out.flip)
      at += 60_000
    }
    return { state, flips }
  }

  it('starts unknown and confirms Up after 2 passes', () => {
    const { flips, state } = run(initialThresholdState(), [true, true, true])
    expect(flips).toEqual([null, 'up', null])
    expect(state.verdict).toBe('up')
  })

  it('confirms Down after 2 consecutive failures, keeping the first failure time', () => {
    const up = run(initialThresholdState(), [true, true]).state
    const first = applyCheck(up, false, 1_000)
    expect(first.flip).toBeNull()
    expect(first.state.firstFailedAt).toBe(1_000)
    const second = applyCheck(first.state, false, 61_000)
    expect(second.flip).toBe('down')
    expect(second.state.firstFailedAt).toBe(1_000)
  })

  it('a pass between failures resets the count', () => {
    const { flips } = run(initialThresholdState(), [true, true, false, true, false, true, false])
    expect(flips).toEqual([null, 'up', null, null, null, null, null])
  })

  it('recovers after 2 passes and clears the first failure', () => {
    const { flips, state } = run(initialThresholdState(), [true, true, false, false, true, true])
    expect(flips).toEqual([null, 'up', null, 'down', null, 'up'])
    expect(state.firstFailedAt).toBeNull()
  })

  it('keeps asking for a flip until the caller commits it', () => {
    let state = initialThresholdState()
    state = applyCheck(state, false, 0).state
    const second = applyCheck(state, false, 60_000)
    expect(second.flip).toBe('down')
    // Not committed (the write failed): the next failure asks again, and the
    // first failure is still the run's first.
    const third = applyCheck(second.state, false, 120_000)
    expect(third.flip).toBe('down')
    expect(third.state.firstFailedAt).toBe(0)
    expect(third.state.verdict).toBeNull()
  })

  it('does not mutate the state it is given', () => {
    const state = initialThresholdState()
    applyCheck(state, false, 0)
    expect(state).toEqual(initialThresholdState())
  })
})
