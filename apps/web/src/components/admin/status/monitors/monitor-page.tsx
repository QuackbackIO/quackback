/**
 * One monitor's page, top to bottom: the header (state and how long, one
 * summary line, Test now with its result opening under the button, Pause or
 * Resume, and Edit as the one primary action), the incident line, uptime
 * and last-check tiles, the response-time chart, the Downtimes table and a
 * summary of the settings. A Heartbeat monitor shows its ping URL masked,
 * with a way to issue a new one.
 */
import { useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useIntl, type IntlShape } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Written } from '@/components/shared/written'
import { Skeleton } from '@/components/ui/skeleton'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { PageHeader } from '@/components/shared/page-header'
import { EmptyState } from '@/components/shared/empty-state'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { useLocalDateFormatter, type LocalDateFormatter } from '@/components/ui/local-date'
import { QuestionMarkCircleIcon } from '@heroicons/react/24/outline'
import { cn } from '@/lib/shared/utils'
import { toastError } from '@/lib/client/error-notice'
import {
  statusComponentQueries,
  statusMonitorQueries,
  type StatusComponentAdmin,
  type StatusMonitorDetail,
} from '@/lib/client/queries/status'
import {
  useRotateHeartbeatPingUrl,
  useRotateInboundWebhookUrl,
  useSetStatusMonitorPaused,
  useTestStatusMonitorNow,
} from '@/lib/client/mutations/status'
import { componentStatusLabel } from '../status-admin-colors'
import { StatusNoAccess, useStatusAccess } from '../status-access'
import { incidentWaitsOnSomeone, MonitorIncidentLine } from './monitor-incident-line'
import {
  MonitorStatePill,
  durationLabel,
  failedLine,
  latencyLabel,
  percentLabel,
  typeLabel,
} from './monitor-labels'
import { downtimeOutcome, isHttpCheck, isProbed, testInputFromStored } from './monitor-model'
import { PingUrlDialog } from './monitor-ping-url'
import { MonitorResponseChart } from './monitor-response-chart'
import { MonitorLocationRows } from './monitor-location-rows'
import { TestNowResult } from './monitor-test-now'
import { alertRecipientsSummary, useAlertTeammates } from './monitor-alert-recipients'
import { StatusCard as Card, StatusTile as Tile } from '../status-cards'
import { dotLine, writtenName } from '../written-parts'
import { rootCauseText } from '../root-cause-text'

const DAY_MS = 86_400_000
const TIME: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' }
const WHEN: Intl.DateTimeFormatOptions = {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
}

export function MonitorPage({ monitorId }: { monitorId: string }) {
  const access = useStatusAccess()
  if (!access.canManage) return <StatusNoAccess view="monitors" />
  return <MonitorPageBody monitorId={monitorId} />
}

function findComponent(
  data:
    | {
        groups: Array<{ id: string; name: string; components: StatusComponentAdmin[] }>
        ungrouped: StatusComponentAdmin[]
      }
    | undefined,
  id: string
) {
  if (!data) return { component: null, groupName: null }
  for (const g of data.groups) {
    const component = g.components.find((c) => c.id === id)
    if (component) return { component, groupName: g.name }
  }
  return { component: data.ungrouped.find((c) => c.id === id) ?? null, groupName: null }
}

function MonitorPageBody({ monitorId }: { monitorId: string }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const components = useQuery(statusComponentQueries.list())
  const detailQuery = useQuery(statusMonitorQueries.detail(monitorId))
  const setPaused = useSetStatusMonitorPaused()
  const testNow = useTestStatusMonitorNow()
  const rotatePing = useRotateHeartbeatPingUrl()
  const rotateWebhook = useRotateInboundWebhookUrl()
  const teammates = useAlertTeammates()
  const [confirmRotate, setConfirmRotate] = useState(false)
  const [pingUrl, setPingUrl] = useState<string | null>(null)
  const [testOpen, setTestOpen] = useState(false)
  const testButton = useRef<HTMLButtonElement>(null)

  const { component, groupName } = findComponent(components.data, monitorId)
  const detail = detailQuery.data

  if (components.isLoading || detailQuery.isLoading) {
    return (
      <div className="max-w-5xl w-full p-6 space-y-3">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    )
  }
  if (!component || !detail) return <MonitorNotFound />

  const now = Date.now()
  const { health } = detail
  const paused = health.state === 'paused'
  const probed = isProbed(component.checkType)
  const http = isHttpCheck(component.checkType)
  const check = component.checkConfig
  // A push-checked monitor's URL: a Heartbeat's ping URL, an Inbound alert's webhook URL.
  const pushKind =
    component.checkType === 'heartbeat'
      ? ('ping' as const)
      : component.checkType === 'inbound'
        ? ('webhook' as const)
        : null
  const maskedPushUrl = pushKind === 'ping' ? detail.maskedPingUrl : detail.maskedWebhookUrl
  const rotate = pushKind === 'webhook' ? rotateWebhook : rotatePing

  const runTest = () => {
    const input = check ? testInputFromStored(component.checkType, check) : null
    if (!input) return
    testNow.mutate(
      { ...input, monitorId: component.id },
      {
        onSuccess: () => setTestOpen(true),
        onError: (error) => toastError(error, failedLine(intl)),
      }
    )
  }
  const togglePause = () =>
    setPaused
      .mutateAsync({ id: component.id, paused: !paused })
      .catch((error) => toastError(error, failedLine(intl)))

  return (
    <div className="max-w-5xl w-full flex flex-col gap-4 px-6 pt-4 pb-10">
      <PageHeader
        title={component.name}
        writtenTitle
        crumbs={[
          {
            label: intl.formatMessage({
              id: 'admin.status.monitors.title',
              defaultMessage: 'Monitors',
            }),
            to: '/admin/status/monitors',
          },
          ...(groupName ? [{ label: groupName, written: true }] : []),
        ]}
        badge={<MonitorStatePill state={health.state} since={health.since} now={now} />}
        description={summaryLine(intl, formatDate, component, detail, groupName)}
        actions={
          <>
            {probed && (
              <Popover open={testOpen && !!testNow.data} onOpenChange={setTestOpen}>
                <PopoverAnchor className="inline-flex">
                  <Button
                    ref={testButton}
                    variant="outline"
                    size="sm"
                    onClick={runTest}
                    disabled={testNow.isPending}
                  >
                    {intl.formatMessage({
                      id: 'admin.status.monitors.testNow',
                      defaultMessage: 'Test now',
                    })}
                  </Button>
                </PopoverAnchor>
                {/* The result takes focus when it opens, is read out, and gives focus back to Test now. */}
                <PopoverContent
                  align="end"
                  finalFocus={testButton}
                  aria-label={intl.formatMessage({
                    id: 'admin.status.monitors.testNow',
                    defaultMessage: 'Test now',
                  })}
                  className="w-auto max-w-80 p-3"
                >
                  <div role="status" aria-live="polite">
                    <TestNowResult response={testNow.data} />
                  </div>
                </PopoverContent>
              </Popover>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => void togglePause()}
              disabled={setPaused.isPending}
            >
              {paused
                ? intl.formatMessage({
                    id: 'admin.status.monitors.resume',
                    defaultMessage: 'Resume',
                  })
                : intl.formatMessage({
                    id: 'admin.status.monitors.pause',
                    defaultMessage: 'Pause',
                  })}
            </Button>
            <Button size="sm" asChild>
              <Link
                to="/admin/status/monitors/$monitorId/edit"
                params={{ monitorId: component.id }}
              >
                {intl.formatMessage({ id: 'admin.status.monitors.edit', defaultMessage: 'Edit' })}
              </Link>
            </Button>
          </>
        }
      />

      {health.openDowntime && (
        <MonitorIncidentLine
          downtime={health.openDowntime}
          hidden={component.visibility === 'hidden'}
          now={now}
          className={cn(
            'rounded-lg border px-4 py-2.5',
            // Only an incident still waiting on someone gets the amber box.
            incidentWaitsOnSomeone(health.openDowntime, component.visibility === 'hidden')
              ? 'border-warning/40 bg-warning/5'
              : 'border-border/60'
          )}
        />
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Tile
          label={intl.formatMessage({
            id: 'admin.status.monitors.page.uptime24h',
            defaultMessage: 'Uptime, 24h',
          })}
          value={percentLabel(intl, detail.uptime.d1)}
          sub={downIn24h(intl, detail, now)}
        />
        <Tile
          label={intl.formatMessage({
            id: 'admin.status.monitors.page.uptime7d',
            defaultMessage: 'Uptime, 7 days',
          })}
          value={percentLabel(intl, detail.uptime.d7)}
        />
        <Tile
          label={intl.formatMessage({
            id: 'admin.status.monitors.page.uptime30d',
            defaultMessage: 'Uptime, 30 days',
          })}
          value={percentLabel(intl, detail.uptime.d30)}
        />
        <Tile
          label={intl.formatMessage({
            id: 'admin.status.monitors.page.avgResponse',
            defaultMessage: 'Avg response, 24h',
          })}
          value={probed ? latencyLabel(intl, detail.avgLatency24h) : ''}
        />
        {/* Five tiles: the last takes a whole row on two columns rather than half of one. */}
        <div className="col-span-2 grid min-w-0 grid-cols-1 md:col-span-1">
          {component.checkType === 'heartbeat' ? (
            <Tile
              label={intl.formatMessage({
                id: 'admin.status.monitors.page.lastPing',
                defaultMessage: 'Last ping',
              })}
              value={health.lastPingAt ? formatDate(new Date(health.lastPingAt), TIME) : ''}
            />
          ) : component.checkType === 'inbound' ? (
            <Tile
              label={intl.formatMessage({
                id: 'admin.status.monitors.page.lastAlert',
                defaultMessage: 'Last alert',
              })}
              value={health.lastAlertAt ? formatDate(new Date(health.lastAlertAt), TIME) : ''}
            />
          ) : (
            <Tile
              label={intl.formatMessage({
                id: 'admin.status.monitors.page.lastCheck',
                defaultMessage: 'Last check',
              })}
              value={health.lastCheckedAt ? formatDate(new Date(health.lastCheckedAt), TIME) : ''}
              sub={
                health.lastCheckedAt
                  ? dotLine([
                      health.state === 'down' && health.lastError
                        ? rootCauseText(intl, health.lastError)
                        : null,
                      latencyLabel(intl, health.lastLatencyMs),
                    ])
                  : null
              }
              alert={health.state === 'down'}
            />
          )}
        </div>
      </div>

      {detail.locations && <MonitorLocationRows locations={detail.locations} />}

      {probed && (
        <Card
          title={intl.formatMessage({
            id: 'admin.status.monitors.page.responseTime',
            defaultMessage: 'Response time',
          })}
          aside={intl.formatMessage({
            id: 'admin.status.monitors.page.responseAside',
            defaultMessage: 'Last 24 hours · hourly average',
          })}
        >
          <MonitorResponseChart detail={detail} now={now} />
        </Card>
      )}

      <Card
        title={intl.formatMessage({
          id: 'admin.status.monitors.page.downtimes',
          defaultMessage: 'Downtimes',
        })}
        aside={intl.formatMessage(
          {
            id: 'admin.status.monitors.page.downtimesAside',
            defaultMessage: 'Last 30 days · {count}',
          },
          { count: detail.downtimes.length }
        )}
        flush
      >
        {detail.downtimes.length === 0 ? (
          <p className="px-4 py-5 text-sm text-muted-foreground">
            {intl.formatMessage({
              id: 'admin.status.monitors.page.noDowntimes',
              defaultMessage: 'No downtime in the last 30 days',
            })}
          </p>
        ) : (
          <ul className="divide-y divide-border/50">
            {detail.downtimes.map((d) => (
              <DowntimeRow key={d.id} downtime={d} now={now} formatDate={formatDate} />
            ))}
          </ul>
        )}
      </Card>

      <Card
        title={intl.formatMessage({
          id: 'admin.status.monitors.page.settings',
          defaultMessage: 'Settings',
        })}
      >
        <div className="grid gap-6 md:grid-cols-2">
          <SettingsList
            heading={intl.formatMessage({
              id: 'admin.status.monitors.page.check',
              defaultMessage: 'Check',
            })}
            rows={[
              http && check?.url
                ? [
                    intl.formatMessage({
                      id: 'admin.status.monitors.form.url',
                      defaultMessage: 'URL',
                    }),
                    check.url,
                  ]
                : null,
              ...targetRows(intl, component.checkType, check),
              ...inboundRows(intl, component.inboundAlert),
              [
                intl.formatMessage({
                  id: 'admin.status.monitors.page.type',
                  defaultMessage: 'Type',
                }),
                [
                  typeLabel(intl, component.checkType),
                  http ? (check?.method ?? 'GET') : null,
                  http
                    ? intl.formatMessage(
                        {
                          id: 'admin.status.monitors.page.expects',
                          defaultMessage: 'expects {codes}',
                        },
                        { codes: (check?.expectedStatus ?? ['2xx']).join(', ') }
                      )
                    : null,
                ]
                  .filter(Boolean)
                  .join(', '),
              ],
              check?.keyword
                ? [
                    intl.formatMessage({
                      id: 'admin.status.monitors.form.keyword',
                      defaultMessage: 'Keyword',
                    }),
                    check.keyword.text,
                  ]
                : null,
              component.intervalSeconds
                ? [
                    intl.formatMessage({
                      id: 'admin.status.monitors.form.interval',
                      defaultMessage: 'Monitoring interval',
                    }),
                    intervalText(intl, component.intervalSeconds),
                  ]
                : null,
              probed
                ? [
                    intl.formatMessage({
                      id: 'admin.status.monitors.form.timeout',
                      defaultMessage: 'Timeout',
                    }),
                    durationLabel(intl, check?.timeoutMs ?? 10_000),
                  ]
                : null,
              http || (component.checkType === 'port' && check?.tls)
                ? [
                    intl.formatMessage({
                      id: 'admin.status.monitors.page.certificate',
                      defaultMessage: 'Certificate',
                    }),
                    check?.certExpiryWarnDays?.length
                      ? intl.formatMessage(
                          {
                            id: 'admin.status.monitors.page.certWarns',
                            defaultMessage: 'Warns {days} days ahead',
                          },
                          { days: intl.formatList(check.certExpiryWarnDays.map(String)) }
                        )
                      : intl.formatMessage({
                          id: 'admin.status.monitors.page.off',
                          defaultMessage: 'Off',
                        }),
                  ]
                : null,
              [
                intl.formatMessage({
                  id: 'admin.status.monitors.form.downAlerts',
                  defaultMessage: 'Down alerts',
                }),
                alertRecipientsSummary(intl, component.downAlertRecipients, teammates),
              ],
              [
                intl.formatMessage({
                  id: 'admin.status.monitors.form.upAlerts',
                  defaultMessage: 'Up alerts',
                }),
                alertRecipientsSummary(intl, component.upAlertRecipients, teammates),
              ],
              component.graceSeconds
                ? [
                    intl.formatMessage({
                      id: 'admin.status.monitors.form.grace',
                      defaultMessage: 'Grace period',
                    }),
                    durationLabel(intl, component.graceSeconds * 1000),
                  ]
                : null,
            ]}
          />
          <SettingsList
            heading={intl.formatMessage({
              id: 'admin.status.monitors.form.statusPage',
              defaultMessage: 'On the status page',
            })}
            rows={
              component.visibility === 'hidden'
                ? [
                    [
                      intl.formatMessage({
                        id: 'admin.status.monitors.form.visibility',
                        defaultMessage: 'Visibility',
                      }),
                      intl.formatMessage({
                        id: 'admin.status.monitors.form.hiddenLine',
                        defaultMessage: 'Hidden: alerts only, never on the status page',
                      }),
                    ],
                  ]
                : [
                    [
                      intl.formatMessage({
                        id: 'admin.status.monitors.page.shownAs',
                        defaultMessage: 'Shown as',
                      }),
                      component.publicName ?? component.name,
                      true,
                    ],
                    [
                      intl.formatMessage({
                        id: 'admin.status.monitors.form.group',
                        defaultMessage: 'Group',
                      }),
                      groupName ??
                        intl.formatMessage({
                          id: 'admin.status.monitors.group.none',
                          defaultMessage: 'Not in a group',
                        }),
                    ],
                    [
                      intl.formatMessage({
                        id: 'admin.status.monitors.form.visibility',
                        defaultMessage: 'Visibility',
                      }),
                      component.visibility === 'segments'
                        ? intl.formatMessage({
                            id: 'admin.status.monitors.form.segments',
                            defaultMessage: 'Segments',
                          })
                        : intl.formatMessage({
                            id: 'admin.status.monitors.form.everyone',
                            defaultMessage: 'Everyone',
                          }),
                    ],
                    [
                      intl.formatMessage({
                        id: 'admin.status.monitors.page.whenDown',
                        defaultMessage: 'When down',
                      }),
                      componentStatusLabel(intl, component.downStatus),
                    ],
                    [
                      intl.formatMessage({
                        id: 'admin.status.monitors.page.publish',
                        defaultMessage: 'Publish',
                      }),
                      publishText(intl, component),
                    ],
                    probed
                      ? [
                          intl.formatMessage({
                            id: 'admin.status.monitors.page.responseTime',
                            defaultMessage: 'Response time',
                          }),
                          component.showResponseTime
                            ? intl.formatMessage({
                                id: 'admin.status.monitors.page.responseTimeShown',
                                defaultMessage: 'Shown on the status page',
                              })
                            : intl.formatMessage({
                                id: 'admin.status.monitors.page.off',
                                defaultMessage: 'Off',
                              }),
                        ]
                      : null,
                  ]
            }
          />
        </div>
        {pushKind && maskedPushUrl && (
          <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border/50 pt-4 text-sm">
            <span className="text-muted-foreground">
              {pushKind === 'webhook'
                ? intl.formatMessage({
                    id: 'admin.status.monitors.inbound.webhookUrl',
                    defaultMessage: 'Webhook URL',
                  })
                : intl.formatMessage({
                    id: 'admin.status.monitors.ping.title',
                    defaultMessage: 'Ping URL',
                  })}
            </span>
            <code className="truncate rounded bg-muted px-1.5 py-0.5 text-xs">{maskedPushUrl}</code>
            <Button
              variant="outline"
              size="sm"
              className="ms-auto"
              onClick={() => setConfirmRotate(true)}
            >
              {pushKind === 'webhook'
                ? intl.formatMessage({
                    id: 'admin.status.monitors.inbound.rotate',
                    defaultMessage: 'New webhook URL',
                  })
                : intl.formatMessage({
                    id: 'admin.status.monitors.ping.rotate',
                    defaultMessage: 'New ping URL',
                  })}
            </Button>
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={confirmRotate}
        onOpenChange={setConfirmRotate}
        title={
          pushKind === 'webhook'
            ? intl.formatMessage({
                id: 'admin.status.monitors.inbound.rotateTitle',
                defaultMessage: 'Issue a new webhook URL?',
              })
            : intl.formatMessage({
                id: 'admin.status.monitors.ping.rotateTitle',
                defaultMessage: 'Issue a new ping URL?',
              })
        }
        description={
          pushKind === 'webhook'
            ? intl.formatMessage({
                id: 'admin.status.monitors.inbound.rotateDescription',
                defaultMessage:
                  'The current URL stops working at once. Update your monitoring tool with the new one.',
              })
            : intl.formatMessage({
                id: 'admin.status.monitors.ping.rotateDescription',
                defaultMessage:
                  'The current URL stops working at once. Update your job with the new one.',
              })
        }
        confirmLabel={
          pushKind === 'webhook'
            ? intl.formatMessage({
                id: 'admin.status.monitors.inbound.rotate',
                defaultMessage: 'New webhook URL',
              })
            : intl.formatMessage({
                id: 'admin.status.monitors.ping.rotate',
                defaultMessage: 'New ping URL',
              })
        }
        isPending={rotate.isPending}
        onConfirm={async () => {
          try {
            const row = await rotate.mutateAsync(component.id)
            setPingUrl('webhookUrl' in row ? row.webhookUrl : (row.pingUrl ?? null))
          } catch (error) {
            toastError(error, failedLine(intl))
          } finally {
            setConfirmRotate(false)
          }
        }}
      />
      <PingUrlDialog url={pingUrl} kind={pushKind ?? 'ping'} onClose={() => setPingUrl(null)} />
    </div>
  )
}

/** What an Inbound alert monitor reads from an alert, as rows of the Check list. */
function inboundRows(
  intl: IntlShape,
  mapping: StatusComponentAdmin['inboundAlert']
): Array<[string, string]> {
  if (!mapping) return []
  return [
    [
      intl.formatMessage({
        id: 'admin.status.monitors.inbound.statePath',
        defaultMessage: 'State field',
      }),
      mapping.statePath,
    ],
    [
      intl.formatMessage({
        id: 'admin.status.monitors.inbound.downValues',
        defaultMessage: 'Down when it is',
      }),
      mapping.downValues.join(', '),
    ],
    [
      intl.formatMessage({
        id: 'admin.status.monitors.inbound.upValues',
        defaultMessage: 'Up when it is',
      }),
      mapping.upValues.join(', '),
    ],
  ]
}

/** What a Port or DNS monitor checks, as rows of the Check list. */
function targetRows(
  intl: IntlShape,
  type: StatusComponentAdmin['checkType'],
  check: StatusComponentAdmin['checkConfig']
): Array<[string, string] | null> {
  if (!check?.host) return []
  if (type === 'port') {
    return [
      [
        intl.formatMessage({ id: 'admin.status.monitors.form.host', defaultMessage: 'Host' }),
        [`${check.host}:${check.port ?? ''}`, check.tls ? 'TLS' : null].filter(Boolean).join(', '),
      ],
    ]
  }
  if (type !== 'dns') return []
  const answer = check.expectedAnswer
  return [
    [
      intl.formatMessage({
        id: 'admin.status.monitors.form.dnsName',
        defaultMessage: 'Domain name',
      }),
      `${check.recordType ?? 'A'} ${check.host}`,
    ],
    [
      intl.formatMessage({
        id: 'admin.status.monitors.form.dnsServer',
        defaultMessage: 'DNS server',
      }),
      check.resolver ||
        intl.formatMessage({
          id: 'admin.status.monitors.form.dnsServerDefault',
          defaultMessage: "This server's resolver",
        }),
    ],
    answer
      ? [
          intl.formatMessage({
            id: 'admin.status.monitors.form.dnsAnswer',
            defaultMessage: 'Expected answer',
          }),
          answer.mode === 'equals'
            ? intl.formatMessage(
                { id: 'admin.status.monitors.page.answerIs', defaultMessage: 'is “{value}”' },
                { value: answer.value }
              )
            : intl.formatMessage(
                {
                  id: 'admin.status.monitors.page.answerContains',
                  defaultMessage: 'contains “{value}”',
                },
                { value: answer.value }
              ),
        ]
      : null,
  ]
}

function intervalText(intl: IntlShape, seconds: number): string {
  return intl.formatMessage(
    { id: 'admin.status.monitors.form.every', defaultMessage: 'Every {duration}' },
    { duration: durationLabel(intl, seconds * 1000) }
  )
}

function publishText(intl: IntlShape, c: StatusComponentAdmin): string {
  if (c.checkType === 'manual') {
    return intl.formatMessage({
      id: 'admin.status.monitors.row.setByHand',
      defaultMessage: 'status set by hand',
    })
  }
  return c.publishMode === 'post_automatically'
    ? intl.formatMessage({
        id: 'admin.status.monitors.form.postAuto',
        defaultMessage: 'Post automatically',
      })
    : intl.formatMessage(
        {
          id: 'admin.status.monitors.page.confirmFirst',
          defaultMessage: 'Confirm first, posts after {minutes} min',
        },
        { minutes: c.escalationMinutes }
      )
}

/** "HTTP 503 since 09:41 · Shown as Checkout API in Checkout · Confirm first". */
function summaryLine(
  intl: IntlShape,
  formatDate: LocalDateFormatter,
  c: StatusComponentAdmin,
  detail: StatusMonitorDetail,
  groupName: string | null
): ReactNode {
  const { health } = detail
  const cause =
    health.state === 'down' ? (health.openDowntime?.rootCause ?? health.lastError) : null
  const parts = [
    cause && health.openDowntime
      ? intl.formatMessage(
          { id: 'admin.status.monitors.page.causeSince', defaultMessage: '{cause} since {time}' },
          {
            cause: rootCauseText(intl, cause),
            time: formatDate(new Date(health.openDowntime.startedAt), TIME),
          }
        )
      : null,
    c.visibility === 'hidden'
      ? intl.formatMessage({ id: 'admin.status.monitors.row.hidden', defaultMessage: 'Hidden' })
      : groupName
        ? intl.formatMessage(
            {
              id: 'admin.status.monitors.page.shownAsIn',
              defaultMessage: 'Shown as {name} in {group}',
            },
            { name: writtenName(c.publicName ?? c.name), group: writtenName(groupName) }
          )
        : intl.formatMessage(
            { id: 'admin.status.monitors.row.shownAs', defaultMessage: 'Shown as {name}' },
            { name: writtenName(c.publicName ?? c.name) }
          ),
    c.visibility === 'hidden'
      ? null
      : c.publishMode === 'post_automatically'
        ? intl.formatMessage({
            id: 'admin.status.monitors.form.postAuto',
            defaultMessage: 'Post automatically',
          })
        : intl.formatMessage({
            id: 'admin.status.monitors.form.confirmFirst',
            defaultMessage: 'Confirm first',
          }),
  ]
  return dotLine(parts)
}

/** "23 min down" over the last 24 hours, or nothing. */
function downIn24h(intl: IntlShape, detail: StatusMonitorDetail, now: number): string | null {
  const from = now - DAY_MS
  let ms = 0
  for (const d of detail.downtimes) {
    if (d.state === 'dismissed') continue
    const start = Math.max(new Date(d.startedAt).getTime(), from)
    const end = d.endedAt ? new Date(d.endedAt).getTime() : now
    if (end > start) ms += end - start
  }
  if (ms === 0) return null
  return intl.formatMessage(
    { id: 'admin.status.monitors.page.downFor', defaultMessage: '{duration} down' },
    { duration: durationLabel(intl, ms) }
  )
}

function SettingsList({
  heading,
  rows,
}: {
  heading: string
  /** Each row's label and value; a third `true` marks a value the workspace wrote (a name). */
  rows: Array<[string, string] | [string, string, true] | null>
}) {
  return (
    <div>
      <h3 className="mb-2 text-xs font-medium">{heading}</h3>
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5 text-sm">
        {rows
          .filter((r) => r !== null)
          .map(([k, v, written]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-words">{written ? <Written>{v}</Written> : v}</dd>
            </div>
          ))}
      </dl>
    </div>
  )
}

function DowntimeRow({
  downtime: d,
  now,
  formatDate,
}: {
  downtime: StatusMonitorDetail['downtimes'][number]
  now: number
  formatDate: LocalDateFormatter
}) {
  const intl = useIntl()
  const navigate = useNavigate()
  const outcome = downtimeOutcome(d)
  const ongoing = d.endedAt === null
  const lasted = durationLabel(
    intl,
    (d.endedAt ? new Date(d.endedAt).getTime() : now) - new Date(d.startedAt).getTime()
  )
  const headline = (() => {
    switch (outcome) {
      case 'ongoing_not_posted':
        return intl.formatMessage({
          id: 'admin.status.monitors.outcome.notPosted',
          defaultMessage: 'Not posted',
        })
      case 'ongoing_posted':
      case 'posted':
        return intl.formatMessage({
          id: 'admin.status.monitors.outcome.posted',
          defaultMessage: 'Posted',
        })
      case 'dismissed':
        return d.dismissedByName
          ? intl.formatMessage(
              {
                id: 'admin.status.monitors.outcome.dismissedBy',
                defaultMessage: 'Dismissed as Not an outage by {name}',
              },
              { name: writtenName(d.dismissedByName) }
            )
          : intl.formatMessage({
              id: 'admin.status.monitors.outcome.dismissed',
              defaultMessage: 'Dismissed as Not an outage',
            })
      case 'recovered':
        return intl.formatMessage({
          id: 'admin.status.monitors.outcome.recovered',
          defaultMessage: 'Recovered on its own, not posted',
        })
      case 'check_changed':
        return intl.formatMessage({
          id: 'admin.status.monitors.outcome.checkChanged',
          defaultMessage: 'Ended when the check changed',
        })
      case 'paused':
        return intl.formatMessage({
          id: 'admin.status.monitors.outcome.paused',
          defaultMessage: 'Ended when paused',
        })
      case 'deleted':
        return intl.formatMessage({
          id: 'admin.status.monitors.outcome.deleted',
          defaultMessage: 'Ended when deleted',
        })
    }
  })()
  const detailLine = dotLine([
    d.rootCause && rootCauseText(intl, d.rootCause),
    d.snoozedUntil && d.snoozedByName
      ? intl.formatMessage(
          {
            id: 'admin.status.monitors.outcome.snoozedBy',
            defaultMessage: 'snoozed by {name} until {time}',
          },
          { name: writtenName(d.snoozedByName), time: formatDate(new Date(d.snoozedUntil), TIME) }
        )
      : null,
  ])

  return (
    <li
      data-downtime-row=""
      className="grid grid-cols-[1fr_auto] md:grid-cols-[10rem_7rem_1fr_auto] items-start gap-x-4 gap-y-1 px-4 py-3 text-sm"
    >
      <span className="flex items-center gap-2">
        {ongoing && <span aria-hidden="true" className="size-1.5 rounded-full bg-destructive" />}
        {formatDate(new Date(d.startedAt), WHEN)}
      </span>
      <span className="text-muted-foreground md:text-foreground">
        {ongoing
          ? intl.formatMessage(
              {
                id: 'admin.status.monitors.outcome.ongoing',
                defaultMessage: '{duration}, ongoing',
              },
              { duration: lasted }
            )
          : lasted}
      </span>
      <span className="col-span-2 md:col-span-1 min-w-0">
        <span className="block">{headline}</span>
        {detailLine && (
          <span className="block truncate text-xs text-muted-foreground">{detailLine}</span>
        )}
      </span>
      <span className="col-span-2 md:col-span-1 text-end">
        {d.incidentId && (
          <button
            type="button"
            className="text-xs font-medium underline-offset-2 hover:underline"
            onClick={() =>
              void navigate({
                to: '/admin/status/incidents/$incidentId',
                params: { incidentId: d.incidentId! },
              })
            }
          >
            {intl.formatMessage({
              id: 'admin.status.monitors.outcome.open',
              defaultMessage: 'Open',
            })}
          </button>
        )}
      </span>
    </li>
  )
}

/** The page for a monitor id that names no monitor. */
export function MonitorNotFound() {
  const intl = useIntl()
  return (
    <EmptyState
      icon={QuestionMarkCircleIcon}
      title={intl.formatMessage({
        id: 'admin.status.monitors.page.notFound',
        defaultMessage: 'This monitor does not exist',
      })}
      action={
        <Button variant="outline" size="sm" asChild>
          <Link to="/admin/status/monitors">
            {intl.formatMessage({
              id: 'admin.status.monitors.page.back',
              defaultMessage: 'All monitors',
            })}
          </Link>
        </Button>
      }
      className="flex-1"
    />
  )
}
