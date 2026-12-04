/**
 * Numbers and relative times the app formats, as data both runtimes read:
 * e2e/scripts/intl-samples.ts formats them in Bun with the app's own helpers
 * (formatNumberIn, which useFormatNumber calls, and getTimeAgo and
 * getShortTimeAgo, which TimeAgo renders), and {@link formatInBrowser}
 * formats them in the page with the browser's Intl. A page hydrates only
 * when the two agree.
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const MONTH = (365.25 * DAY) / 12

export type IntlSample =
  | { kind: 'number'; value: number; options?: Intl.NumberFormatOptions }
  /** TimeAgo for a date `ms` from now, which reads as `count` `unit`s. */
  | { kind: 'ago'; ms: number; count: number; unit: Intl.RelativeTimeFormatUnit }
  /** TimeAgo's short form for a date `ms` from now: `minutes` as a narrow unit. */
  | { kind: 'agoShort'; ms: number; minutes: number }
  /** TimeAgo for now. */
  | { kind: 'now' }

/** Each offset sits inside its rounding bucket, so a few seconds between the runtimes change nothing. */
export const INTL_SAMPLES: readonly IntlSample[] = [
  { kind: 'number', value: 1234567.891 },
  { kind: 'number', value: 99.95, options: { minimumFractionDigits: 2, maximumFractionDigits: 2 } },
  { kind: 'number', value: 0.4567, options: { style: 'percent', maximumFractionDigits: 1 } },
  { kind: 'number', value: 3, options: { style: 'unit', unit: 'hour', unitDisplay: 'short' } },
  { kind: 'ago', ms: -(5 * HOUR + 10 * MINUTE), count: -5, unit: 'hour' },
  { kind: 'ago', ms: -(3 * DAY + 2 * HOUR), count: -3, unit: 'day' },
  { kind: 'ago', ms: -(2 * MONTH + 2 * DAY), count: -2, unit: 'month' },
  { kind: 'ago', ms: 2 * DAY + 2 * HOUR, count: 2, unit: 'day' },
  { kind: 'agoShort', ms: -(5 * MINUTE + 10_000), minutes: 5 },
  { kind: 'now' },
]

/**
 * The samples formatted in each locale with the runtime's Intl, as the
 * browser does it. Self-contained, so Playwright can run it in the page.
 */
export function formatInBrowser(input: {
  locales: readonly string[]
  samples: readonly IntlSample[]
}): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const locale of input.locales) {
    out[locale] = input.samples.map((sample) => {
      switch (sample.kind) {
        case 'number':
          return new Intl.NumberFormat(locale, sample.options).format(sample.value)
        case 'ago':
          return new Intl.RelativeTimeFormat(locale, { numeric: 'always' }).format(
            sample.count,
            sample.unit
          )
        case 'agoShort':
          return new Intl.NumberFormat(locale, {
            style: 'unit',
            unit: 'minute',
            unitDisplay: 'narrow',
          }).format(sample.minutes)
        case 'now':
          return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(0, 'second')
      }
    })
  }
  return out
}
