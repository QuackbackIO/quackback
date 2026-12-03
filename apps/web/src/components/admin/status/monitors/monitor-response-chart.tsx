/**
 * Response time over the last 24 hours, an hourly mean in ms, with down
 * periods shaded and a strip of hours under it that matches the Downtimes
 * table (red with downtime, green with checks, grey with none). A monitor
 * checked from more than one location can show one location's line.
 */
import { useState } from 'react'
import { Area, AreaChart, CartesianGrid, ReferenceArea, XAxis, YAxis } from 'recharts'
import { useIntl } from 'react-intl'
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/shared/utils'
import type { StatusMonitorDetail } from '@/lib/client/queries/status'
import { COMPONENT_STATUS_COLORS } from '../status-admin-colors'

const HOUR_MS = 3_600_000
const ALL = '__all__'

export function MonitorResponseChart({
  detail,
  now = Date.now(),
}: {
  detail: StatusMonitorDetail
  now?: number
}) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const label = intl.formatMessage({
    id: 'admin.status.monitors.page.chartSeries',
    defaultMessage: 'Response',
  })
  const [location, setLocation] = useState(ALL)
  const config: ChartConfig = { ms: { label, color: 'var(--foreground)' } }
  const first = detail.series[0] ? new Date(detail.series[0].hourStart).getTime() : now
  const chosen = detail.locations?.find((l) => l.sourceId === location)
  const data = (chosen?.series ?? detail.series).map((p) => ({
    t: new Date(p.hourStart).getTime(),
    ms: p.avgLatencyMs,
  }))
  const bands = detail.downtimes
    .map((d) => ({
      from: Math.max(new Date(d.startedAt).getTime(), first),
      to: Math.min(d.endedAt ? new Date(d.endedAt).getTime() : now, now),
      dismissed: d.state === 'dismissed',
    }))
    .filter((b) => b.to > b.from && !b.dismissed)
  const time = (t: number) => formatDate(new Date(t), { hour: '2-digit', minute: '2-digit' })
  const measured = data.some((p) => p.ms !== null)

  return (
    <div className="space-y-2">
      {detail.locations && detail.locations.length > 1 && (
        <div className="flex justify-end">
          <Select value={location} onValueChange={setLocation}>
            <SelectTrigger
              className="h-8 w-48"
              aria-label={intl.formatMessage({
                id: 'admin.status.monitors.page.chartLocation',
                defaultMessage: 'Location',
              })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>
                {intl.formatMessage({
                  id: 'admin.status.monitors.page.allLocations',
                  defaultMessage: 'All locations',
                })}
              </SelectItem>
              {detail.locations.map((l) => (
                <SelectItem key={l.sourceId} value={l.sourceId}>
                  {l.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {measured ? (
        <ChartContainer config={config} className="aspect-auto h-48 w-full">
          <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" strokeOpacity={0.4} />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={[first, first + 24 * HOUR_MS]}
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
              tickFormatter={(t: number) => time(t)}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={72}
              tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
              tickFormatter={(ms: number) =>
                intl.formatMessage(
                  { id: 'admin.status.monitors.latency', defaultMessage: '{ms} ms' },
                  { ms: intl.formatNumber(ms) }
                )
              }
            />
            {bands.map((b) => (
              <ReferenceArea
                key={`${b.from}-${b.to}`}
                x1={b.from}
                x2={Math.max(b.to, b.from + HOUR_MS / 12)}
                fill={COMPONENT_STATUS_COLORS.major_outage}
                fillOpacity={0.12}
                strokeOpacity={0}
              />
            ))}
            <ChartTooltip
              content={
                <ChartTooltipContent labelFormatter={(_, p) => time(Number(p?.[0]?.payload?.t))} />
              }
            />
            {/* An Area with no fill draws the line. AreaChart keeps this chart in
                the chunk the analytics charts load, where a LineChart would split
                AreaChart into a chunk of its own on every analytics page. */}
            <Area
              type="monotone"
              dataKey="ms"
              stroke="var(--color-ms)"
              strokeWidth={1.5}
              fill="none"
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
          </AreaChart>
        </ChartContainer>
      ) : (
        <p className="flex h-24 items-center justify-center text-sm text-muted-foreground">
          {intl.formatMessage({
            id: 'admin.status.monitors.page.noChecks',
            defaultMessage: 'No checks saved in the last 24 hours',
          })}
        </p>
      )}
      <div aria-hidden="true" className="flex h-3 gap-px">
        {detail.series.map((p) => {
          const start = new Date(p.hourStart).getTime()
          const down = bands.some((b) => b.from < start + HOUR_MS && b.to > start)
          return (
            <span
              key={p.hourStart}
              className={cn(
                'flex-1 rounded-[2px]',
                down ? 'bg-destructive' : p.checks > 0 ? 'bg-success' : 'bg-muted'
              )}
            />
          )
        })}
      </div>
    </div>
  )
}
