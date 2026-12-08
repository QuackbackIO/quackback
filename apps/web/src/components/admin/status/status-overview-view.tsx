/**
 * Admin Overview, the Status home. During an outage it opens on what needs a
 * decision: each Not posted incident with its deadline, what visitors see now
 * beside what they see after Post, and Post, Snooze and Not an outage. Then
 * the monitors with problems first (healthy ones fold to one row) and what
 * else is on the status page.
 *
 * On a calm day it opens on what visitors see, with uptime over 30 days and
 * a link to the public page, then one card with the next maintenance and
 * recent incidents. Open incidents and running maintenance keep Post update
 * one click away.
 */
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { FormattedMessage, useIntl, type IntlShape, type MessageDescriptor } from 'react-intl'
import { toast } from 'sonner'
import {
  ArrowRightIcon,
  ArrowTopRightOnSquareIcon,
  ChevronDownIcon,
  Cog6ToothIcon,
  ExclamationTriangleIcon,
} from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/shared/page-header'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { TimeAgo } from '@/components/ui/time-ago'
import { Written } from '@/components/shared/written'
import { useLocalDateFormatter, type LocalDateFormatter } from '@/components/ui/local-date'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState } from '@/components/shared/empty-state'
import { NewButton } from '@/components/shared/new-button'
import { Route } from '@/routes/admin/status'
import { statusOverviewQueries, type StatusOverview } from '@/lib/client/queries/status'
import { useStartStatusMaintenanceNow } from '@/lib/client/mutations/status'
import { toastError } from '@/lib/client/error-notice'
import { cn } from '@/lib/shared/utils'
import {
  COMPONENT_STATUS_LABEL,
  HERO_HEADLINE,
  IMPACT_LABEL,
  LIFECYCLE_LABEL,
} from '@/components/portal/status/status-colors'
import { LifecycleBadge } from './status-incident-fields'
import { ReportIncidentDialog } from './status-report-incident-dialog'
import { ScheduleMaintenanceButton } from './maintenance/schedule-maintenance-button'
import { useStatusAccess } from './status-access'
import {
  COMPONENT_STATUS_COLORS,
  IMPACT_COLORS,
  type StatusComponentStatus,
  type StatusIncidentLifecycle,
} from './status-admin-colors'
import { durationLabel, stateLabel } from './monitors/monitor-labels'
import { DecisionCard } from './overview/decision-card'
import { monitorCounts, problemMonitors, type OverviewMonitor } from './overview/overview-model'
import { rootCauseText } from '@/components/admin/status/root-cause-text'

type OverviewIncident = StatusOverview['activeIncidents'][number]

const m = {
  title: { id: 'admin.status.overview.title', defaultMessage: 'Overview' },
  viewPublic: { id: 'admin.status.overview.viewPublic', defaultMessage: 'View public page' },
  settings: { id: 'admin.status.overview.settings', defaultMessage: 'Settings' },
  loadFailed: {
    id: 'admin.status.overview.loadFailed',
    defaultMessage: "Couldn't load the overview",
  },
  loadFailedHint: {
    id: 'admin.status.overview.loadFailedHint',
    defaultMessage: 'Something went wrong loading it. Check your connection and try again.',
  },
  retry: { id: 'admin.status.overview.retry', defaultMessage: 'Try again' },
  retrying: { id: 'admin.status.overview.retrying', defaultMessage: 'Retrying…' },
  disabled: {
    id: 'admin.status.overview.disabled',
    defaultMessage: "The status page is turned off, so visitors can't see any of this yet.",
  },
  allUp: {
    id: 'admin.status.overview.allUp',
    defaultMessage:
      '{count, plural, one {The checked monitor is up} other {All # checked monitors up}}',
  },
  someUp: {
    id: 'admin.status.overview.someUp',
    defaultMessage: '{count, plural, one {# checked monitor up} other {# checked monitors up}}',
  },
  down: {
    id: 'admin.status.overview.down',
    defaultMessage: '{count, plural, one {# monitor down} other {# monitors down}}',
  },
  visitorsSee: {
    id: 'admin.status.overview.visitorsSee',
    defaultMessage: 'Visitors currently see',
  },
  countUp: { id: 'admin.status.overview.count.up', defaultMessage: '{count, number} up' },
  countDown: { id: 'admin.status.overview.count.down', defaultMessage: '{count, number} down' },
  countPaused: {
    id: 'admin.status.overview.count.paused',
    defaultMessage: '{count, number} paused',
  },
  countPending: {
    id: 'admin.status.overview.count.pending',
    defaultMessage: '{count, number} pending',
  },
  countManual: {
    id: 'admin.status.overview.count.manual',
    defaultMessage: '{count, number} manual',
  },
  openIncidentsCount: {
    id: 'admin.status.overview.openIncidentsCount',
    defaultMessage: '{count, plural, one {# open incident} other {# open incidents}}',
  },
  monitors: { id: 'admin.status.overview.monitors', defaultMessage: 'Monitors' },
  allMonitors: { id: 'admin.status.overview.allMonitors', defaultMessage: 'All monitors' },
  downFor: { id: 'admin.status.overview.downShort', defaultMessage: 'Down {duration}' },
  alsoOnPage: {
    id: 'admin.status.overview.alsoOnPage',
    defaultMessage: 'Also on the status page',
  },
  nothingElse: {
    id: 'admin.status.overview.nothingElse',
    defaultMessage: 'No other incidents or maintenance',
  },
  nextWindow: { id: 'admin.status.overview.nextWindow', defaultMessage: 'Next: {when}' },
  openIncidents: { id: 'admin.status.overview.openIncidents', defaultMessage: 'Open incidents' },
  liveMaintenance: {
    id: 'admin.status.overview.liveMaintenance',
    defaultMessage: 'Maintenance in progress',
  },
  upcomingMaintenance: {
    id: 'admin.status.overview.upcomingMaintenance',
    defaultMessage: 'Upcoming maintenance',
  },
  viewAll: { id: 'admin.status.overview.viewAll', defaultMessage: 'View all' },
  postUpdate: { id: 'admin.status.overview.postUpdate', defaultMessage: 'Post update' },
  latestUpdate: { id: 'admin.status.overview.latestUpdate', defaultMessage: 'Latest update' },
  started: { id: 'admin.status.overview.started', defaultMessage: 'Started' },
  planned: { id: 'admin.status.overview.planned', defaultMessage: 'Planned {when}' },
  notScheduled: { id: 'admin.status.overview.notScheduled', defaultMessage: 'Not scheduled' },
  windowRange: {
    id: 'admin.status.overview.windowRange',
    defaultMessage: '{day}, {start} to {end}',
  },
  autoStart: { id: 'admin.status.overview.autoStart', defaultMessage: 'Auto-start' },
  autoComplete: { id: 'admin.status.overview.autoComplete', defaultMessage: 'Auto-complete' },
  startNow: { id: 'admin.status.overview.startNow', defaultMessage: 'Start now' },
  startConfirmTitle: {
    id: 'admin.status.overview.startConfirmTitle',
    defaultMessage: 'Start maintenance now?',
  },
  startConfirmBody: {
    id: 'admin.status.overview.startConfirmBody',
    defaultMessage:
      'The window begins immediately: affected services switch to Under maintenance on the public page and an update is posted to the timeline. Subscribers are not emailed.',
  },
  started_toast: {
    id: 'admin.status.overview.maintenanceStarted',
    defaultMessage: 'Maintenance started',
  },
  startFailed: {
    id: 'admin.status.overview.startFailed',
    defaultMessage: 'Failed to start maintenance',
  },
  uptime: { id: 'admin.status.overview.uptime', defaultMessage: 'Uptime, last 30 days' },
  daysAgo: { id: 'admin.status.overview.daysAgo', defaultMessage: '30 days ago' },
  today: { id: 'admin.status.overview.today', defaultMessage: 'Today' },
  recentIncidents: {
    id: 'admin.status.overview.recentIncidents',
    defaultMessage: 'Recent incidents',
  },
  resolved: { id: 'admin.status.overview.resolved', defaultMessage: 'Resolved' },
} satisfies Record<string, MessageDescriptor>

/** The current time, moving every 15 seconds, for live durations and deadlines. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(id)
  }, [])
  return now
}

export function StatusOverviewView() {
  const intl = useIntl()
  const { data, isLoading, isError, isFetching, refetch } = useQuery(statusOverviewQueries.get())
  const { canPublish, canManage } = useStatusAccess()
  // During an outage Post is the only gold button on the screen.
  const outage = (data?.decisions.length ?? 0) > 0

  return (
    <div className="max-w-5xl w-full flex flex-col flex-1 min-h-0 gap-5 px-6 pt-4 pb-10">
      <PageHeader
        title={intl.formatMessage(m.title)}
        actions={
          <div className="flex items-center gap-2">
            {/* Until the overview is read, the cards that carry this link are not there. */}
            {!data && <PublicPageLink />}
            {canManage && (
              <Button variant="ghost" size="icon-sm" className="text-muted-foreground" asChild>
                <Link
                  to="/admin/settings/status"
                  aria-label={intl.formatMessage(m.settings)}
                  title={intl.formatMessage(m.settings)}
                >
                  <Cog6ToothIcon className="h-[18px] w-[18px]" aria-hidden="true" />
                </Link>
              </Button>
            )}
            {canPublish && (
              <>
                <ScheduleMaintenanceButton />
                <ReportIncidentDialog variant={outage ? 'outline' : 'default'} />
              </>
            )}
          </div>
        }
      />

      {data ? (
        <OverviewBody data={data} />
      ) : isError && !isLoading ? (
        // A failed read would otherwise leave the skeleton up for good.
        <EmptyState
          icon={ExclamationTriangleIcon}
          title={intl.formatMessage(m.loadFailed)}
          description={intl.formatMessage(m.loadFailedHint)}
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refetch()}
              disabled={isFetching}
            >
              {intl.formatMessage(isFetching ? m.retrying : m.retry)}
            </Button>
          }
          className="flex-1"
        />
      ) : (
        <OverviewSkeleton />
      )}
    </div>
  )
}

function OverviewBody({ data }: { data: StatusOverview }) {
  const now = useNow()
  const visitorStatus = data.topLevelStatus as StatusComponentStatus
  const problems = problemMonitors(data.monitors)
  const statusOf = new Map(data.monitors.map((x) => [x.id, x.status as StatusComponentStatus]))

  if (data.decisions.length > 0) {
    return (
      <div className="flex flex-col gap-4">
        {!data.enabled && <DisabledNotice />}
        {data.decisions.map((d) => (
          <DecisionCard
            key={d.downtimeId}
            decision={d}
            visitorStatus={visitorStatus}
            serviceStatus={statusOf.get(d.componentId) ?? 'operational'}
            now={now}
          />
        ))}
        <MonitorsCard monitors={data.monitors} now={now} />
        <AlsoOnStatusPageCard data={data} />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {!data.enabled && <DisabledNotice />}
      <VisitorsCard data={data} />
      {problems.length > 0 && <MonitorsCard monitors={data.monitors} now={now} />}
      <ActiveIncidentsCard incidents={data.activeIncidents} />
      <LiveMaintenanceCard windows={data.liveMaintenance} />
      <UpcomingAndRecentCard upcoming={data.upcomingMaintenance} recent={data.recentIncidents} />
    </div>
  )
}

function DisabledNotice() {
  const intl = useIntl()
  const navigate = useNavigate({ from: Route.fullPath })
  const { canManage } = useStatusAccess()
  return (
    <div className="rounded-lg border border-warning/30 bg-warning/5 px-4 py-3 flex items-center gap-3 text-sm">
      <span className="h-2 w-2 rounded-full bg-warning shrink-0" />
      <span className="text-foreground/90">{intl.formatMessage(m.disabled)}</span>
      {canManage && (
        <Button
          variant="outline"
          size="sm"
          className="ms-auto shrink-0"
          onClick={() => void navigate({ to: '/admin/settings/status' })}
        >
          {intl.formatMessage(m.settings)}
        </Button>
      )}
    </div>
  )
}

/** "7 up · 1 paused · 1 manual", leaving out states with none. */
function countsLine(intl: IntlShape, monitors: Pick<OverviewMonitor, 'state'>[]): string[] {
  const counts = monitorCounts(monitors)
  return (
    [
      [counts.up, m.countUp],
      [counts.down, m.countDown],
      [counts.paused, m.countPaused],
      [counts.pending, m.countPending],
      [counts.manual, m.countManual],
    ] as const
  )
    .filter(([count]) => count > 0)
    .map(([count, message]) => intl.formatMessage(message, { count }))
}

/** "View public page", opening the status page in a new tab. */
function PublicPageLink() {
  const intl = useIntl()
  return (
    <a
      href="/status"
      target="_blank"
      rel="noreferrer"
      className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
    >
      {intl.formatMessage(m.viewPublic)}
      <ArrowTopRightOnSquareIcon className="size-3.5 rtl:-scale-x-100" aria-hidden="true" />
    </a>
  )
}

/** The calm day's card: what visitors see, the monitors behind it, and
 *  uptime over 30 days. */
function VisitorsCard({ data }: { data: StatusOverview }) {
  const intl = useIntl()
  const { canManage } = useStatusAccess()
  const navigate = useNavigate({ from: Route.fullPath })
  const visitorStatus = data.topLevelStatus as StatusComponentStatus
  const counts = monitorCounts(data.monitors)
  const checked = counts.up + counts.down + counts.pending
  const calm = counts.down === 0 && visitorStatus === 'operational'
  const dot =
    counts.down > 0 ? COMPONENT_STATUS_COLORS.major_outage : COMPONENT_STATUS_COLORS[visitorStatus]

  // The lead covers Down, or Up, so the counts after it leave that state out.
  const lead =
    counts.down > 0
      ? intl.formatMessage(m.down, { count: counts.down })
      : checked > 0
        ? intl.formatMessage(counts.pending === 0 ? m.allUp : m.someUp, { count: counts.up })
        : null
  const covered = counts.down > 0 ? 'down' : checked > 0 ? 'up' : null
  const detail = [
    ...(lead ? [lead] : []),
    ...countsLine(
      intl,
      data.monitors.filter((x) => x.state !== covered)
    ),
    ...(data.activeIncidents.length > 0
      ? [intl.formatMessage(m.openIncidentsCount, { count: data.activeIncidents.length })]
      : []),
  ]

  return (
    <section
      data-overview-summary=""
      data-calm={calm ? '' : undefined}
      className="rounded-lg border border-border/60 bg-card"
    >
      <div className="flex items-start gap-3 px-4 pt-4 pb-4">
        <span
          className="mt-[1.6rem] h-2.5 w-2.5 rounded-full shrink-0"
          style={{ backgroundColor: dot }}
        />
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted-foreground">{intl.formatMessage(m.visitorsSee)}</p>
          <h2 className="mt-0.5 text-base font-semibold">
            {intl.formatMessage(HERO_HEADLINE[visitorStatus])}
          </h2>
          {data.monitors.length === 0 ? (
            <div className="mt-3 space-y-3">
              <p className="text-sm text-muted-foreground">
                <FormattedMessage id="admin.empty.status.title" defaultMessage="No services yet" />
              </p>
              {canManage && (
                <NewButton
                  noun="service"
                  onClick={() => void navigate({ to: '/admin/status/monitors' })}
                >
                  <FormattedMessage id="admin.empty.status.action" defaultMessage="Add a service" />
                </NewButton>
              )}
            </div>
          ) : (
            detail.length > 0 && (
              <p data-overview-monitors="" className="mt-0.5 text-xs text-muted-foreground">
                {detail.join(' · ')}
              </p>
            )
          )}
        </div>
        <PublicPageLink />
      </div>
      <UptimeStrip days={data.uptimeDays} uptime={data.uptime30d} />
    </section>
  )
}

/** A plain card, like the monitor and incident pages', in one or more
 *  sections, each under its own header row. */
function OverviewCard({ children }: { children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-border/60 bg-card overflow-hidden">
      {children}
    </section>
  )
}

function SectionHeader({
  title,
  count,
  action,
  first = true,
}: {
  title: string
  count?: number
  action?: React.ReactNode
  /** The first header row in its card; later ones draw a rule above. */
  first?: boolean
}) {
  return (
    <header
      className={cn(
        'flex items-center gap-3 border-b border-border/50 px-4 py-2.5',
        !first && 'border-t'
      )}
    >
      <h2 className="text-sm font-semibold">{title}</h2>
      <div className="ms-auto flex items-center gap-3 text-xs text-muted-foreground">
        {count !== undefined && <span className="tabular-nums">{count}</span>}
        {action}
      </div>
    </header>
  )
}

/** A monitor's name, linking to its page for someone who can open it. */
function MonitorName({ monitor, className }: { monitor: OverviewMonitor; className?: string }) {
  const { canManage } = useStatusAccess()
  if (!canManage || monitor.state === 'manual') {
    return (
      <span dir="auto" className={cn('truncate', className)}>
        {monitor.name}
      </span>
    )
  }
  return (
    <Link
      to="/admin/status/monitors/$monitorId"
      params={{ monitorId: monitor.id }}
      dir="auto"
      className={cn('truncate hover:underline underline-offset-2', className)}
    >
      {monitor.name}
    </Link>
  )
}

function stateColor(monitor: OverviewMonitor): string {
  switch (monitor.state) {
    case 'up':
      return COMPONENT_STATUS_COLORS.operational
    case 'down':
      return COMPONENT_STATUS_COLORS.major_outage
    case 'manual':
      return COMPONENT_STATUS_COLORS[monitor.status as StatusComponentStatus]
    default:
      return '#9ca3af'
  }
}

/** Problems first, each with how long and why; the rest fold into one row. */
function MonitorsCard({ monitors, now }: { monitors: OverviewMonitor[]; now: number }) {
  const intl = useIntl()
  const { canManage } = useStatusAccess()
  const [open, setOpen] = useState(false)
  const problems = problemMonitors(monitors)
  const rest = monitors.filter((x) => !problems.includes(x))

  return (
    <OverviewCard>
      <SectionHeader title={intl.formatMessage(m.monitors)} count={monitors.length} />
      <div className="divide-y divide-border/40">
        {problems.map((x) => (
          <div key={x.id} data-problem-monitor="" className="px-4 py-2.5 flex items-start gap-2.5">
            <span
              className="mt-1.5 h-2 w-2 rounded-full shrink-0"
              style={{ backgroundColor: stateColor(x) }}
            />
            <div className="min-w-0 flex-1">
              <MonitorName monitor={x} className="block text-sm font-medium" />
              {x.rootCause && (
                <p className="text-xs text-muted-foreground truncate">
                  {rootCauseText(intl, x.rootCause)}
                </p>
              )}
            </div>
            <span className="text-xs font-medium shrink-0" style={{ color: stateColor(x) }}>
              {x.state === 'down'
                ? x.since
                  ? intl.formatMessage(m.downFor, {
                      duration: durationLabel(intl, Math.max(0, now - Date.parse(x.since))),
                    })
                  : stateLabel(intl, 'down')
                : intl.formatMessage(COMPONENT_STATUS_LABEL[x.status as StatusComponentStatus])}
            </span>
          </div>
        ))}
        {rest.length > 0 && (
          <div>
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
              className="w-full px-4 py-2.5 flex items-center gap-2.5 text-sm text-start hover:bg-muted/40"
            >
              <span
                className="h-2 w-2 rounded-full shrink-0"
                style={{ backgroundColor: COMPONENT_STATUS_COLORS.operational }}
              />
              <span>{countsLine(intl, rest).join(' · ')}</span>
              <ChevronDownIcon
                className={cn(
                  'ms-auto h-4 w-4 text-muted-foreground transition-transform',
                  open && 'rotate-180'
                )}
              />
            </button>
            {open &&
              rest.map((x) => (
                <div
                  key={x.id}
                  className="px-4 py-2 ps-9 flex items-center gap-2.5 text-sm border-t border-border/30"
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: stateColor(x) }}
                  />
                  <MonitorName monitor={x} />
                  <span className="ms-auto text-xs text-muted-foreground shrink-0">
                    {x.state === 'manual'
                      ? intl.formatMessage(
                          COMPONENT_STATUS_LABEL[x.status as StatusComponentStatus]
                        )
                      : stateLabel(intl, x.state)}
                  </span>
                </div>
              ))}
          </div>
        )}
        {canManage && (
          <div className="px-4 py-2">
            <Link
              to="/admin/status/monitors"
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              {intl.formatMessage(m.allMonitors)}
              <ArrowRightIcon className="ms-1 inline size-3 rtl:-scale-x-100" aria-hidden="true" />
            </Link>
          </div>
        )}
      </div>
    </OverviewCard>
  )
}

function useGoToIncident() {
  const navigate = useNavigate({ from: Route.fullPath })
  const search = Route.useSearch()
  return (id: string) => void navigate({ to: '/admin/status', search: { ...search, incident: id } })
}

function formatWindow(
  intl: IntlShape,
  format: LocalDateFormatter,
  startIso: string | null,
  endIso: string | null
): string {
  if (!startIso) return intl.formatMessage(m.notScheduled)
  const day = format(startIso, { weekday: 'short', month: 'short', day: 'numeric' })
  const time = (iso: string) => format(iso, { hour: '2-digit', minute: '2-digit' })
  return endIso
    ? intl.formatMessage(m.windowRange, { day, start: time(startIso), end: time(endIso) })
    : `${day}, ${time(startIso)}`
}

/** During an outage: posted incidents, running maintenance and the next window, quietly. */
function AlsoOnStatusPageCard({ data }: { data: StatusOverview }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const goToIncident = useGoToIncident()
  const next = data.upcomingMaintenance[0]
  const rows = [
    ...data.activeIncidents.map((i) => ({
      item: i,
      color: IMPACT_COLORS[i.impact],
      detail: i.affectedComponents.map((c) => c.name).join(', '),
    })),
    ...data.liveMaintenance.map((w) => ({
      item: w,
      color: IMPACT_COLORS.maintenance,
      detail: w.affectedComponents.map((c) => c.name).join(', '),
    })),
    ...(next
      ? [
          {
            item: next,
            color: IMPACT_COLORS.maintenance,
            detail: intl.formatMessage(m.nextWindow, {
              when: formatWindow(intl, formatDate, next.scheduledStartAt, next.scheduledEndAt),
            }),
          },
        ]
      : []),
  ]

  return (
    <OverviewCard>
      <SectionHeader title={intl.formatMessage(m.alsoOnPage)} action={<PublicPageLink />} />
      {rows.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">
          {intl.formatMessage(m.nothingElse)}
        </p>
      ) : (
        <div className="divide-y divide-border/40">
          {rows.map(({ item, color, detail }) => (
            <div key={item.id} className="px-4 py-2.5 flex items-start gap-2.5">
              <span
                className="mt-1.5 h-2 w-2 rounded-full shrink-0"
                style={{ backgroundColor: color }}
              />
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  dir="auto"
                  className="text-sm font-medium text-start hover:underline underline-offset-2 line-clamp-1"
                  onClick={() => goToIncident(item.id)}
                >
                  {item.title}
                </button>
                {/* Plain text: during an outage the only coloured pill is the impact Post sets. */}
                <p className="text-xs text-muted-foreground mt-0.5 truncate">
                  {[
                    intl.formatMessage(LIFECYCLE_LABEL[item.status as StatusIncidentLifecycle]),
                    detail,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </OverviewCard>
  )
}

/** "View all", the same in every section header, with an arrow pointing the
 *  way the page reads. */
function ViewAllLink({ view }: { view: 'open' | 'maintenance' | 'all' }) {
  const intl = useIntl()
  const navigate = useNavigate({ from: Route.fullPath })
  return (
    <button
      type="button"
      onClick={() => void navigate({ to: '/admin/status', search: { view } })}
      className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
    >
      {intl.formatMessage(m.viewAll)}
      <ArrowRightIcon className="size-3 rtl:-scale-x-100" aria-hidden="true" />
    </button>
  )
}

function ActiveIncidentsCard({ incidents }: { incidents: OverviewIncident[] }) {
  const intl = useIntl()
  if (incidents.length === 0) return null
  return (
    <OverviewCard>
      <SectionHeader
        title={intl.formatMessage(m.openIncidents)}
        action={<ViewAllLink view="open" />}
      />
      <div className="divide-y divide-border/40">
        {incidents.map((incident) => (
          <LiveRow
            key={incident.id}
            item={incident}
            meta={
              <Badge variant="outline" size="sm">
                {intl.formatMessage(IMPACT_LABEL[incident.impact])}
              </Badge>
            }
          />
        ))}
      </div>
    </OverviewCard>
  )
}

/** Windows running now. They are live, like an open incident, so they read
 *  like one: when they started and the latest update, with Post update to
 *  hand. Nothing shows while none is running. */
function LiveMaintenanceCard({ windows }: { windows: OverviewIncident[] }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  if (windows.length === 0) return null

  return (
    <OverviewCard>
      <SectionHeader
        title={intl.formatMessage(m.liveMaintenance)}
        action={<ViewAllLink view="maintenance" />}
      />
      <div className="divide-y divide-border/40">
        {windows.map((w) => (
          <LiveRow
            key={w.id}
            item={w}
            meta={
              w.scheduledStartAt ? (
                <span>
                  {intl.formatMessage(m.planned, {
                    when: formatWindow(intl, formatDate, w.scheduledStartAt, w.scheduledEndAt),
                  })}
                </span>
              ) : null
            }
          />
        ))}
      </div>
    </OverviewCard>
  )
}

/** One live incident or running window: what it is, when it started, the
 *  latest update, and Post update. */
function LiveRow({ item, meta }: { item: OverviewIncident; meta?: React.ReactNode }) {
  const intl = useIntl()
  const goToIncident = useGoToIncident()
  const latest = item.updates[item.updates.length - 1]
  const lifecycle = item.status as StatusIncidentLifecycle
  return (
    <div className="px-4 py-3 space-y-2">
      <div className="flex items-start gap-2.5">
        <span
          className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: IMPACT_COLORS[item.impact] }}
        />
        <div className="flex-1 min-w-0">
          <button
            type="button"
            dir="auto"
            className="font-semibold text-sm text-start hover:underline underline-offset-2 line-clamp-1"
            onClick={() => goToIncident(item.id)}
          >
            {item.title}
          </button>
          <div className="flex items-center flex-wrap gap-2 text-[11px] text-muted-foreground mt-1">
            <LifecycleBadge status={lifecycle} />
            {meta}
            {item.affectedComponents.length > 0 && (
              <span data-affected-services="">
                {item.affectedComponents.slice(0, 3).map((c, i) => (
                  <span key={c.componentId}>
                    {i > 0 && ', '}
                    <span dir="auto">{c.name}</span>
                  </span>
                ))}
              </span>
            )}
            <span className="text-muted-foreground/50">·</span>
            <span>
              {intl.formatMessage(m.started)} <TimeAgo date={item.startedAt} />
            </span>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={() => goToIncident(item.id)}>
          {intl.formatMessage(m.postUpdate)}
        </Button>
      </div>
      {latest && (
        <p className="text-xs text-muted-foreground border-s-2 border-border ps-2.5 ms-1 line-clamp-2">
          <span className="text-foreground/80 font-medium">
            {intl.formatMessage(m.latestUpdate)} <TimeAgo date={latest.createdAt} />:
          </span>{' '}
          <Written>{latest.body}</Written>
        </p>
      )}
    </div>
  )
}

/** One card for what is ahead and what is behind: windows still ahead (one
 *  that has started is under Maintenance in progress instead), then recent
 *  incidents. A section with nothing in it is left out. */
function UpcomingAndRecentCard({
  upcoming,
  recent,
}: {
  upcoming: OverviewIncident[]
  recent: StatusOverview['recentIncidents']
}) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const goToIncident = useGoToIncident()
  const startMutation = useStartStatusMaintenanceNow()
  const [startTarget, setStartTarget] = useState<OverviewIncident | null>(null)

  if (upcoming.length === 0 && recent.length === 0) return null

  return (
    <>
      <OverviewCard>
        {upcoming.length > 0 && (
          <div data-overview-upcoming="">
            <SectionHeader
              title={intl.formatMessage(m.upcomingMaintenance)}
              action={<ViewAllLink view="maintenance" />}
            />
            <div className="divide-y divide-border/40">
              {upcoming.map((w) => (
                <div
                  key={w.id}
                  className="px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5"
                >
                  <span
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{ backgroundColor: IMPACT_COLORS.maintenance }}
                  />
                  <div className="min-w-0 flex-1 basis-40">
                    <button
                      type="button"
                      dir="auto"
                      className="block max-w-full truncate text-sm font-medium text-start hover:underline underline-offset-2"
                      onClick={() => goToIncident(w.id)}
                    >
                      {w.title}
                    </button>
                    {(w.autoStart || w.autoComplete) && (
                      <p className="text-xs text-muted-foreground">
                        {[
                          w.autoStart && intl.formatMessage(m.autoStart),
                          w.autoComplete && intl.formatMessage(m.autoComplete),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    )}
                  </div>
                  <span className="ms-5 whitespace-nowrap text-xs text-muted-foreground tabular-nums md:ms-0">
                    {formatWindow(intl, formatDate, w.scheduledStartAt, w.scheduledEndAt)}
                  </span>
                  {w.status === 'scheduled' && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="ms-auto"
                      onClick={() => setStartTarget(w)}
                      disabled={startMutation.isPending}
                    >
                      {intl.formatMessage(m.startNow)}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
        {recent.length > 0 && (
          <div data-overview-recent="">
            <SectionHeader
              title={intl.formatMessage(m.recentIncidents)}
              action={<ViewAllLink view="all" />}
              first={upcoming.length === 0}
            />
            <div className="divide-y divide-border/40">
              {recent.map((i) => (
                <div key={i.id} className="px-4 py-2.5 flex items-center gap-3">
                  <span
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{ backgroundColor: COMPONENT_STATUS_COLORS.operational }}
                  />
                  <button
                    type="button"
                    dir="auto"
                    className="min-w-0 truncate text-sm font-medium text-start hover:underline underline-offset-2"
                    onClick={() => goToIncident(i.id)}
                  >
                    {i.title}
                  </button>
                  <span className="ms-auto shrink-0 whitespace-nowrap text-xs text-muted-foreground">
                    {intl.formatMessage(m.resolved)}
                    {i.resolvedAt && (
                      <>
                        {' · '}
                        <TimeAgo date={i.resolvedAt} />
                      </>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </OverviewCard>

      <ConfirmDialog
        open={!!startTarget}
        onOpenChange={(o) => !o && setStartTarget(null)}
        title={intl.formatMessage(m.startConfirmTitle)}
        description={intl.formatMessage(m.startConfirmBody)}
        confirmLabel={intl.formatMessage(m.startNow)}
        isPending={startMutation.isPending}
        onConfirm={() => {
          if (!startTarget) return
          startMutation.mutate(startTarget.id, {
            onSuccess: () => {
              setStartTarget(null)
              toast.success(intl.formatMessage(m.started_toast))
            },
            onError: (err) => toastError(err, intl.formatMessage(m.startFailed)),
          })
        }}
      />
    </>
  )
}

/** A day's bar: green when it was all up, amber for a dip, red for real downtime. */
function uptimeColor(pct: number): string {
  if (pct >= 99.95) return COMPONENT_STATUS_COLORS.operational
  if (pct >= 99) return COMPONENT_STATUS_COLORS.degraded_performance
  return COMPONENT_STATUS_COLORS.major_outage
}

/** Uptime over 30 days, a bar a day, at the foot of the Visitors card. */
function UptimeStrip({
  days,
  uptime,
}: {
  days: StatusOverview['uptimeDays']
  uptime: number | null
}) {
  const intl = useIntl()
  if (days.length === 0) return null
  return (
    <div data-overview-uptime="" className="border-t border-border/50 px-4 pt-3 pb-3">
      <div className="flex items-baseline gap-2">
        <span className="text-xs text-muted-foreground">{intl.formatMessage(m.uptime)}</span>
        <span className="ms-auto text-sm font-semibold tabular-nums">
          {uptime === null
            ? ''
            : `${intl.formatNumber(uptime, { maximumFractionDigits: 2, minimumFractionDigits: 2 })}%`}
        </span>
      </div>
      <div className="mt-2 flex h-7 gap-[2px]" aria-hidden="true">
        {days.map((d) => (
          <span
            key={d.date}
            title={`${d.date}: ${intl.formatNumber(d.uptimePct, { maximumFractionDigits: 2 })}%`}
            className="flex-1 rounded-[2px]"
            style={{ backgroundColor: uptimeColor(d.uptimePct) }}
          />
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted-foreground">
        <span>{intl.formatMessage(m.daysAgo)}</span>
        <span>{intl.formatMessage(m.today)}</span>
      </div>
    </div>
  )
}

function OverviewSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <Skeleton className="h-40 w-full rounded-lg" />
      <Skeleton className="h-32 w-full rounded-lg" />
    </div>
  )
}
