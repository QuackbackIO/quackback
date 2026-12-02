/**
 * The Monitors list: what is down first, then everything else with healthy
 * groups folded to one line. Counts (Up, Down, Paused, Manual), search and
 * New monitor sit on top; Down monitors are pinned above the table with
 * their incident line. A manual monitor shows its public status with the
 * picker; a paused one offers Resume. Groups are renamed, reordered and
 * deleted from their header row, monitors moved from their row's menu.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useIntl, type IntlShape } from 'react-intl'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisHorizontalIcon,
} from '@heroicons/react/20/solid'
import { ViewfinderCircleIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { PageHeader } from '@/components/shared/page-header'
import { NewButton } from '@/components/shared/new-button'
import { SearchInput } from '@/components/shared/search-input'
import { EmptyState } from '@/components/shared/empty-state'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { StatusSelect } from '@/components/shared/sidebar-primitives'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/shared/utils'
import { toastError } from '@/lib/client/error-notice'
import {
  statusComponentQueries,
  statusMonitorQueries,
  type StatusComponentAdmin,
  type StatusMonitorHealthList,
} from '@/lib/client/queries/status'
import {
  useDeleteStatusComponent,
  useDeleteStatusGroup,
  useReorderStatusComponents,
  useReorderStatusGroups,
  useSetStatusComponentStatus,
  useSetStatusMonitorPaused,
  useUpdateStatusComponent,
} from '@/lib/client/mutations/status'
import { COMPONENT_STATUS_OPTIONS, type StatusComponentStatus } from '../status-admin-colors'
import { StatusNoAccess, useStatusAccess } from '../status-access'
import { GroupNameDialog } from './monitor-group-dialog'
import { MonitorIncidentLine } from './monitor-incident-line'
import {
  MonitorStatePill,
  durationLabel,
  failedLine,
  latencyLabel,
  percentLabel,
  typeLabel,
} from './monitor-labels'
import {
  buildMonitorList,
  hiddenLine,
  isChecked,
  meanUptime,
  rowState,
  type MonitorRow,
  type MonitorSection,
} from './monitor-model'

type Group = { id: string; name: string }

export function MonitorsListView() {
  const access = useStatusAccess()
  if (!access.canManage) return <StatusNoAccess view="monitors" />
  return <MonitorsList />
}

function MonitorsList() {
  const intl = useIntl()
  const [search, setSearch] = useState('')
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set())
  const [renaming, setRenaming] = useState<Group | 'new' | null>(null)
  const [deleting, setDeleting] = useState<StatusComponentAdmin | null>(null)
  const [deletingGroup, setDeletingGroup] = useState<Group | null>(null)
  const components = useQuery(statusComponentQueries.list())
  const health = useQuery(statusMonitorQueries.health())
  const deleteComponent = useDeleteStatusComponent()
  const deleteGroup = useDeleteStatusGroup()

  if (components.isLoading || !components.data) {
    return (
      <div className="max-w-5xl w-full p-6 space-y-3">
        <Skeleton className="h-8 w-48" />
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    )
  }

  const data = components.data
  const model = buildMonitorList(data, health.data?.monitors ?? [], search)
  const groups: Group[] = data.groups.map((g) => ({ id: g.id, name: g.name }))
  const empty = data.groups.length === 0 && data.ungrouped.length === 0
  const now = Date.now()

  const toggleFold = (id: string) =>
    setUnfolded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const countChips = [
    {
      key: 'up',
      n: model.counts.up,
      className: 'bg-success/15 text-success',
    },
    {
      key: 'down',
      n: model.counts.down,
      className: 'bg-destructive/15 text-destructive',
    },
    { key: 'paused', n: model.counts.paused, className: 'bg-muted text-muted-foreground' },
    { key: 'manual', n: model.counts.manual, className: 'text-muted-foreground' },
  ] as const

  return (
    <div className="max-w-5xl w-full flex flex-col flex-1 min-h-0">
      <div className="px-6 pt-4 pb-3 space-y-3">
        <PageHeader
          title={intl.formatMessage({
            id: 'admin.status.monitors.title',
            defaultMessage: 'Monitors',
          })}
          badge={
            <span className="flex flex-wrap items-center gap-1.5" data-monitor-counts="">
              {countChips
                .filter((c) => c.n > 0)
                .map((c) => (
                  <span
                    key={c.key}
                    className={cn('rounded-full px-2 py-0.5 text-xs font-medium', c.className)}
                  >
                    {countLabel(intl, c.key, c.n)}
                  </span>
                ))}
            </span>
          }
          actions={
            <>
              <div className="w-56">
                <SearchInput
                  value={search}
                  onChange={setSearch}
                  placeholder={intl.formatMessage({
                    id: 'admin.status.monitors.search',
                    defaultMessage: 'Search monitors…',
                  })}
                />
              </div>
              <Button variant="outline" size="sm" onClick={() => setRenaming('new')}>
                {intl.formatMessage({
                  id: 'admin.status.monitors.newGroup',
                  defaultMessage: 'New group',
                })}
              </Button>
              <NewButton noun="monitor" asChild>
                <Link to="/admin/status/monitors/new">
                  {intl.formatMessage({
                    id: 'admin.status.monitors.new',
                    defaultMessage: 'New monitor',
                  })}
                </Link>
              </NewButton>
            </>
          }
        />
        <PlanLine health={health.data} />
        {data.planHidden && (
          <p className="text-xs text-muted-foreground">
            {hiddenLine(data.planHidden.ids.length, data.planHidden.planName)}
          </p>
        )}
      </div>

      <div className="px-6 pb-8 space-y-4">
        {model.pinned.map((row) => (
          <div
            key={row.component.id}
            data-pinned-monitor=""
            className="overflow-hidden rounded-lg border border-destructive/30 bg-card"
          >
            <MonitorRowView row={row} groups={groups} now={now} onDelete={setDeleting} />
            {row.health?.openDowntime && (
              <MonitorIncidentLine
                downtime={row.health.openDowntime}
                now={now}
                className="border-t border-border/50 bg-muted/30 px-4 py-2"
              />
            )}
          </div>
        ))}

        {empty ? (
          <EmptyState
            icon={ViewfinderCircleIcon}
            title={intl.formatMessage({
              id: 'admin.status.monitors.empty',
              defaultMessage: 'No monitors yet',
            })}
            action={
              <NewButton noun="monitor" asChild>
                <Link to="/admin/status/monitors/new">
                  {intl.formatMessage({
                    id: 'admin.status.monitors.new',
                    defaultMessage: 'New monitor',
                  })}
                </Link>
              </NewButton>
            }
            size="compact"
          />
        ) : (
          <div className="overflow-hidden rounded-lg border border-border/60 bg-card">
            <div className="hidden md:grid grid-cols-[1fr_9rem_9rem_2rem] gap-3 border-b border-border/50 px-4 py-2 text-xs text-muted-foreground">
              <span>
                {intl.formatMessage({
                  id: 'admin.status.monitors.col.monitor',
                  defaultMessage: 'Monitor',
                })}
              </span>
              <span>
                {intl.formatMessage({
                  id: 'admin.status.monitors.col.response',
                  defaultMessage: 'Response, 24h',
                })}
              </span>
              <span className="text-right">
                {intl.formatMessage({
                  id: 'admin.status.monitors.col.uptime',
                  defaultMessage: 'Uptime, 24h',
                })}
              </span>
              <span />
            </div>
            {model.sections.length === 0 && (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.status.monitors.noMatch',
                  defaultMessage: 'No monitors match your search',
                })}
              </p>
            )}
            {model.sections.map((section, index) => {
              const key = section.group?.id ?? '__none__'
              const folded = section.foldable && !unfolded.has(key)
              return (
                <div key={key} className="border-b border-border/50 last:border-b-0">
                  <SectionHeader
                    section={section}
                    folded={folded}
                    canFold={section.foldable}
                    onToggle={() => toggleFold(key)}
                    groups={groups}
                    first={index === 0}
                    pinnedCount={section.rows.filter((r) => rowState(r) === 'down').length}
                    onRename={(g) => setRenaming(g)}
                    onDelete={(g) => setDeletingGroup(g)}
                  />
                  {!folded &&
                    section.rows
                      .filter((row) => rowState(row) !== 'down')
                      .map((row) => (
                        <MonitorRowView
                          key={row.component.id}
                          row={row}
                          groups={groups}
                          siblings={
                            // Moves rewrite the page order, so they use it, and only
                            // with every monitor of the group in view.
                            search.trim()
                              ? undefined
                              : section.group
                                ? data.groups.find((g) => g.id === section.group!.id)?.components
                                : data.ungrouped
                          }
                          indent={section.group !== null}
                          now={now}
                          onDelete={setDeleting}
                        />
                      ))}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <GroupNameDialog
        group={renaming === 'new' ? null : renaming}
        open={renaming !== null}
        onOpenChange={(open) => !open && setRenaming(null)}
      />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={intl.formatMessage({
          id: 'admin.status.monitors.delete.title',
          defaultMessage: 'Delete monitor?',
        })}
        description={intl.formatMessage(
          {
            id: 'admin.status.monitors.delete.description',
            defaultMessage: '{name} stops being checked and leaves the status page.',
          },
          { name: deleting?.name ?? '' }
        )}
        confirmLabel={intl.formatMessage({
          id: 'admin.status.monitors.delete',
          defaultMessage: 'Delete',
        })}
        variant="destructive"
        isPending={deleteComponent.isPending}
        onConfirm={async () => {
          if (!deleting) return
          try {
            await deleteComponent.mutateAsync(deleting.id)
          } catch (error) {
            toastError(error, failedLine(intl))
          } finally {
            setDeleting(null)
          }
        }}
      />
      <ConfirmDialog
        open={!!deletingGroup}
        onOpenChange={(o) => !o && setDeletingGroup(null)}
        title={intl.formatMessage({
          id: 'admin.status.monitors.deleteGroup.title',
          defaultMessage: 'Delete group?',
        })}
        description={intl.formatMessage(
          {
            id: 'admin.status.monitors.deleteGroup.description',
            defaultMessage: 'The monitors in {name} move to Not in a group.',
          },
          { name: deletingGroup?.name ?? '' }
        )}
        confirmLabel={intl.formatMessage({
          id: 'admin.status.monitors.delete',
          defaultMessage: 'Delete',
        })}
        variant="destructive"
        isPending={deleteGroup.isPending}
        onConfirm={async () => {
          if (!deletingGroup) return
          try {
            await deleteGroup.mutateAsync(deletingGroup.id)
          } catch (error) {
            toastError(error, failedLine(intl))
          } finally {
            setDeletingGroup(null)
          }
        }}
      />
    </div>
  )
}

function countLabel(intl: IntlShape, key: 'up' | 'down' | 'paused' | 'manual', n: number) {
  switch (key) {
    case 'up':
      return intl.formatMessage(
        { id: 'admin.status.monitors.count.up', defaultMessage: '{count} Up' },
        { count: n }
      )
    case 'down':
      return intl.formatMessage(
        { id: 'admin.status.monitors.count.down', defaultMessage: '{count} Down' },
        { count: n }
      )
    case 'paused':
      return intl.formatMessage(
        { id: 'admin.status.monitors.count.paused', defaultMessage: '{count} Paused' },
        { count: n }
      )
    case 'manual':
      return intl.formatMessage(
        { id: 'admin.status.monitors.count.manual', defaultMessage: '{count} Manual' },
        { count: n }
      )
  }
}

/** Remaining checked monitors on the plan, or the plan that has them. Nothing when unlimited. */
export function PlanLine({ health }: { health: StatusMonitorHealthList | undefined }) {
  const intl = useIntl()
  if (!health) return null
  const { maxMonitors, usedMonitors } = health.limits
  if (maxMonitors === null) return null
  if (maxMonitors === 0) {
    return (
      <p className="text-xs text-muted-foreground" data-plan-line="">
        {health.upgrade?.planName
          ? intl.formatMessage(
              {
                id: 'admin.status.monitors.plan.none',
                defaultMessage: 'Checked monitors come with the {plan} plan.',
              },
              { plan: health.upgrade.planName }
            )
          : intl.formatMessage({
              id: 'admin.status.monitors.plan.noneUnnamed',
              defaultMessage: 'Checked monitors are not on your plan.',
            })}{' '}
        {health.upgrade?.canUpgrade && (
          <Link
            to="/admin/settings/billing"
            search={{ checkout: undefined, billing_error: undefined }}
            className="font-medium text-foreground underline underline-offset-2"
          >
            {intl.formatMessage({
              id: 'admin.status.monitors.plan.upgrade',
              defaultMessage: 'Upgrade',
            })}
          </Link>
        )}
      </p>
    )
  }
  return (
    <p className="text-xs text-muted-foreground" data-plan-line="">
      {intl.formatMessage(
        {
          id: 'admin.status.monitors.plan.remaining',
          defaultMessage:
            '{remaining, plural, one {# checked monitor left} other {# checked monitors left}} of {max} on your plan.',
        },
        { remaining: Math.max(0, maxMonitors - usedMonitors), max: maxMonitors }
      )}
    </p>
  )
}

function SectionHeader({
  section,
  folded,
  canFold,
  onToggle,
  groups,
  first,
  pinnedCount,
  onRename,
  onDelete,
}: {
  section: MonitorSection
  folded: boolean
  canFold: boolean
  onToggle: () => void
  groups: Group[]
  first: boolean
  pinnedCount: number
  onRename: (group: Group) => void
  onDelete: (group: Group) => void
}) {
  const intl = useIntl()
  const reorderGroups = useReorderStatusGroups()
  const group = section.group
  const index = group ? groups.findIndex((g) => g.id === group.id) : -1
  const move = async (by: number) => {
    const ids = groups.map((g) => g.id)
    const [moved] = ids.splice(index, 1)
    ids.splice(index + by, 0, moved)
    try {
      await reorderGroups.mutateAsync(ids)
    } catch (error) {
      toastError(error, failedLine(intl))
    }
  }
  const uptime = meanUptime(section.rows)
  const summary = [
    intl.formatMessage(
      {
        id: 'admin.status.monitors.group.count',
        defaultMessage: '{count, plural, one {# monitor} other {# monitors}}',
      },
      { count: section.rows.length }
    ),
    section.foldable
      ? intl.formatMessage({ id: 'admin.status.monitors.group.allUp', defaultMessage: 'all up' })
      : null,
    pinnedCount > 0
      ? intl.formatMessage(
          {
            id: 'admin.status.monitors.group.downPinned',
            defaultMessage: '{count} down, pinned above',
          },
          { count: pinnedCount }
        )
      : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div
      data-monitor-group={group?.name ?? ''}
      className={cn(
        'group/header grid grid-cols-[1fr_9rem_2rem] md:grid-cols-[1fr_9rem_9rem_2rem] items-center gap-3 bg-muted/30 px-4 py-2',
        !first && 'border-t border-border/50'
      )}
    >
      <button
        type="button"
        onClick={canFold ? onToggle : undefined}
        aria-expanded={canFold ? !folded : undefined}
        className="flex min-w-0 items-center gap-1.5 text-left text-sm"
      >
        {folded ? (
          <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="truncate font-medium">
          {group?.name ??
            intl.formatMessage({
              id: 'admin.status.monitors.group.none',
              defaultMessage: 'Not in a group',
            })}
        </span>
        <span className="truncate text-xs text-muted-foreground">{summary}</span>
      </button>
      <span className="hidden md:block" />
      <span className="text-right text-xs tabular-nums text-muted-foreground">
        {folded ? percentLabel(intl, uptime) : ''}
      </span>
      {group ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              title={intl.formatMessage({
                id: 'admin.status.monitors.group.actions',
                defaultMessage: 'Group actions',
              })}
            >
              <EllipsisHorizontalIcon className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem asChild>
              <Link to="/admin/status/monitors/new" search={{ group: group.id }}>
                {intl.formatMessage({
                  id: 'admin.status.monitors.group.add',
                  defaultMessage: 'Add monitor',
                })}
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onRename(group)}>
              {intl.formatMessage({
                id: 'admin.status.monitors.group.rename',
                defaultMessage: 'Rename',
              })}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={index <= 0} onClick={() => void move(-1)}>
              {intl.formatMessage({
                id: 'admin.status.monitors.moveUp',
                defaultMessage: 'Move up',
              })}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={index === -1 || index >= groups.length - 1}
              onClick={() => void move(1)}
            >
              {intl.formatMessage({
                id: 'admin.status.monitors.moveDown',
                defaultMessage: 'Move down',
              })}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onClick={() => onDelete(group)}
            >
              {intl.formatMessage({
                id: 'admin.status.monitors.group.delete',
                defaultMessage: 'Delete group',
              })}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span />
      )}
    </div>
  )
}

/** The 24 hourly cells of a monitor's last day: red with downtime, grey with no data. */
function HourStrip({ hours }: { hours: Array<boolean | null> }) {
  if (!hours.some((h) => h !== null)) return null
  return (
    <span aria-hidden="true" className="hidden sm:flex h-3 items-stretch gap-px">
      {hours.map((down, i) => (
        <span
          key={i}
          className={cn(
            'w-[3px] rounded-[1px]',
            down === null ? 'bg-muted' : down ? 'bg-destructive' : 'bg-success'
          )}
        />
      ))}
    </span>
  )
}

function MonitorRowView({
  row,
  groups,
  siblings,
  indent,
  now,
  onDelete,
}: {
  row: MonitorRow
  groups: Group[]
  /** The monitors it is ordered among; none for a pinned row. */
  siblings?: StatusComponentAdmin[]
  indent?: boolean
  now: number
  onDelete: (component: StatusComponentAdmin) => void
}) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const navigate = useNavigate()
  const setStatus = useSetStatusComponentStatus()
  const setPaused = useSetStatusMonitorPaused()
  const update = useUpdateStatusComponent()
  const reorder = useReorderStatusComponents()
  const { component, health } = row
  const state = rowState(row)
  const checked = isChecked(component)
  const href = checked
    ? { to: '/admin/status/monitors/$monitorId' as const, params: { monitorId: component.id } }
    : { to: '/admin/status/monitors/$monitorId/edit' as const, params: { monitorId: component.id } }

  const details = [
    typeLabel(intl, component.checkType),
    checked && component.intervalSeconds
      ? durationLabel(intl, component.intervalSeconds * 1000)
      : null,
    state === 'paused' && component.pausedAt
      ? intl.formatMessage(
          { id: 'admin.status.monitors.row.pausedAgo', defaultMessage: 'paused {ago} ago' },
          { ago: durationLabel(intl, now - new Date(component.pausedAt).getTime()) }
        )
      : null,
    !checked
      ? intl.formatMessage({
          id: 'admin.status.monitors.row.setByHand',
          defaultMessage: 'status set by hand',
        })
      : null,
    component.publicName && component.visibility !== 'hidden'
      ? intl.formatMessage(
          { id: 'admin.status.monitors.row.shownAs', defaultMessage: 'Shown as {name}' },
          { name: component.publicName }
        )
      : null,
  ].filter(Boolean)

  const index = siblings?.findIndex((c) => c.id === component.id) ?? -1
  const move = async (by: number) => {
    if (!siblings) return
    const ids = siblings.map((c) => c.id)
    const [moved] = ids.splice(index, 1)
    ids.splice(index + by, 0, moved)
    try {
      await reorder.mutateAsync(ids)
    } catch (error) {
      toastError(error, failedLine(intl))
    }
  }
  const togglePause = async () => {
    try {
      await setPaused.mutateAsync({ id: component.id, paused: state !== 'paused' })
    } catch (error) {
      toastError(error, failedLine(intl))
    }
  }

  return (
    <div
      data-monitor-row={component.name}
      className={cn(
        'grid grid-cols-[1fr_9rem_2rem] md:grid-cols-[1fr_9rem_9rem_2rem] items-center gap-3 px-4 py-2.5',
        indent && 'md:pl-9',
        'border-t border-border/40 first:border-t-0'
      )}
    >
      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <Link {...href} className="truncate text-sm font-medium hover:underline">
            {component.name}
          </Link>
          {state ? (
            <MonitorStatePill state={state} since={health?.since} now={now} />
          ) : (
            <span className="rounded-full border border-border/60 px-2 py-0.5">
              <StatusSelect
                value={component.status}
                options={COMPONENT_STATUS_OPTIONS.map((o) => ({ ...o, color: '#9ca3af' }))}
                onChange={(v) =>
                  setStatus
                    .mutateAsync({ id: component.id, status: v as StatusComponentStatus })
                    .catch((error) => toastError(error, failedLine(intl)))
                }
              />
            </span>
          )}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span className="truncate">{details.join(' · ')}</span>
          {component.visibility === 'hidden' && (
            <span className="rounded-full border border-border/60 px-1.5 text-[11px]">
              {intl.formatMessage({
                id: 'admin.status.monitors.row.hidden',
                defaultMessage: 'Hidden',
              })}
            </span>
          )}
          {state === 'paused' && (
            <button
              type="button"
              onClick={() => void togglePause()}
              className="font-medium text-foreground underline-offset-2 hover:underline"
            >
              {intl.formatMessage({ id: 'admin.status.monitors.resume', defaultMessage: 'Resume' })}
            </button>
          )}
        </div>
      </div>

      <div className="hidden md:block text-xs tabular-nums text-muted-foreground">
        {component.checkType === 'heartbeat'
          ? health?.lastPingAt
            ? intl.formatMessage(
                { id: 'admin.status.monitors.row.lastPing', defaultMessage: 'Last ping {time}' },
                {
                  time: formatDate(new Date(health.lastPingAt), {
                    hour: '2-digit',
                    minute: '2-digit',
                  }),
                }
              )
            : ''
          : state === 'down' && health?.lastError
            ? health.lastError
            : latencyLabel(intl, health?.lastLatencyMs ?? null)}
      </div>

      <div className="flex items-center justify-end gap-2 text-xs tabular-nums">
        {health && <HourStrip hours={health.hours24h} />}
        <span>{percentLabel(intl, health?.uptime24h ?? null)}</span>
      </div>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            title={intl.formatMessage({
              id: 'admin.status.monitors.row.actions',
              defaultMessage: 'Monitor actions',
            })}
          >
            <EllipsisHorizontalIcon className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onClick={() =>
              void navigate({
                to: '/admin/status/monitors/$monitorId/edit',
                params: { monitorId: component.id },
              })
            }
          >
            {intl.formatMessage({ id: 'admin.status.monitors.edit', defaultMessage: 'Edit' })}
          </DropdownMenuItem>
          {checked && (
            <DropdownMenuItem onClick={() => void togglePause()}>
              {state === 'paused'
                ? intl.formatMessage({
                    id: 'admin.status.monitors.resume',
                    defaultMessage: 'Resume',
                  })
                : intl.formatMessage({
                    id: 'admin.status.monitors.pause',
                    defaultMessage: 'Pause',
                  })}
            </DropdownMenuItem>
          )}
          {siblings && (
            <>
              <DropdownMenuItem disabled={index <= 0} onClick={() => void move(-1)}>
                {intl.formatMessage({
                  id: 'admin.status.monitors.moveUp',
                  defaultMessage: 'Move up',
                })}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={index === -1 || index >= siblings.length - 1}
                onClick={() => void move(1)}
              >
                {intl.formatMessage({
                  id: 'admin.status.monitors.moveDown',
                  defaultMessage: 'Move down',
                })}
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              {intl.formatMessage({
                id: 'admin.status.monitors.moveToGroup',
                defaultMessage: 'Move to group',
              })}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {[
                {
                  id: null,
                  name: intl.formatMessage({
                    id: 'admin.status.monitors.group.none',
                    defaultMessage: 'Not in a group',
                  }),
                },
                ...groups,
              ].map((g) => (
                <DropdownMenuItem
                  key={g.id ?? '__none__'}
                  disabled={g.id === component.groupId}
                  onClick={() =>
                    update
                      .mutateAsync({ id: component.id, groupId: g.id })
                      .catch((error) => toastError(error, failedLine(intl)))
                  }
                >
                  {g.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            onClick={() => onDelete(component)}
          >
            {intl.formatMessage({ id: 'admin.status.monitors.delete', defaultMessage: 'Delete' })}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
