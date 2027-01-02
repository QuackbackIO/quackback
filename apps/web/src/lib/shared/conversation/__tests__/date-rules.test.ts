import { expect, it } from 'vitest'
import { writtenDay } from '../date-rules'

it.each([
  ['2026-01-02', '2026-01-02'],
  [' 2026-01-02 ', '2026-01-02'],
  ['2026-01-02T23:30:00-08:00', '2026-01-02'],
  ['Jan 2, 2026', '2026-01-02'],
  ['1/2/2026', '2026-01-02'],
  ['Fri, 02 Jan 2026 23:30:00 -0800', '2026-01-02'],
  ['Jan 2, 2026, 11:30 PM', '2026-01-02'],
  ['2026-02-31', null],
  ['2026-02-30T10:00:00Z', null],
  ['next Friday', null],
  ['5', null],
  ['room 5', null],
  ['', null],
  [`Jan 2 2026${' '.repeat(60_000)}x`, null],
  [20260102, null],
])('saves %j as %j', (value, day) => {
  expect(writtenDay(value)).toBe(day)
})
