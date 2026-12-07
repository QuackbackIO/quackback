/**
 * The Maintenance page: what is under maintenance now (one quiet line when
 * nothing is), the windows coming up with when, how long, how often and on
 * how many monitors, and whether visitors will see them, and past windows
 * folded into one row.
 *
 * A maintenance incident no window owns (scheduled through the incidents API)
 * lists here too and opens in the incident editor.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useIntl, type IntlShape } from 'react-intl'
import { ChevronRightIcon } from '@heroicons/react/20/solid'
import { EyeSlashIcon, GlobeAltIcon } from '@heroicons/react/16/solid'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { PageHeader } from '@/components/shared/page-header'
import { Written } from '@/components/shared/written'
import { cn } from '@/lib/shared/utils'
import { IMPACT_STYLE } from '@/components/portal/status/status-colors'
import {
  statusMaintenanceQueries,
  type StatusMaintenanceWindow,
  type StatusUnownedMaintenance,
} from '@/lib/client/queries/status'
import { repeatSummary, windowLength, zonedDay, zonedTime } from './maintenance-labels'

function DateTile({ at, timeZone }: { at: Date | null; timeZone: string }) {
  const intl = useIntl()
  if (!at) return <div className="h-14 w-12 shrink-0 rounded-md border border-border/60" />
  return (
    <div className="flex h-14 w-12 shrink-0 flex-col items-center justify-center rounded-md border border-border/60 bg-background leading-none">
      <span className={cn('text-[11px] font-semibold', IMPACT_STYLE.maintenance.text)}>
        {intl.formatDate(at, { weekday: 'short', timeZone })}
      </span>
      <span className="mt-1 text-base font-semibold tabular-nums">
        {intl.formatDate(at, { day: 'numeric', timeZone })}
      </span>
      <span className="mt-0.5 text-[11px] text-muted-foreground">
        {intl.formatDate(at, { month: 'short', timeZone })}
      </span>
    </div>
  )
}

function PostedLine({ posted }: { posted: boolean }) {
  const intl = useIntl()
  return posted ? (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <GlobeAltIcon className="h-3.5 w-3.5" aria-hidden />
      {intl.formatMessage({
        id: 'admin.status.maintenance.list.posted',
        defaultMessage: 'Posted on status page',
      })}
    </p>
  ) : (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <EyeSlashIcon className="h-3.5 w-3.5" aria-hidden />
      {intl.formatMessage({
        id: 'admin.status.maintenance.list.notPosted',
        defaultMessage: 'Not on status page · silences checks and alerts only',
      })}
    </p>
  )
}

function windowMeta(intl: IntlShape, w: StatusMaintenanceWindow): string {
  const parts = [
    ...(w.occurrenceStartAt ? [zonedTime(intl, w.occurrenceStartAt, w.timezone)] : []),
    windowLength(intl, w.durationMinutes),
    repeatSummary(intl, w),
    intl.formatMessage(
      {
        id: 'admin.status.maintenance.list.monitors',
        defaultMessage: '{count, plural, one {# monitor} other {# monitors}}',
      },
      { count: w.monitors.length }
    ),
  ]
  return parts.join(' · ')
}

function WindowRow({ window: w }: { window: StatusMaintenanceWindow }) {
  const intl = useIntl()
  return (
    <li data-maintenance-window={w.id} className="flex items-start gap-3 px-4 py-3">
      <DateTile at={w.occurrenceStartAt ?? w.lastEndedAt} timeZone={w.timezone} />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <Written className="truncate">{w.title}</Written>
          {w.state === 'paused' && (
            <span className="rounded-full bg-muted px-1.5 text-[11px] font-medium text-muted-foreground">
              {intl.formatMessage({
                id: 'admin.status.maintenance.list.paused',
                defaultMessage: 'Paused',
              })}
            </span>
          )}
        </p>
        <p className="text-xs text-muted-foreground">{windowMeta(intl, w)}</p>
        <PostedLine posted={w.postOnStatusPage} />
      </div>
      <Link
        to="/admin/status/maintenance/$windowId"
        params={{ windowId: w.id }}
        aria-label={intl.formatMessage(
          { id: 'admin.status.maintenance.list.editNamed', defaultMessage: 'Edit {title}' },
          { title: w.title }
        )}
        className="text-xs text-muted-foreground hover:text-foreground"
      >
        {intl.formatMessage({ id: 'admin.status.maintenance.list.edit', defaultMessage: 'Edit' })}
      </Link>
    </li>
  )
}

/** A maintenance incident no window owns: it opens in the incident editor. */
function UnownedRow({ item }: { item: StatusUnownedMaintenance }) {
  const intl = useIntl()
  const timeZone = 'UTC'
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <DateTile at={item.scheduledStartAt} timeZone={timeZone} />
      <div className="min-w-0 flex-1 space-y-1">
        <Written as="p" className="truncate text-sm font-semibold">
          {item.title}
        </Written>
        <p className="text-xs text-muted-foreground">
          {[
            ...(item.scheduledStartAt ? [zonedTime(intl, item.scheduledStartAt, timeZone)] : []),
            ...(item.scheduledStartAt && item.scheduledEndAt
              ? [
                  windowLength(
                    intl,
                    Math.round(
                      (item.scheduledEndAt.getTime() - item.scheduledStartAt.getTime()) / 60_000
                    )
                  ),
                ]
              : []),
            intl.formatMessage(
              {
                id: 'admin.status.maintenance.list.monitors',
                defaultMessage: '{count, plural, one {# monitor} other {# monitors}}',
              },
              { count: item.monitorCount }
            ),
          ].join(' · ')}
        </p>
        <PostedLine posted />
      </div>
      <Link
        to="/admin/status"
        search={{ view: 'maintenance', incident: item.incidentId }}
        className="text-xs text-muted-foreground hover:text-foreground"
      >
        {intl.formatMessage({ id: 'admin.status.maintenance.list.edit', defaultMessage: 'Edit' })}
      </Link>
    </li>
  )
}

function SectionLabel({ label, count }: { label: string; count?: number }) {
  return (
    <h2 className="flex items-center gap-2 text-xs font-semibold">
      {label}
      {count !== undefined && (
        <span className="font-normal tabular-nums text-muted-foreground">{count}</span>
      )}
    </h2>
  )
}

function PastRow({ windows }: { windows: StatusMaintenanceWindow[] }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  if (windows.length === 0) return null
  // The window that ran last, so the day is read in that window's own timezone.
  const lastWindow = windows
    .filter((w) => !!w.lastEndedAt)
    .sort((a, b) => b.lastEndedAt!.getTime() - a.lastEndedAt!.getTime())[0]
  const last = lastWindow?.lastEndedAt
  return (
    <section className="rounded-lg border border-border/60 bg-card">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 px-4 py-2.5 text-start text-xs"
      >
        <ChevronRightIcon
          className={cn(
            'rtl:-scale-x-100 h-3.5 w-3.5 transition-transform',
            open && 'rotate-90 rtl:-rotate-90'
          )}
          aria-hidden
        />
        <span className="font-semibold">
          {intl.formatMessage({ id: 'admin.status.maintenance.list.past', defaultMessage: 'Past' })}
        </span>
        <span className="tabular-nums text-muted-foreground">{windows.length}</span>
        {last && (
          <span className="ms-auto text-muted-foreground">
            {intl.formatMessage(
              { id: 'admin.status.maintenance.list.lastRan', defaultMessage: 'Last ran {day}' },
              { day: zonedDay(intl, last, lastWindow.timezone) }
            )}
          </span>
        )}
      </button>
      {open && (
        <ul className="divide-y divide-border/50 border-t border-border/50">
          {windows.map((w) => (
            <WindowRow key={w.id} window={w} />
          ))}
        </ul>
      )}
    </section>
  )
}

export function MaintenanceListView() {
  const intl = useIntl()
  const { data, isLoading } = useQuery(statusMaintenanceQueries.list())

  const windows = data?.windows ?? []
  const unowned = data?.unowned ?? []
  const running = windows.filter((w) => w.state === 'in_progress')
  const runningUnowned = unowned.filter((u) => u.status !== 'scheduled')
  const upcoming = windows.filter((w) => w.state === 'upcoming' || w.state === 'paused')
  const upcomingUnowned = unowned.filter((u) => u.status === 'scheduled')
  const past = windows.filter((w) => w.state === 'past')
  const upcomingCount = upcoming.length + upcomingUnowned.length

  return (
    <div className="max-w-5xl w-full flex flex-col gap-5 px-6 pt-4 pb-10">
      <PageHeader
        title={intl.formatMessage({
          id: 'admin.status.maintenance.title',
          defaultMessage: 'Maintenance',
        })}
        actions={
          <Button size="sm" asChild>
            <Link to="/admin/status/maintenance/new">
              {intl.formatMessage({
                id: 'admin.status.maintenance.new',
                defaultMessage: 'New maintenance window',
              })}
            </Link>
          </Button>
        }
      />

      {isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <>
          <section className="space-y-2 border-b border-border/50 pb-4">
            {running.length + runningUnowned.length === 0 ? (
              <p className="flex items-baseline gap-2 text-xs">
                <span className="font-semibold">
                  {intl.formatMessage({
                    id: 'admin.status.maintenance.list.inProgress',
                    defaultMessage: 'In progress',
                  })}
                </span>
                <span className="text-muted-foreground">
                  {intl.formatMessage({
                    id: 'admin.status.maintenance.list.noneInProgress',
                    defaultMessage: 'None right now. Monitors are checking as normal.',
                  })}
                </span>
              </p>
            ) : (
              <>
                <SectionLabel
                  label={intl.formatMessage({
                    id: 'admin.status.maintenance.list.inProgress',
                    defaultMessage: 'In progress',
                  })}
                  count={running.length + runningUnowned.length}
                />
                <ul className="divide-y divide-border/50 rounded-lg border border-border/60 bg-card">
                  {running.map((w) => (
                    <WindowRow key={w.id} window={w} />
                  ))}
                  {runningUnowned.map((u) => (
                    <UnownedRow key={u.incidentId} item={u} />
                  ))}
                </ul>
              </>
            )}
          </section>

          <section className="space-y-2">
            <SectionLabel
              label={intl.formatMessage({
                id: 'admin.status.maintenance.list.upcoming',
                defaultMessage: 'Upcoming',
              })}
              count={upcomingCount}
            />
            {upcomingCount === 0 ? (
              <p className="text-xs text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.status.maintenance.list.noneUpcoming',
                  defaultMessage: 'Nothing scheduled.',
                })}
              </p>
            ) : (
              <ul className="divide-y divide-border/50 rounded-lg border border-border/60 bg-card">
                {upcoming.map((w) => (
                  <WindowRow key={w.id} window={w} />
                ))}
                {upcomingUnowned.map((u) => (
                  <UnownedRow key={u.incidentId} item={u} />
                ))}
              </ul>
            )}
          </section>

          <PastRow windows={past} />
        </>
      )}
    </div>
  )
}
