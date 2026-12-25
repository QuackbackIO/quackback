/**
 * The page-wide uptime: a monitor added minutes ago that has been down for
 * half of them must not drag a long, steady history down with it.
 *
 * - The headline (page and `summary.json`) leaves out services with under a
 *   day of measured history, unless every measured service is that new.
 * - The whole-page badge weights each service by its measured time.
 */
import { describe, expect, it } from 'vitest'
import {
  overallUptime,
  overallUptimeRanges,
  weightedUptime,
  type StatusUptimeInput,
} from '../status-uptime'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

/** Measured for the whole of every range, 90 days back. */
const steady = (pct: number): StatusUptimeInput => ({
  uptime: { h24: pct, d7: pct, d30: pct, d90: pct },
  measuredMs: { h24: DAY, d7: 7 * DAY, d30: 30 * DAY, d90: 90 * DAY },
})

/** Measured for `ms` only, all of it inside every range. */
const fresh = (pct: number, ms: number): StatusUptimeInput => ({
  uptime: { h24: pct, d7: pct, d30: pct, d90: pct },
  measuredMs: { h24: ms, d7: ms, d30: ms, d90: ms },
})

const nothing: StatusUptimeInput = {
  uptime: { h24: null, d7: null, d30: null, d90: null },
  measuredMs: { h24: 0, d7: 0, d30: 0, d90: 0 },
}

// Nine steady services, and one added 40 minutes ago that was down for 20.
const page = [...Array.from({ length: 9 }, () => steady(99.98)), fresh(50, 40 * MIN)]

describe('headline uptime', () => {
  it('leaves out a service with under a day of history', () => {
    // A plain mean over all ten reads 94.98.
    expect(overallUptime(page, 'd90')).toBeCloseTo(99.98, 6)
    expect(overallUptimeRanges(page)).toEqual({ h24: 99.98, d7: 99.98, d30: 99.98, d90: 99.98 })
  })

  it('counts a service once it has a day of history, even if little of it is recent', () => {
    // Paused for most of the last day, measured for 25 hours in all.
    const returning: StatusUptimeInput = {
      uptime: { h24: 90, d7: 90, d30: 90, d90: 90 },
      measuredMs: { h24: HOUR, d7: 25 * HOUR, d30: 25 * HOUR, d90: 25 * HOUR },
    }
    expect(overallUptime([steady(100), returning], 'h24')).toBe(95)
  })

  it('averages every measured service when all are new, so it is never empty', () => {
    expect(overallUptime([fresh(50, 40 * MIN), fresh(100, 2 * HOUR)], 'd90')).toBe(75)
  })

  it('skips services with nothing measured, and is null with none', () => {
    expect(overallUptime([steady(99), nothing], 'd30')).toBe(99)
    expect(overallUptime([nothing], 'd30')).toBeNull()
    expect(overallUptime([], 'd30')).toBeNull()
  })
})

describe('badge uptime', () => {
  it('weights each service by its measured time', () => {
    const expected = (9 * 90 * DAY * 99.98 + 40 * MIN * 50) / (9 * 90 * DAY + 40 * MIN)
    expect(weightedUptime(page, 'd90')).toBeCloseTo(expected, 9)
    expect(weightedUptime(page, 'd90')).toBeGreaterThan(99.97)
  })

  it('weights by the time measured in the range asked', () => {
    // Over the last day the new service holds 40 minutes of 9 days measured.
    const expected = (9 * DAY * 99.98 + 40 * MIN * 50) / (9 * DAY + 40 * MIN)
    expect(weightedUptime(page, 'h24')).toBeCloseTo(expected, 9)
  })

  it('is null with nothing measured', () => {
    expect(weightedUptime([nothing], 'd7')).toBeNull()
    expect(weightedUptime([], 'd7')).toBeNull()
  })
})

describe('page data without measured time', () => {
  it('reads a series from an older server as the plain average, without throwing', () => {
    const old = [
      { uptime: { h24: 100, d7: 100, d30: 100, d90: 100 } },
      { uptime: { h24: 50, d7: 50, d30: 50, d90: 50 } },
    ] as StatusUptimeInput[]
    expect(overallUptime(old, 'd90')).toBe(75)
    expect(weightedUptime(old, 'd90')).toBeNull()
  })
})
