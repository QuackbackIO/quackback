import { useIntl } from 'react-intl'
import { AnalyticsAreaChart } from './analytics-area-chart'
import { METRICS } from './analytics-summary-cards'
import type { MetricKey } from './analytics-summary-cards'

interface ActivityChartProps {
  dailyStats: Array<{ date: string; posts: number; votes: number; comments: number; users: number }>
  activeMetric: MetricKey
}

const CHART_BINDINGS: Record<MetricKey, { dataKey: string; metric: string }> = {
  posts: { dataKey: 'posts', metric: 'posts' },
  votes: { dataKey: 'votes', metric: 'votes' },
  // The metric key is 'postComments' but the daily rows and the color token
  // are both named 'comments'.
  postComments: { dataKey: 'comments', metric: 'comments' },
  users: { dataKey: 'users', metric: 'users' },
}

export function AnalyticsActivityChart({ dailyStats, activeMetric }: ActivityChartProps) {
  const intl = useIntl()
  const { dataKey, metric } = CHART_BINDINGS[activeMetric]
  const label = intl.formatMessage(METRICS.find((m) => m.key === activeMetric)!.label)
  return <AnalyticsAreaChart data={dailyStats} dataKey={dataKey} label={label} metric={metric} />
}
