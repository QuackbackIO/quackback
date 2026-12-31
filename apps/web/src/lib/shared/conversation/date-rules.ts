import { zonedParts } from '../office-hours'

export const DATE_OPERATORS = ['before', 'after', 'on', 'in_next_days'] as const
export type DateOperator = (typeof DATE_OPERATORS)[number]
export const MAX_DATE_OFFSET = 3650

export function isDateOperator(op: string): op is DateOperator {
  return DATE_OPERATORS.some((item) => item === op)
}

// Also used by Postgres substring(): capture just the written day, without
// moving an older timestamp across midnight. Reject impossible dates on both sides.
const year = '(?!0000)[0-9]{4}'
const leapYear = '(?:[0-9]{2}(?:0[48]|[2468][048]|[13579][26])|(?:0[48]|[2468][048]|[13579][26])00)'
const monthDay =
  '(?:(?:0[1-9]|1[0-2])-(?:0[1-9]|1[0-9]|2[0-8])|(?:0[13-9]|1[0-2])-(?:29|30)|(?:0[13578]|1[02])-31)'
const time =
  '(?:[Tt ](?:[01][0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9](?:[.][0-9]+)?)?(?:[Zz]|[+-](?:[01][0-9]|2[0-3]):?[0-5][0-9])?)?'
export const ATTRIBUTE_DAY_PATTERN = new RegExp(`^(${year}-${monthDay}|${leapYear}-02-29)${time}$`)

export function attributeDay(value: unknown): string | null {
  return typeof value === 'string' ? (ATTRIBUTE_DAY_PATTERN.exec(value)?.[1] ?? null) : null
}

/** The day to save for a new value. Callers may still send any date the runtime can read. */
export function writtenDay(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text.length > 100) return null
  const day = attributeDay(text)
  // An impossible day such as 2026-02-31 must not roll over into the next month.
  // The runtime also guesses a year for text such as "5", so ask for a written one.
  if (day || /^[+-]?\d+-/.test(text) || !/\b\d{4}\b/.test(text)) return day
  // Drop a time and its zone. They could move the day that was written.
  const parsed = new Date(text.replace(/[\sT,]+\d{1,2}:.*$/, ''))
  if (Number.isNaN(parsed.getTime())) return null
  // Text such as "Jan 2, 2026" is read in the server's zone, so read it back the same way.
  const pad = (n: number, size: number) => String(n).padStart(size, '0')
  return attributeDay(
    `${pad(parsed.getFullYear(), 4)}-${pad(parsed.getMonth() + 1, 2)}-${pad(parsed.getDate(), 2)}`
  )
}

export function validDateTarget(op: DateOperator, value: unknown): value is string | number {
  if (typeof value === 'number')
    return (
      Number.isInteger(value) &&
      Math.abs(value) <= MAX_DATE_OFFSET &&
      (op !== 'in_next_days' || value > 0)
    )
  return op !== 'in_next_days' && typeof value === 'string' && attributeDay(value) === value
}

export function workspaceDay(timezone: string, at: Date): string {
  const { year, month, day } = zonedParts(timezone, at)
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10)
}

// UTC here is only a calendar for adding whole days, including across DST.
export function dateTarget(op: DateOperator, value: unknown, today?: string): string | null {
  if (!validDateTarget(op, value)) return null
  if (typeof value === 'string') return value
  if (!today) return null
  const day = new Date(today + 'T00:00:00Z')
  day.setUTCDate(day.getUTCDate() + value)
  return day.toISOString().slice(0, 10)
}
