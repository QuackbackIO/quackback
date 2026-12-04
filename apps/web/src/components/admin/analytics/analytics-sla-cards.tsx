import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { supportReportingQuery } from '@/lib/client/queries/support-reporting'
import type { DateRange } from '@/lib/client/queries/analytics'
import { useFormatNumber, type NumberFormatter } from '@/components/ui/format-number'
import { usePageLocale } from '@/components/ui/local-date'
import { formatSlaCountdown } from '@/lib/shared/conversation/sla'
import type { SlaAttainment, SlaBreachHeatmapCell } from '@/lib/server/domains/sla/sla-reporting'
import { AnalyticsEmpty } from './analytics-empty'
import { LoadError } from './analytics-load-error'
import { ChartSkeleton } from './analytics-skeletons'

const CLOCKS: { key: keyof SlaAttainment; label: MessageDescriptor }[] = [
  {
    key: 'firstResponse',
    label: { id: 'admin.analytics.sla.clock.firstResponse', defaultMessage: 'First response' },
  },
  {
    key: 'nextResponse',
    label: { id: 'admin.analytics.sla.clock.nextResponse', defaultMessage: 'Next response' },
  },
  {
    key: 'resolution',
    label: { id: 'admin.analytics.sla.clock.resolution', defaultMessage: 'Time to close' },
  },
  {
    key: 'timeToResolve',
    label: { id: 'admin.analytics.sla.clock.timeToResolve', defaultMessage: 'Time to resolve' },
  },
]

/** Short weekday names in `locale`, ISODOW 1 (Monday) to 7 (Sunday), matching
 *  the heatmap cells' `dow`. 1 January 2024 was a Monday. */
function weekdayLabels(locale: string): string[] {
  const format = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
  return Array.from({ length: 7 }, (_, i) => format.format(Date.UTC(2024, 0, 1 + i)))
}

/** A 0-1 attainment rate as a whole percent; a clock nothing was tracked on reads as a hyphen. */
function rateLabel(rate: number | null | undefined, formatNumber: NumberFormatter): string {
  return rate == null ? '-' : formatNumber(Math.round(rate * 100) / 100, { style: 'percent' })
}

/** 7x24 day-of-week by hour grid, shaded by breach count (UTC). */
function BreachHeatmap({ cells }: { cells: SlaBreachHeatmapCell[] }) {
  const intl = useIntl()
  const locale = usePageLocale()
  const lookup = new Map(cells.map((c) => [`${c.dow}:${c.hour}`, c.count] as const))
  const max = Math.max(0, ...cells.map((c) => c.count))
  if (max === 0) {
    return (
      <AnalyticsEmpty
        className="h-24"
        message={intl.formatMessage({
          id: 'admin.analytics.sla.noBreaches',
          defaultMessage: 'No breaches in this period',
        })}
      />
    )
  }
  return (
    <div className="space-y-0.5">
      {weekdayLabels(locale).map((label, i) => {
        const dow = i + 1
        return (
          <div key={dow} className="flex items-center gap-1.5">
            <span className="w-8 shrink-0 truncate text-xs text-muted-foreground">{label}</span>
            <div className="flex flex-1 gap-0.5">
              {Array.from({ length: 24 }, (_, hour) => {
                const n = lookup.get(`${dow}:${hour}`) ?? 0
                return (
                  <div
                    key={hour}
                    title={intl.formatMessage(
                      {
                        id: 'admin.analytics.sla.cellTitle',
                        defaultMessage:
                          '{day} {hour}:00, {count, plural, one {# breach} other {# breaches}}',
                      },
                      {
                        day: label,
                        hour: String(hour).padStart(2, '0'),
                        count: n,
                      }
                    )}
                    className="h-3.5 flex-1 rounded-[2px] bg-primary"
                    style={{ opacity: n === 0 ? 0.08 : 0.15 + 0.85 * (n / max) }}
                  />
                )
              })}
            </div>
          </div>
        )
      })}
      <div className="flex items-center gap-1.5">
        <span className="w-8 shrink-0" />
        <div className="flex flex-1 gap-0.5">
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="flex-1 text-center text-xs text-muted-foreground">
              {h % 6 === 0 ? h : ''}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

/** The Support section's SLA and workflow cards: attainment per clock and per
 *  policy, breaches by hour, time after a miss, and workflow run outcomes. */
export function AnalyticsSlaCards({ range }: { range: DateRange }) {
  const intl = useIntl()
  const formatNumber = useFormatNumber()
  const { data, isError, refetch } = useQuery(supportReportingQuery(range.from, range.to))

  if (isError && !data) {
    return (
      <Card className="overflow-hidden py-0">
        <LoadError
          message={intl.formatMessage({
            id: 'admin.analytics.sla.loadError',
            defaultMessage: 'SLA and workflow results could not be loaded.',
          })}
          onRetry={() => void refetch()}
        />
      </Card>
    )
  }
  if (!data) return <ChartSkeleton className="h-64 rounded-xl" />

  const runs = data.workflows.reduce(
    (acc, w) => ({
      started: acc.started + w.started,
      completed: acc.completed + w.completed,
      interrupted: acc.interrupted + w.interrupted,
      waiting: acc.waiting + w.waiting,
    }),
    { started: 0, completed: 0, interrupted: 0, waiting: 0 }
  )
  const missed = CLOCKS.filter((c) => data.slaTimeAfterMiss[c.key].count > 0)

  return (
    <>
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 md:items-start">
        <Card>
          <CardHeader>
            <CardTitle>
              <FormattedMessage
                id="admin.analytics.sla.slaAttainment"
                defaultMessage="SLA attainment"
              />
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <FormattedMessage id="admin.analytics.sla.target" defaultMessage="Target" />
                  </TableHead>
                  <TableHead className="text-end">
                    <FormattedMessage id="admin.analytics.sla.met" defaultMessage="Met" />
                  </TableHead>
                  <TableHead className="text-end">
                    <FormattedMessage id="admin.analytics.sla.missed" defaultMessage="Missed" />
                  </TableHead>
                  <TableHead className="text-end">
                    <FormattedMessage id="admin.analytics.sla.attained" defaultMessage="Attained" />
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {CLOCKS.map((c) => {
                  const clock = data.sla[c.key]
                  return (
                    <TableRow key={c.key}>
                      <TableCell>{intl.formatMessage(c.label)}</TableCell>
                      <TableCell className="text-end tabular-nums">{clock.met}</TableCell>
                      <TableCell className="text-end tabular-nums">{clock.breached}</TableCell>
                      <TableCell className="text-end tabular-nums">
                        {rateLabel(clock.rate, formatNumber)}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
            {data.slaByPolicy.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <FormattedMessage id="admin.analytics.sla.policy" defaultMessage="Policy" />
                    </TableHead>
                    {CLOCKS.map((c) => (
                      <TableHead key={c.key} className="text-end">
                        {intl.formatMessage(c.label)}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.slaByPolicy.map((p) => (
                    <TableRow key={p.policyId}>
                      <TableCell dir="auto" className="max-w-40 truncate">
                        {p.policyName}
                      </TableCell>
                      {CLOCKS.map((c) => (
                        <TableCell key={c.key} className="text-end tabular-nums">
                          {rateLabel(p[c.key].rate, formatNumber)}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <FormattedMessage
                id="admin.analytics.sla.workflowRuns"
                defaultMessage="Workflow runs"
              />
            </CardTitle>
          </CardHeader>
          <CardContent>
            {runs.started === 0 ? (
              <AnalyticsEmpty
                message={intl.formatMessage({
                  id: 'admin.analytics.sla.noRuns',
                  defaultMessage: 'No workflow runs in this period',
                })}
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <FormattedMessage id="admin.analytics.sla.outcome" defaultMessage="Outcome" />
                    </TableHead>
                    <TableHead className="text-end">
                      <FormattedMessage id="admin.analytics.sla.runs" defaultMessage="Runs" />
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(
                    [
                      [
                        'started',
                        { id: 'admin.analytics.sla.run.started', defaultMessage: 'Started' },
                        runs.started,
                      ],
                      [
                        'completed',
                        { id: 'admin.analytics.sla.run.completed', defaultMessage: 'Completed' },
                        runs.completed,
                      ],
                      [
                        'interrupted',
                        {
                          id: 'admin.analytics.sla.run.interrupted',
                          defaultMessage: 'Interrupted',
                        },
                        runs.interrupted,
                      ],
                      [
                        'waiting',
                        { id: 'admin.analytics.sla.run.waiting', defaultMessage: 'Waiting' },
                        runs.waiting,
                      ],
                    ] as const
                  ).map(([key, label, value]) => (
                    <TableRow key={key}>
                      <TableCell>{intl.formatMessage(label)}</TableCell>
                      <TableCell className="text-end tabular-nums">{value}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            <FormattedMessage
              id="admin.analytics.sla.breachesByHour"
              defaultMessage="Breaches by hour"
            />
          </CardTitle>
        </CardHeader>
        <CardContent>
          <BreachHeatmap cells={data.slaHeatmap} />
          <p className="mt-2 text-xs text-muted-foreground">
            <FormattedMessage
              id="admin.analytics.sla.timesAreUtc"
              defaultMessage="Times are UTC."
            />
          </p>
        </CardContent>
      </Card>

      {missed.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>
              <FormattedMessage
                id="admin.analytics.sla.timeAfterAMiss"
                defaultMessage="Time after a miss"
              />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <FormattedMessage id="admin.analytics.sla.target" defaultMessage="Target" />
                  </TableHead>
                  <TableHead className="text-end">
                    <FormattedMessage id="admin.analytics.sla.misses" defaultMessage="Misses" />
                  </TableHead>
                  <TableHead className="text-end">
                    <FormattedMessage
                      id="admin.analytics.sla.averageOverdue"
                      defaultMessage="Average overdue"
                    />
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {missed.map((c) => {
                  const m = data.slaTimeAfterMiss[c.key]
                  return (
                    <TableRow key={c.key}>
                      <TableCell>{intl.formatMessage(c.label)}</TableCell>
                      <TableCell className="text-end tabular-nums">{m.count}</TableCell>
                      <TableCell className="text-end tabular-nums">
                        {m.avgOverdueSecs == null
                          ? '-'
                          : formatSlaCountdown(m.avgOverdueSecs * 1000)}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </>
  )
}
