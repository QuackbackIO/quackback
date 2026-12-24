/**
 * Settings > Office hours: the words its parts share, and the weekday names,
 * which come from the browser's own calendar data in the teammate's language.
 */
import { defineMessages } from 'react-intl'

export const OFFICE_HOURS_WORDS = defineMessages({
  closed: { id: 'admin.settings.officeHours.week.closed', defaultMessage: 'Closed' },
})

/** 1 January 2023 was a Sunday, so day 0 (Sunday) to 6 (Saturday) fall on 1 to 7 January. */
const SUNDAY = Date.UTC(2023, 0, 1)
const DAY_MS = 24 * 60 * 60 * 1000

/** The name of day `day` (0 = Sunday) in `locale`: "Montag", "الاثنين". */
export function weekdayName(locale: string, day: number): string {
  return new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(
    new Date(SUNDAY + day * DAY_MS)
  )
}
