/**
 * Shared analytics layout constants.
 *
 * Kept free of recharts (and any heavy deps) so both the lazy-loaded chart and
 * the eagerly-rendered page/skeletons can import it without pulling recharts
 * into the page bundle.
 */

/** Hero activity-chart height. The chart, its empty state, and both loading
 *  skeletons share this so the layout never jumps between states. */
import type { IntlShape, MessageDescriptor } from 'react-intl'
import { getChannelDescriptor } from '@/lib/shared/channels'
import type { NumberFormatter } from '@/components/ui/format-number'

export const CHART_HEIGHT_CLASS = 'h-[clamp(300px,46vh,520px)]'

/** Words for the known conversation arrival channels (conversations.source),
 *  the product's own chat (Messenger) among them.
 *  A channel with a descriptor shows its product name; any other source
 *  humanizes its key ('ticket_form' → 'Ticket form'). */
export const CHANNEL_LABELS: Record<string, MessageDescriptor> = {
  widget: { id: 'admin.analytics.channels.widget', defaultMessage: 'Widget' },
  email: { id: 'admin.analytics.channels.email', defaultMessage: 'Email' },
  ticket_form: { id: 'admin.analytics.channels.ticketForm', defaultMessage: 'Ticket form' },
  messenger: { id: 'admin.analytics.channels.messenger', defaultMessage: 'Messenger' },
}

export function channelLabel(channel: string, intl: IntlShape): string {
  const known = CHANNEL_LABELS[channel]
  if (known) return intl.formatMessage(known)
  const descriptor = getChannelDescriptor(channel)
  if (descriptor) return descriptor.label
  return channel.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
}

/** The channels with a `--metric-<channel>` colour token of their own. */
const METRIC_CHANNELS = new Set(['widget', 'email', 'ticket_form'])

/** Known channels paint with their `--metric-<channel>` token (channel keys
 *  carry underscores, CSS tokens hyphens); anything else falls back to the
 *  generic chart palette by position. */
export function channelColor(channel: string, index: number): string {
  return METRIC_CHANNELS.has(channel)
    ? `var(--metric-${channel.replace(/_/g, '-')})`
    : `var(--chart-${(index % 5) + 1})`
}

type DurationUnit = 'minute' | 'hour' | 'day'

const unitFormats = new Map<string, Intl.NumberFormat>()

/** One amount in a unit's narrow form in `locale` ("45m", "2h" in English;
 *  "45 Min." in German). */
function unitFormat(locale: string, unit: DurationUnit, maximumFractionDigits = 0) {
  const key = `${locale}:${unit}:${maximumFractionDigits}`
  let format = unitFormats.get(key)
  if (!format) {
    format = new Intl.NumberFormat(locale, {
      style: 'unit',
      unit,
      unitDisplay: 'narrow',
      maximumFractionDigits,
      minimumFractionDigits: maximumFractionDigits,
    })
    unitFormats.set(key, format)
  }
  return format
}

/** Compact duration in `locale` for response-time stat values and tooltip rows
 *  ("45m", "2h 15m", "1.5d" in English). null (nothing answered in the period)
 *  renders as a hyphen. */
export function formatResponseTime(minutes: number | null, locale: string): string {
  if (minutes == null) return '-'
  if (minutes < 1) return `<${unitFormat(locale, 'minute').format(1)}`
  if (minutes < 60) return unitFormat(locale, 'minute').format(Math.round(minutes))
  if (minutes < 1440) {
    const h = Math.floor(minutes / 60)
    const m = Math.round(minutes % 60)
    const hours = unitFormat(locale, 'hour').format(h)
    return m === 0 ? hours : `${hours} ${unitFormat(locale, 'minute').format(m)}`
  }
  return unitFormat(locale, 'day', 1).format(minutes / 1440)
}

/** "day" or "days" for `amount` shown with `digits` decimals, in `locale`: the
 *  word agrees with the number as written ("1.0 days" in English). */
function dayWord(locale: string, amount: number, digits: number): string {
  const parts = new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: 'day',
    unitDisplay: 'long',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).formatToParts(amount)
  return parts.find((part) => part.type === 'unit')?.value ?? ''
}

/** A median resolution time (in days) as a stat value and its unit word in
 *  `locale`: one decimal under ten days ("2.5 days"), whole days above.
 *  null (nothing resolved in the period) renders as a hyphen. */
export function formatResolveTime(
  days: number | null,
  locale: string,
  formatNumber: NumberFormatter
): { value: string; suffix?: string } {
  if (days == null) return { value: '-' }
  if (days < 1) return { value: '<1', suffix: dayWord(locale, 1, 0) }
  const digits = days < 10 ? 1 : 0
  const shown = digits ? Math.round(days * 10) / 10 : Math.round(days)
  return {
    value: formatNumber(shown, { minimumFractionDigits: digits, maximumFractionDigits: digits }),
    suffix: dayWord(locale, shown, digits),
  }
}

/** The compact axis variant: whole minutes, hours or days, so ticks stay short. */
export function formatAxisMinutes(minutes: number, locale: string): string {
  if (minutes < 60) return unitFormat(locale, 'minute').format(Math.round(minutes))
  if (minutes < 1440) return unitFormat(locale, 'hour').format(Math.round(minutes / 60))
  return unitFormat(locale, 'day').format(Math.round(minutes / 1440))
}

type RangeFormat = Intl.NumberFormat & { formatRange?: (start: number, end: number) => string }

/** The first-response buckets in the server's order (response-distribution.ts): under, from-to, or over. */
export const RESPONSE_BUCKET_SPANS: ReadonlyArray<
  { under: number } | { from: number; to: number } | { over: number }
> = [
  { under: 5 },
  { from: 5, to: 30 },
  { from: 30, to: 60 },
  { from: 60, to: 240 },
  { from: 240, to: 1440 },
  { from: 1440, to: 4320 },
  { over: 4320 },
]

/** The largest unit that divides every amount whole, so a span reads 1 to 4 hours, not 60 to 240 minutes. */
function wholeUnit(...minutes: number[]): { unit: DurationUnit; size: number } {
  if (minutes.every((m) => m % 1440 === 0)) return { unit: 'day', size: 1440 }
  if (minutes.every((m) => m % 60 === 0)) return { unit: 'hour', size: 60 }
  return { unit: 'minute', size: 1 }
}

/**
 * The first-response bucket at `index`, worded in `locale` with the language's
 * own units and range. English keeps the server's label, and so does
 * a bucket the client does not know or a browser without number ranges.
 */
export function responseBucketLabel(label: string, index: number, locale: string): string {
  const span = RESPONSE_BUCKET_SPANS[index]
  if (!span || locale.split('-')[0] === 'en') return label
  if ('under' in span || 'over' in span) {
    const minutes = 'under' in span ? span.under : span.over
    const { unit, size } = wholeUnit(minutes)
    const amount = unitFormat(locale, unit).format(minutes / size)
    return 'under' in span ? `<${amount}` : `>${amount}`
  }
  const { unit, size } = wholeUnit(span.from, span.to)
  const format = unitFormat(locale, unit) as RangeFormat
  return format.formatRange ? format.formatRange(span.from / size, span.to / size) : label
}

// One formatter per language: a chart labels every bucket with the same one.
const bucketDayFormats = new Map<string, Intl.DateTimeFormat>()

/** A daily bucket's label in `locale`, e.g. "Oct 1" in English. The server
 *  buckets by UTC day ("2026-10-01"), so the label is formatted in UTC: it
 *  names the bucket it covers, the same on the server and in every browser. */
export function formatBucketDay(day: string, locale: string): string {
  let format = bucketDayFormats.get(locale)
  if (!format) {
    format = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })
    bucketDayFormats.set(locale, format)
  }
  return format.format(new Date(`${day}T00:00:00Z`))
}
