/**
 * One incident's page, `/admin/status/incidents/<id>`.
 *
 * - **Not posted** (a downtime id): the header with the deadline line, "What
 *   visitors will see" (the draft title and message, editable without
 *   stopping the clock) with Post, Snooze and Not an outage, the monitor's
 *   evidence, and the activity in order. Once posted it opens the report.
 * - **Posted** (an incident id): the report, updated on the page.
 */
import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, Navigate, useNavigate } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import { PageHeader } from '@/components/shared/page-header'
import { Written } from '@/components/shared/written'
import { cn } from '@/lib/shared/utils'
import { toastError } from '@/lib/client/error-notice'
import { useStatusDowntimeAction } from '@/lib/client/mutations/status'
import { statusDowntimeQueries, type StatusDowntimeIncident } from '@/lib/client/queries/status'
import { componentStatusLabel } from '../status-admin-colors'
import { StatusNoAccess, useStatusAccess } from '../status-access'
import { StatusCard } from '../status-cards'
import { durationLabel, failedLine, latencyLabel } from '../monitors/monitor-labels'
import {
  TIME,
  activityLabel,
  deadlineLine,
  notPostedLabel,
  notPostedTitle,
  refusalLine,
} from './incident-labels'
import { downtimeActivity, useNow, type ActivityEntry } from './incident-model'
import { IncidentNotFound, IncidentPageSkeleton } from './incident-empty'
import { IncidentReport } from './incident-report'
import { NotPostedActions, PastIncidentAction } from './not-posted-actions'
import { LinkedConversations } from './linked-conversations'
import { statusLinkQueries } from '@/lib/client/queries/status-links'
import { GroupAffectedMonitors, groupMonitorsLine } from './group-monitors'
import { dotLine } from '../written-parts'
import { rootCauseText } from '../root-cause-text'

export function IncidentPage({ incidentId }: { incidentId: string }) {
  const access = useStatusAccess()
  if (!access.canPublish) return <StatusNoAccess view="open" />
  if (incidentId.startsWith('status_downtime_')) return <NotPostedPage id={incidentId} />
  // A link whose id is no incident's at all names nothing to load.
  if (!incidentId.startsWith('status_incident_')) return <IncidentNotFound />
  return <IncidentReport incidentId={incidentId} />
}

function NotPostedPage({ id }: { id: string }) {
  const query = useQuery(statusDowntimeQueries.downtime(id))
  if (query.isLoading) return <IncidentPageSkeleton />
  const d = query.data
  if (!d) return <IncidentNotFound />
  // Posted since: the report is its page now.
  if (d.state === 'posted' && d.incidentId) {
    return (
      <Navigate
        to="/admin/status/incidents/$incidentId"
        params={{ incidentId: d.incidentId }}
        replace
      />
    )
  }
  return <NotPostedBody key={d.id} d={d} />
}

function NotPostedBody({ d }: { d: StatusDowntimeIncident }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const navigate = useNavigate()
  const access = useStatusAccess()
  const now = useNow()
  const draftAction = useStatusDowntimeAction()
  const [title, setTitle] = useState(d.draftTitle)
  const [body, setBody] = useState(d.draftBody)
  const [notify, setNotify] = useState(d.subscriberCount > 0)
  const [draftRefusal, setDraftRefusal] = useState<string | null>(null)
  const { data: links } = useQuery(statusLinkQueries.incident(d.id))

  const ongoing = d.endedAt === null
  const editable = d.state === 'not_posted'
  const dirty = title.trim() !== d.draftTitle || body.trim() !== d.draftBody
  const valid = title.trim().length > 0 && body.trim().length > 0

  /** Save an edited draft; true when there is nothing to save or it saved. */
  const saveDraft = async (): Promise<boolean> => {
    if (!dirty) return true
    if (!valid) return false
    setDraftRefusal(null)
    try {
      const result = await draftAction.mutateAsync({
        action: 'draft',
        id: d.id,
        title: title.trim(),
        body: body.trim(),
      })
      if (!result.ok) {
        setDraftRefusal(refusalLine(intl, formatDate, result))
        return false
      }
      return true
    } catch (error) {
      toastError(error, failedLine(intl))
      return false
    }
  }

  const deadline = ongoing && editable ? deadlineLine(intl, formatDate, d, now) : null
  const toReport = (incidentId: string) =>
    void navigate({ to: '/admin/status/incidents/$incidentId', params: { incidentId } })
  const description = [
    d.rootCause && rootCauseText(intl, d.rootCause),
    ongoing
      ? intl.formatMessage(
          {
            id: 'admin.status.incidents.downSince',
            defaultMessage: 'down since {time}, {duration}',
          },
          {
            time: formatDate(new Date(d.startedAt), TIME),
            duration: durationLabel(intl, now - Date.parse(d.startedAt)),
          }
        )
      : intl.formatMessage(
          { id: 'admin.status.incidents.downFor', defaultMessage: 'down {duration}' },
          { duration: durationLabel(intl, Date.parse(d.endedAt!) - Date.parse(d.startedAt)) }
        ),
    d.publishMode === 'post_automatically'
      ? intl.formatMessage({
          id: 'admin.status.monitors.form.immediate',
          defaultMessage: 'As soon as verified',
        })
      : intl.formatMessage({
          id: 'admin.status.monitors.form.review',
          defaultMessage: 'After a review window',
        }),
  ]

  return (
    <div className="max-w-5xl w-full flex flex-col gap-4 px-6 pt-4 pb-10">
      <PageHeader
        title={notPostedTitle(intl, d.monitorName, ongoing)}
        crumbs={[
          {
            label: intl.formatMessage({
              id: 'admin.status.nav.incidents',
              defaultMessage: 'Incidents',
            }),
            to: '/admin/status',
            search: { view: ongoing && editable ? 'open' : 'all' },
          },
        ]}
        badge={
          <span className="rounded border border-border px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
            {notPostedLabel(intl)}
          </span>
        }
        description={dotLine([...description, groupMonitorsLine(intl, d.group, d.id)])}
        actions={
          deadline ? (
            <span
              data-deadline=""
              className="rounded-md border border-warning/40 bg-warning/5 px-3 py-1.5 text-xs text-warning"
            >
              {deadline}
            </span>
          ) : undefined
        }
      />

      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_18rem]">
        <StatusCard
          title={intl.formatMessage({
            id: 'admin.status.incidents.visitorsWillSee',
            defaultMessage: 'What visitors will see',
          })}
          flush
        >
          <div className="space-y-4 p-4">
            <div className="space-y-1.5">
              <Label htmlFor="np-title">
                {intl.formatMessage({
                  id: 'admin.status.incidents.title',
                  defaultMessage: 'Title',
                })}
              </Label>
              {/* The post is the workspace's words, in its own direction. */}
              <Input
                id="np-title"
                dir="auto"
                value={title}
                maxLength={200}
                disabled={!editable}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="np-body">
                {intl.formatMessage({
                  id: 'admin.status.incidents.message',
                  defaultMessage: 'Message',
                })}
              </Label>
              <Textarea
                id="np-body"
                dir="auto"
                value={body}
                rows={3}
                maxLength={5000}
                disabled={!editable}
                onChange={(e) => setBody(e.target.value)}
              />
            </div>
            <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2 text-sm">
              <dt className="text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.status.incidents.impact',
                  defaultMessage: 'Impact',
                })}
              </dt>
              <dd>{componentStatusLabel(intl, d.downStatus)}</dd>
              <dt className="text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.status.incidents.affected',
                  defaultMessage: 'Affected monitors',
                })}
              </dt>
              <dd>
                {d.group ? (
                  <GroupAffectedMonitors group={d.group} />
                ) : (
                  <>
                    <Written>{d.publicName}</Written>
                    {d.publicName !== d.monitorName && (
                      <Written as="div" className="text-xs text-muted-foreground">
                        {d.monitorName}
                      </Written>
                    )}
                  </>
                )}
              </dd>
            </dl>
            {editable && ongoing && (
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={notify} onCheckedChange={setNotify} />
                {intl.formatMessage(
                  {
                    id: 'admin.status.incidents.notify',
                    defaultMessage:
                      'Notify subscribers · email {count, plural, one {# person} other {# people}} when this posts',
                  },
                  { count: d.subscriberCount }
                )}
              </label>
            )}
            {draftRefusal && (
              <p role="alert" className="text-xs text-destructive">
                {draftRefusal}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-border/50 bg-muted/20 px-4 py-3">
            {editable && ongoing ? (
              <NotPostedActions
                incident={d}
                notify={notify}
                beforeAct={saveDraft}
                onPosted={toReport}
              />
            ) : (
              <PastIncidentAction downtime={d} onPosted={toReport} variant="button" />
            )}
            {editable && dirty && (
              <Button
                size="sm"
                variant="ghost"
                className="ms-auto"
                disabled={!valid || draftAction.isPending}
                onClick={() => void saveDraft()}
              >
                {intl.formatMessage({
                  id: 'admin.status.incidents.saveDraft',
                  defaultMessage: 'Save draft',
                })}
              </Button>
            )}
          </div>
        </StatusCard>

        <div className="flex flex-col gap-4">
          <StatusCard
            title={d.monitorName}
            action={
              access.canManage && !d.monitorDeleted ? (
                <Link
                  to="/admin/status/monitors/$monitorId"
                  params={{ monitorId: d.componentId }}
                  className="text-xs font-medium underline underline-offset-2"
                >
                  {intl.formatMessage({
                    id: 'admin.status.incidents.openMonitor',
                    defaultMessage: 'Open monitor',
                  })}
                </Link>
              ) : undefined
            }
          >
            <Evidence d={d} />
          </StatusCard>
          <StatusCard
            title={intl.formatMessage({
              id: 'admin.status.incidents.activityTitle',
              defaultMessage: 'Activity',
            })}
          >
            <ActivityList entries={downtimeActivity(d, links)} />
          </StatusCard>
        </div>
      </div>
      <LinkedConversations targetId={d.id} />
    </div>
  )
}

function Evidence({ d }: { d: StatusDowntimeIncident }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const rows: Array<[string, ReactNode]> = []
  if (d.rootCause) {
    rows.push([
      intl.formatMessage({ id: 'admin.status.incidents.rootCause', defaultMessage: 'Root cause' }),
      rootCauseText(intl, d.rootCause),
    ])
  }
  if (d.confirmedAt) {
    rows.push([
      intl.formatMessage({ id: 'admin.status.incidents.confirmed', defaultMessage: 'Confirmed' }),
      formatDate(new Date(d.confirmedAt), TIME),
    ])
  }
  if (d.checkType !== 'heartbeat' && d.lastLatencyMs !== null) {
    rows.push([
      intl.formatMessage({
        id: 'admin.status.incidents.responseTime',
        defaultMessage: 'Response time',
      }),
      latencyLabel(intl, d.lastLatencyMs),
    ])
  }
  if (d.sample?.url) {
    rows.push([
      intl.formatMessage({ id: 'admin.status.incidents.request', defaultMessage: 'Request' }),
      `${d.sample.method} ${d.sample.url}`,
    ])
  }
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-1.5 text-xs">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>
      {d.sample?.url && (d.sample.statusLine || d.sample.bodyExcerpt) && (
        <pre className="overflow-x-auto rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all">
          {[d.sample.statusLine, d.sample.bodyExcerpt].filter(Boolean).join('\n')}
        </pre>
      )}
    </div>
  )
}

export function ActivityList({ entries }: { entries: ActivityEntry[] }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  return (
    <ol className="space-y-1.5 text-xs">
      {entries.map((entry, i) => (
        <li
          key={`${entry.kind}-${i}`}
          className={cn('flex gap-3', entry.kind === 'will_post' && 'text-warning')}
        >
          <span className="w-16 shrink-0 whitespace-nowrap tabular-nums text-muted-foreground">
            {entry.at ? formatDate(new Date(entry.at), TIME) : ''}
          </span>
          <span>{activityLabel(intl, formatDate, entry)}</span>
        </li>
      ))}
    </ol>
  )
}
