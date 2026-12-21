import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl'
import { AI_MESSAGES } from './analytics-quinn-messages'
import { useQuery } from '@tanstack/react-query'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useFormatNumber } from '@/components/ui/format-number'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { quinnPerformanceQuery } from '@/lib/client/queries/assistant-analytics'
import { quinnToolMetricsQuery } from '@/lib/client/queries/assistant-tools-analytics'
import { copilotUsageMetricsQuery } from '@/lib/client/queries/assistant-copilot-analytics'
import type { DateRange } from '@/lib/client/queries/analytics'
import { cn } from '@/lib/shared/utils'
import { AnalyticsEmpty } from './analytics-empty'
import { LoadError } from './analytics-load-error'
import { AnalyticsStatRow } from './analytics-stat-row'
import { SectionSkeleton } from './analytics-skeletons'

const FIND_AN_ANSWER = AI_MESSAGES.search

const ACTION_LABELS: Record<string, MessageDescriptor> = {
  search: FIND_AN_ANSWER,
  // Historical ledger rows predate the tool's rename to `search`.
  search_knowledge: FIND_AN_ANSWER,
  set_attribute: AI_MESSAGES.setAttribute,
  end_conversation: AI_MESSAGES.endConversation,
  create_ticket: AI_MESSAGES.createTicket,
  capture_feedback: AI_MESSAGES.captureFeedback,
  share_post: AI_MESSAGES.sharePost,
}

const UNKNOWN_ACTION = AI_MESSAGES.unknown

function ActionLabel({ toolName }: { toolName: string }) {
  const intl = useIntl()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-help font-medium">
          {intl.formatMessage(ACTION_LABELS[toolName] ?? UNKNOWN_ACTION)}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        <FormattedMessage {...AI_MESSAGES.technicalName} values={{ name: toolName }} />
      </TooltipContent>
    </Tooltip>
  )
}

/** Quackback AI's outcome split as a proportional bar. System errors (a hand-off the
 *  platform forced, not Quackback AI's judgment) get a segment only when there were any. */
function OutcomeBar({
  confirmed,
  assumed,
  escalated,
  pending,
  systemErrors,
}: {
  confirmed: number
  assumed: number
  escalated: number
  pending: number
  systemErrors: number
}) {
  const intl = useIntl()
  const formatNumber = useFormatNumber()
  const items = [
    {
      label: intl.formatMessage(AI_MESSAGES.confirmed),
      value: confirmed,
      className: 'bg-success',
    },
    {
      label: intl.formatMessage(AI_MESSAGES.assumed),
      value: assumed,
      className: 'bg-success/50',
    },
    {
      label: intl.formatMessage(AI_MESSAGES.escalated),
      value: escalated,
      className: 'bg-warning',
    },
    {
      label: intl.formatMessage(AI_MESSAGES.pending),
      value: pending,
      className: 'bg-primary',
    },
    ...(systemErrors > 0
      ? [
          {
            label: intl.formatMessage(AI_MESSAGES.systemErrors),
            value: systemErrors,
            className: 'bg-destructive',
          },
        ]
      : []),
  ]
  const total = items.reduce((sum, i) => sum + i.value, 0) || 1
  return (
    <div className="space-y-3">
      <div className="flex h-2 overflow-hidden rounded-full bg-muted">
        {items.map((i) => (
          <div
            key={i.label}
            className={i.className}
            style={{ width: `${(i.value / total) * 100}%` }}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1.5">
        {items.map((i) => (
          <div key={i.label} className="flex items-center gap-1.5 text-xs">
            <span className={cn('h-2 w-2 rounded-full', i.className)} />
            <span className="text-muted-foreground">{i.label}</span>
            <span className="font-medium tabular-nums text-foreground">
              {formatNumber(i.value)}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** The Quackback AI section: headline figures, the outcome split, what Quackback AI did with
 *  its tools, and how the team used Copilot, all over one range. */
export function AnalyticsQuinnSection({
  range,
  periodLabel,
}: {
  range: DateRange
  periodLabel: string
}) {
  const intl = useIntl()
  const formatNumber = useFormatNumber()
  const percent = (value: number) => formatNumber(value / 100, { style: 'percent' })
  const performance = useQuery(quinnPerformanceQuery(range.from, range.to))
  const tools = useQuery(quinnToolMetricsQuery(range.from, range.to))
  const copilot = useQuery(copilotUsageMetricsQuery(range.from, range.to))

  const quinn = performance.data
  const toolList = tools.data ?? []
  const usage = copilot.data

  return (
    <div className="flex flex-col gap-6">
      {performance.isError ? (
        <Card className="overflow-hidden py-0">
          <LoadError
            message={intl.formatMessage(AI_MESSAGES.loadError)}
            onRetry={() => void performance.refetch()}
          />
        </Card>
      ) : !quinn ? (
        <SectionSkeleton section="ai" />
      ) : quinn.involvements === 0 ? (
        <Card className="overflow-hidden">
          <AnalyticsEmpty message={intl.formatMessage(AI_MESSAGES.empty)} />
        </Card>
      ) : (
        <>
          <Card className="overflow-hidden py-0 gap-0">
            <AnalyticsStatRow
              stats={[
                {
                  label: intl.formatMessage(AI_MESSAGES.involved),
                  value: formatNumber(quinn.involvements),
                  caption: intl.formatMessage(AI_MESSAGES.involvedCaption, {
                    rate: percent(quinn.involvementRate),
                  }),
                },
                {
                  label: intl.formatMessage(AI_MESSAGES.resolved),
                  value: percent(quinn.resolutionRate),
                  caption: intl.formatMessage(AI_MESSAGES.resolvedCaption, {
                    confirmed: formatNumber(quinn.resolvedConfirmed),
                    assumed: formatNumber(quinn.resolvedAssumed),
                  }),
                },
                {
                  label: intl.formatMessage(AI_MESSAGES.statEscalated),
                  value: percent(quinn.escalationRate),
                  caption: intl.formatMessage(AI_MESSAGES.escalatedCaption, {
                    count: formatNumber(quinn.handedOff),
                  }),
                },
                {
                  label: intl.formatMessage(AI_MESSAGES.csat),
                  value:
                    quinn.csat.responseCount > 0
                      ? formatNumber(quinn.csat.avgRating, {
                          minimumFractionDigits: 1,
                          maximumFractionDigits: 1,
                        })
                      : '-',
                  suffix: quinn.csat.responseCount > 0 ? '/ 5' : undefined,
                  caption:
                    quinn.csat.responseCount > 0
                      ? intl.formatMessage(AI_MESSAGES.ratings, { count: quinn.csat.responseCount })
                      : undefined,
                },
              ]}
            />
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>
                <FormattedMessage {...AI_MESSAGES.outcomes} />
              </CardTitle>
            </CardHeader>
            <CardContent>
              <OutcomeBar
                confirmed={quinn.resolvedConfirmed}
                assumed={quinn.resolvedAssumed}
                escalated={quinn.handedOff}
                pending={quinn.pending}
                systemErrors={quinn.systemErrors}
              />
            </CardContent>
          </Card>
        </>
      )}

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 md:items-start">
        <Card>
          <CardHeader>
            <CardTitle>
              <FormattedMessage {...AI_MESSAGES.actions} />
            </CardTitle>
          </CardHeader>
          <CardContent>
            {tools.isError ? (
              <LoadError
                message={intl.formatMessage(AI_MESSAGES.actionsLoadError)}
                onRetry={() => void tools.refetch()}
              />
            ) : tools.isSuccess && toolList.length === 0 ? (
              <AnalyticsEmpty message={intl.formatMessage(AI_MESSAGES.noActions)} />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <FormattedMessage {...AI_MESSAGES.action} />
                    </TableHead>
                    <TableHead className="text-end">
                      <FormattedMessage {...AI_MESSAGES.attempted} />
                    </TableHead>
                    <TableHead className="text-end">
                      <FormattedMessage {...AI_MESSAGES.completed} />
                    </TableHead>
                    <TableHead className="text-end">
                      <FormattedMessage {...AI_MESSAGES.failed} />
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {toolList.map((tool) => (
                    <TableRow key={tool.toolName}>
                      <TableCell>
                        <ActionLabel toolName={tool.toolName} />
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {tool.succeeded + tool.failed + tool.denied}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">{tool.succeeded}</TableCell>
                      <TableCell className="text-end tabular-nums">{tool.failed}</TableCell>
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
              <FormattedMessage {...AI_MESSAGES.copilot} />
            </CardTitle>
          </CardHeader>
          <CardContent>
            {copilot.isError ? (
              <LoadError
                message={intl.formatMessage(AI_MESSAGES.copilotLoadError)}
                onRetry={() => void copilot.refetch()}
              />
            ) : usage &&
              usage.totalQuestions +
                usage.totalTransforms +
                usage.totalSummaries +
                usage.actionsProposed ===
                0 ? (
              <AnalyticsEmpty message={intl.formatMessage(AI_MESSAGES.noCopilot)} />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <FormattedMessage {...AI_MESSAGES.activity} />
                    </TableHead>
                    <TableHead className="text-end">{periodLabel}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(
                    [
                      ['questions', AI_MESSAGES.questions, usage?.totalQuestions],
                      ['inserted', AI_MESSAGES.inserted, usage?.totalInserted],
                      ['proposed', AI_MESSAGES.proposed, usage?.actionsProposed],
                      ['approved', AI_MESSAGES.approved, usage?.actionsApproved],
                    ] as const
                  ).map(([key, label, value]) => (
                    <TableRow key={key}>
                      <TableCell>{intl.formatMessage(label)}</TableCell>
                      <TableCell className="text-end tabular-nums">
                        {typeof value === 'number' ? formatNumber(value) : '-'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
