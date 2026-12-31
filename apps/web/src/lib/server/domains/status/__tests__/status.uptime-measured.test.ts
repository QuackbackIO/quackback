import { describe, expect, it } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import {
  HOUR_MS,
  hourMaskSpans,
  measuredUptimeDays,
  type MeasuredTimeline,
} from '../status.uptime-measured'
import { checkedTimeline, type UptimeComponent } from '../status.uptime'

const at = (iso: string) => Date.parse(iso)
const NOW = new Date('2026-12-02T12:00:00Z')
const TODAY = '2026-12-02'
const YESTERDAY = '2026-12-01'

/** A timeline checked all of the last few days, with the given extras. */
function timeline(extra: Partial<MeasuredTimeline> = {}): MeasuredTimeline {
  return {
    checked: [{ start: at('2026-11-29T00:00:00Z'), end: NOW.getTime() }],
    excluded: [],
    down: [],
    ...extra,
  }
}

const day = (days: ReturnType<typeof measuredUptimeDays>, date: string) =>
  days.find((d) => d.date === date)!

describe('measuredUptimeDays', () => {
  it('reads a fully checked day with no downtime as 100% and Operational', () => {
    const days = measuredUptimeDays(timeline(), 3, NOW)
    expect(days.map((d) => d.date)).toEqual(['2026-11-30', YESTERDAY, TODAY])
    expect(day(days, YESTERDAY)).toMatchObject({ uptimePct: 100, worstStatus: 'operational' })
  })

  it('is the share of the day a downtime covered', () => {
    const days = measuredUptimeDays(
      timeline({
        down: [
          {
            start: at('2026-12-01T06:00:00Z'),
            end: at('2026-12-01T12:00:00Z'),
            status: 'major_outage',
          },
        ],
      }),
      3,
      NOW
    )
    expect(day(days, YESTERDAY)).toMatchObject({ uptimePct: 75, worstStatus: 'major_outage' })
  })

  it('measures today only up to now (a partial day)', () => {
    // 12 hours so far today, 3 of them down.
    const days = measuredUptimeDays(
      timeline({
        down: [
          {
            start: at('2026-12-02T09:00:00Z'),
            end: NOW.getTime(),
            status: 'partial_outage',
          },
        ],
      }),
      2,
      NOW
    )
    expect(day(days, TODAY)).toMatchObject({ uptimePct: 75, worstStatus: 'partial_outage' })
  })

  it('splits a downtime that crosses midnight between its two days', () => {
    const days = measuredUptimeDays(
      timeline({
        down: [
          {
            start: at('2026-11-30T18:00:00Z'),
            end: at('2026-12-01T06:00:00Z'),
            status: 'major_outage',
          },
        ],
      }),
      3,
      NOW
    )
    expect(day(days, '2026-11-30').uptimePct).toBe(75)
    expect(day(days, YESTERDAY).uptimePct).toBe(75)
  })

  it('colours the day by the worst status reached, not the longest', () => {
    const days = measuredUptimeDays(
      timeline({
        down: [
          {
            start: at('2026-12-01T01:00:00Z'),
            end: at('2026-12-01T09:00:00Z'),
            status: 'degraded_performance',
          },
          {
            start: at('2026-12-01T10:00:00Z'),
            end: at('2026-12-01T10:30:00Z'),
            status: 'major_outage',
          },
        ],
      }),
      2,
      NOW
    )
    expect(day(days, YESTERDAY).worstStatus).toBe('major_outage')
  })

  it('leaves maintenance out of both the measured time and the downtime', () => {
    // Down 06:00-12:00, but 06:00-09:00 was a posted maintenance window: 3 h
    // down out of 21 h measured.
    const days = measuredUptimeDays(
      timeline({
        excluded: [{ start: at('2026-12-01T06:00:00Z'), end: at('2026-12-01T09:00:00Z') }],
        down: [
          {
            start: at('2026-12-01T06:00:00Z'),
            end: at('2026-12-01T12:00:00Z'),
            status: 'major_outage',
          },
        ],
      }),
      2,
      NOW
    )
    expect(day(days, YESTERDAY).uptimePct).toBe(Math.round((18 / 21) * 10000) / 100)
  })

  it('keeps a day Operational when its only downtime fell inside maintenance', () => {
    const days = measuredUptimeDays(
      timeline({
        excluded: [{ start: at('2026-12-01T06:00:00Z'), end: at('2026-12-01T09:00:00Z') }],
        down: [
          {
            start: at('2026-12-01T07:00:00Z'),
            end: at('2026-12-01T08:00:00Z'),
            status: 'major_outage',
          },
        ],
      }),
      2,
      NOW
    )
    expect(day(days, YESTERDAY)).toMatchObject({ uptimePct: 100, worstStatus: 'operational' })
  })

  it('reads a day with nothing measured as no data, not 100%', () => {
    const days = measuredUptimeDays(
      timeline({ checked: [{ start: at('2026-12-02T00:00:00Z'), end: NOW.getTime() }] }),
      3,
      NOW
    )
    expect(day(days, YESTERDAY)).toMatchObject({ uptimePct: null, worstStatus: 'operational' })
    expect(day(days, TODAY).uptimePct).toBe(100)
  })

  it('counts overlapping downtimes once', () => {
    const days = measuredUptimeDays(
      timeline({
        down: [
          {
            start: at('2026-12-01T00:00:00Z'),
            end: at('2026-12-01T06:00:00Z'),
            status: 'major_outage',
          },
          {
            start: at('2026-12-01T03:00:00Z'),
            end: at('2026-12-01T06:00:00Z'),
            status: 'major_outage',
          },
        ],
      }),
      2,
      NOW
    )
    expect(day(days, YESTERDAY).uptimePct).toBe(75)
  })
})

describe('hourMaskSpans', () => {
  it('turns set bits into merged hour spans', () => {
    const start = at('2026-12-01T00:00:00Z')
    expect(hourMaskSpans(start, 0b1011)).toEqual([
      { start, end: start + 2 * HOUR_MS },
      { start: start + 3 * HOUR_MS, end: start + 4 * HOUR_MS },
    ])
  })
})

describe('checkedTimeline', () => {
  const monitor = (overrides: Partial<UptimeComponent> = {}): UptimeComponent => ({
    id: 'status_component_01' as StatusComponentId,
    checkType: 'http',
    downStatus: 'partial_outage',
    pausedAt: null,
    firstUpAt: new Date('2026-11-01T00:00:00Z'),
    createdAt: new Date('2026-11-01T00:00:00Z'),
    ...overrides,
  })
  const from = at('2026-12-01T00:00:00Z')
  const now = NOW.getTime()

  it('leaves a past pause out: its hours have no checks, so they are not measured', () => {
    // Yesterday: checked 00:00-04:00 and 08:00-24:00 (paused 04:00-08:00, no
    // rollups), down 10:00-15:00: 5 h down out of 20 h checked.
    const t = checkedTimeline(
      monitor(),
      {
        hourMasks: [{ day: YESTERDAY, mask: 0xffffff & ~(0b1111 << 4) }],
        downtimes: [
          {
            startedAt: new Date('2026-12-01T10:00:00Z'),
            endedAt: new Date('2026-12-01T15:00:00Z'),
          },
        ],
        maintenance: [],
      },
      from,
      now
    )
    expect(day(measuredUptimeDays(t, 2, NOW), YESTERDAY).uptimePct).toBe(75)
  })

  it('leaves the current pause out, even in an hour that had checks', () => {
    // Today: checked 00:00-12:00, paused since 10:00 (its downtime ended at
    // the pause), down 08:00-10:00: 2 h down out of 10 h measured.
    const t = checkedTimeline(
      monitor({ pausedAt: new Date('2026-12-02T10:00:00Z') }),
      {
        hourMasks: [{ day: TODAY, mask: 0b1111_1111_1111 }],
        downtimes: [
          {
            startedAt: new Date('2026-12-02T08:00:00Z'),
            endedAt: new Date('2026-12-02T10:00:00Z'),
          },
        ],
        maintenance: [],
      },
      from,
      now
    )
    expect(day(measuredUptimeDays(t, 2, NOW), TODAY).uptimePct).toBe(80)
  })

  it('shows a downtime as the monitor\'s "When down, show as" status', () => {
    const t = checkedTimeline(
      monitor(),
      {
        hourMasks: [{ day: YESTERDAY, mask: 0xffffff }],
        downtimes: [
          {
            startedAt: new Date('2026-12-01T06:00:00Z'),
            endedAt: new Date('2026-12-01T12:00:00Z'),
          },
        ],
        maintenance: [],
      },
      from,
      now
    )
    expect(day(measuredUptimeDays(t, 2, NOW), YESTERDAY)).toMatchObject({
      uptimePct: 75,
      worstStatus: 'partial_outage',
    })
  })

  it('counts the stretch since the last flush while the monitor runs', () => {
    const t = checkedTimeline(
      monitor(),
      { hourMasks: [{ day: TODAY, mask: 0b1111_1111 }], downtimes: [], maintenance: [] },
      from,
      now
    )
    // Rollups hold 00:00-08:00; the open stretch reaches 10:00-12:00.
    const days = measuredUptimeDays(t, 1, NOW)
    expect(days[0].uptimePct).toBe(100)
    expect(t.checked.some((s) => s.end === now)).toBe(true)
  })

  it('never counts the unflushed stretch of a paused or never-up monitor', () => {
    for (const m of [
      monitor({ pausedAt: new Date('2026-12-02T11:00:00Z') }),
      monitor({ firstUpAt: null }),
    ]) {
      const t = checkedTimeline(m, { hourMasks: [], downtimes: [], maintenance: [] }, from, now)
      expect(t.checked).toEqual([])
    }
  })

  it('gives a Heartbeat monitor no data before its first Up, even on a day it was down', () => {
    // Down 06:00-06:10 yesterday, then paused and resumed: its first Up since
    // is today at 06:00, and yesterday has no measured time to judge.
    const t = checkedTimeline(
      monitor({ checkType: 'heartbeat', firstUpAt: new Date('2026-12-02T06:00:00Z') }),
      {
        hourMasks: [],
        downtimes: [
          {
            startedAt: new Date('2026-12-01T06:00:00Z'),
            endedAt: new Date('2026-12-01T06:10:00Z'),
          },
        ],
        maintenance: [],
      },
      from,
      now
    )
    expect(day(measuredUptimeDays(t, 2, NOW), YESTERDAY).uptimePct).toBeNull()
  })

  it('measures a Heartbeat monitor from its first Up', () => {
    const t = checkedTimeline(
      monitor({ checkType: 'heartbeat', firstUpAt: new Date('2026-12-02T06:00:00Z') }),
      { hourMasks: [], downtimes: [], maintenance: [] },
      from,
      now
    )
    const days = measuredUptimeDays(t, 2, NOW)
    expect(day(days, YESTERDAY).uptimePct).toBeNull()
    expect(day(days, TODAY).uptimePct).toBe(100)
  })
})
