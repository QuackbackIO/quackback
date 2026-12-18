/**
 * Workflows manager (AI & Automation, support platform §4.6). A grouped,
 * filterable directory: customer-facing first (first-match order), then
 * background. "New workflow" lives in the page header and opens either the
 * template gallery or a blank draft. Editing happens on the fullscreen
 * builder route; this component lists, filters, and manages lifecycle.
 */
import { lazy, Suspense, useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { FormattedMessage, useIntl, type IntlShape, type MessageDescriptor } from 'react-intl'
import { toast } from 'sonner'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  ChevronRightIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassIcon,
  PencilSquareIcon,
  PlusIcon,
  SparklesIcon,
} from '@heroicons/react/24/outline'
import { BoltIcon, ChevronDownIcon } from '@heroicons/react/24/solid'
import type { WorkflowDTO } from '@/lib/server/functions/workflows'
import { workflowsQuery } from '@/lib/client/queries/workflows'
import { workflowEffectivenessQuery } from '@/lib/client/queries/workflow-reporting'
import {
  useCreateWorkflow,
  useSetWorkflowStatus,
  useDeleteWorkflow,
  useReorderWorkflows,
} from '@/lib/client/mutations/workflows'
import {
  ACTION_MESSAGES,
  BLOCK_STEP_MESSAGES,
  CONDITION_FIELD_MESSAGES,
  AUTHORABLE_TRIGGER_MESSAGES,
  countSetupIssues,
  graphToTree,
  isAttributeField,
  attributeKeyFromField,
  newTree,
  stepPaths,
  treeToGraph,
  triggerLabel,
  validateGraph,
  type GraphCondition,
  type TreeStep,
} from './workflow-graph'
import { WorkflowTemplateGallery } from './workflow-template-gallery'
import type { WorkflowTemplate } from './workflow-templates'
import { UpgradeModal } from '@/components/admin/upgrade'
import { isPlanRefusal } from '@/lib/shared/describe-upgrade'
import { cn } from '@/lib/shared/utils'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { RowActions } from '@/components/admin/settings/settings-list'
import { WorkflowFilters } from './workflow-filters'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useFormatNumber } from '@/components/ui/format-number'
import { Input } from '@/components/ui/input'
import { EmptyState } from '@/components/shared/empty-state'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

const WorkflowRunsSheet = lazy(() =>
  import('./workflow-runs-sheet').then((m) => ({ default: m.WorkflowRunsSheet }))
)

const CLASSES = [
  {
    value: 'customer_facing',
    label: { id: 'automation.workflows.customerFacing', defaultMessage: 'Customer-facing' },
  },
  {
    value: 'background',
    label: { id: 'automation.workflows.background', defaultMessage: 'Background' },
  },
] as const

const STATUSES = ['draft', 'live', 'paused'] as const
type StatusValue = (typeof STATUSES)[number]

const STATUS_LABEL: Record<StatusValue, MessageDescriptor> = {
  live: { id: 'admin.automation.workflows.live', defaultMessage: 'Live' },
  paused: { id: 'admin.automation.workflows.paused', defaultMessage: 'Paused' },
  draft: { id: 'admin.automation.workflows.draft', defaultMessage: 'Draft' },
}

const STATUS_ACTION_LABEL: Record<StatusValue, MessageDescriptor> = {
  live: { id: 'admin.automation.workflows.setLive', defaultMessage: 'Set live' },
  paused: { id: 'admin.automation.workflows.pause', defaultMessage: 'Pause' },
  draft: { id: 'admin.automation.workflows.markAsDraft', defaultMessage: 'Mark as draft' },
}

type EffectivenessMetrics = {
  started: number
  completed: number
  sentRuns: number
  engagedRuns: number
}
type EffectivenessMap = Map<string, EffectivenessMetrics>

/**
 * The group's ids after dropping `activeId` onto `overId`, or null when the
 * drop is a no-op (same slot, or an id the group doesn't hold) and there is
 * nothing to persist.
 */
export function reorderGroup(
  ids: readonly string[],
  activeId: string,
  overId: string
): string[] | null {
  const from = ids.indexOf(activeId)
  const to = ids.indexOf(overId)
  if (from === -1 || to === -1 || from === to) return null
  return arrayMove([...ids], from, to)
}

/**
 * Each customer-facing workflow's visual rank in stored order — including
 * draft and paused rows. That is the order they will take when live.
 * Background workflows never take a rank.
 */
export function firstMatchRanks(items: readonly WorkflowDTO[]): Map<string, number> {
  const ranks = new Map<string, number>()
  items.filter((wf) => wf.class === 'customer_facing').forEach((wf, i) => ranks.set(wf.id, i + 1))
  return ranks
}

export function needsSetupBadgeText(
  intl: IntlShape,
  counts: {
    branchOptions: number
    other: number
  }
): string | null {
  const total = counts.branchOptions + counts.other
  if (total === 0) return null
  if (counts.other === 0) {
    return intl.formatMessage(
      {
        id: 'automation.workflows.needsSetupBranch',
        defaultMessage:
          'Needs setup · {count, plural, one {# branch option} other {# branch options}}',
      },
      { count: counts.branchOptions }
    )
  }
  return intl.formatMessage(
    { id: 'automation.workflows.needsSetup', defaultMessage: 'Needs setup · {count}' },
    { count: total }
  )
}

function conditionFieldLabel(intl: IntlShape, field: string): string {
  const staticMessage = (CONDITION_FIELD_MESSAGES as Record<string, MessageDescriptor | undefined>)[
    field
  ]
  if (staticMessage) return intl.formatMessage(staticMessage)
  if (isAttributeField(field)) return attributeKeyFromField(field).replace(/_/g, ' ')
  return field
}

function firstConditionField(condition: GraphCondition | undefined): string | undefined {
  if (!condition || typeof condition !== 'object') return undefined
  const rec = condition as Record<string, unknown>
  if (typeof rec.field === 'string') return rec.field
  const children = [
    ...(Array.isArray(rec.all) ? rec.all : []),
    ...(Array.isArray(rec.any) ? rec.any : []),
  ]
  for (const child of children) {
    const field = firstConditionField(child as GraphCondition)
    if (field) return field
  }
  return undefined
}

function shortStepLabel(intl: IntlShape, step: TreeStep): string {
  switch (step.kind) {
    case 'action':
      return intl.formatMessage(ACTION_MESSAGES[step.action.type])
    case 'condition': {
      const field = firstConditionField(step.condition)
      return field
        ? conditionFieldLabel(intl, field)
        : intl.formatMessage({
            id: 'admin.automation.workflows.condition',
            defaultMessage: 'Condition',
          })
    }
    case 'wait':
      return intl.formatMessage({ id: 'admin.automation.workflows.wait', defaultMessage: 'Wait' })
    case 'branch': {
      const field = firstConditionField(step.paths[0]?.condition)
      return field
        ? intl.formatMessage(
            { id: 'admin.automation.workflows.branchOn', defaultMessage: 'Branch on {field}' },
            { field: conditionFieldLabel(intl, field) }
          )
        : intl.formatMessage({ id: 'admin.automation.workflows.branch', defaultMessage: 'Branch' })
    }
    case 'message':
    case 'send_ticket_form':
    case 'show_reply_time':
    case 'disable_composer':
    case 'collect_data':
    case 'collect_reply':
    case 'let_assistant_answer':
    case 'reply_buttons':
    case 'request_csat':
      return intl.formatMessage(BLOCK_STEP_MESSAGES[step.kind])
  }
}

export function workflowStepSummary(intl: IntlShape, graph: unknown): string {
  const checked = validateGraph(graph)
  if (!checked.ok) return ''
  const tree = graphToTree(checked.value)
  if (!tree.ok) return ''
  const labels: string[] = []
  const walk = (steps: TreeStep[]) => {
    for (const step of steps) {
      if (labels.length >= 3) return
      labels.push(shortStepLabel(intl, step))
      const paths = stepPaths(step)
      if (paths) {
        for (const path of paths) walk(path.steps)
      }
    }
  }
  walk(tree.value.steps)
  return labels.join(' · ')
}

export function WorkflowsManager({
  entitled = true,
  children,
  after,
}: {
  entitled?: boolean
  /** A note shown above the list. */
  children?: ReactNode
  /** Page content shown below the list. */
  after?: ReactNode
}) {
  const intl = useIntl()
  const navigate = useNavigate()
  const { data: workflows } = useQuery(workflowsQuery())
  const { data: effectiveness } = useQuery(workflowEffectivenessQuery())
  const create = useCreateWorkflow()
  const setStatus = useSetWorkflowStatus()
  const del = useDeleteWorkflow()
  const reorder = useReorderWorkflows()
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusValue | null>(null)
  const [typeFilter, setTypeFilter] = useState<(typeof CLASSES)[number]['value'] | null>(null)
  const [galleryOpen, setGalleryOpen] = useState(false)
  const [upgradeOpen, setUpgradeOpen] = useState(false)
  const [deleting, setDeleting] = useState<WorkflowDTO | null>(null)
  const [runsWorkflow, setRunsWorkflow] = useState<WorkflowDTO | null>(null)

  const refuseOr = (run: () => void) => {
    if (!entitled) {
      setUpgradeOpen(true)
      return
    }
    run()
  }

  const metricsByWorkflow: EffectivenessMap = useMemo(() => {
    const map: EffectivenessMap = new Map()
    for (const row of effectiveness ?? []) {
      map.set(row.workflowId, {
        started: row.started,
        completed: row.completed,
        sentRuns: row.sentRuns,
        engagedRuns: row.engagedRuns,
      })
    }
    return map
  }, [effectiveness])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (workflows ?? []).filter((wf) => {
      if (q && !wf.name.toLowerCase().includes(q)) return false
      if (statusFilter !== null && wf.status !== statusFilter) return false
      if (typeFilter !== null && wf.class !== typeFilter) return false
      return true
    })
  }, [workflows, search, statusFilter, typeFilter])

  const groups = useMemo(
    () =>
      CLASSES.map((cls) => ({
        cls,
        items: filtered.filter((wf) => wf.class === cls.value),
      })).filter((g) => g.items.length > 0),
    [filtered]
  )

  const ranks = useMemo(() => firstMatchRanks(workflows ?? []), [workflows])

  const goToBuilder = (workflowId: string) => {
    void navigate({
      to: '/admin/settings/workflows/$workflowId',
      params: { workflowId },
    })
  }

  const createFromScratch = () => {
    refuseOr(() => {
      create.mutate(
        {
          name: 'Untitled workflow',
          class: 'customer_facing',
          triggerType: 'conversation.created',
          graph: treeToGraph(newTree()),
        },
        {
          onSuccess: (wf) => goToBuilder(wf.id),
          onError: (error) => {
            if (isPlanRefusal(error)) setUpgradeOpen(true)
            else
              toast.error(
                intl.formatMessage({
                  id: 'admin.automation.workflows.couldNotCreate',
                  defaultMessage: 'Could not create the workflow',
                })
              )
          },
        }
      )
    })
  }

  const createFromTemplate = (template: WorkflowTemplate) => {
    setGalleryOpen(false)
    refuseOr(() => {
      create.mutate(template.payload, {
        onSuccess: (wf) => goToBuilder(wf.id),
        onError: (error) => {
          if (isPlanRefusal(error)) setUpgradeOpen(true)
          else
            toast.error(
              intl.formatMessage({
                id: 'admin.automation.workflows.couldNotCreateFromTemplate',
                defaultMessage: 'Could not create the workflow from this template',
              })
            )
        },
      })
    })
  }

  const handleSetStatus = (id: string, status: StatusValue) =>
    setStatus.mutate(
      { id, status },
      {
        onError: () =>
          toast.error(
            intl.formatMessage({
              id: 'admin.automation.workflows.couldNotUpdateStatus',
              defaultMessage: 'Could not update status',
            })
          ),
      }
    )

  const handleDelete = () => {
    if (!deleting) return
    del.mutate(deleting.id, {
      onSuccess: () => setDeleting(null),
      onError: () =>
        toast.error(
          intl.formatMessage({
            id: 'admin.automation.workflows.couldNotDeleteWorkflow',
            defaultMessage: 'Could not delete workflow',
          })
        ),
    })
  }

  // A narrowed list shows a subset of each group in the same visual order, so a
  // drop inside it would silently decide the priority of rows it isn't showing.
  // Reordering is therefore only offered on the unfiltered list.
  const isFiltered = search.trim() !== '' || statusFilter !== null || typeFilter !== null

  const handleDragEnd = (items: WorkflowDTO[], event: DragEndEvent) => {
    const { active, over } = event
    if (!over) return
    const ids = reorderGroup(
      items.map((wf) => wf.id),
      String(active.id),
      String(over.id)
    )
    if (!ids) return
    reorder.mutate(
      { ids },
      {
        onError: () =>
          toast.error(
            intl.formatMessage({
              id: 'admin.automation.workflows.couldNotSavePriority',
              defaultMessage: 'Could not save the new priority',
            })
          ),
      }
    )
  }

  const hasAnyWorkflows = (workflows?.length ?? 0) > 0

  const newWorkflowMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm">
          <PlusIcon className="size-4" />
          {intl.formatMessage({
            id: 'automation.workflows.new',
            defaultMessage: 'New workflow',
          })}
          <ChevronDownIcon className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {/* Deferred one tick: opening a dialog synchronously from a
            dropdown item's onClick races the menu's own teardown — the
            dialog captures the menu's body pointer-events lock as its
            restore baseline, and closing it (or navigating away from
            it) then leaves the whole page unclickable. */}
        <DropdownMenuItem
          onClick={() =>
            refuseOr(() => {
              setTimeout(() => setGalleryOpen(true), 0)
            })
          }
        >
          <SparklesIcon className="me-2 size-4 text-primary" />
          {intl.formatMessage({
            id: 'automation.workflows.fromTemplate',
            defaultMessage: 'Create from template',
          })}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={createFromScratch}>
          <PencilSquareIcon className="me-2 size-4 text-muted-foreground" />
          {intl.formatMessage({
            id: 'automation.workflows.fromScratch',
            defaultMessage: 'Create from scratch',
          })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )

  return (
    <SettingsPage
      page="/admin/settings/workflows"
      description={intl.formatMessage({
        id: 'automation.workflows.description',
        defaultMessage: 'Automate routing, replies, and housekeeping on top of your conversations.',
      })}
      actions={newWorkflowMenu}
    >
      {children}

      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full max-w-xs">
            <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 start-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'automation.workflows.search',
                defaultMessage: 'Search workflows…',
              })}
              aria-label={intl.formatMessage({
                id: 'automation.workflows.search',
                defaultMessage: 'Search workflows…',
              })}
              className="ps-8"
            />
          </div>
          <WorkflowFilters
            statuses={STATUSES.map((value) => ({
              id: value,
              label: intl.formatMessage(STATUS_LABEL[value]),
            }))}
            types={CLASSES.map((c) => ({ id: c.value, label: intl.formatMessage(c.label) }))}
            status={statusFilter}
            type={typeFilter}
            onStatus={(value) => setStatusFilter(value as StatusValue | null)}
            onType={(value) => setTypeFilter(value as (typeof CLASSES)[number]['value'] | null)}
          />
        </div>

        {!hasAnyWorkflows ? (
          <div className="rounded-lg border border-dashed">
            <EmptyState
              icon={BoltIcon}
              title={intl.formatMessage({
                id: 'automation.workflows.emptyTitle',
                defaultMessage: 'No workflows yet',
              })}
              description={intl.formatMessage({
                id: 'automation.workflows.emptyDescription',
                defaultMessage:
                  'Automate routing, SLAs, and replies from a trigger. Start from a template or build one from scratch.',
              })}
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    refuseOr(() => {
                      setTimeout(() => setGalleryOpen(true), 0)
                    })
                  }
                >
                  {intl.formatMessage({
                    id: 'automation.workflows.fromTemplate',
                    defaultMessage: 'Create from template',
                  })}
                </Button>
              }
            />
          </div>
        ) : groups.length === 0 ? (
          <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            {intl.formatMessage({
              id: 'automation.workflows.noMatch',
              defaultMessage: 'No workflows match these filters.',
            })}
          </div>
        ) : (
          <SettingsCard flush>
            {groups.map((group, groupIndex) => {
              const isCustomerFacing = group.cls.value === 'customer_facing'
              const reorderMode: 'enabled' | 'filtered' | 'none' = !isCustomerFacing
                ? 'none'
                : group.items.length < 2
                  ? 'none'
                  : isFiltered
                    ? 'filtered'
                    : 'enabled'
              return (
                <div
                  key={group.cls.value}
                  className={groupIndex > 0 ? 'border-t border-border/50' : undefined}
                >
                  <GroupHeader
                    label={
                      group.cls.value === 'customer_facing'
                        ? intl.formatMessage({
                            id: 'automation.workflows.customerFacing',
                            defaultMessage: 'Customer-facing',
                          })
                        : intl.formatMessage({
                            id: 'automation.workflows.background',
                            defaultMessage: 'Background',
                          })
                    }
                    count={group.items.length}
                    dragHint={
                      isCustomerFacing && !isFiltered
                        ? intl.formatMessage({
                            id: 'automation.workflows.firstMatchHint',
                            defaultMessage: 'Priority when live · drafts do not run',
                          })
                        : null
                    }
                  />
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragEnd={(event) => {
                      if (reorderMode === 'enabled') handleDragEnd(group.items, event)
                    }}
                  >
                    <SortableContext
                      items={group.items.map((wf) => wf.id)}
                      strategy={verticalListSortingStrategy}
                    >
                      <div className="divide-y">
                        {group.items.map((wf) => (
                          <WorkflowRow
                            key={wf.id}
                            workflow={wf}
                            metrics={metricsByWorkflow.get(wf.id)}
                            rank={isCustomerFacing ? ranks.get(wf.id) : undefined}
                            reorder={reorderMode}
                            onNavigate={goToBuilder}
                            onSetStatus={handleSetStatus}
                            onDelete={setDeleting}
                            onViewRuns={setRunsWorkflow}
                          />
                        ))}
                      </div>
                    </SortableContext>
                  </DndContext>
                </div>
              )
            })}
          </SettingsCard>
        )}
      </div>

      <WorkflowTemplateGallery
        open={galleryOpen}
        onOpenChange={setGalleryOpen}
        onSelect={createFromTemplate}
      />
      <UpgradeModal open={upgradeOpen} onOpenChange={setUpgradeOpen} entitlement="workflows" />

      {deleting && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setDeleting(null)}
          title={intl.formatMessage({
            id: 'admin.automation.workflows.deleteWorkflow',
            defaultMessage: 'Delete workflow?',
          })}
          description={intl.formatMessage(
            {
              id: 'admin.automation.workflows.deleteDescription',
              defaultMessage: '"{name}" will be permanently deleted. This can\'t be undone.',
            },
            { name: deleting.name }
          )}
          variant="destructive"
          confirmLabel={
            del.isPending
              ? intl.formatMessage({
                  id: 'admin.automation.workflows.deleting',
                  defaultMessage: 'Deleting…',
                })
              : intl.formatMessage({
                  id: 'admin.automation.workflows.deleteWorkflowConfirm',
                  defaultMessage: 'Delete workflow',
                })
          }
          isPending={del.isPending}
          onConfirm={handleDelete}
        />
      )}

      {runsWorkflow && (
        <Suspense fallback={null}>
          <WorkflowRunsSheet
            workflowId={runsWorkflow.id}
            workflowName={runsWorkflow.name}
            open
            onOpenChange={(open) => !open && setRunsWorkflow(null)}
          />
        </Suspense>
      )}
      {after}
    </SettingsPage>
  )
}

function GroupHeader({
  label,
  count,
  dragHint,
}: {
  label: string
  count: number
  dragHint: string | null
}) {
  return (
    <div className="flex items-center gap-2 bg-muted/30 px-4 py-2">
      <span className="text-[13px] font-semibold">{label}</span>
      <Badge size="sm" variant="secondary">
        {count}
      </Badge>
      {dragHint && (
        <span className="ms-auto text-[11px] font-medium text-muted-foreground">{dragHint}</span>
      )}
    </div>
  )
}

function rowSetup(workflow: WorkflowDTO): { branchOptions: number; other: number } {
  const checked = validateGraph(workflow.graph)
  if (!checked.ok) return { branchOptions: 0, other: 1 }
  const tree = graphToTree(checked.value)
  if (!tree.ok) return { branchOptions: 0, other: 1 }
  const audience = workflow.triggerSettings?.audience
  return countSetupIssues(
    tree.value,
    workflow.class,
    audience && typeof audience === 'object' ? { audience: audience as GraphCondition } : undefined
  )
}

function WorkflowRow({
  workflow,
  metrics,
  rank,
  reorder,
  onNavigate,
  onSetStatus,
  onDelete,
  onViewRuns,
}: {
  workflow: WorkflowDTO
  metrics: EffectivenessMetrics | undefined
  rank: number | undefined
  /** 'none' for a group of one or background rows; 'filtered' while the
   *  list is narrowed, where a drop would silently reprioritize hidden rows. */
  reorder: 'enabled' | 'filtered' | 'none'
  onNavigate: (id: string) => void
  onSetStatus: (id: string, status: StatusValue) => void
  onDelete: (workflow: WorkflowDTO) => void
  onViewRuns: (workflow: WorkflowDTO) => void
}) {
  const intl = useIntl()
  const formatNumber = useFormatNumber()
  const needsSetup = needsSetupBadgeText(intl, rowSetup(workflow))
  const started = metrics?.started ?? 0
  const completed = metrics?.completed ?? 0
  const triggerMessage = (
    AUTHORABLE_TRIGGER_MESSAGES as Record<string, MessageDescriptor | undefined>
  )[workflow.triggerType]
  const trigger = triggerMessage
    ? intl.formatMessage(triggerMessage)
    : triggerLabel(workflow.triggerType)
  const showMetrics = workflow.status === 'live' && started > 0
  const metricsText = showMetrics
    ? intl.formatMessage(
        {
          id: 'admin.automation.workflows.metrics',
          defaultMessage:
            '{count, plural, one {{runs} run} other {{runs} runs}} · {percent} completed (7d)',
        },
        {
          count: started,
          runs: formatNumber(started),
          percent: intl.formatNumber(completed / started, { style: 'percent' }),
        }
      )
    : ''
  const stepSummary = showMetrics ? '' : workflowStepSummary(intl, workflow.graph)
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: workflow.id,
    disabled: reorder !== 'enabled',
  })

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      role="button"
      tabIndex={0}
      onClick={() => onNavigate(workflow.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onNavigate(workflow.id)
      }}
      className={cn(
        'group relative flex cursor-pointer items-center gap-3 bg-background px-4 py-3 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
        isDragging && 'z-10 shadow-lg'
      )}
    >
      {rank !== undefined &&
        (reorder === 'none' ? (
          <span
            data-testid="first-match-rank"
            className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-bold text-muted-foreground"
          >
            {rank}
          </span>
        ) : (
          <button
            type="button"
            {...attributes}
            {...listeners}
            onClick={(e) => e.stopPropagation()}
            disabled={reorder === 'filtered'}
            aria-label={intl.formatMessage(
              { id: 'admin.automation.workflows.reorder', defaultMessage: 'Reorder {name}' },
              { name: workflow.name }
            )}
            data-testid="first-match-rank"
            title={
              reorder === 'filtered'
                ? intl.formatMessage({
                    id: 'admin.automation.workflows.clearFiltersToReorder',
                    defaultMessage: 'Clear the filters to reorder',
                  })
                : intl.formatMessage({
                    id: 'admin.automation.workflows.dragToSetPriority',
                    defaultMessage: 'Drag to set priority',
                  })
            }
            className="flex size-5 shrink-0 touch-none items-center justify-center rounded-full bg-muted text-[11px] font-bold text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-30 enabled:cursor-grab enabled:hover:bg-muted-foreground/15 enabled:active:cursor-grabbing"
          >
            {rank}
          </button>
        ))}

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-semibold" dir="auto">
            {workflow.name}
          </span>
          <WorkflowStatusBadge
            status={(workflow.status as StatusValue) ?? 'draft'}
            needsSetup={needsSetup}
          />
        </div>
        <div className="mt-0.5 truncate text-xs text-muted-foreground">
          {trigger}
          {metricsText ? (
            <>
              {' · '}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onViewRuns(workflow)
                }}
                title={intl.formatMessage({
                  id: 'admin.automation.workflows.viewRunHistory',
                  defaultMessage: 'View run history',
                })}
                className="hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                {metricsText}
              </button>
            </>
          ) : stepSummary ? (
            <> · {stepSummary}</>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
        <RowActions
          label={workflow.name}
          items={[
            {
              label: intl.formatMessage({
                id: 'admin.automation.workflows.edit',
                defaultMessage: 'Edit',
              }),
              onSelect: () => onNavigate(workflow.id),
            },
            {
              label: intl.formatMessage({
                id: 'admin.automation.workflows.viewRuns',
                defaultMessage: 'View runs',
              }),
              onSelect: () => onViewRuns(workflow),
            },
            ...STATUSES.filter((s) => s !== workflow.status).map((s) => ({
              label: intl.formatMessage(STATUS_ACTION_LABEL[s]),
              onSelect: () => onSetStatus(workflow.id, s),
            })),
            // The confirm dialog opens one tick after the menu's teardown, not during it.
            {
              label: intl.formatMessage({
                id: 'admin.automation.workflows.delete',
                defaultMessage: 'Delete',
              }),
              destructive: true,
              onSelect: () => setTimeout(() => onDelete(workflow), 0),
            },
          ]}
        />
        <ChevronRightIcon className="rtl:-scale-x-100 size-3.5 text-muted-foreground" aria-hidden />
      </div>
    </div>
  )
}

function WorkflowStatusBadge({
  status,
  needsSetup,
}: {
  status: StatusValue
  needsSetup: string | null
}) {
  return (
    <>
      {status === 'live' ? (
        <Badge size="sm" variant="success">
          <FormattedMessage id="admin.automation.workflows.live" defaultMessage="Live" />
        </Badge>
      ) : status === 'paused' ? (
        <Badge size="sm" variant="warning">
          <FormattedMessage id="admin.automation.workflows.paused" defaultMessage="Paused" />
        </Badge>
      ) : (
        <Badge size="sm" variant="secondary">
          <FormattedMessage id="admin.automation.workflows.draft" defaultMessage="Draft" />
        </Badge>
      )}
      {needsSetup && (
        <Badge size="sm" variant="warning" title={needsSetup}>
          <ExclamationTriangleIcon className="size-3" />
          {needsSetup}
        </Badge>
      )}
    </>
  )
}
