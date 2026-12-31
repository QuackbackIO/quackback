/**
 * How plan limits days read, shared by the strip over every admin page and the
 * Plan limits page. Kept apart from the strip so the page does not load its words.
 */

/**
 * A deadline in a heading: "Mon, Nov 23". A deadline reads as a day, never as
 * a duration. Plan limits days are plain calendar dates, formatted in UTC.
 */
export const DEADLINE_FORMAT: Intl.DateTimeFormatOptions = {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
}

/** A deadline inside a sentence: "Nov 23" (see `planLimitsDateOptions` for the year). */
export const INLINE_DATE_FORMAT: Intl.DateTimeFormatOptions = {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
}
