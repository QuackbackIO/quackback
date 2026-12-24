import { useIntl } from 'react-intl'
import { AnalyticsAreaChart } from './analytics-area-chart'
import { VISITOR_METRICS, type VisitorMetricKey } from './analytics-visitor-cards'

interface VisitorChartProps {
  dailyStats: Array<{ date: string; uniqueVisitors: number; pageviews: number; visits: number }>
  activeMetric: VisitorMetricKey
}

export function AnalyticsVisitorChart({ dailyStats, activeMetric }: VisitorChartProps) {
  const intl = useIntl()
  const metric = VISITOR_METRICS.find((m) => m.key === activeMetric) ?? VISITOR_METRICS[0]
  return (
    <AnalyticsAreaChart
      data={dailyStats}
      dataKey={metric.dataKey}
      label={intl.formatMessage(metric.label)}
      metric={metric.key}
    />
  )
}
