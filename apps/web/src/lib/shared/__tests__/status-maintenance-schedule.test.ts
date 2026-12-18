import { describe, expect, it } from 'vitest'
import {
  followingOccurrence,
  nextOccurrence,
  scheduleProblem,
  type MaintenanceSchedule,
} from '../status-maintenance-schedule'

const base: MaintenanceSchedule = {
  startsOn: '2026-12-06',
  startTime: '02:00',
  timezone: 'UTC',
  durationMinutes: 30,
  repeat: 'none',
  repeatDays: [],
}
const iso = (d: Date | undefined) => d?.toISOString()

describe('nextOccurrence', () => {
  it('a one-off window is its one occurrence until it ends', () => {
    const at = new Date('2026-12-01T00:00:00Z')
    expect(iso(nextOccurrence(base, at)?.startAt)).toBe('2026-12-06T02:00:00.000Z')
    expect(iso(nextOccurrence(base, at)?.endAt)).toBe('2026-12-06T02:30:00.000Z')
    // Running: still that one.
    expect(iso(nextOccurrence(base, new Date('2026-12-06T02:10:00Z'))?.startAt)).toBe(
      '2026-12-06T02:00:00.000Z'
    )
    expect(nextOccurrence(base, new Date('2026-12-06T02:30:00Z'))).toBeNull()
    expect(followingOccurrence(base, nextOccurrence(base, at)!)).toBeNull()
  })

  it('a start time is read in the window timezone', () => {
    const o = nextOccurrence(
      { ...base, timezone: 'America/New_York' },
      new Date('2026-12-01T00:00:00Z')
    )
    expect(iso(o?.startAt)).toBe('2026-12-06T07:00:00.000Z')
  })

  it('daily keeps the local start time across a daylight saving change', () => {
    const s: MaintenanceSchedule = {
      ...base,
      startsOn: '2026-03-27',
      timezone: 'Europe/London',
      repeat: 'daily',
    }
    let o = nextOccurrence(s, new Date('2026-03-27T00:00:00Z'))!
    const starts: string[] = []
    for (let i = 0; i < 4; i++) {
      starts.push(iso(o.startAt)!)
      o = followingOccurrence(s, o)!
    }
    // GMT on the 27th and 28th; BST from the 29th, so 02:00 local is 01:00 UTC.
    expect(starts).toEqual([
      '2026-03-27T02:00:00.000Z',
      '2026-03-28T02:00:00.000Z',
      '2026-03-29T01:00:00.000Z',
      '2026-03-30T01:00:00.000Z',
    ])
  })

  it('a start in the spring-forward gap moves past the gap', () => {
    // 01:30 does not exist in London on 2026-03-29 (01:00 GMT jumps to 02:00 BST).
    const s: MaintenanceSchedule = {
      ...base,
      startsOn: '2026-03-29',
      startTime: '01:30',
      timezone: 'Europe/London',
    }
    const o = nextOccurrence(s, new Date('2026-03-28T00:00:00Z'))!
    expect(iso(o.startAt)).toBe('2026-03-29T01:30:00.000Z')
    expect(o.endAt.getTime() - o.startAt.getTime()).toBe(30 * 60_000)
  })

  it('an autumn overlap takes the earlier of the two times', () => {
    const s: MaintenanceSchedule = {
      ...base,
      startsOn: '2026-10-25',
      startTime: '01:30',
      timezone: 'Europe/London',
      repeat: 'daily',
    }
    const o = nextOccurrence(s, new Date('2026-10-24T12:00:00Z'))!
    expect(iso(o.startAt)).toBe('2026-10-25T00:30:00.000Z')
    expect(iso(followingOccurrence(s, o)!.startAt)).toBe('2026-10-26T01:30:00.000Z')
  })

  it('weekly runs on the chosen days, or the first date weekday', () => {
    // 2026-12-06 is a Sunday.
    const sundays: MaintenanceSchedule = { ...base, repeat: 'weekly' }
    const o = nextOccurrence(sundays, new Date('2026-12-07T00:00:00Z'))!
    expect(iso(o.startAt)).toBe('2026-12-13T02:00:00.000Z')
    const monWed: MaintenanceSchedule = { ...base, repeat: 'weekly', repeatDays: [1, 3] }
    const a = nextOccurrence(monWed, new Date('2026-12-01T00:00:00Z'))!
    // Never before the first date.
    expect(iso(a.startAt)).toBe('2026-12-07T02:00:00.000Z')
    expect(iso(followingOccurrence(monWed, a)!.startAt)).toBe('2026-12-09T02:00:00.000Z')
  })

  it('monthly runs on the first date day, or the last day of a shorter month', () => {
    const s: MaintenanceSchedule = { ...base, startsOn: '2027-01-31', repeat: 'monthly' }
    let o = nextOccurrence(s, new Date('2027-01-01T00:00:00Z'))!
    const starts: string[] = []
    for (let i = 0; i < 4; i++) {
      starts.push(iso(o.startAt)!.slice(0, 10))
      o = followingOccurrence(s, o)!
    }
    expect(starts).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30'])
  })

  it('a repeating window skips to the first occurrence not yet ended', () => {
    const s: MaintenanceSchedule = { ...base, startsOn: '2026-01-01', repeat: 'daily' }
    const o = nextOccurrence(s, new Date('2026-12-08T05:00:00Z'))!
    expect(iso(o.startAt)).toBe('2026-12-09T02:00:00.000Z')
  })

  it('a repeating window still running past midnight is the current one', () => {
    const s: MaintenanceSchedule = {
      ...base,
      startTime: '23:00',
      durationMinutes: 180,
      repeat: 'daily',
    }
    const o = nextOccurrence(s, new Date('2026-12-08T01:00:00Z'))!
    expect(iso(o.startAt)).toBe('2026-12-07T23:00:00.000Z')
  })
})

describe('scheduleProblem', () => {
  it('accepts a valid schedule and names what is wrong otherwise', () => {
    expect(scheduleProblem(base)).toBeNull()
    expect(scheduleProblem({ ...base, startsOn: '2026-02-30' })).toBe('Enter a date')
    expect(scheduleProblem({ ...base, startTime: '25:00' })).toBe('Enter a start time as HH:MM')
    expect(scheduleProblem({ ...base, timezone: 'Mars/Base' })).toBe('Choose a timezone')
    expect(scheduleProblem({ ...base, durationMinutes: 0 })).toMatch(/duration/)
    expect(scheduleProblem({ ...base, repeat: 'daily', durationMinutes: 1441 })).toMatch(
      /between 1 and 1440/
    )
    expect(scheduleProblem({ ...base, durationMinutes: 1441 })).toBeNull()
    expect(scheduleProblem({ ...base, repeat: 'weekly', repeatDays: [7] })).toBe(
      'Choose days of the week'
    )
  })
})
