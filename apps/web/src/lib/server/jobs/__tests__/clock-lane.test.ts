/**
 * The lane that asks workspaces parked unopened when their next work is due:
 * one at a time, at a pace, in random order.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ASK_REST_FACTOR,
  ASK_REST_MAX_MS,
  ASK_REST_MIN_MS,
  createClockLane,
  type ClockLane,
} from '../clock-lane'

let lane: ClockLane
let parked: Set<string>
let asked: Array<{ key: string; at: number }>
let onAsk: (key: string) => Promise<void>

const keys = () => asked.map((a) => a.key)
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const addAll = () => parked.forEach((key) => lane.add(key))

beforeEach(() => {
  vi.useFakeTimers()
  // Always the first one waiting, so a test can name the order.
  vi.spyOn(Math, 'random').mockReturnValue(0)
  parked = new Set(['ws_a', 'ws_b', 'ws_c'])
  asked = []
  onAsk = async () => {}
  lane = createClockLane({
    isParked: (key) => parked.has(key),
    ask: async (key) => {
      asked.push({ key, at: Date.now() })
      await onAsk(key)
    },
  })
})

afterEach(() => {
  lane.stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('the clock lane', () => {
  it('asks each workspace once, one at a time, with a rest in between', async () => {
    let open = 0
    let peak = 0
    onAsk = async () => {
      peak = Math.max(peak, ++open)
      await wait(1_000)
      open -= 1
    }
    addAll()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(keys()).toEqual(['ws_a', 'ws_b', 'ws_c'])
    expect(peak).toBe(1)
    expect(asked[1]!.at - asked[0]!.at).toBe(1_000 * (1 + ASK_REST_FACTOR))
  })

  it('keeps the rest within its two bounds', async () => {
    let takes = 0
    onAsk = () => (takes ? wait(takes) : Promise.resolve())
    lane.add('ws_a')
    lane.add('ws_b')
    await vi.advanceTimersByTimeAsync(ASK_REST_MIN_MS - 1)
    expect(keys()).toEqual(['ws_a'])
    takes = 40_000
    await vi.advanceTimersByTimeAsync(1)
    expect(keys()).toEqual(['ws_a', 'ws_b'])
    lane.add('ws_c')
    await vi.advanceTimersByTimeAsync(40_000 + ASK_REST_MAX_MS - 1)
    expect(keys()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(keys()).toHaveLength(3)
  })

  it('does not ask a workspace that woke before its turn', async () => {
    addAll()
    parked.delete('ws_b')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(keys()).toEqual(['ws_a', 'ws_c'])
    expect(lane.isWaiting('ws_b')).toBe(false)
  })

  it('says a workspace is waiting until it has answered', async () => {
    onAsk = () => wait(1_000)
    lane.add('ws_a')
    expect(lane.isWaiting('ws_a')).toBe(true)
    await vi.advanceTimersByTimeAsync(999)
    expect(lane.isWaiting('ws_a')).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(lane.isWaiting('ws_a')).toBe(false)
  })

  it('goes on to the others when a question fails', async () => {
    onAsk = async (key) => {
      if (key === 'ws_a') throw new Error('no connection')
    }
    addAll()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(keys()).toEqual(['ws_a', 'ws_b', 'ws_c'])
  })

  it('asks again a workspace that was parked anew while it was being asked', async () => {
    onAsk = () => wait(1_000)
    lane.add('ws_a')
    await vi.advanceTimersByTimeAsync(500)
    lane.add('ws_a')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(keys()).toEqual(['ws_a', 'ws_a'])
    expect(lane.isWaiting('ws_a')).toBe(false)
  })

  it('takes the workspaces in random order', async () => {
    vi.mocked(Math.random).mockReturnValue(0.99)
    addAll()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(keys()).toEqual(['ws_c', 'ws_b', 'ws_a'])
  })

  it('asks no more once stopped', async () => {
    onAsk = () => wait(1_000)
    addAll()
    await vi.advanceTimersByTimeAsync(0)
    lane.stop()
    lane.add('ws_d')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(keys()).toEqual(['ws_a'])
  })
})
