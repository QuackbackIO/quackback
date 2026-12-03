import { lazy, Suspense } from 'react'
import { useIntl } from 'react-intl'

/** One hour of a monitor's response time: its median latency, null when unmeasured. */
export interface StatusResponseTimePoint {
  hourStart: string
  p50Ms: number | null
}

// The drawing loads only on a page that has a chart to draw.
const StatusResponseChart = lazy(() => import('./status-response-chart'))

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2)
}

/**
 * A monitor's response time over the last 24 hours, under its uptime bar:
 * the typical (median) time and range in words, which screen readers read
 * and the cached page carries, and a small line chart of each hour's median.
 * Shown only for a monitor whose chart is turned on.
 */
export function StatusResponseTime({ points }: { points: StatusResponseTimePoint[] }) {
  const intl = useIntl()
  const measured = points.map((p) => p.p50Ms).filter((ms): ms is number => ms !== null)
  if (measured.length === 0) return null
  const ms = (value: number) =>
    intl.formatMessage(
      { id: 'portal.status.responseTime.ms', defaultMessage: '{ms} ms' },
      { ms: intl.formatNumber(value) }
    )
  const typical = ms(median(measured))
  const summary = intl.formatMessage(
    {
      id: 'portal.status.responseTime.summary',
      defaultMessage:
        'Response time over the last 24 hours: typically {typical}, from {min} to {max}.',
    },
    { typical, min: ms(Math.min(...measured)), max: ms(Math.max(...measured)) }
  )

  return (
    <figure className="flex items-center gap-3" data-response-time="">
      <figcaption className="shrink-0 text-xs text-muted-foreground">
        <span aria-hidden="true">
          {intl.formatMessage(
            {
              id: 'portal.status.responseTime.label',
              defaultMessage: 'Response time {ms}',
            },
            { ms: <span className="tabular-nums text-foreground">{typical}</span> }
          )}
        </span>
        <span className="sr-only">{summary}</span>
      </figcaption>
      <Suspense fallback={<div className="h-8 min-w-0 flex-1" />}>
        <StatusResponseChart points={points} />
      </Suspense>
    </figure>
  )
}
