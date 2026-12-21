/**
 * Dates a REST caller sends, in a body or a query parameter. A date the
 * caller got wrong, or one the database cannot hold, is a 400, except for the
 * post list filters, which drop a bound they cannot read.
 */
import { z } from 'zod'
import { ValidationError } from '@/lib/shared/errors'

/**
 * Whether the database reads this instant back as the one that was written:
 * a real date in the years 0100 to 9999. Outside that range a stored
 * timestamp reads back as another date or as none.
 */
export function isStorableDate(date: Date): boolean {
  const year = date.getUTCFullYear()
  return !Number.isNaN(year) && year >= 100 && year <= 9999
}

/** A date query parameter (`?dateFrom=`), or undefined when absent. */
export function parseDateParam(url: URL, name: string): Date | undefined {
  const raw = url.searchParams.get(name)
  if (!raw) return undefined
  const date = new Date(raw)
  if (!isStorableDate(date)) {
    throw new ValidationError('VALIDATION_ERROR', `${name} must be a date, such as 2024-06-30`)
  }
  return date
}

const postDateInput = z.union([
  z.iso.date(),
  z.iso.datetime({ offset: true }),
  z.iso.datetime({ offset: true, precision: -1 }), // Minute precision, e.g. T09:30Z
])

// PostgreSQL stores posts with six fractional digits. Passing a bound through
// Date alone drops the last three and loses the end of the UTC day, so an ISO
// date or timezone-qualified timestamp is passed on as a string at full
// precision. Anything else is read as main always read it: whatever Date
// parses, and a value Date cannot parse is dropped rather than refused.
function postDateBound(url: URL, name: 'dateFrom' | 'dateTo'): Date | string | undefined {
  const value = url.searchParams.get(name)
  if (!value) return undefined
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return undefined
  const fraction = /\.(\d+)/.exec(value)?.[1] ?? ''
  const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value)
  if (postDateInput.safeParse(value).success && fraction.length <= 6 && isStorableDate(date)) {
    if (isDateOnly && name === 'dateTo') return value + 'T23:59:59.999999Z'
    // Normalize the offset with Date and retain the caller's fractional seconds.
    return date.toISOString().slice(0, 20) + fraction.padEnd(6, '0') + 'Z'
  }
  // Include the whole final day for a date-only upper bound.
  if (isDateOnly && name === 'dateTo') date.setUTCHours(23, 59, 59, 999)
  return date
}

/**
 * The `dateFrom` and `dateTo` filters of `GET /posts`. Never refuses: a bound
 * that cannot be read as a date is dropped, and reversed bounds match nothing.
 */
export function parsePostDateRange(url: URL) {
  return { dateFrom: postDateBound(url, 'dateFrom'), dateTo: postDateBound(url, 'dateTo') }
}

/**
 * A timestamp in a request body: an ISO 8601 string naming an instant the
 * database can hold (see `isStorableDate`). Use it for every date a caller
 * sends, so a date that cannot be stored is a 400.
 */
export function apiDateTime() {
  return z
    .string()
    .datetime()
    .refine((value) => isStorableDate(new Date(value)), {
      message: 'Date must be between the years 0100 and 9999',
    })
}
