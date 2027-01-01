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
  VISIT_LIMIT_MS,
  VISIT_REST_FACTOR,
  VISIT_REST_MAX_MS,
  VISIT_REST_MIN_MS,
  VISIT_RETRY_MAX_MS,
  VISIT_RETRY_MIN_MS,
  VISITS_LEFT_BEHIND_MAX,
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
let onVisit: (key: string, mayContinue: () => boolean) => Promise<boolean>
/** When the lane asked for clock-driven work, and how long the answer takes. */
let asked: number[]
let onAsk: () => Promise<void>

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
  // Always the first workspace not yet visited, so a test can name the order.
  vi.spyOn(Math, 'random').mockReturnValue(0)
  parked = ['ws_a', 'ws_b', 'ws_c']
  visits = []
  onVisit = async () => true
  asked = []
  onAsk = async () => {}
  lane = createParkedVisitLane({
    parked: () => parked,
    isParked: (key) => parked.includes(key),
    visit: (key, month, mayContinue) => {
      visits.push({ key, month, at: Date.now() })
      return onVisit(key, mayContinue)
    },
    recordClockWork: () => {
      asked.push(Date.now() - START.getTime())
      return onAsk()
    },
  })
})

afterEach(async () => {
  await lane.stop()
  vi.restoreAllMocks()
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

  it('rests no longer than the cap after a long visit', async () => {
    const long = 8 * MINUTE
    onVisit = async () => {
      await new Promise((resolve) => setTimeout(resolve, long))
      return true
    }
    await runFor(30 * MINUTE)
    expect(visits.map(since)).toEqual([0, long + VISIT_REST_MAX_MS])
  })

  it('leaves a visit that hangs behind, tells it to stop claiming, and waits for it on stop', async () => {
    let release!: (settled: boolean) => void
    let mayContinue!: () => boolean
    onVisit = (key, may) => {
      if (key !== 'ws_a') return Promise.resolve(true)
      mayContinue = may
      return new Promise((resolve) => (release = resolve))
    }
    await runFor(VISIT_LIMIT_MS - MINUTE)
    expect(keys()).toEqual(['ws_a'])
    expect(mayContinue()).toBe(true)

    // Never visited twice at once, however long it hangs.
    await runFor(5 * VISIT_RETRY_MIN_MS)
    expect(mayContinue()).toBe(false)
    expect(keys()).toEqual(['ws_a', 'ws_b', 'ws_c'])
    expect(since(visits[1]!)).toBe(VISIT_LIMIT_MS + VISIT_REST_MAX_MS)

    let stopped = false
    const stopping = lane.stop().then(() => (stopped = true))
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(stopped).toBe(false)
    release(true)
    await stopping
  })

  it('asks for clock-driven work when it leaves a visit behind, and again after it ends', async () => {
    parked = ['ws_a']
    let release!: (settled: boolean) => void
    onVisit = () => new Promise((resolve) => (release = resolve))
    let answer!: () => void
    onAsk = () => new Promise((resolve) => (answer = resolve))
    await runFor(VISIT_LIMIT_MS - MINUTE)
    expect(asked).toEqual([])
    await runFor(2 * MINUTE)
    expect(asked).toEqual([VISIT_LIMIT_MS])

    // The first answer is still on its way, and must not overwrite the second.
    release(true)
    await runFor(MINUTE)
    expect(asked).toHaveLength(1)
    answer()
    await runFor(MINUTE)
    expect(asked).toHaveLength(2)
    answer()
  })

  it('asks once when the limit passes during the last question, and stop waits for it', async () => {
    parked = ['ws_a']
    onVisit = async () => {
      await new Promise((resolve) => setTimeout(resolve, VISIT_LIMIT_MS - 1_000))
      return true
    }
    let answer!: () => void
    onAsk = () => new Promise((resolve) => (answer = resolve))
    await runFor(VISIT_LIMIT_MS + MINUTE)
    expect(asked).toEqual([VISIT_LIMIT_MS - 1_000])
    let stopped = false
    const stopping = lane.stop().then(() => (stopped = true))
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(stopped).toBe(false)
    answer()
    await stopping
  })

  it('stop waits for the question asked at the limit when the visit then fails', async () => {
    parked = ['ws_a']
    let fail!: (err: Error) => void
    onVisit = () => new Promise((_, reject) => (fail = reject))
    let answer!: () => void
    onAsk = () => new Promise((resolve) => (answer = resolve))
    await runFor(VISIT_LIMIT_MS + MINUTE)
    let stopped = false
    const stopping = lane.stop().then(() => (stopped = true))
    fail(new Error('the connection went away'))
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(stopped).toBe(false)
    answer()
    await stopping
    expect(asked).toHaveLength(1)
  })

  it('waits for one to end when too many visits are left behind', async () => {
    parked = ['ws_a', 'ws_b', 'ws_c', 'ws_d']
    const release: Array<(settled: boolean) => void> = []
    onVisit = () => new Promise((resolve) => void release.push(resolve))
    await runFor(10 * VISIT_LIMIT_MS)
    expect(VISITS_LEFT_BEHIND_MAX).toBe(2)
    expect(keys()).toEqual(['ws_a', 'ws_b'])
    release[0]!(true)
    await runFor(2 * MINUTE)
    expect(keys()).toEqual(['ws_a', 'ws_b', 'ws_c'])
    for (const end of release) end(true)
  })

  it('takes the result of a visit it left behind', async () => {
    parked = ['ws_a']
    onVisit = async () => {
      await new Promise((resolve) => setTimeout(resolve, 2 * VISIT_LIMIT_MS))
      return true
    }
    await runFor(5 * VISIT_RETRY_MIN_MS)
    expect(keys()).toEqual(['ws_a'])
  })

  it('doubles the wait after each visit in a row that does not settle, up to a day', async () => {
    parked = ['ws_a']
    onVisit = async () => false
    const hours = () =>
      visits.slice(1).map((v, i) => Math.round((v.at - visits[i]!.at) / VISIT_RETRY_MIN_MS))
    await runFor(82 * 60 * MINUTE)
    expect(hours()).toEqual([1, 2, 4, 8, 16, VISIT_RETRY_MAX_MS / VISIT_RETRY_MIN_MS, 24])

    // Settled once, then a new month's visit fails: back to the first wait.
    onVisit = async () => true
    await runFor(25 * 60 * MINUTE)
    visits = []
    onVisit = async () => false
    vi.setSystemTime(new Date('2026-11-01T00:00:30Z'))
    await runFor(4 * 60 * MINUTE)
    expect(hours()).toEqual([1, 2])
  })

  it('does not visit in the order the workspaces were parked', async () => {
    vi.mocked(Math.random).mockReturnValue(0.99)
    await runFor(5 * MINUTE)
    expect(keys()).toEqual(['ws_c', 'ws_b', 'ws_a'])
  })

  it('visits again when a new month is due', async () => {
    parked = ['ws_a']
    await runFor(MINUTE)
    vi.setSystemTime(new Date('2026-11-01T00:00:30Z'))
    await runFor(MINUTE)
    expect(visits.map((v) => v.month)).toEqual(['2026-09', '2026-10'])
  })

  it('visits for a new month at once, while a retry is not due yet', async () => {
    parked = ['ws_a']
    onVisit = async () => false
    // Four visits in, the next retry is eight hours off.
    await runFor(7 * VISIT_RETRY_MIN_MS + 10 * MINUTE)
    expect(visits).toHaveLength(4)
    vi.setSystemTime(new Date('2026-10-31T23:55:00Z'))
    await runFor(MINUTE)
    expect(visits).toHaveLength(5)
    await runFor(3 * MINUTE)
    expect(visits).toHaveLength(5)
    await runFor(3 * MINUTE)
    expect(visits.slice(4).map((v) => v.month)).toEqual(['2026-09', '2026-10'])
  })

  it.each([
    ['fails', () => Promise.reject(new Error('scope refused'))],
    ['does not settle', () => Promise.resolve(false)],
  ])('comes back an hour after a visit that %s, and visits the others', async (_, outcome) => {
    onVisit = (key) => (key === 'ws_a' && visits.length === 1 ? outcome() : Promise.resolve(true))
    await runFor(VISIT_RETRY_MIN_MS - MINUTE)
    expect(keys()).toEqual(['ws_a', 'ws_b', 'ws_c'])
    await runFor(3 * MINUTE)
    expect(keys()).toEqual(['ws_a', 'ws_b', 'ws_c', 'ws_a'])
    await runFor(3 * VISIT_RETRY_MIN_MS)
    expect(visits).toHaveLength(4)
  })

  it('visits a workspace for the first time before it retries another', async () => {
    parked = ['ws_a']
    onVisit = async () => false
    await runFor(VISIT_RETRY_MIN_MS)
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
