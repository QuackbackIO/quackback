import { afterEach, describe, expect, it } from 'vitest'
import { localMinutes, localMoment, MOMENT_PATTERN, writtenMoment } from '../moment'
import { dayStart, shiftDays } from '../office-hours'

const zone = process.env.TZ
afterEach(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})

describe('writtenMoment', () => {
  it.each([
    ['2026-01-02T15:00Z', '2026-01-02T15:00:00.000Z'],
    ['2026-01-02T15:00:59.999Z', '2026-01-02T15:00:00.000Z'],
    ['2026-01-02T15:00:00+05:45', '2026-01-02T09:15:00.000Z'],
    ['2026-01-01T20:00-08:00', '2026-01-02T04:00:00.000Z'],
    [' 2028-02-29t23:30z ', '2028-02-29T23:30:00.000Z'],
  ])('saves %s as one UTC minute', (value, moment) => {
    expect(writtenMoment(value)).toBe(moment)
    expect(writtenMoment(moment)).toBe(moment)
    expect(moment).toMatch(new RegExp(MOMENT_PATTERN))
  })

  it.each([
    '2026-01-02',
    '2026-01-02T15:00',
    '2026-01-02T15:00:00.000',
    '2026-01-02 15:00Z',
    '2026-02-29T15:00Z',
    '2026-02-31T15:00Z',
    '2026-13-01T15:00Z',
    '2026-01-02T24:00Z',
    '2026-01-02T15:60Z',
    '2026-01-02T15:00+24:00',
    '2026-01-02T15:00Zjunk',
    '9999-12-31T23:00-05:00',
    '0001-01-01T00:00+05:00',
    'tomorrow at 3',
    '',
    5,
    null,
    true,
  ])('refuses %j', (value) => expect(writtenMoment(value)).toBeNull())
})

describe('the viewer clock', () => {
  it('shows one moment as two local times and reads both back as the same moment', () => {
    const moment = '2026-07-01T14:00:00.000Z'
    for (const [tz, text] of [
      ['America/New_York', '2026-07-01T10:00'],
      ['Asia/Kolkata', '2026-07-01T19:30'],
    ]) {
      process.env.TZ = tz
      expect(localMinutes(moment)).toBe(text)
      expect(localMoment(text!)).toBe(moment)
    }
  })

  it('moves a time the clocks skip forward, and takes the first of a repeated time', () => {
    process.env.TZ = 'America/New_York'
    expect(localMoment('2026-03-08T02:30')).toBe('2026-03-08T07:30:00.000Z')
    expect(localMinutes('2026-03-08T07:30:00.000Z')).toBe('2026-03-08T03:30')
    expect(localMoment('2026-11-01T01:30')).toBe('2026-11-01T05:30:00.000Z')
    expect(localMinutes('2026-11-01T06:30:00.000Z')).toBe('2026-11-01T01:30')
  })

  it.each(['', 'soon', '2026-01-02'])('reads %j as no time', (text) =>
    expect(localMoment(text)).toBeNull()
  )
  it.each([null, undefined, '', 'soon', '2026-01-02'])('shows %j as empty', (value) =>
    expect(localMinutes(value)).toBe('')
  )
})

describe('days in the office hours time zone', () => {
  it.each([
    ['America/New_York', '2026-03-08', '2026-03-08T05:00:00.000Z', '2026-03-09T04:00:00.000Z'],
    ['America/New_York', '2026-11-01', '2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z'],
    // Cairo skips midnight, so that day starts at 01:00.
    ['Africa/Cairo', '2026-04-24', '2026-04-23T22:00:00.000Z', '2026-04-24T21:00:00.000Z'],
    ['UTC', '2026-12-31', '2026-12-31T00:00:00.000Z', '2027-01-01T00:00:00.000Z'],
  ])('in %s %s starts at %s and ends at %s', (tz, day, start, end) => {
    expect(dayStart(day, tz)).toBe(start)
    expect(dayStart(day, tz, 1)).toBe(end)
  })

  it('keeps the local time when it adds days across a clock change', () => {
    const tz = 'America/New_York'
    expect(shiftDays('2026-03-07T15:00:00.000Z', 1, tz)).toBe('2026-03-08T14:00:00.000Z')
    expect(shiftDays('2026-11-02T15:00:00.000Z', -2, tz)).toBe('2026-10-31T14:00:00.000Z')
    expect(shiftDays('2026-03-07T07:30:00.000Z', 1, tz)).toBe('2026-03-08T07:30:00.000Z')
    // The second 01:30 of a repeated hour stays itself.
    expect(shiftDays('2026-11-01T06:30:00.000Z', 0, tz)).toBe('2026-11-01T06:30:00.000Z')
  })
})
