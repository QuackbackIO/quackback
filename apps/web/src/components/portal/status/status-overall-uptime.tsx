import { useIntl } from 'react-intl'
import { cn } from '@/lib/shared/utils'

/** A service's uptime over each range, 0-100; null with nothing measured. */
export interface StatusUptimeRangesData {
  h24: number | null
  d7: number | null
  d30: number | null
  d90: number | null
}

type RangeKey = keyof StatusUptimeRangesData

/** The mean of the services' uptime over one range, skipping those with
 *  nothing measured; null when none was. */
export function overallUptime(
  series: Array<{ uptime: StatusUptimeRangesData }>,
  range: RangeKey
): number | null {
  const values = series.map((s) => s.uptime[range]).filter((v): v is number => v !== null)
  if (values.length === 0) return null
  return values.reduce((sum, v) => sum + v, 0) / values.length
}

const DAY_RANGES: Array<{ key: Exclude<RangeKey, 'h24'>; days: number }> = [
  { key: 'd7', days: 7 },
  { key: 'd30', days: 30 },
  { key: 'd90', days: 90 },
]

/**
 * One quiet line closing the page: the overall uptime, the mean of the shown
 * services' uptime, over the last 24 hours and 7, 30 and 90 days. On a phone
 * it shortens to the longest range alone. Nothing renders without a measure.
 */
export function StatusOverallUptime({
  series,
  className,
}: {
  series: Array<{ uptime: StatusUptimeRangesData }>
  className?: string
}) {
  const intl = useIntl()
  const pct = (value: number) => (
    <strong className="font-semibold text-foreground">
      {intl.formatMessage(
        { id: 'portal.status.uptime.rowPct', defaultMessage: '{pct}%' },
        {
          pct: intl.formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        }
      )}
    </strong>
  )

  const h24 = overallUptime(series, 'h24')
  const parts = [
    ...(h24 === null
      ? []
      : [
          {
            key: 'h24',
            node: intl.formatMessage(
              { id: 'portal.status.uptime.overall24h', defaultMessage: '{pct} last 24 hours' },
              { pct: pct(h24) }
            ),
          },
        ]),
    ...DAY_RANGES.flatMap(({ key, days }) => {
      const value = overallUptime(series, key)
      return value === null
        ? []
        : [
            {
              key,
              node: intl.formatMessage(
                { id: 'portal.status.uptime.overallDays', defaultMessage: '{pct} {days} days' },
                { pct: pct(value), days }
              ),
            },
          ]
    }),
  ]
  if (parts.length === 0) return null

  const longest = [...DAY_RANGES].reverse().find(({ key }) => overallUptime(series, key) !== null)

  return (
    <p className={cn('text-xs text-muted-foreground', className)}>
      <span className="hidden sm:inline">
        {intl.formatMessage({
          id: 'portal.status.uptime.overallLabel',
          defaultMessage: 'Overall uptime:',
        })}{' '}
        {parts.map((part, index) => (
          <span key={part.key}>
            {index > 0 && ' · '}
            {part.node}
          </span>
        ))}
      </span>
      {longest && (
        <span className="sm:hidden">
          {intl.formatMessage(
            {
              id: 'portal.status.uptime.overallShort',
              defaultMessage: 'Overall uptime {pct} over {days} days',
            },
            { pct: pct(overallUptime(series, longest.key)!), days: longest.days }
          )}
        </span>
      )}
    </p>
  )
}
