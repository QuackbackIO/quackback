/** Values of a "Date and time" field: one moment, saved in UTC to the minute. */

/** A saved moment, for Postgres. They all have one length, so text order is time order. */
export const MOMENT_PATTERN = '^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:00[.]000Z)$'

const WRITTEN =
  /^(\d{4}-\d\d-\d\d)T((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i

function iso(value: string) {
  const at = new Date(value)
  return Number.isNaN(at.getTime()) ? '' : at.toISOString()
}

/** The moment to save. A time with no zone could mean any of them, so it is refused. */
export function writtenMoment(value: unknown): string | null {
  const parts = typeof value === 'string' && WRITTEN.exec(value.trim())
  if (!parts) return null
  const [, day, time, zone] = parts
  // The runtime rolls 2026-02-31 over into March.
  if (!iso(day!).startsWith(day!)) return null
  const moment = iso(`${day}T${time}${zone!.toUpperCase()}`)
  return /^(?!0000)\d{4}-/.test(moment) ? moment : null
}

/** A stored value, if it is a moment in the form above. */
export function savedMoment(value: unknown): string | null {
  const moment = writtenMoment(value)
  return moment === value ? moment : null
}

/** A moment on the viewer's clock, as a datetime-local input takes it. */
export function localMinutes(value: unknown): string {
  const moment = writtenMoment(value)
  if (!moment) return ''
  const at = new Date(moment)
  const pad = (n: number, size = 2) => String(n).padStart(size, '0')
  return `${pad(at.getFullYear(), 4)}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/**
 * The moment typed into a datetime-local input. As with office hours, a time
 * the clocks skip moves forward and a repeated time is its first occurrence.
 */
export function localMoment(text: string): string | null {
  return text.includes('T') ? writtenMoment(iso(text)) : null
}
