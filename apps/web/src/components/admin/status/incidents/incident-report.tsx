/**
 * A posted incident's report: the public title with its lifecycle pill, tabs
 * Report and Comments, and Add update (the incident editor). The summary
 * (Duration, Detected, Posted, Root cause), one timeline of public updates
 * with the monitor's internal events as quiet lines between them, the
 * affected monitors, and Check details (collapsed) for people who manage the
 * status page. A manually reported incident has no monitor side, so its
 * Detected and Root cause stay blank.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { LockClosedIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { CollapsibleSection } from '@/components/ui/collapsible'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import { PageHeader } from '@/components/shared/page-header'
import { Written } from '@/components/shared/written'
import { cn } from '@/lib/shared/utils'
import {
  statusDowntimeQueries,
  statusIncidentQueries,
  type StatusIncidentAdminDetail,
  type StatusReportDowntime,
} from '@/lib/client/queries/status'
import { LifecycleBadge } from '../status-incident-fields'
import {
  componentStatusLabel,
  impactLabel,
  type StatusIncidentLifecycle,
} from '../status-admin-colors'
import { useStatusAccess } from '../status-access'
import { StatusCard, StatusTile } from '../status-cards'
import { durationLabel } from '../monitors/monitor-labels'
import { TIME, activityLabel } from './incident-labels'
import { reportTimeline, useNow, type ReportEntry } from './incident-model'
import { IncidentNotFound, IncidentPageSkeleton } from './incident-empty'
import { LinkedConversations } from './linked-conversations'
import { statusLinkQueries } from '@/lib/client/queries/status-links'
import { dotLine, writtenName } from '../written-parts'
import { rootCauseText } from '../root-cause-text'

export function IncidentReport({ incidentId }: { incidentId: string }) {
  const incident = useQuery(statusIncidentQueries.detail(incidentId))
  const report = useQuery(statusDowntimeQueries.report(incidentId))
  if (incident.isLoading || report.isLoading) return <IncidentPageSkeleton />
  if (!incident.data) return <IncidentNotFound />
  return (
    <ReportBody
      incident={incident.data}
      downtimes={report.data?.downtimes ?? []}
      authorNames={report.data?.authorNames ?? {}}
    />
  )
}

function ReportBody({
  incident,
  downtimes,
  authorNames,
}: {
  incident: StatusIncidentAdminDetail
  downtimes: StatusReportDowntime[]
  authorNames: Record<string, string>
}) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const navigate = useNavigate()
  const access = useStatusAccess()
  const now = useNow(60_000)
  const [tab, setTab] = useState<'report' | 'comments'>('report')
  const { data: links } = useQuery(statusLinkQueries.incident(incident.id))

  const first = downtimes[0] ?? null
  const startMs = Date.parse(incident.startedAt)
  const endMs = incident.resolvedAt ? Date.parse(incident.resolvedAt) : now
  const postedAt = first?.postedAt ?? incident.createdAt
  const postedMs = Date.parse(postedAt)
  const datedFrom = postedMs - startMs >= 60_000
  const samples = downtimes.filter((d) => d.sample?.url)

  const description = [
    first?.monitorName,
    impactLabel(intl, incident.impact),
    datedFrom
      ? intl.formatMessage(
          {
            id: 'admin.status.incidents.reportPostedDated',
            defaultMessage: 'posted {posted}, dated from {started}',
          },
          {
            posted: formatDate(new Date(postedMs), TIME),
            started: formatDate(new Date(startMs), TIME),
          }
        )
      : intl.formatMessage(
          { id: 'admin.status.incidents.reportPosted', defaultMessage: 'posted {posted}' },
          { posted: formatDate(new Date(postedMs), TIME) }
        ),
    durationLabel(intl, endMs - startMs),
  ]
    .filter(Boolean)
    .join(' · ')

  const tabs = [
    {
      key: 'report' as const,
      label: intl.formatMessage({
        id: 'admin.status.incidents.tabReport',
        defaultMessage: 'Report',
      }),
    },
    {
      key: 'comments' as const,
      label: intl.formatMessage({
        id: 'admin.status.incidents.tabComments',
        defaultMessage: 'Comments',
      }),
    },
  ]

  return (
    <div className="max-w-5xl w-full flex flex-col gap-4 px-6 pt-4 pb-10">
      <PageHeader
        title={incident.title}
        writtenTitle
        crumbs={[
          {
            label: intl.formatMessage({
              id: 'admin.status.nav.incidents',
              defaultMessage: 'Incidents',
            }),
            to: '/admin/status',
            search: { view: 'open' },
          },
          {
            label: intl.formatMessage({
              id: 'admin.status.incidents.past',
              defaultMessage: 'Past incidents',
            }),
            to: '/admin/status',
            search: { view: 'all' },
          },
        ]}
        badge={<LifecycleBadge status={incident.status as StatusIncidentLifecycle} />}
        description={description}
        actions={
          <Button
            size="sm"
            onClick={() =>
              void navigate({
                to: '.',
                search: (prev: Record<string, unknown>) => ({ ...prev, incident: incident.id }),
              })
            }
          >
            {intl.formatMessage({
              id: 'admin.status.incidents.addUpdate',
              defaultMessage: 'Add update',
            })}
          </Button>
        }
      />

      <div role="tablist" className="flex gap-4 border-b border-border/60 text-sm">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={cn(
              '-mb-px border-b-2 pb-2 transition-colors',
              tab === t.key
                ? 'border-foreground font-medium text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'comments' ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {intl.formatMessage({
            id: 'admin.status.incidents.noComments',
            defaultMessage: 'No comments on this incident.',
          })}
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <StatusTile
              label={intl.formatMessage({
                id: 'admin.status.incidents.summary.duration',
                defaultMessage: 'Duration',
              })}
              value={durationLabel(intl, endMs - startMs)}
              sub={
                incident.resolvedAt
                  ? intl.formatMessage(
                      {
                        id: 'admin.status.incidents.summary.range',
                        defaultMessage: '{from} to {to}',
                      },
                      {
                        from: formatDate(new Date(startMs), TIME),
                        to: formatDate(new Date(endMs), TIME),
                      }
                    )
                  : null
              }
            />
            <StatusTile
              label={intl.formatMessage({
                id: 'admin.status.incidents.summary.detected',
                defaultMessage: 'Detected',
              })}
              value={first ? formatDate(new Date(first.startedAt), TIME) : ''}
              sub={
                first?.confirmedAt
                  ? intl.formatMessage(
                      {
                        id: 'admin.status.incidents.summary.confirmedAt',
                        defaultMessage: 'confirmed {time}',
                      },
                      { time: formatDate(new Date(first.confirmedAt), TIME) }
                    )
                  : null
              }
            />
            <StatusTile
              label={intl.formatMessage({
                id: 'admin.status.incidents.summary.posted',
                defaultMessage: 'Posted',
              })}
              value={formatDate(new Date(postedMs), TIME)}
              sub={
                first?.autoPosted
                  ? intl.formatMessage({
                      id: 'admin.status.incidents.summary.autoPosted',
                      defaultMessage: 'auto-posted',
                    })
                  : first?.postedByName
                    ? intl.formatMessage(
                        { id: 'admin.status.incidents.summary.by', defaultMessage: 'by {name}' },
                        { name: writtenName(first.postedByName) }
                      )
                    : null
              }
            />
            <StatusTile
              label={intl.formatMessage({
                id: 'admin.status.incidents.rootCause',
                defaultMessage: 'Root cause',
              })}
              value={first?.rootCause ? rootCauseText(intl, first.rootCause) : ''}
            />
          </div>

          <StatusCard
            title={intl.formatMessage({
              id: 'admin.status.incidents.timeline',
              defaultMessage: 'Timeline',
            })}
            aside={intl.formatMessage({
              id: 'admin.status.incidents.timelineAside',
              defaultMessage: 'Public updates and internal events',
            })}
          >
            <Timeline entries={reportTimeline(incident, downtimes, authorNames, links)} />
          </StatusCard>

          <LinkedConversations targetId={incident.id} />

          <StatusCard
            title={intl.formatMessage({
              id: 'admin.status.incidents.affected',
              defaultMessage: 'Affected monitors',
            })}
          >
            <ul className="space-y-2 text-sm">
              {incident.affectedComponents.map((c) => {
                const own = downtimes.find((d) => d.componentId === c.componentId)
                return (
                  <li key={c.componentId} className="flex items-start justify-between gap-3">
                    <span>
                      <Written>{own?.monitorName ?? c.name}</Written>
                      <span className="block text-xs text-muted-foreground">
                        {dotLine([
                          own && own.publicName !== own.monitorName
                            ? intl.formatMessage(
                                {
                                  id: 'admin.status.monitors.row.shownAs',
                                  defaultMessage: 'Shown as {name}',
                                },
                                { name: writtenName(own.publicName) }
                              )
                            : null,
                          componentStatusLabel(intl, c.componentStatus),
                        ])}
                      </span>
                    </span>
                    {own && access.canManage && !own.monitorDeleted && (
                      <Link
                        to="/admin/status/monitors/$monitorId"
                        params={{ monitorId: own.componentId }}
                        className="text-xs font-medium underline underline-offset-2"
                      >
                        {intl.formatMessage({
                          id: 'admin.status.incidents.openMonitor',
                          defaultMessage: 'Open monitor',
                        })}
                      </Link>
                    )}
                  </li>
                )
              })}
            </ul>
          </StatusCard>

          {access.canManage && samples.length > 0 && (
            <section className="rounded-lg border border-border/60 bg-card">
              <CollapsibleSection
                title={intl.formatMessage({
                  id: 'admin.status.incidents.checkDetails',
                  defaultMessage: 'Check details',
                })}
                headerAction={
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <LockClosedIcon className="size-3.5" aria-hidden="true" />
                    {intl.formatMessage({
                      id: 'admin.status.incidents.checkDetailsWho',
                      defaultMessage: 'Visible to people who manage the status page',
                    })}
                  </span>
                }
              >
                <div className="space-y-3">
                  {samples.map((d) => (
                    <dl key={d.id} className="grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-2 text-xs">
                      <dt className="text-muted-foreground">
                        {intl.formatMessage({
                          id: 'admin.status.incidents.request',
                          defaultMessage: 'Request',
                        })}
                      </dt>
                      <dd>
                        <pre className="overflow-x-auto rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-[11px] whitespace-pre-wrap break-all">
                          {`${d.sample!.method} ${d.sample!.url}`}
                        </pre>
                      </dd>
                      <dt className="text-muted-foreground">
                        {intl.formatMessage({
                          id: 'admin.status.incidents.response',
                          defaultMessage: 'Response',
                        })}
                      </dt>
                      <dd>
                        <pre className="overflow-x-auto rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-[11px] whitespace-pre-wrap break-all">
                          {[
                            d.sample!.statusLine,
                            ...Object.entries(d.sample!.headers ?? {}).map(
                              ([k, v]) => `${k}: ${v}`
                            ),
                            d.sample!.bodyExcerpt,
                          ]
                            .filter(Boolean)
                            .join('\n')}
                        </pre>
                      </dd>
                    </dl>
                  ))}
                </div>
              </CollapsibleSection>
            </section>
          )}
        </>
      )}
    </div>
  )
}

function Timeline({ entries }: { entries: ReportEntry[] }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  return (
    <ol className="space-y-2.5 text-sm">
      {entries.map((e, i) =>
        e.type === 'internal' ? (
          <li key={i} data-timeline="internal" className="flex gap-3 text-muted-foreground">
            <span className="w-16 shrink-0 whitespace-nowrap text-xs tabular-nums leading-5">
              {formatDate(new Date(e.at), TIME)}
            </span>
            <span
              aria-hidden="true"
              className={cn(
                'mt-2 size-1.5 shrink-0 rounded-full',
                e.entry.kind === 'went_down'
                  ? 'bg-destructive'
                  : e.entry.kind === 'ended' && e.entry.reason === 'recovered'
                    ? 'bg-success'
                    : 'bg-muted-foreground/50'
              )}
            />
            <span className="text-[13px]">{activityLabel(intl, formatDate, e.entry)}</span>
          </li>
        ) : (
          <li key={i} data-timeline="public" className="flex gap-3">
            <span className="w-16 shrink-0 whitespace-nowrap text-xs font-medium tabular-nums leading-5">
              {formatDate(new Date(e.at), TIME)}
            </span>
            <span
              aria-hidden="true"
              className="mt-1.5 size-2.5 shrink-0 rounded-full bg-foreground"
            />
            <div className="min-w-0 flex-1 rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
              <div className="flex items-center gap-2 text-xs">
                <span className="rounded border border-border px-1.5 py-px">
                  {intl.formatMessage({
                    id: 'admin.status.incidents.public',
                    defaultMessage: 'Public',
                  })}
                </span>
                <LifecycleBadge status={e.status as StatusIncidentLifecycle} />
                <span className="ms-auto text-muted-foreground">
                  {e.auto
                    ? intl.formatMessage({
                        id: 'admin.status.incidents.summary.autoPosted',
                        defaultMessage: 'auto-posted',
                      })
                    : e.authorName && <Written>{e.authorName}</Written>}
                </span>
              </div>
              {/* The update is the workspace's words, in its own direction. */}
              <Written as="p" className="mt-1.5 whitespace-pre-wrap">
                {e.body}
              </Written>
              {e.emailed && (
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {intl.formatMessage({
                    id: 'admin.status.incidents.emailed',
                    defaultMessage: 'Emailed to subscribers',
                  })}
                </p>
              )}
            </div>
          </li>
        )
      )}
    </ol>
  )
}
