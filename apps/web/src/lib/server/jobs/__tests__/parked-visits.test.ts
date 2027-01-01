/**
 * The lane that visits parked workspaces: who is next, how far apart, and when
 * a workspace is visited again. What a visit does is in `parked-visits.db.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/server/db', () => ({ db: {} }))

import { JOB_DEFINITIONS } from '../definitions'
import {
  createParkedVisitLane,
  UPKEEP_QUEUES,
  VISIT_REST_FACTOR,
  VISIT_REST_MIN_MS,
  VISIT_RETRY_MS,
  type ParkedVisitLane,
} from '../parked-visits'

const START = new Date('2026-10-01T00:05:00Z')
const MINUTE = 60_000

interface Visit {
  key: string
  month: string
  at: number
}

let lane: ParkedVisitLane
let parked: string[]
let visits: Visit[]
/** What each visit does; settles at once unless a test says otherwise. */
let onVisit: (key: string) => Promise<boolean>

const keys = () => visits.map((v) => v.key)
const since = (visit: Visit) => visit.at - START.getTime()

/** The refresh pass tells the lane about the fleet once a minute. */
async function runFor(ms: number, served = parked) {
  for (let t = 0; t < ms; t += MINUTE) {
    lane.notify(new Set(served))
    await vi.advanceTimersByTimeAsync(Math.min(MINUTE, ms - t))
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
  parked = ['ws_a', 'ws_b', 'ws_c']
  visits = []
  onVisit = async () => true
  lane = createParkedVisitLane({
    parked: () => parked,
    isParked: (key) => parked.includes(key),
    visit: (key, month) => {
      visits.push({ key, month, at: Date.now() })
      return onVisit(key)
    },
  })
})

afterEach(async () => {
  await lane.stop()
  vi.useRealTimers()
})

describe('the visit lane', () => {
  it('visits each parked workspace once for last month, one rest apart', async () => {
    await runFor(3 * 60 * MINUTE)
    expect(visits.map((v) => [v.key, v.month, since(v)])).toEqual([
      ['ws_a', '2026-09', 0],
      ['ws_b', '2026-09', VISIT_REST_MIN_MS],
      ['ws_c', '2026-09', 2 * VISIT_REST_MIN_MS],
    ])
  })

  it('rests in proportion to a slow visit, counted from its end', async () => {
    const slow = 20_000
    onVisit = async () => {
      await new Promise((resolve) => setTimeout(resolve, slow))
      return true
    }
    await runFor(10 * MINUTE)
    expect(visits.map(since)).toEqual([
      0,
      slow + VISIT_REST_FACTOR * slow,
      2 * (slow + VISIT_REST_FACTOR * slow),
    ])
  })

  it('starts no second visit while one outlasts several refresh passes', async () => {
    let inFlight = 0
    let peak = 0
    onVisit = async () => {
      peak = Math.max(peak, ++inFlight)
      await new Promise((resolve) => setTimeout(resolve, 5 * MINUTE))
      inFlight -= 1
      return true
    }
    await runFor(4 * MINUTE)
    expect(keys()).toEqual(['ws_a'])
    await runFor(60 * MINUTE)
    expect(keys()).toEqual(['ws_a', 'ws_b', 'ws_c'])
    expect(peak).toBe(1)
  })

  it('visits again when a new month is due', async () => {
    parked = ['ws_a']
    await runFor(MINUTE)
    vi.setSystemTime(new Date('2026-11-01T00:00:30Z'))
    await runFor(MINUTE)
    expect(visits.map((v) => v.month)).toEqual(['2026-09', '2026-10'])
  })

  it.each([
    ['fails', () => Promise.reject(new Error('scope refused'))],
    ['does not settle', () => Promise.resolve(false)],
  ])('comes back an hour after a visit that %s, and visits the others', async (_, outcome) => {
    onVisit = (key) => (key === 'ws_a' && visits.length === 1 ? outcome() : Promise.resolve(true))
    await runFor(VISIT_RETRY_MS - MINUTE)
    expect(keys()).toEqual(['ws_a', 'ws_b', 'ws_c'])
    await runFor(3 * MINUTE)
    expect(keys()).toEqual(['ws_a', 'ws_b', 'ws_c', 'ws_a'])
    await runFor(3 * VISIT_RETRY_MS)
    expect(visits).toHaveLength(4)
  })

  it('visits a workspace for the first time before it retries another', async () => {
    parked = ['ws_a']
    onVisit = async () => false
    await runFor(VISIT_RETRY_MS)
    expect(keys()).toEqual(['ws_a'])
    parked = ['ws_a', 'ws_new']
    await runFor(2 * MINUTE)
    expect(keys()).toEqual(['ws_a', 'ws_new', 'ws_a'])
  })

  it('skips a workspace that woke while the lane rested', async () => {
    lane.notify(new Set(parked))
    await vi.advanceTimersByTimeAsync(1_000)
    parked = ['ws_a', 'ws_c']
    await runFor(5 * MINUTE)
    expect(keys()).toEqual(['ws_a', 'ws_c'])
  })

  it('does not visit again for a month already settled when a workspace is parked anew', async () => {
    parked = ['ws_a']
    await runFor(MINUTE)
    parked = []
    await runFor(MINUTE, ['ws_a'])
    parked = ['ws_a']
    await runFor(MINUTE)
    expect(keys()).toEqual(['ws_a'])
  })

  it('forgets a workspace that left the fleet', async () => {
    parked = ['ws_a']
    await runFor(MINUTE)
    parked = []
    await runFor(MINUTE)
    parked = ['ws_a']
    await runFor(MINUTE)
    expect(keys()).toEqual(['ws_a', 'ws_a'])
  })

  it('stops: waits for the visit in flight and starts no other', async () => {
    let finish!: (settled: boolean) => void
    onVisit = () => new Promise((resolve) => (finish = resolve))
    await runFor(MINUTE)
    let stopped = false
    const stopping = lane.stop().then(() => (stopped = true))
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(stopped).toBe(false)
    finish(true)
    await stopping
    await runFor(10 * MINUTE)
    expect(keys()).toEqual(['ws_a'])
  })
})

it('every upkeep queue is a job the worker runs', () => {
  const names = JOB_DEFINITIONS.map((d) => d.name)
  expect(names).toEqual(expect.arrayContaining([...UPKEEP_QUEUES]))
})
