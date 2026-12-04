import { FormattedMessage, useIntl } from 'react-intl'
import { usePageLocale } from '@/components/ui/local-date'
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart'
import { AreaChart, Area, XAxis, YAxis, CartesianGrid } from 'recharts'
import { cn } from '@/lib/shared/utils'
import {
  CHART_HEIGHT_CLASS,
  formatAxisMinutes,
  formatResponseTime,
  formatBucketDay,
} from './analytics-constants'
import type { TimeToCloseDay } from '@/lib/server/domains/analytics/time-to-close'

interface AnalyticsTimeToCloseChartProps {
  days: TimeToCloseDay[]
}

/** Median time-to-close per day, bucketed on the close day. Days with no closed
 *  conversation are null, so the line gaps instead of dipping to zero — a gap
 *  day means "nothing closed", not "instant resolution". */
export function AnalyticsTimeToCloseChart({ days }: AnalyticsTimeToCloseChartProps) {
  const locale = usePageLocale()
  const intl = useIntl()
  if (days.every((d) => d.medianMinutes == null)) {
    return (
      <div
        className={cn(
          'flex items-center justify-center text-sm text-muted-foreground',
          CHART_HEIGHT_CLASS
        )}
      >
        <FormattedMessage
          id="admin.analytics.charts.noConversationsClosedFor"
          defaultMessage="No conversations closed for this period"
        />
      </div>
    )
  }

  return (
    <ChartContainer
      config={{
        medianMinutes: {
          label: intl.formatMessage({
            id: 'admin.analytics.charts.medianTimeToClose',
            defaultMessage: 'Median time to close',
          }),
          color: 'var(--chart-2)',
        },
      }}
      className={cn('aspect-auto w-full', CHART_HEIGHT_CLASS)}
    >
      <AreaChart data={days} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--border)" strokeOpacity={0.4} />
        <XAxis
          dataKey="date"
          tickLine={false}
          axisLine={false}
          tickMargin={10}
          tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
          tickFormatter={(day: string) => formatBucketDay(day, locale)}
        />
        <YAxis
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
          tickFormatter={(minutes: number) => formatAxisMinutes(minutes, locale)}
          width={40}
        />
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={(label) => formatBucketDay(String(label), locale)}
              formatter={(value) => formatResponseTime(Number(value), locale)}
            />
          }
        />
        <Area
          type="monotone"
          dataKey="medianMinutes"
          stroke="var(--color-medianMinutes)"
          fill="var(--color-medianMinutes)"
          fillOpacity={0.25}
          strokeWidth={2}
          dot={false}
          activeDot={{ r: 3, strokeWidth: 0 }}
          connectNulls={false}
        />
      </AreaChart>
    </ChartContainer>
  )
}
