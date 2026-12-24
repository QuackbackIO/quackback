/**
 * The Monitors list: what is down first, then everything else with healthy
 * groups folded to one line. Counts (Up, Down, Paused, Manual), search and
 * New monitor sit on top, with Import monitors (a CSV or JSON file, loaded
 * when opened); Down monitors are pinned above the table with
 * their incident line. A manual monitor shows its public status with the
 * picker; a paused one offers Resume. Each monitor is one line; Response and
 * Uptime are left out while every monitor is manual. Groups are renamed,
 * reordered and deleted from their header row, monitors moved from their
 * row's menu.
 *
 * Monitors and groups are reordered by dragging their handle (pointer or
 * keyboard), with Move up, Move down and Move to group in the menus as the
 * other way. A monitor dropped on a group's header joins the end of that
 * group. Dragging is off while a search narrows the list, since a move
 * rewrites the order of rows that are not shown.
 */
import { lazy, Suspense, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Link, useNavigate } from '@tanstack/react-router'
import { useIntl, type IntlShape } from 'react-intl'
import { Bars3Icon } from '@heroicons/react/20/solid'
import { ViewfinderCircleIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { Written } from '@/components/shared/written'
import { Skeleton } from '@/components/ui/skeleton'
import { PageHeader } from '@/components/shared/page-header'
import { NewButton } from '@/components/shared/new-button'
import { SearchInput } from '@/components/shared/search-input'
import { EmptyState } from '@/components/shared/empty-state'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { StatusSelect } from '@/components/shared/sidebar-primitives'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/shared/utils'
import { toastError } from '@/lib/client/error-notice'
import {
  statusComponentQueries,
  statusMonitorQueries,
  type StatusComponentAdmin,
  type StatusComponentsAdmin,
  type StatusMonitorHealthList,
} from '@/lib/client/queries/status'
import {
  useDeleteStatusComponent,
  useDeleteStatusGroup,
  useReorderStatusComponents,
  useReorderStatusGroups,
  useSetStatusComponentStatus,
  useUpdateStatusComponent,
} from '@/lib/client/mutations/status'
import { componentStatusOptions, type StatusComponentStatus } from '../status-admin-colors'
import { dotLine, writtenName } from '../written-parts'
import { rootCauseText } from '../root-cause-text'
import { StatusNoAccess, useStatusAccess } from '../status-access'
import {
  EmptyCell,
  StatusTable,
  StatusTableDragHandle,
  StatusTableHead,
  StatusTableMenu,
  StatusTableRow,
  StatusTableSection,
} from '../status-table'
import { GroupNameDialog } from './monitor-group-dialog'
import { monitorReadError } from './monitor-load-error'
import { useMonitorPause } from './monitor-pause'
import { MonitorIncidentLine } from './monitor-incident-line'
import {
  MonitorAudience,
  MonitorStatePill,
  durationLabel,
  exactDuration,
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
  monitorTarget,
  moveInContainer,
  rowState,
  type MonitorRow,
  type MonitorSection,
} from './monitor-model'

type Group = { id: string; name: string; shareIncident?: boolean }

/**
 * The table's columns after the gutter: Monitor, Status, Response, Uptime and
 * the menu; in a narrow pane, Monitor, Status and the menu.
 */
const MONITOR_GRID =
  'grid-cols-[2.25rem_minmax(0,1fr)_fit-content(37%)_2rem] @3xl:grid-cols-[2.25rem_minmax(0,1fr)_9.5rem_7.5rem_9rem_2rem]'
/** The same without Response and Uptime, when every monitor is manual. */
const MANUAL_MONITOR_GRID =
  'grid-cols-[2.25rem_minmax(0,1fr)_fit-content(37%)_2rem] @3xl:grid-cols-[2.25rem_minmax(0,1fr)_10rem_2rem]'

/** The drop target id of the "Not in a group" header. */
const UNGROUPED = '__ungrouped__'

/** The list with `componentId` moved into `groupId` (null: no group) in the order `ids`. */
function withMove(
  data: StatusComponentsAdmin,
  componentId: string,
  groupId: string | null,
  ids: string[]
): StatusComponentsAdmin {
  const all = [...data.ungrouped, ...data.groups.flatMap((g) => g.components)]
  const moved = all.find((c) => c.id === componentId)
  if (!moved) return data
  const byId = new Map<string, StatusComponentAdmin>(all.map((c) => [c.id, c]))
  byId.set(componentId, { ...moved, groupId: groupId as StatusComponentAdmin['groupId'] })
  const ordered = ids.map((id) => byId.get(id)).filter((c): c is StatusComponentAdmin => !!c)
  const strip = (list: StatusComponentAdmin[]) => list.filter((c) => c.id !== componentId)
  return {
    ...data,
    ungrouped: groupId === null ? ordered : strip(data.ungrouped),
    groups: data.groups.map((g) =>
      g.id === groupId ? { ...g, components: ordered } : { ...g, components: strip(g.components) }
    ),
  }
}

const MonitorImportDialog = lazy(() => import('./monitor-import-dialog'))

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
  const [importing, setImporting] = useState(false)
  const [deleting, setDeleting] = useState<StatusComponentAdmin | null>(null)
  const [deletingGroup, setDeletingGroup] = useState<Group | null>(null)
  const components = useQuery(statusComponentQueries.list())
  const health = useQuery(statusMonitorQueries.health())
  const deleteComponent = useDeleteStatusComponent()
  const deleteGroup = useDeleteStatusGroup()
  const queryClient = useQueryClient()
  const update = useUpdateStatusComponent()
  const reorder = useReorderStatusComponents()
  const reorderGroups = useReorderStatusGroups()
  const [dragging, setDragging] = useState<string | null>(null)
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const readError = monitorReadError(components, health)
  if (!components.data || !health.data) {
    if (readError) return <div className="max-w-5xl p-4">{readError}</div>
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
  const model = buildMonitorList(data, health.data.monitors, search)
  const groups: Group[] = data.groups.map((g) => ({
    id: g.id,
    name: g.name,
    shareIncident: g.shareIncident,
  }))
  const empty = data.groups.length === 0 && data.ungrouped.length === 0
  const now = Date.now()
  const dragDisabled = search.trim() !== ''
  // Response and Uptime measure checks, so they show unless every monitor (searched or not) is manual.
  const metrics = [...data.ungrouped, ...data.groups.flatMap((g) => g.components)].some(isChecked)
  const grid = metrics ? MONITOR_GRID : MANUAL_MONITOR_GRID
  const listKey = statusComponentQueries.list().queryKey

  async function onDragEnd({ active, over }: DragEndEvent) {
    setDragging(null)
    if (!over || active.id === over.id || dragDisabled) return
    const activeId = String(active.id)
    const overId = String(over.id)
    const groupIds: string[] = data.groups.map((g) => g.id)
    try {
      if (groupIds.includes(activeId)) {
        if (!groupIds.includes(overId)) return
        const ids = moveInContainer(data.groups, activeId, overId)
        queryClient.setQueryData(listKey, {
          ...data,
          groups: ids.map((id) => data.groups.find((g) => g.id === id)!),
        })
        await reorderGroups.mutateAsync(ids)
        return
      }
      const all = [...data.ungrouped, ...data.groups.flatMap((g) => g.components)]
      const moving = all.find((c) => c.id === activeId)
      if (!moving) return
      const overComponent = all.find((c) => c.id === overId)
      const dest =
        overId === UNGROUPED
          ? null
          : groupIds.includes(overId)
            ? overId
            : (overComponent?.groupId ?? null)
      const container =
        dest === null ? data.ungrouped : data.groups.find((g) => g.id === dest)!.components
      const ids = moveInContainer(container, activeId, overComponent ? overId : null)
      queryClient.setQueryData(listKey, withMove(data, activeId, dest, ids))
      if (dest !== moving.groupId) await update.mutateAsync({ id: activeId, groupId: dest })
      await reorder.mutateAsync(ids)
    } catch (error) {
      toastError(error, failedLine(intl))
      void queryClient.invalidateQueries({ queryKey: listKey })
    }
  }

  const draggedName =
    dragging === null
      ? null
      : (data.groups.find((g) => g.id === dragging)?.name ??
        [...data.ungrouped, ...data.groups.flatMap((g) => g.components)].find(
          (c) => c.id === dragging
        )?.name ??
        null)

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
    <div className="@container max-w-5xl w-full min-w-0 flex flex-col flex-1 min-h-0">
      <div className="px-3 pt-4 pb-3 @xl:px-6 space-y-3">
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
              <div className="w-full @xl:w-56">
                <SearchInput
                  value={search}
                  onChange={setSearch}
                  placeholder={intl.formatMessage({
                    id: 'admin.status.monitors.search',
                    defaultMessage: 'Search monitors…',
                  })}
                />
              </div>
              <div className="flex min-w-0 flex-wrap gap-1 @xl:gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setImporting(true)}
                  data-import-monitors=""
                >
                  {intl.formatMessage({
                    id: 'admin.status.monitors.import.open',
                    defaultMessage: 'Import',
                  })}
                </Button>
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
              </div>
            </>
          }
        />
        {readError}
        <PlanLine health={health.data} />
        {importing && (
          <Suspense fallback={null}>
            <MonitorImportDialog open={importing} onOpenChange={setImporting} />
          </Suspense>
        )}
        {data.planHidden && (
          <p className="text-xs text-muted-foreground">
            {hiddenLine(intl, data.planHidden.ids.length, data.planHidden.planName)}
          </p>
        )}
      </div>

      <div className="px-3 pb-8 space-y-4 @xl:px-6">
        {model.pinned.map((row) => (
          <StatusTable
            key={row.component.id}
            data-pinned-monitor=""
            className="border-destructive/30"
          >
            <MonitorRowView
              grid={grid}
              metrics={metrics}
              row={row}
              groups={groups}
              now={now}
              onDelete={setDeleting}
            />
            {row.health?.openDowntime && (
              <MonitorIncidentLine
                downtime={row.health.openDowntime}
                stale={!!readError}
                hidden={row.component.visibility === 'hidden'}
                now={now}
                className="border-t border-border/50 bg-muted/30 py-2 px-3 @xl:ps-14 @xl:pe-4"
              />
            )}
          </StatusTable>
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
          <StatusTable>
            <StatusTableHead grid={grid}>
              <span>
                {intl.formatMessage({
                  id: 'admin.status.monitors.col.monitor',
                  defaultMessage: 'Monitor',
                })}
              </span>
              <span>
                {intl.formatMessage({
                  id: 'admin.status.incidentEditor.status',
                  defaultMessage: 'Status',
                })}
              </span>
              {metrics && (
                <>
                  <span className="hidden text-end @3xl:block">
                    {intl.formatMessage({
                      id: 'admin.status.monitors.col.response',
                      defaultMessage: 'Last result',
                    })}
                  </span>
                  <span className="hidden text-end @3xl:block">
                    {intl.formatMessage({
                      id: 'admin.status.monitors.col.uptime',
                      defaultMessage: 'Uptime, 24h',
                    })}
                  </span>
                </>
              )}
              <span />
            </StatusTableHead>
            {model.sections.length === 0 && (
              <p className="border-t border-border/50 px-4 py-6 text-center text-sm text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.status.monitors.noMatch',
                  defaultMessage: 'No monitors match your search',
                })}
              </p>
            )}
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragStart={({ active }: DragStartEvent) => setDragging(String(active.id))}
              onDragEnd={(e) => void onDragEnd(e)}
              onDragCancel={() => setDragging(null)}
            >
              <SortableContext
                items={[...model.sections.map((s) => s.group?.id ?? UNGROUPED)]}
                strategy={verticalListSortingStrategy}
              >
                {model.sections.map((section) => {
                  const key = section.group?.id ?? '__none__'
                  const folded = section.foldable && !unfolded.has(key)
                  const visible = folded
                    ? []
                    : section.rows.filter((row) => rowState(row) !== 'down')
                  return (
                    <div key={key}>
                      <SectionHeader
                        grid={grid}
                        metrics={metrics}
                        dragDisabled={dragDisabled}
                        section={section}
                        folded={folded}
                        canFold={section.foldable}
                        onToggle={() => toggleFold(key)}
                        groups={groups}
                        pinnedCount={section.rows.filter((r) => rowState(r) === 'down').length}
                        onRename={(g) => setRenaming(g)}
                        onDelete={(g) => setDeletingGroup(g)}
                      />
                      <SortableContext
                        items={visible.map((row) => row.component.id)}
                        strategy={verticalListSortingStrategy}
                      >
                        {visible.map((row) => (
                          <MonitorRowView
                            key={row.component.id}
                            sortable
                            dragDisabled={dragDisabled}
                            grid={grid}
                            metrics={metrics}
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
                            now={now}
                            onDelete={setDeleting}
                          />
                        ))}
                      </SortableContext>
                    </div>
                  )
                })}
              </SortableContext>
              <DragOverlay>
                {draggedName ? (
                  <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium shadow-lg">
                    <Bars3Icon className="size-3.5 text-muted-foreground" />
                    {draggedName}
                  </div>
                ) : null}
              </DragOverlay>
            </DndContext>
          </StatusTable>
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
  grid,
  metrics,
  dragDisabled,
  section,
  folded,
  canFold,
  onToggle,
  groups,
  pinnedCount,
  onRename,
  onDelete,
}: {
  grid: string
  metrics: boolean
  dragDisabled: boolean
  section: MonitorSection
  folded: boolean
  canFold: boolean
  onToggle: () => void
  groups: Group[]
  pinnedCount: number
  onRename: (group: Group) => void
  onDelete: (group: Group) => void
}) {
  const intl = useIntl()
  const reorderGroups = useReorderStatusGroups()
  const group = section.group
  const index = group ? groups.findIndex((g) => g.id === group.id) : -1
  const sortable = useSortable({
    id: group?.id ?? UNGROUPED,
    disabled: { draggable: dragDisabled || !group, droppable: dragDisabled },
  })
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
  // The rollup: Down monitors pinned above, or "all up" only when every one is healthy.
  const rollup =
    pinnedCount > 0 ? (
      <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-destructive">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-destructive" />
        <span className="truncate @sm:hidden">{countLabel(intl, 'down', pinnedCount)}</span>
        <span className="hidden truncate @sm:inline">
          {intl.formatMessage(
            {
              id: 'admin.status.monitors.group.downPinned',
              defaultMessage: '{count} down, pinned above',
            },
            { count: pinnedCount }
          )}
        </span>
      </span>
    ) : section.foldable ? (
      <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
        <span className="truncate">
          {intl.formatMessage({
            id: 'admin.status.monitors.group.allUp',
            defaultMessage: 'all up',
          })}
        </span>
      </span>
    ) : null

  return (
    <StatusTableSection
      grid={grid}
      rowRef={sortable.setNodeRef}
      style={{
        transform: CSS.Transform.toString(sortable.transform),
        transition: sortable.transition,
        opacity: sortable.isDragging ? 0.5 : undefined,
      }}
      data-monitor-group={group?.name ?? ''}
      className={cn(sortable.isOver && !sortable.isDragging && 'bg-muted')}
      label={
        group ? (
          <span dir="auto" className="block truncate" title={group.name}>
            {group.name}
          </span>
        ) : (
          intl.formatMessage({
            id: 'admin.status.monitors.group.none',
            defaultMessage: 'Not in a group',
          })
        )
      }
      count={intl.formatNumber(section.rows.length)}
      folded={folded}
      onToggle={canFold ? onToggle : undefined}
      handle={
        group && !dragDisabled ? (
          <StatusTableDragHandle
            label={dragLabel(intl)}
            activatorRef={sortable.setActivatorNodeRef}
            {...sortable.attributes}
            {...sortable.listeners}
          />
        ) : undefined
      }
      summary={
        <>
          <span className="flex min-w-0 justify-end @3xl:justify-start">{rollup}</span>
          {metrics && (
            <>
              <span className="hidden @3xl:block" />
              <span className="hidden text-end text-xs tabular-nums text-muted-foreground @3xl:block">
                {folded ? percentLabel(intl, meanUptime(section.rows)) : ''}
              </span>
            </>
          )}
        </>
      }
      actions={
        group ? (
          <StatusTableMenu
            label={intl.formatMessage({
              id: 'admin.status.monitors.group.actions',
              defaultMessage: 'Group actions',
            })}
          >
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
          </StatusTableMenu>
        ) : undefined
      }
    />
  )
}

function dragLabel(intl: IntlShape) {
  return intl.formatMessage({
    id: 'admin.status.monitors.dragHandle',
    defaultMessage: 'Drag to reorder',
  })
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
  sortable: inTable = false,
  dragDisabled = true,
  grid,
  metrics,
  row,
  groups,
  siblings,
  now,
  onDelete,
}: {
  /** A row of the table, which can be dragged; pinned rows cannot. */
  sortable?: boolean
  dragDisabled?: boolean
  grid: string
  /** Whether the Response and Uptime columns are shown. */
  metrics: boolean
  row: MonitorRow
  groups: Group[]
  /** The monitors it is ordered among; none for a pinned row. */
  siblings?: StatusComponentAdmin[]
  now: number
  onDelete: (component: StatusComponentAdmin) => void
}) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const navigate = useNavigate()
  const setStatus = useSetStatusComponentStatus()
  const update = useUpdateStatusComponent()
  const reorder = useReorderStatusComponents()
  const { component, health } = row
  const drag = useSortable({
    id: component.id,
    disabled: !inTable || dragDisabled,
  })
  const state = rowState(row)
  const pause = useMonitorPause(component, state === 'paused')
  const checked = isChecked(component)
  const href = checked
    ? { to: '/admin/status/monitors/$monitorId' as const, params: { monitorId: component.id } }
    : { to: '/admin/status/monitors/$monitorId/edit' as const, params: { monitorId: component.id } }

  const kind = dotLine([
    typeLabel(intl, component.checkType),
    checked && component.intervalSeconds ? exactDuration(intl, component.intervalSeconds) : null,
  ])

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
  const target = monitorTarget(component)
  const cause = state === 'down' ? health?.openDowntime?.rootCause || health?.lastError : null
  const alias =
    component.visibility !== 'hidden' &&
    component.publicName &&
    component.publicName !== component.name
      ? component.publicName
      : null
  const time = (iso: string) => formatDate(new Date(iso), { hour: '2-digit', minute: '2-digit' })
  // A manual monitor has no checks to measure, so its metric cells are empty.
  const response = !checked ? (
    <EmptyCell />
  ) : component.checkType === 'inbound' ? (
    health?.lastAlertAt ? (
      intl.formatMessage(
        { id: 'admin.status.monitors.row.lastAlert', defaultMessage: 'Last alert {time}' },
        { time: time(health.lastAlertAt) }
      )
    ) : (
      ''
    )
  ) : component.checkType === 'heartbeat' ? (
    health?.lastPingAt ? (
      intl.formatMessage(
        { id: 'admin.status.monitors.row.lastPing', defaultMessage: 'Last ping {time}' },
        { time: time(health.lastPingAt) }
      )
    ) : (
      ''
    )
  ) : (
    latencyLabel(intl, health?.lastLatencyMs ?? null)
  )

  return (
    <StatusTableRow
      grid={grid}
      rowRef={inTable ? drag.setNodeRef : undefined}
      style={
        inTable
          ? {
              transform: CSS.Transform.toString(drag.transform),
              transition: drag.transition,
              opacity: drag.isDragging ? 0.5 : undefined,
            }
          : undefined
      }
      data-monitor-row={component.name}
      className={cn(
        'gap-x-1 pe-1 py-2 @xl:gap-x-3 @xl:pe-4',
        !inTable && '@max-xl:grid-cols-[0_minmax(0,1fr)_fit-content(36%)_2rem]'
      )}
      handle={
        inTable && !dragDisabled ? (
          <StatusTableDragHandle
            label={dragLabel(intl)}
            activatorRef={drag.setActivatorNodeRef}
            {...drag.attributes}
            {...drag.listeners}
          />
        ) : undefined
      }
      menu={
        <StatusTableMenu
          label={intl.formatMessage({
            id: 'admin.status.monitors.row.actions',
            defaultMessage: 'Monitor actions',
          })}
        >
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
            <DropdownMenuItem onClick={pause.toggle} disabled={pause.pending}>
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
                  <Written>{g.name}</Written>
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
        </StatusTableMenu>
      }
    >
      <div data-name-cell="" className="min-w-0 space-y-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2">
          <Link
            {...href}
            dir="auto"
            title={component.name}
            className="max-w-full truncate text-sm font-medium hover:underline"
          >
            {component.name}
          </Link>
          {component.visibility !== 'everyone' && (
            <MonitorAudience visibility={component.visibility} />
          )}
        </div>
        {alias && (
          <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {intl.formatMessage(
              { id: 'admin.status.monitors.row.shownAs', defaultMessage: 'Shown as {name}' },
              { name: writtenName(alias) }
            )}
          </div>
        )}
        {cause ? (
          <div className="text-xs text-destructive [overflow-wrap:anywhere]">
            {rootCauseText(intl, cause)}
          </div>
        ) : (
          <div className="truncate text-xs text-muted-foreground" title={target ?? undefined}>
            {dotLine([kind, target ? <bdi dir="ltr">{target}</bdi> : null])}
          </div>
        )}
      </div>

      <div
        data-status-cell=""
        className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 [overflow-wrap:anywhere]"
      >
        {pause.dialog}
        {state === 'paused' ? (
          <>
            <span className="inline-flex shrink-0 items-center gap-1 text-xs">
              <MonitorStatePill state="paused" />
              {component.pausedAt && (
                <span className="hidden text-muted-foreground tabular-nums @xl:inline">
                  {durationLabel(intl, now - new Date(component.pausedAt).getTime())}
                </span>
              )}
            </span>
            <button
              type="button"
              onClick={pause.toggle}
              disabled={pause.pending}
              className="shrink-0 text-xs font-medium text-foreground underline-offset-2 hover:underline"
            >
              {intl.formatMessage({
                id: 'admin.status.monitors.resume',
                defaultMessage: 'Resume',
              })}
            </button>
          </>
        ) : state ? (
          <MonitorStatePill state={state} since={health?.since} now={now} />
        ) : (
          <StatusSelect
            chevron
            value={component.status}
            options={componentStatusOptions(intl)}
            onChange={(v) =>
              setStatus
                .mutateAsync({ id: component.id, status: v as StatusComponentStatus })
                .catch((error) => toastError(error, failedLine(intl)))
            }
          />
        )}
      </div>

      {metrics && (
        <>
          <div
            data-response-cell=""
            title={typeof response === 'string' ? response : undefined}
            className={cn(
              'hidden min-w-0 truncate text-end text-xs tabular-nums @3xl:block',
              'text-muted-foreground'
            )}
          >
            {response}
          </div>
          <div
            data-uptime-cell=""
            className={cn(
              'hidden items-center justify-end gap-2 text-xs tabular-nums @3xl:flex',
              !checked && 'text-muted-foreground'
            )}
          >
            {checked && health && health.hours24h.some((hour) => hour !== null) ? (
              <>
                <HourStrip hours={health.hours24h} />
                <span>{percentLabel(intl, health?.uptime24h ?? null)}</span>
              </>
            ) : (
              <EmptyCell />
            )}
          </div>
        </>
      )}
    </StatusTableRow>
  )
}
