/**
 * Words the Maintenance list and window editor share: a window's length, its
 * repeat, and its times in the window's own timezone.
 */
import type { IntlShape } from 'react-intl'
import type { MaintenanceRepeat } from '@/lib/shared/status-maintenance-schedule'

export interface WindowSchedule {
  startsOn: string
  timezone: string
  durationMinutes: number
  repeat: MaintenanceRepeat
  repeatDays: readonly number[]
}

/** "30 min", "2 h", "1 h 30 min", in the Monitors screens' duration words. */
export function windowLength(intl: IntlShape, minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  const minutesLabel = intl.formatMessage(
    { id: 'admin.status.monitors.duration.minutes', defaultMessage: '{count} min' },
    { count: m }
  )
  if (h === 0) return minutesLabel
  const hoursLabel = intl.formatMessage(
    { id: 'admin.status.monitors.duration.hours', defaultMessage: '{count} h' },
    { count: h }
  )
  return m === 0 ? hoursLabel : `${hoursLabel} ${minutesLabel}`
}

/** A weekday's name, 0 = Sunday, in the reader's language. */
export function weekdayName(intl: IntlShape, day: number, width: 'long' | 'short'): string {
  // 2026-11-29 is a Sunday.
  return intl.formatDate(new Date(Date.UTC(2026, 10, 29 + day, 12)), {
    weekday: width,
    timeZone: 'UTC',
  })
}

function weeklyDays(w: WindowSchedule): number[] {
  if (w.repeatDays.length > 0) return [...w.repeatDays].sort()
  return [new Date(`${w.startsOn}T12:00:00Z`).getUTCDay()]
}

/** "Repeats every Sunday", "Repeats every day", or "One-off". */
export function repeatSummary(intl: IntlShape, w: WindowSchedule): string {
  switch (w.repeat) {
    case 'none':
      return intl.formatMessage({
        id: 'admin.status.maintenance.repeat.oneOff',
        defaultMessage: 'One-off',
      })
    case 'daily':
      return intl.formatMessage({
        id: 'admin.status.maintenance.repeat.everyDaySummary',
        defaultMessage: 'Repeats every day',
      })
    case 'weekly':
      return intl.formatMessage(
        {
          id: 'admin.status.maintenance.repeat.everyWeekSummary',
          defaultMessage: 'Repeats every {days}',
        },
        {
          days: intl.formatList(
            weeklyDays(w).map((d) => weekdayName(intl, d, 'long')),
            { type: 'conjunction' }
          ),
        }
      )
    case 'monthly':
      return intl.formatMessage(
        {
          id: 'admin.status.maintenance.repeat.everyMonthSummary',
          defaultMessage: 'Repeats monthly on day {day}',
        },
        { day: Number(w.startsOn.slice(8, 10)) }
      )
  }
}

/** ", then every Sunday" after the next occurrence; empty for a one-off. */
export function thenSummary(intl: IntlShape, w: WindowSchedule): string {
  switch (w.repeat) {
    case 'none':
      return ''
    case 'daily':
      return intl.formatMessage({
        id: 'admin.status.maintenance.then.daily',
        defaultMessage: 'then every day',
      })
    case 'weekly':
      return intl.formatMessage(
        { id: 'admin.status.maintenance.then.weekly', defaultMessage: 'then every {days}' },
        {
          days: intl.formatList(
            weeklyDays(w).map((d) => weekdayName(intl, d, 'long')),
            { type: 'conjunction' }
          ),
        }
      )
    case 'monthly':
      return intl.formatMessage(
        {
          id: 'admin.status.maintenance.then.monthly',
          defaultMessage: 'then monthly on day {day}',
        },
        { day: Number(w.startsOn.slice(8, 10)) }
      )
  }
}

/** "02:00 UTC": a time in the window's timezone, with the zone's short name. */
export function zonedTime(intl: IntlShape, at: Date, timeZone: string): string {
  return intl.formatDate(at, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
    timeZoneName: 'short',
  })
}

/** "Sun 6 Dec": a day in the window's timezone. */
export function zonedDay(intl: IntlShape, at: Date, timeZone: string): string {
  return intl.formatDate(at, { weekday: 'short', day: 'numeric', month: 'short', timeZone })
}

/** "Sun 6 Dec, 02:00 to 02:30 UTC". */
export function occurrenceRange(
  intl: IntlShape,
  occurrence: { startAt: Date; endAt: Date },
  timeZone: string
): string {
  return intl.formatMessage(
    {
      id: 'admin.status.maintenance.range',
      defaultMessage: '{day}, {start} to {end}',
    },
    {
      day: zonedDay(intl, occurrence.startAt, timeZone),
      start: intl.formatDate(occurrence.startAt, {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        timeZone,
      }),
      end: zonedTime(intl, occurrence.endAt, timeZone),
    }
  )
}
