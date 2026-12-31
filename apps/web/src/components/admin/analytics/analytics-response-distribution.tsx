import { FormattedMessage } from 'react-intl'
import { usePageLocale } from '@/components/ui/local-date'
import { responseBucketLabel } from './analytics-constants'
import type { ResponseDistribution } from '@/lib/server/domains/analytics/response-distribution'

/** First-response wait-time distribution as proportional bars, fastest bucket
 *  first. Reads with the CSAT distribution pattern: a label, a track, a count.
 *  The headline numbers (median, answered) live in the section's stat row. */
export function AnalyticsResponseDistribution({
  distribution,
}: {
  distribution: ResponseDistribution
}) {
  const locale = usePageLocale()
  if (distribution.total === 0) {
    return (
      <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
        <FormattedMessage
          id="admin.analytics.responseDistribution.empty"
          defaultMessage="No responses for this period"
        />
      </div>
    )
  }

  const maxCount = Math.max(1, ...distribution.buckets.map((b) => b.count))

  return (
    // A grid, so the bars start in line however long a bucket's words run.
    <div className="grid grid-cols-[auto_1fr_auto_auto] items-center gap-x-2 gap-y-1.5 text-xs">
      {distribution.buckets.map((bucket, index) => {
        const pct = Math.round((bucket.count / maxCount) * 100)
        const share = Math.round((bucket.count / distribution.total) * 100)
        return (
          <div key={bucket.label} className="contents">
            <span className="min-w-14 whitespace-nowrap text-end text-muted-foreground">
              {responseBucketLabel(bucket.label, index, locale)}
            </span>
            <div className="h-3 overflow-hidden rounded-sm bg-muted/40">
              <div
                className="h-full rounded-sm bg-primary/70"
                style={{ width: `${pct}%` }}
                aria-hidden
              />
            </div>
            <span className="w-8 text-end font-medium tabular-nums">{bucket.count}</span>
            <span className="w-9 text-end text-muted-foreground tabular-nums">{share}%</span>
          </div>
        )
      })}
    </div>
  )
}
