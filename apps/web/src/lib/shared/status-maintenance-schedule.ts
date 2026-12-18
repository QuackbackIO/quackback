/**
 * The schedule maths of a maintenance window, shared by the server (which
 * stores each occurrence) and the editor (which previews the next one).
 *
 * A window is a local date and start time in an IANA timezone, a duration in
 * minutes and a repeat rule. Occurrences are found on the local calendar, then
 * each one's start is turned into an instant in its timezone, so a window at
 * 02:00 stays at 02:00 local across a daylight saving change. A start that
 * falls in a spring-forward gap moves forward past the gap; one that occurs
 * twice in an autumn overlap takes the earlier. The end is the start plus the
 * duration in elapsed minutes. A monthly window runs on its first date's day,
 * or on the month's last day when the month is shorter.
 */
import { isValidTimeZone, parseHm, zonedParts, zonedWallClockToUtc } from './office-hours'

export type MaintenanceRepeat = 'none' | 'daily' | 'weekly' | 'monthly'

export interface MaintenanceSchedule {
  /** The first occurrence's local date, 'YYYY-MM-DD'. */
  startsOn: string
  /** Local start time, 'HH:MM'. */
  startTime: string
  timezone: string
  durationMinutes: number
  repeat: MaintenanceRepeat
  /** Weekdays a weekly window runs on, 0 = Sunday. Empty means its first date's weekday. */
  repeatDays: readonly number[]
}

export interface MaintenanceOccurrence {
  startAt: Date
  endAt: Date
}

const MINUTE_MS = 60_000
/** The longest a one-off window can run: a week. */
export const MAX_WINDOW_MINUTES = 7 * 24 * 60
/** The longest a repeating window can run, so two occurrences never overlap. */
export const MAX_REPEATING_WINDOW_MINUTES = 24 * 60

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/

interface LocalDate {
  year: number
  month: number
  day: number
}

function parseDate(value: string): LocalDate | null {
  const m = DATE.exec(value)
  if (!m) return null
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const check = new Date(Date.UTC(year, month - 1, day))
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  return { year, month, day }
}

/** The local date `days` after `date`, on the calendar (no clock involved). */
function addDays(date: LocalDate, days: number): LocalDate {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + days))
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }
}

function weekday(date: LocalDate): number {
  return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay()
}

function compare(a: LocalDate, b: LocalDate): number {
  return a.year - b.year || a.month - b.month || a.day - b.day
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/** Why a schedule can't be saved, or null when it can. */
export function scheduleProblem(schedule: MaintenanceSchedule): string | null {
  if (!parseDate(schedule.startsOn)) return 'Enter a date'
  if (Number.isNaN(parseHm(schedule.startTime))) return 'Enter a start time as HH:MM'
  if (!isValidTimeZone(schedule.timezone)) return 'Choose a timezone'
  const max =
    schedule.repeat === 'none' || schedule.repeat === 'monthly'
      ? MAX_WINDOW_MINUTES
      : MAX_REPEATING_WINDOW_MINUTES
  if (
    !Number.isInteger(schedule.durationMinutes) ||
    schedule.durationMinutes < 1 ||
    schedule.durationMinutes > max
  ) {
    return `The duration must be between 1 and ${max} minutes`
  }
  if (schedule.repeatDays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
    return 'Choose days of the week'
  }
  return null
}

/** The occurrence that starts on a local date. */
function occurrenceOn(schedule: MaintenanceSchedule, date: LocalDate): MaintenanceOccurrence {
  const minutes = parseHm(schedule.startTime)
  const startAt = zonedWallClockToUtc(
    date.year,
    date.month,
    date.day,
    Math.floor(minutes / 60),
    minutes % 60,
    schedule.timezone
  )
  return { startAt, endAt: new Date(startAt.getTime() + schedule.durationMinutes * MINUTE_MS) }
}

/** Whether a weekly or daily window runs on a local date. */
function runsOn(schedule: MaintenanceSchedule, date: LocalDate, first: LocalDate): boolean {
  if (schedule.repeat === 'daily') return true
  const days = schedule.repeatDays.length > 0 ? schedule.repeatDays : [weekday(first)]
  return days.includes(weekday(date))
}

/**
 * The first occurrence that has not ended by `after`: the one running at
 * `after`, else the next to start. Null when there are no more (a one-off
 * window that has ended), or the schedule is not valid.
 */
export function nextOccurrence(
  schedule: MaintenanceSchedule,
  after: Date
): MaintenanceOccurrence | null {
  if (scheduleProblem(schedule)) return null
  const first = parseDate(schedule.startsOn)!
  const ends = (o: MaintenanceOccurrence) => o.endAt.getTime() > after.getTime()

  if (schedule.repeat === 'none') {
    const only = occurrenceOn(schedule, first)
    return ends(only) ? only : null
  }

  // Start the walk a little before `after`'s local date: an occurrence that
  // began yesterday can still be running.
  const today = zonedParts(schedule.timezone, after)
  const lookBack = Math.ceil(schedule.durationMinutes / (24 * 60)) + 1
  let from = addDays({ year: today.year, month: today.month, day: today.day }, -lookBack)
  if (compare(from, first) < 0) from = first

  if (schedule.repeat === 'monthly') {
    for (let i = 0; i < 26; i++) {
      const total = from.year * 12 + (from.month - 1) + i
      const year = Math.floor(total / 12)
      const month = (total % 12) + 1
      const date = { year, month, day: Math.min(first.day, daysInMonth(year, month)) }
      if (compare(date, first) < 0) continue
      const o = occurrenceOn(schedule, date)
      if (ends(o)) return o
    }
    return null
  }

  for (let i = 0; i < 400; i++) {
    const date = addDays(from, i)
    if (!runsOn(schedule, date, first)) continue
    const o = occurrenceOn(schedule, date)
    if (ends(o)) return o
  }
  return null
}

/** The occurrence after `occurrence`, or null when there is none. */
export function followingOccurrence(
  schedule: MaintenanceSchedule,
  occurrence: MaintenanceOccurrence
): MaintenanceOccurrence | null {
  if (schedule.repeat === 'none') return null
  return nextOccurrence(schedule, occurrence.endAt)
}
