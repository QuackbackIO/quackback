/**
 * The Maintenance page: one table of windows, In progress, Upcoming and Past
 * (folded), each section with its count. A row reads when the window runs,
 * its title and how often it repeats, how long it lasts and how many monitors
 * it holds. "Not on status page" shows only on the windows visitors will not
 * see.
 *
 * A maintenance incident no window owns (scheduled through the incidents API)
 * lists here too and opens in the incident editor.
 */
import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useIntl, type IntlShape } from 'react-intl'
import { Skeleton } from '@/components/ui/skeleton'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { PageHeader } from '@/components/shared/page-header'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { cn } from '@/lib/shared/utils'
import { IMPACT_STYLE } from '@/components/portal/status/status-colors'
import { toastError } from '@/lib/client/error-notice'
import {
  statusMaintenanceQueries,
  type StatusMaintenanceWindow,
  type StatusUnownedMaintenance,
} from '@/lib/client/queries/status'
import {
  useDeleteStatusMaintenanceWindow,
  useSetStatusMaintenanceWindowPaused,
} from '@/lib/client/mutations/status'
import {
  StatusTable,
  StatusTableHead,
  StatusTableMenu,
  StatusTableRow,
  StatusTableSection,
  EmptyCell,
} from '../status-table'
import { repeatSummary, windowLength, zonedDay, zonedTime } from './maintenance-labels'
import { ScheduleMaintenanceButton } from './schedule-maintenance-button'

/** Gutter, When, Window, then Length and Monitors from `md` up, then the menu. */
const MAINTENANCE_GRID =
  'grid-cols-[2.25rem_5.5rem_minmax(0,1fr)_2rem] md:grid-cols-[2.25rem_7.5rem_minmax(0,1fr)_6.5rem_5.5rem_2rem]'

function monitorsLabel(intl: IntlShape, count: number) {
  return intl.formatMessage(
    {
      id: 'admin.status.maintenance.list.monitors',
      defaultMessage: '{count, plural, one {# monitor} other {# monitors}}',
    },
    { count }
  )
}

function saveFailedLine(intl: IntlShape) {
  return intl.formatMessage({
    id: 'admin.status.maintenance.saveFailed',
    defaultMessage: 'The window could not be saved',
  })
}

function actionsLabel(intl: IntlShape) {
  return intl.formatMessage({ id: 'admin.shell.homeActions.actions', defaultMessage: 'Actions' })
}

function editLabel(intl: IntlShape) {
  return intl.formatMessage({ id: 'admin.status.maintenance.list.edit', defaultMessage: 'Edit' })
}

/** The When cell: the day, then the start time, both in the window's timezone; a dash with no date. */
function WhenCell({
  day,
  start,
  timeZone,
}: {
  day: Date | null
  start: Date | null
  timeZone: string
}) {
  const intl = useIntl()
  if (!day) {
    return (
      <span data-when-cell="" className="text-sm">
        <EmptyCell />
      </span>
    )
  }
  return (
    <div data-when-cell="" className="flex min-w-0 flex-col">
      <span className={cn('truncate text-sm font-medium', IMPACT_STYLE.maintenance.text)}>
        {zonedDay(intl, day, timeZone)}
      </span>
      {start && (
        <span className="truncate text-xs tabular-nums text-muted-foreground">
          {zonedTime(intl, start, timeZone)}
        </span>
      )}
    </div>
  )
}

/**
 * The Window cell: the title, then how often it repeats. "Paused" and "Not
 * on status page" sit beside the title as pills from `md` up; below it, where
 * Length and Monitors are hidden too, the second line carries all of them so
 * the title keeps the first line to itself.
 */
function WindowCell({
  title,
  flags = [],
  repeat,
  length,
  monitors,
}: {
  title: ReactNode
  flags?: string[]
  repeat: string | null
  length: string | null
  monitors: number
}) {
  const intl = useIntl()
  const small = [
    ...flags,
    ...(repeat ? [repeat] : []),
    ...(length ? [length] : []),
    monitorsLabel(intl, monitors),
  ]
  return (
    <div data-window-cell="" className="flex min-w-0 flex-col">
      <div className="flex min-w-0 items-center gap-2">
        {title}
        {flags.map((flag) => (
          <span
            key={flag}
            data-window-flag=""
            className="hidden shrink-0 rounded-full bg-muted px-1.5 text-[11px] font-medium text-muted-foreground md:inline"
          >
            {flag}
          </span>
        ))}
      </div>
      {repeat && (
        <p data-window-repeat="" className="hidden truncate text-xs text-muted-foreground md:block">
          {repeat}
        </p>
      )}
      <p data-window-small-line="" className="truncate text-xs text-muted-foreground md:hidden">
        {small.join(' · ')}
      </p>
    </div>
  )
}

function LengthCell({ minutes }: { minutes: number | null }) {
  const intl = useIntl()
  return (
    <span className="hidden truncate text-sm tabular-nums text-muted-foreground md:block">
      {minutes === null ? <EmptyCell /> : windowLength(intl, minutes)}
    </span>
  )
}

function MonitorsCell({ count }: { count: number }) {
  const intl = useIntl()
  return (
    <span className="hidden text-sm tabular-nums text-muted-foreground md:block">
      {intl.formatNumber(count)}
    </span>
  )
}

const TITLE_LINK = 'min-w-0 shrink truncate text-sm font-medium hover:underline'

function WindowRow({
  window: w,
  onDelete,
}: {
  window: StatusMaintenanceWindow
  onDelete: (w: StatusMaintenanceWindow) => void
}) {
  const intl = useIntl()
  const pause = useSetStatusMaintenanceWindowPaused()
  return (
    <StatusTableRow
      grid={MAINTENANCE_GRID}
      data-maintenance-window={w.id}
      menu={
        <StatusTableMenu label={actionsLabel(intl)}>
          <DropdownMenuItem asChild>
            <Link to="/admin/status/maintenance/$windowId" params={{ windowId: w.id }}>
              {editLabel(intl)}
            </Link>
          </DropdownMenuItem>
          {w.state !== 'past' && (
            <DropdownMenuItem
              disabled={pause.isPending}
              onClick={() =>
                pause.mutate(
                  { id: w.id, paused: !w.pausedAt },
                  { onError: (error) => toastError(error, saveFailedLine(intl)) }
                )
              }
            >
              {w.pausedAt
                ? intl.formatMessage({
                    id: 'admin.status.maintenance.resume',
                    defaultMessage: 'Resume',
                  })
                : intl.formatMessage({
                    id: 'admin.status.maintenance.pause',
                    defaultMessage: 'Pause',
                  })}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            onClick={() => onDelete(w)}
          >
            {intl.formatMessage({
              id: 'admin.status.maintenance.delete',
              defaultMessage: 'Delete',
            })}
          </DropdownMenuItem>
        </StatusTableMenu>
      }
    >
      <WhenCell
        day={w.occurrenceStartAt ?? w.lastEndedAt}
        start={w.occurrenceStartAt}
        timeZone={w.timezone}
      />
      <WindowCell
        title={
          <Link
            // While it runs, its page is where its status is set; Edit has the schedule.
            {...(w.state === 'in_progress' && w.incidentId
              ? ({
                  to: '/admin/status/incidents/$incidentId',
                  params: { incidentId: w.incidentId },
                } as const)
              : ({
                  to: '/admin/status/maintenance/$windowId',
                  params: { windowId: w.id },
                } as const))}
            dir="auto"
            title={w.title}
            className={TITLE_LINK}
          >
            {w.title}
          </Link>
        }
        flags={[
          ...(w.state === 'paused'
            ? [
                intl.formatMessage({
                  id: 'admin.status.maintenance.list.paused',
                  defaultMessage: 'Paused',
                }),
              ]
            : []),
          ...(w.postOnStatusPage
            ? []
            : [
                intl.formatMessage({
                  id: 'admin.status.maintenance.list.notPosted',
                  defaultMessage: 'Not on status page',
                }),
              ]),
        ]}
        repeat={repeatSummary(intl, w)}
        length={windowLength(intl, w.durationMinutes)}
        monitors={w.monitors.length}
      />
      <LengthCell minutes={w.durationMinutes} />
      <MonitorsCell count={w.monitors.length} />
    </StatusTableRow>
  )
}

/** A maintenance incident no window owns: it opens on its incident page. */
function UnownedRow({ item }: { item: StatusUnownedMaintenance }) {
  const intl = useIntl()
  const minutes =
    item.scheduledStartAt && item.scheduledEndAt
      ? Math.round((item.scheduledEndAt.getTime() - item.scheduledStartAt.getTime()) / 60_000)
      : null
  const params = { incidentId: item.incidentId }
  return (
    <StatusTableRow
      grid={MAINTENANCE_GRID}
      data-maintenance-incident={item.incidentId}
      menu={
        <StatusTableMenu label={actionsLabel(intl)}>
          <DropdownMenuItem asChild>
            <Link to="/admin/status/incidents/$incidentId" params={params}>
              {editLabel(intl)}
            </Link>
          </DropdownMenuItem>
        </StatusTableMenu>
      }
    >
      <WhenCell day={item.scheduledStartAt} start={item.scheduledStartAt} timeZone="UTC" />
      <WindowCell
        title={
          <Link
            to="/admin/status/incidents/$incidentId"
            params={params}
            dir="auto"
            title={item.title}
            className={TITLE_LINK}
          >
            {item.title}
          </Link>
        }
        repeat={null}
        length={minutes === null ? null : windowLength(intl, minutes)}
        monitors={item.monitorCount}
      />
      <LengthCell minutes={minutes} />
      <MonitorsCell count={item.monitorCount} />
    </StatusTableRow>
  )
}

export function MaintenanceListView() {
  const intl = useIntl()
  const { data, isLoading } = useQuery(statusMaintenanceQueries.list())
  const [pastOpen, setPastOpen] = useState(false)
  const [deleting, setDeleting] = useState<StatusMaintenanceWindow | null>(null)
  const remove = useDeleteStatusMaintenanceWindow()

  const windows = data?.windows ?? []
  const unowned = data?.unowned ?? []
  const running = windows.filter((w) => w.state === 'in_progress')
  const runningUnowned = unowned.filter((u) => u.status !== 'scheduled')
  const upcoming = windows.filter((w) => w.state === 'upcoming' || w.state === 'paused')
  const upcomingUnowned = unowned.filter((u) => u.status === 'scheduled')
  const past = windows.filter((w) => w.state === 'past')
  // The window that ran last, so the day is read in that window's own timezone.
  const lastWindow = past
    .filter((w) => !!w.lastEndedAt)
    .sort((a, b) => b.lastEndedAt!.getTime() - a.lastEndedAt!.getTime())[0]
  const last = lastWindow?.lastEndedAt

  return (
    <div className="max-w-5xl w-full flex flex-col gap-5 px-6 pt-4 pb-10">
      <PageHeader
        title={intl.formatMessage({
          id: 'admin.status.maintenance.title',
          defaultMessage: 'Maintenance',
        })}
        actions={<ScheduleMaintenanceButton variant="default" />}
      />

      {isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <StatusTable data-maintenance-table="">
          <StatusTableHead grid={MAINTENANCE_GRID}>
            <span className="truncate">
              {intl.formatMessage({ id: 'admin.status.maintenance.date', defaultMessage: 'Date' })}
            </span>
            <span className="truncate">
              {intl.formatMessage({
                id: 'admin.status.incidentEditor.window',
                defaultMessage: 'Window',
              })}
            </span>
            <span className="hidden truncate md:block">
              {intl.formatMessage({
                id: 'admin.status.incidents.summary.duration',
                defaultMessage: 'Duration',
              })}
            </span>
            <span className="hidden truncate md:block">
              {intl.formatMessage({
                id: 'admin.status.overview.monitors',
                defaultMessage: 'Monitors',
              })}
            </span>
            <span />
          </StatusTableHead>

          <StatusTableSection
            grid={MAINTENANCE_GRID}
            data-maintenance-section="in-progress"
            label={intl.formatMessage({
              id: 'admin.status.maintenance.list.inProgress',
              defaultMessage: 'In progress',
            })}
            count={intl.formatNumber(running.length + runningUnowned.length)}
          />
          {running.map((w) => (
            <WindowRow key={w.id} window={w} onDelete={setDeleting} />
          ))}
          {runningUnowned.map((u) => (
            <UnownedRow key={u.incidentId} item={u} />
          ))}

          <StatusTableSection
            grid={MAINTENANCE_GRID}
            data-maintenance-section="upcoming"
            label={intl.formatMessage({
              id: 'admin.status.maintenance.list.upcoming',
              defaultMessage: 'Upcoming',
            })}
            count={intl.formatNumber(upcoming.length + upcomingUnowned.length)}
          />
          {upcoming.map((w) => (
            <WindowRow key={w.id} window={w} onDelete={setDeleting} />
          ))}
          {upcomingUnowned.map((u) => (
            <UnownedRow key={u.incidentId} item={u} />
          ))}

          {past.length > 0 && (
            <>
              <StatusTableSection
                grid={MAINTENANCE_GRID}
                data-maintenance-section="past"
                label={intl.formatMessage({
                  id: 'admin.status.maintenance.list.past',
                  defaultMessage: 'Past',
                })}
                count={intl.formatNumber(past.length)}
                folded={!pastOpen}
                onToggle={() => setPastOpen((open) => !open)}
                summary={
                  <span className="col-start-3 col-end-[-2] truncate text-xs text-muted-foreground">
                    {last &&
                      intl.formatMessage(
                        {
                          id: 'admin.status.maintenance.list.lastRan',
                          defaultMessage: 'Last ran {day}',
                        },
                        { day: zonedDay(intl, last, lastWindow.timezone) }
                      )}
                  </span>
                }
              />
              {pastOpen &&
                past.map((w) => <WindowRow key={w.id} window={w} onDelete={setDeleting} />)}
            </>
          )}
        </StatusTable>
      )}

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
        variant="destructive"
        title={intl.formatMessage({
          id: 'admin.status.maintenance.deleteTitle',
          defaultMessage: 'Delete this maintenance window?',
        })}
        description={intl.formatMessage({
          id: 'admin.status.maintenance.deleteDescription',
          defaultMessage:
            'Its checks are no longer held, and an upcoming or running window comes off the status page.',
        })}
        confirmLabel={intl.formatMessage({
          id: 'admin.status.maintenance.delete',
          defaultMessage: 'Delete',
        })}
        isPending={remove.isPending}
        onConfirm={async () => {
          if (!deleting) return
          try {
            await remove.mutateAsync(deleting.id)
          } catch (error) {
            toastError(error, saveFailedLine(intl))
          } finally {
            setDeleting(null)
          }
        }}
      />
    </div>
  )
}
