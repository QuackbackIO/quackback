/**
 * A posted incident's page (or a maintenance window's): the title with its
 * stage, impact and duration on one line, View and a menu (Delete). The main
 * column holds the stage picker and the update box (Post update, the page's
 * one primary action), Detected and Root cause when the monitor knows them,
 * one timeline, newest first, of public updates with the monitor's internal
 * events between them, and Check details for people who manage the status
 * page. The details column (a sheet on a narrow screen) holds Impact, the
 * affected services, linked conversations and the title, each saved as it
 * changes. A manually reported incident has no monitor side.
 */
import { useState } from 'react'
import { useMediaQuery } from '@/lib/client/hooks/use-media-query'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import {
  ArrowTopRightOnSquareIcon,
  Cog6ToothIcon,
  EllipsisHorizontalIcon,
  EnvelopeIcon,
  ExclamationTriangleIcon,
  LockClosedIcon,
  TrashIcon,
} from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { CollapsibleSection } from '@/components/ui/collapsible'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState } from '@/components/shared/empty-state'
import { PageHeader } from '@/components/shared/page-header'
import { Written } from '@/components/shared/written'
import { useDeleteStatusIncident } from '@/lib/client/mutations/status'
import {
  statusDowntimeQueries,
  statusIncidentQueries,
  type StatusIncidentAdminDetail,
  type StatusReportDowntime,
} from '@/lib/client/queries/status'
import { statusLinkKeys, statusLinkQueries } from '@/lib/client/queries/status-links'
import {
  LIFECYCLE_COLORS,
  impactLabel,
  lifecycleLabel,
  type StatusIncidentLifecycle,
} from '../status-admin-colors'
import { useStatusAccess } from '../status-access'
import { StatusTile } from '../status-cards'
import {
  IncidentComposer,
  IncidentDetailsFields,
  useIncidentEditor,
} from '../status-incident-editor'
import { durationLabel, failedLine } from '../monitors/monitor-labels'
import { toastError } from '@/lib/client/error-notice'
import { TIME, activityLabel } from './incident-labels'
import { reportTimeline, useNow, type ReportEntry, type UpdateEmail } from './incident-model'
import { IncidentNotFound, IncidentPageSkeleton } from './incident-empty'
import { LinkedConversations } from './linked-conversations'
import { dotLine, writtenName } from '../written-parts'
import { rootCauseText } from '../root-cause-text'

export function IncidentReport({ incidentId }: { incidentId: string }) {
  const intl = useIntl()
  const incident = useQuery(statusIncidentQueries.detail(incidentId))
  const report = useQuery(statusDowntimeQueries.report(incidentId))
  if (incident.isLoading || report.isLoading) return <IncidentPageSkeleton />
  // A failed load is not a missing incident: say so, and offer a retry.
  if (incident.isError && !incident.data) {
    return (
      <EmptyState
        icon={ExclamationTriangleIcon}
        title={intl.formatMessage({
          id: 'admin.status.incidentEditor.couldntLoadThisIncident',
          defaultMessage: "Couldn't load this incident",
        })}
        description={intl.formatMessage({
          id: 'admin.status.incidentEditor.somethingWentWrongLoading',
          defaultMessage: 'Something went wrong loading it. Check your connection and try again.',
        })}
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void incident.refetch()}
            disabled={incident.isFetching}
          >
            {incident.isFetching
              ? intl.formatMessage({
                  id: 'admin.status.incidentEditor.retrying',
                  defaultMessage: 'Retrying…',
                })
              : intl.formatMessage({
                  id: 'admin.status.incidentEditor.tryAgain',
                  defaultMessage: 'Try again',
                })}
          </Button>
        }
      />
    )
  }
  if (!incident.data) return <IncidentNotFound />
  return (
    // Keyed: the details are taken from the incident once, and must never
    // be saved onto another one.
    <ReportBody
      key={incident.data.id}
      incident={incident.data}
      refetch={incident.refetch}
      downtimes={report.data?.downtimes ?? []}
      authorNames={report.data?.authorNames ?? {}}
    />
  )
}

function ReportBody({
  incident,
  refetch,
  downtimes,
  authorNames,
}: {
  incident: StatusIncidentAdminDetail
  refetch: () => unknown
  downtimes: StatusReportDowntime[]
  authorNames: Record<string, string>
}) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const access = useStatusAccess()
  const queryClient = useQueryClient()
  const now = useNow(60_000)
  const [detailsOpen, setDetailsOpen] = useState(false)
  // The details live in one place: the column when there is room, else the sheet.
  const wide = useMediaQuery('(min-width: 1280px)')
  const when = (ms: number) => formatDate(new Date(ms), sameDay(ms) ? TIME : DAY_TIME)
  const { data: links } = useQuery(statusLinkQueries.incident(incident.id))
  const editor = useIncidentEditor({
    incident,
    refetch,
    // Resolving starts the replies to linked conversations.
    onPosted: () =>
      void queryClient.invalidateQueries({ queryKey: statusLinkKeys.incident(incident.id) }),
  })

  const maintenance = incident.kind === 'maintenance'
  const lifecycle = incident.status as StatusIncidentLifecycle
  const first = downtimes[0] ?? null
  const startMs = Date.parse(incident.startedAt)
  const endMs = incident.resolvedAt ? Date.parse(incident.resolvedAt) : now
  const postedMs = Date.parse(first?.postedAt ?? incident.createdAt)
  const datedFrom = postedMs - startMs >= 60_000
  const notStarted = maintenance && lifecycle === 'scheduled'

  const meta = dotLine([
    lifecycleLabel(intl, lifecycle),
    maintenance ? null : impactLabel(intl, incident.impact),
    notStarted
      ? intl.formatMessage({
          id: 'admin.status.incidentEditor.notStartedYet',
          defaultMessage: 'Not started yet',
        })
      : durationLabel(intl, endMs - startMs),
    notStarted || !incident.resolvedAt
      ? null
      : intl.formatMessage(
          { id: 'admin.status.incidents.summary.range', defaultMessage: '{from} to {to}' },
          {
            from: when(startMs),
            // The day once, when it ended on the day it started.
            to:
              new Date(startMs).toDateString() === new Date(endMs).toDateString()
                ? formatDate(new Date(endMs), TIME)
                : when(endMs),
          }
        ),
    notStarted
      ? null
      : datedFrom
        ? intl.formatMessage(
            {
              id: 'admin.status.incidents.reportPostedDated',
              defaultMessage: 'posted {posted}, dated from {started}',
            },
            {
              posted: when(postedMs),
              started: when(startMs),
            }
          )
        : intl.formatMessage(
            { id: 'admin.status.incidents.reportPosted', defaultMessage: 'posted {posted}' },
            { posted: when(postedMs) }
          ),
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
        : null,
  ])

  // Only what the monitor knows: a manually reported incident has neither.
  const tiles = [
    first && {
      key: 'detected',
      label: intl.formatMessage({
        id: 'admin.status.incidents.summary.detected',
        defaultMessage: 'Detected',
      }),
      value: when(Date.parse(first.startedAt)),
      sub: first.confirmedAt
        ? intl.formatMessage(
            {
              id: 'admin.status.incidents.summary.confirmedAt',
              defaultMessage: 'confirmed {time}',
            },
            { time: when(Date.parse(first.confirmedAt)) }
          )
        : null,
    },
    first?.rootCause && {
      key: 'rootCause',
      label: intl.formatMessage({
        id: 'admin.status.incidents.rootCause',
        defaultMessage: 'Root cause',
      }),
      value: rootCauseText(intl, first.rootCause),
      sub: null,
    },
  ].filter((t) => !!t)

  const details = (
    <IncidentDetailsFields
      editor={editor}
      beforeTitle={<LinkedConversations targetId={incident.id} compact />}
    />
  )

  return (
    <div className="max-w-5xl w-full flex flex-col gap-5 px-6 pt-4 pb-10">
      <PageHeader
        title={incident.title}
        writtenTitle
        crumbs={
          maintenance
            ? [
                {
                  label: intl.formatMessage({
                    id: 'admin.status.nav.maintenance',
                    defaultMessage: 'Maintenance',
                  }),
                  to: '/admin/status',
                  search: { view: 'maintenance' },
                },
              ]
            : [
                {
                  label: intl.formatMessage({
                    id: 'admin.status.nav.incidents',
                    defaultMessage: 'Incidents',
                  }),
                  to: '/admin/status',
                  search: { view: 'open' },
                },
              ]
        }
        description={meta}
        actions={
          <>
            {!wide && (
              <Sheet open={detailsOpen} onOpenChange={setDetailsOpen}>
                <SheetTrigger asChild>
                  <Button type="button" variant="outline" size="sm">
                    <Cog6ToothIcon className="me-1.5 size-4" aria-hidden="true" />
                    {intl.formatMessage({
                      id: 'admin.status.incidentEditor.details',
                      defaultMessage: 'Details',
                    })}
                  </Button>
                </SheetTrigger>
                <SheetContent side="bottom" className="h-[75vh]">
                  <SheetHeader>
                    <SheetTitle>
                      {intl.formatMessage({
                        id: 'admin.status.incidentEditor.incidentDetails',
                        defaultMessage: 'Incident details',
                      })}
                    </SheetTitle>
                  </SheetHeader>
                  <div className="space-y-5 overflow-y-auto px-4 pb-6">{details}</div>
                </SheetContent>
              </Sheet>
            )}
            <Button variant="outline" size="sm" asChild>
              <a href={`/status/${incident.id}`} target="_blank" rel="noreferrer">
                <ArrowTopRightOnSquareIcon className="me-1.5 size-4" aria-hidden="true" />
                {intl.formatMessage({ id: 'admin.shell.modalHeader.view', defaultMessage: 'View' })}
              </a>
            </Button>
            {/* A maintenance window's occurrence is the window's to remove. */}
            {!maintenance && <IncidentMenu incident={incident} />}
          </>
        }
      />

      <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <IncidentComposer editor={editor} />

          {tiles.length > 0 && (
            <div className="grid grid-cols-2 gap-3">
              {tiles.map((t) => (
                <StatusTile key={t.key} label={t.label} value={t.value} sub={t.sub} />
              ))}
            </div>
          )}

          <section className="space-y-3">
            <h2 className="text-xs font-semibold text-muted-foreground">
              {intl.formatMessage({
                id: 'admin.status.incidents.timeline',
                defaultMessage: 'Timeline',
              })}
            </h2>
            <Timeline
              entries={reportTimeline(incident, downtimes, authorNames, links)}
              subscriberCount={incident.notifiedSubscriberCount}
            />
          </section>

          {access.canManage && downtimes.length > 0 && (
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
                <div className="space-y-4">
                  {downtimes.map(({ sample, ...d }) => (
                    <div key={d.id} className="space-y-2">
                      <div className="flex items-center justify-between gap-3 text-sm">
                        <Written className="min-w-0 truncate font-medium">{d.monitorName}</Written>
                        {!d.monitorDeleted && (
                          <Link
                            to="/admin/status/monitors/$monitorId"
                            params={{ monitorId: d.componentId }}
                            className="shrink-0 text-xs font-medium underline underline-offset-2"
                          >
                            {intl.formatMessage({
                              id: 'admin.status.incidents.openMonitor',
                              defaultMessage: 'Open monitor',
                            })}
                          </Link>
                        )}
                      </div>
                      {sample?.url && (
                        <dl className="grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-2 text-xs">
                          <dt className="text-muted-foreground">
                            {intl.formatMessage({
                              id: 'admin.status.incidents.request',
                              defaultMessage: 'Request',
                            })}
                          </dt>
                          <dd className="min-w-0">
                            <pre className="overflow-x-auto rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-[11px] whitespace-pre-wrap break-all">
                              {`${sample.method} ${sample.url}`}
                            </pre>
                          </dd>
                          <dt className="text-muted-foreground">
                            {intl.formatMessage({
                              id: 'admin.status.incidents.response',
                              defaultMessage: 'Response',
                            })}
                          </dt>
                          <dd className="min-w-0">
                            <pre className="overflow-x-auto rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-[11px] whitespace-pre-wrap break-all">
                              {[
                                sample.statusLine,
                                ...Object.entries(sample.headers ?? {}).map(
                                  ([k, v]) => `${k}: ${v}`
                                ),
                                sample.bodyExcerpt,
                              ]
                                .filter(Boolean)
                                .join('\n')}
                            </pre>
                          </dd>
                        </dl>
                      )}
                    </div>
                  ))}
                </div>
              </CollapsibleSection>
            </section>
          )}
        </div>

        {wide && <aside className="flex min-w-0 flex-col gap-6">{details}</aside>}
      </div>
    </div>
  )
}

/** The header's ••• menu: Delete, confirmed first. */
function IncidentMenu({ incident }: { incident: StatusIncidentAdminDetail }) {
  const intl = useIntl()
  const navigate = useNavigate()
  const [confirming, setConfirming] = useState(false)
  const remove = useDeleteStatusIncident()
  const onConfirm = () =>
    remove.mutate(incident.id, {
      // The page stays as it was; say what did not happen.
      onError: (error) => {
        setConfirming(false)
        toastError(error, failedLine(intl))
      },
      onSuccess: () =>
        void navigate({
          to: '/admin/status',
          search: { view: 'all' },
        }),
    })
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="icon"
            className="size-8"
            aria-label={intl.formatMessage({
              id: 'admin.shell.homeActions.actions',
              defaultMessage: 'Actions',
            })}
          >
            <EllipsisHorizontalIcon className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onClick={() => setConfirming(true)}
            className="text-destructive focus:text-destructive"
          >
            <TrashIcon className="me-2 size-4" />
            {intl.formatMessage({
              id: 'admin.status.incidentList.delete',
              defaultMessage: 'Delete',
            })}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={intl.formatMessage({
          id: 'admin.status.incidentList.deleteIncident',
          defaultMessage: 'Delete incident?',
        })}
        description={intl.formatMessage({
          id: 'admin.status.incidentList.itWillBeRemoved',
          defaultMessage:
            'It will be removed from your status page and incident history. Any services it affects go back to the status set by your other open incidents.',
        })}
        confirmLabel={intl.formatMessage({
          id: 'admin.status.incidentList.delete',
          defaultMessage: 'Delete',
        })}
        variant="destructive"
        isPending={remove.isPending}
        onConfirm={onConfirm}
      />
    </>
  )
}

const DAY: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
const DAY_TIME: Intl.DateTimeFormatOptions = { ...DAY, ...TIME }

/** Whether a moment falls on today, where the time alone says when. */
function sameDay(ms: number): boolean {
  return new Date(ms).toDateString() === new Date().toDateString()
}

/** A timeline row's time, with its day under it when that is not today. */
function When({ at }: { at: string }) {
  const formatDate = useLocalDateFormatter()
  const ms = Date.parse(at)
  return (
    <span className="whitespace-nowrap text-xs leading-5 tabular-nums text-muted-foreground">
      {formatDate(new Date(ms), TIME)}
      {!sameDay(ms) && (
        <span className="block text-[11px] leading-4">{formatDate(new Date(ms), DAY)}</span>
      )}
    </span>
  )
}

function emailLine(
  intl: ReturnType<typeof useIntl>,
  email: UpdateEmail,
  recipients: number | null,
  estimate: number | null | undefined
): string {
  switch (email) {
    case 'emailed':
      return recipients !== null
        ? intl.formatMessage(
            {
              id: 'admin.status.incidentEditor.emailedSubscriberCount',
              defaultMessage:
                '{count, plural, =0 {No subscribers emailed} one {Emailed # subscriber} other {Emailed # subscribers}}',
            },
            { count: recipients }
          )
        : intl.formatMessage({
            id: 'admin.status.incidentEditor.emailedSubscribers',
            defaultMessage: 'Emailed subscribers',
          })
    case 'published':
      // The number the send recorded; an older send has only an estimate.
      if (recipients !== null) {
        return intl.formatMessage(
          {
            id: 'admin.status.incidentEditor.publishedEmailedExact',
            defaultMessage:
              '{count, plural, =0 {Published · no subscribers emailed} one {Published · emailed # subscriber} other {Published · emailed # subscribers}}',
          },
          { count: recipients }
        )
      }
      return typeof estimate === 'number' && estimate > 0
        ? intl.formatMessage(
            {
              id: 'admin.status.incidentEditor.publishedEmailed',
              defaultMessage:
                'Published · emailed ~{count, plural, one {# subscriber} other {# subscribers}}',
            },
            { count: estimate }
          )
        : intl.formatMessage({
            id: 'admin.status.incidentEditor.published',
            defaultMessage: 'Published',
          })
    case 'published_not_emailed':
      return intl.formatMessage({
        id: 'admin.status.incidentEditor.publishedSubscribersNotEmailed',
        defaultMessage: 'Published · subscribers not emailed',
      })
    case 'backfilled':
      return intl.formatMessage({
        id: 'admin.status.incidentEditor.backfilledNoEmailsSent',
        defaultMessage: 'Backfilled · no emails sent',
      })
  }
}

/** Updates in the stages' own colours; internal events as quiet lines between them. */
function Timeline({
  entries,
  subscriberCount,
}: {
  entries: ReportEntry[]
  subscriberCount: number | null | undefined
}) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  return (
    <ol className="space-y-4 text-sm">
      {entries.map((e, i) =>
        e.type === 'internal' ? (
          <li
            key={i}
            data-timeline="internal"
            className="grid grid-cols-[4.5rem_0.5rem_minmax(0,1fr)] gap-x-3 text-muted-foreground"
          >
            <When at={e.at} />
            <span
              aria-hidden="true"
              className="mt-2 size-1.5 justify-self-center rounded-full bg-muted-foreground/40"
            />
            <span className="text-xs leading-5">{activityLabel(intl, formatDate, e.entry)}</span>
          </li>
        ) : (
          <li
            key={i}
            data-timeline="public"
            className="grid grid-cols-[4.5rem_0.5rem_minmax(0,1fr)] gap-x-3"
          >
            <When at={e.at} />
            <span
              aria-hidden="true"
              className="mt-1.5 size-2 rounded-full"
              style={{ backgroundColor: LIFECYCLE_COLORS[e.status as StatusIncidentLifecycle] }}
            />
            <div className="min-w-0">
              <p className="text-xs leading-5">
                <span
                  className="font-semibold"
                  style={{ color: LIFECYCLE_COLORS[e.status as StatusIncidentLifecycle] }}
                >
                  {lifecycleLabel(intl, e.status as StatusIncidentLifecycle)}
                </span>
                {(e.auto || e.authorName) && (
                  <span className="text-muted-foreground">
                    {' · '}
                    {e.auto ? (
                      intl.formatMessage({
                        id: 'admin.status.incidents.summary.autoPosted',
                        defaultMessage: 'auto-posted',
                      })
                    ) : (
                      <Written>{e.authorName}</Written>
                    )}
                  </span>
                )}
              </p>
              {/* The update is the workspace's words, in its own direction. */}
              <Written as="p" className="mt-0.5 whitespace-pre-wrap">
                {e.body}
              </Written>
              {e.email && (
                <p
                  data-update-email={e.email}
                  className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground"
                >
                  {(e.email === 'emailed' || e.email === 'published') && (
                    <EnvelopeIcon className="size-3.5 shrink-0" aria-hidden="true" />
                  )}
                  {emailLine(intl, e.email, e.recipients, subscriberCount)}
                </p>
              )}
            </div>
          </li>
        )
      )}
    </ol>
  )
}
