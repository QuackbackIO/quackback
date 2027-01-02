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
import { useIntl, type IntlShape, type MessageDescriptor } from 'react-intl'
import { toastError } from '@/lib/client/error-notice'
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
  Bars2Icon,
  ShareIcon,
  ClockIcon,
  ChatBubbleLeftRightIcon,
  EnvelopeIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassIcon,
  PencilSquareIcon,
  PlusIcon,
  SparklesIcon,
} from '@heroicons/react/24/outline'
import { BoltIcon, ChevronDownIcon } from '@heroicons/react/24/solid'
import type { WorkflowDTO } from '@/lib/server/functions/workflows'
import { inboundAddressRules } from '@/lib/shared/workflows/inbound-address'
import { plainList } from '@/lib/shared/i18n'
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
  countSetupIssues,
  graphToTree,
  hasWorkflowActions,
  isAttributeField,
  attributeKeyFromField,
  newTree,
  stepPaths,
  treeToGraph,
  triggerText,
  validateGraph,
  type GraphCondition,
  type TreeStep,
} from './workflow-graph'
import type { AuthorableTriggerType } from '@/lib/shared/workflow-trigger-types'
import { TimeAgo } from '@/components/ui/time-ago'
import { workflowMessages as M } from './workflow-messages'
import { WorkflowStatusBadge, workflowStatusLabels } from './workflow-status-badge'
import { WorkflowStatusDialog } from './workflow-status-dialog'
import { TemplateShortcut } from './workflow-template-shortcut'
import type { WorkflowTemplate } from './workflow-templates'
import { isPlanRefusal } from '@/lib/shared/describe-upgrade'
import { cn } from '@/lib/shared/utils'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { RowActions } from '@/components/admin/settings/settings-list'
import { WorkflowFilters } from './workflow-filters'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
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

const STATUSES = ['live', 'draft', 'paused'] as const
type StatusValue = (typeof STATUSES)[number]

const STATUS_ACTION_LABEL: Record<StatusValue, MessageDescriptor> = {
  live: M.setLive,
  paused: M.pause,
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

/** Show a handle only where the order can affect an assignment. A team
 * may also distribute to an individual, so both actions can compete. */
function competingAssignments(items: readonly WorkflowDTO[]) {
  const groups = new Map<string, string[]>()
  for (const wf of items) {
    if (wf.class !== 'background') continue
    const graph = validateGraph(wf.graph)
    if (!graph.ok) continue
    const routes = graph.value.nodes.some(
      (node) =>
        node?.type === 'action' &&
        (node.action?.type === 'assign_team' || node.action?.type === 'assign_agent')
    )
    if (!routes) continue
    const group = groups.get(wf.triggerType) ?? []
    group.push(wf.id)
    groups.set(wf.triggerType, group)
  }
  return new Set([...groups.values()].filter((ids) => ids.length > 1).flat())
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
      const label = shortStepLabel(intl, step)
      if (!labels.includes(label)) labels.push(label)
      const paths = stepPaths(step)
      if (paths) {
        for (const path of paths) walk(path.steps)
      }
    }
  }
  walk(tree.value.steps)
  return labels.join(' · ')
}

const WorkflowTemplateGallery = lazy(() =>
  import('./workflow-template-gallery').then((m) => ({ default: m.WorkflowTemplateGallery }))
)
const UpgradeModal = lazy(() =>
  import('@/components/admin/upgrade').then((m) => ({ default: m.UpgradeModal }))
)

// Give Escape and the close button a target even on the first slow download.
function PendingDialog({ onClose }: { onClose: () => void }) {
  const intl = useIntl()
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="max-w-xs py-4 pe-12" aria-busy="true">
        <DialogTitle className="text-sm font-medium">
          {intl.formatMessage({ id: 'admin.automation.runs.loading', defaultMessage: 'Loading…' })}
        </DialogTitle>
      </DialogContent>
    </Dialog>
  )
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
  const [creation, setCreation] = useState<'scratch' | 'templates' | null>(null)
  const [confirm, setConfirm] = useState<{
    workflow: WorkflowDTO
    action: 'activate' | 'pause'
  } | null>(null)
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

  const { matching, matchedAddresses } = useMemo(() => {
    const q = search.trim().toLowerCase()
    const matchedAddresses = new Map<string, string>()
    const matching = (workflows ?? []).filter((wf) => {
      if (typeFilter !== null && wf.class !== typeFilter) return false
      if (!q || wf.name.toLowerCase().includes(q)) return true
      // Search the same rules linked from Email, never message text or other graph values.
      for (const address of inboundAddressRules(wf).addresses) {
        if (address.includes(q)) {
          matchedAddresses.set(wf.id, address)
          return true
        }
      }
      return false
    })
    return { matching, matchedAddresses }
  }, [workflows, search, typeFilter])
  const filtered = useMemo(
    () => (statusFilter === null ? matching : matching.filter((wf) => wf.status === statusFilter)),
    [matching, statusFilter]
  )

  const groups = useMemo(
    () =>
      CLASSES.map((cls) => ({
        cls,
        items: filtered.filter((wf) => wf.class === cls.value),
      })).filter((g) => g.items.length > 0),
    [filtered]
  )

  const ranks = useMemo(() => firstMatchRanks(workflows ?? []), [workflows])
  const contenders = useMemo(() => competingAssignments(workflows ?? []), [workflows])

  const goToBuilder = (workflowId: string) => {
    void navigate({
      to: '/admin/settings/workflows/$workflowId',
      params: { workflowId },
    })
  }

  const createFromScratch = (triggerType: AuthorableTriggerType) => {
    setCreation(null)
    refuseOr(() => {
      create.mutate(
        {
          name: intl.formatMessage(M.newName),
          class: 'background',
          triggerType,
          triggerSettings: { automaticClass: true },
          graph: treeToGraph(newTree()),
        },
        {
          onSuccess: (wf) => goToBuilder(wf.id),
          onError: (error) => {
            if (isPlanRefusal(error)) setUpgradeOpen(true)
            else
              toastError(
                error,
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
    setCreation(null)
    refuseOr(() => {
      const graph = structuredClone(template.payload.graph)
      for (const node of graph.nodes) {
        if (
          template.notificationMessage &&
          node.type === 'action' &&
          node.action.type === 'notify_teammates'
        )
          node.action.message = intl.formatMessage(template.notificationMessage)
      }
      create.mutate(
        { ...template.payload, graph, name: intl.formatMessage(template.title) },
        {
          onSuccess: (wf) => goToBuilder(wf.id),
          onError: (error) => {
            if (isPlanRefusal(error)) setUpgradeOpen(true)
            else
              toastError(
                error,
                intl.formatMessage({
                  id: 'admin.automation.workflows.couldNotCreateFromTemplate',
                  defaultMessage: 'Could not create the workflow from this template',
                })
              )
          },
        }
      )
    })
  }

  const handleSetStatus = (workflow: WorkflowDTO, status: StatusValue) =>
    setStatus.mutate(
      {
        id: workflow.id,
        status,
        revision: { status: workflow.status, updatedAt: workflow.updatedAt },
      },
      {
        onError: (error) =>
          toastError(
            error,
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
      onError: (error) =>
        toastError(
          error,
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
        onError: (error) =>
          toastError(
            error,
            intl.formatMessage({
              id: 'admin.automation.workflows.couldNotSavePriority',
              defaultMessage: 'Could not save the new priority',
            })
          ),
      }
    )
  }

  const hasAnyWorkflows = (workflows?.length ?? 0) > 0

  // Wait until the menu has released its focus trap before mounting a dialog.
  const openCreation = (mode: 'templates' | 'scratch') =>
    refuseOr(() => setTimeout(() => setCreation(mode), 0))
  const newWorkflowMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" disabled={create.isPending}>
          <PlusIcon className="size-4" />
          {intl.formatMessage({
            id: 'automation.workflows.new',
            defaultMessage: 'New workflow',
          })}
          <ChevronDownIcon className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => openCreation('templates')}>
          <SparklesIcon className="me-2 size-4 text-primary" />
          {intl.formatMessage({
            id: 'automation.workflows.fromTemplate',
            defaultMessage: 'Create from template',
          })}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => openCreation('scratch')}>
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
      width="wide"
      description={intl.formatMessage(M.routeHint)}
      actions={newWorkflowMenu}
    >
      {children}

      <div className="@container space-y-3">
        {hasAnyWorkflows && (
          <WorkflowFilters
            statuses={STATUSES.map((value) => ({
              id: value,
              label: intl.formatMessage(workflowStatusLabels[value]),
              count: matching.filter((wf) => wf.status === value).length,
            }))}
            types={CLASSES.map((c) => ({ id: c.value, label: intl.formatMessage(c.label) }))}
            status={statusFilter}
            type={typeFilter}
            onStatus={(value) => setStatusFilter(value as StatusValue | null)}
            onType={(value) => setTypeFilter(value as (typeof CLASSES)[number]['value'] | null)}
          >
            <div className="relative min-w-32 flex-1 @3xl:w-52 @3xl:flex-none">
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
          </WorkflowFilters>
        )}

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
                <Button size="sm" variant="outline" onClick={() => openCreation('templates')}>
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
              const reorderMode = isFiltered
                ? 'filtered'
                : group.items.length < 2
                  ? 'none'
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
                  />
                  <DndContext
                    id={`workflows-${group.cls.value}`}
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
                            matchedAddress={matchedAddresses.get(wf.id)}
                            metrics={metricsByWorkflow.get(wf.id)}
                            rank={isCustomerFacing ? ranks.get(wf.id) : undefined}
                            reorder={
                              isCustomerFacing || contenders.has(wf.id) ? reorderMode : 'none'
                            }
                            onNavigate={goToBuilder}
                            onSetStatus={(status) => {
                              if (status === 'live' || status === 'paused') {
                                const action = status === 'live' ? 'activate' : 'pause'
                                setTimeout(() => setConfirm({ workflow: wf, action }), 0)
                              } else handleSetStatus(wf, status)
                            }}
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

      {hasAnyWorkflows && <TemplateShortcut onClick={() => openCreation('templates')} />}
      {creation && (
        <Suspense fallback={<PendingDialog onClose={() => setCreation(null)} />}>
          <WorkflowTemplateGallery
            initialMode={creation}
            onClose={() => setCreation(null)}
            onSelect={createFromTemplate}
            onCreate={createFromScratch}
          />
        </Suspense>
      )}
      {confirm && (
        <WorkflowStatusDialog
          workflow={confirm.workflow}
          action={confirm.action}
          onClose={() => setConfirm(null)}
          onConfirm={() => {
            handleSetStatus(confirm.workflow, confirm.action === 'pause' ? 'paused' : 'live')
            setConfirm(null)
          }}
        />
      )}
      {upgradeOpen && (
        <Suspense fallback={<PendingDialog onClose={() => setUpgradeOpen(false)} />}>
          <UpgradeModal open onOpenChange={setUpgradeOpen} entitlement="workflows" />
        </Suspense>
      )}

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

const columns =
  'grid grid-cols-[minmax(0,1fr)_auto_1.75rem] items-center gap-x-2 px-3 @xl:grid-cols-[minmax(0,1fr)_6.5rem_6.5rem_1.75rem] @xl:px-4 @3xl:grid-cols-[minmax(0,1fr)_7rem_7rem_7rem_1.75rem]'

function GroupHeader({ label, count }: { label: string; count: number }) {
  const t = useIntl().formatMessage
  return (
    <div className={cn(columns, 'bg-muted/30 py-2.5 text-xs font-medium text-muted-foreground')}>
      <div className="col-span-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 @xl:col-span-1">
        <span className="text-foreground">{label}</span>
        <span className="tabular-nums">{count}</span>
      </div>
      <span className="hidden @xl:block">
        {t({ id: 'admin.automation.workflowFilters.status', defaultMessage: 'Status' })}
      </span>
      <span className="hidden @xl:block">{t(M.runs)}</span>
      <span className="hidden @3xl:block">{t(M.edited)}</span>
    </div>
  )
}

function rowSetup(workflow: WorkflowDTO): { branchOptions: number; other: number } {
  const checked = validateGraph(workflow.graph)
  if (!checked.ok) return { branchOptions: 0, other: 1 }
  const tree = graphToTree(checked.value)
  if (!tree.ok) return { branchOptions: 0, other: 1 }
  const audience = workflow.triggerSettings?.audience
  const counts = countSetupIssues(
    tree.value,
    workflow.class,
    audience && typeof audience === 'object' ? { audience: audience as GraphCondition } : undefined
  )
  if (workflow.triggerType === 'date.reached' && !workflow.triggerSettings?.dateField)
    counts.other++
  if (!counts.branchOptions && !counts.other && !hasWorkflowActions(tree.value.steps))
    counts.other++
  return counts
}

function WorkflowRow({
  workflow,
  matchedAddress,
  metrics,
  rank,
  reorder,
  onNavigate,
  onSetStatus,
  onDelete,
  onViewRuns,
}: {
  workflow: WorkflowDTO
  matchedAddress?: string
  metrics: EffectivenessMetrics | undefined
  rank: number | undefined
  /** 'none' for a group of one or independent background rows. 'filtered' while the
   *  list is narrowed, where a drop would silently reprioritize hidden rows. */
  reorder: 'enabled' | 'filtered' | 'none'
  onNavigate: (id: string) => void
  onSetStatus: (status: StatusValue) => void
  onDelete: (workflow: WorkflowDTO) => void
  onViewRuns: (workflow: WorkflowDTO) => void
}) {
  const intl = useIntl()
  const formatNumber = useFormatNumber()
  const needsSetup = needsSetupBadgeText(intl, rowSetup(workflow))
  const started = metrics?.started ?? 0
  const completed = metrics?.completed ?? 0
  const trigger = triggerText(intl, workflow.triggerType, workflow.triggerSettings)
  const showMetrics = started > 0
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
  const stepSummary = workflowStepSummary(intl, workflow.graph)
  const timer =
    workflow.triggerType.includes('unresponsive') || workflow.triggerType.startsWith('sla.')
  const branches =
    Array.isArray(workflow.graph.nodes) &&
    workflow.graph.nodes.some(
      (node) => node && typeof node === 'object' && 'type' in node && node.type === 'branch'
    )
  const Icon = branches ? ShareIcon : timer ? ClockIcon : ChatBubbleLeftRightIcon
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: workflow.id,
    disabled: reorder !== 'enabled',
  })

  return (
    <div
      data-workflow-row={workflow.id}
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        columns,
        'group relative bg-background py-3 hover:bg-muted/40',
        isDragging && 'z-10 shadow-lg'
      )}
    >
      <div className="flex min-w-0 items-center gap-3">
        {rank === undefined && reorder === 'none' ? (
          <span
            className={cn(
              'hidden size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground @sm:grid',
              branches && 'bg-primary/10 text-primary'
            )}
          >
            <Icon className="size-4" />
          </span>
        ) : reorder === 'none' ? (
          <span
            data-testid="first-match-rank"
            className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-xs font-bold text-muted-foreground"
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
            data-testid={rank === undefined ? 'assignment-order' : 'first-match-rank'}
            title={
              reorder === 'filtered'
                ? intl.formatMessage({
                    id: 'admin.automation.workflows.clearFiltersToReorder',
                    defaultMessage: 'Clear the filters to reorder',
                  })
                : rank === undefined
                  ? intl.formatMessage({
                      id: 'admin.automation.workflows.dragToAssign',
                      defaultMessage: 'Drag to reorder. The first eligible assignment wins.',
                    })
                  : intl.formatMessage({
                      id: 'admin.automation.workflows.dragToSetPriority',
                      defaultMessage:
                        'Drag to reorder. Only the first matching live workflow runs.',
                    })
            }
            className="relative z-10 flex size-8 shrink-0 touch-none items-center justify-center rounded-lg bg-muted text-xs font-bold text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-30 enabled:cursor-grab enabled:hover:bg-muted-foreground/15 enabled:active:cursor-grabbing"
          >
            {rank ?? <Bars2Icon className="size-4" aria-hidden="true" />}
          </button>
        )}

        <div className="min-w-0 flex-1">
          <button
            type="button"
            title={workflow.name}
            aria-describedby={matchedAddress ? `address-${workflow.id}` : undefined}
            onClick={() => onNavigate(workflow.id)}
            className="line-clamp-2 max-w-full text-start text-sm font-semibold [overflow-wrap:anywhere] @xl:line-clamp-1 after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring/50"
            dir="auto"
          >
            {workflow.name}
          </button>
          {matchedAddress ? (
            <div className="mt-0.5 flex items-start gap-1 text-xs text-muted-foreground">
              <EnvelopeIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
              <bdi id={`address-${workflow.id}`} dir="ltr" className="[overflow-wrap:anywhere]">
                {matchedAddress}
              </bdi>
            </div>
          ) : (
            <div className="mt-0.5 truncate text-xs text-muted-foreground" title={stepSummary}>
              {trigger}
              {stepSummary && <> · {stepSummary}</>}
            </div>
          )}
          {needsSetup && (
            <span className="mt-1 flex items-center gap-1 text-xs text-warning">
              <ExclamationTriangleIcon className="size-3.5 shrink-0" />
              {needsSetup}
            </span>
          )}
          {workflow.archivedFields && (
            <span className="mt-1 flex items-center gap-1 text-xs text-warning">
              <ExclamationTriangleIcon className="size-3.5 shrink-0" />
              {intl.formatMessage(
                {
                  id: 'admin.automation.workflows.fieldArchived',
                  defaultMessage: 'Field archived: {fields}',
                },
                {
                  fields: plainList(
                    intl,
                    workflow.archivedFields.map((field) => field.label)
                  ),
                }
              )}
            </span>
          )}
        </div>
      </div>
      <div>
        <WorkflowStatusBadge status={workflow.status} />
      </div>
      <button
        type="button"
        className="relative z-10 hidden w-fit rounded-sm py-1 text-xs tabular-nums text-muted-foreground hover:text-foreground hover:underline @xl:block"
        onClick={() => onViewRuns(workflow)}
        title={
          metricsText ||
          intl.formatMessage({
            id: 'admin.automation.workflows.viewRunHistory',
            defaultMessage: 'View run history',
          })
        }
      >
        <span className="sr-only">
          {intl.formatMessage({
            id: 'admin.automation.workflows.viewRuns',
            defaultMessage: 'View runs',
          })}{' '}
          · <bdi dir="auto">{workflow.name}</bdi> ·{' '}
        </span>
        {formatNumber(started)}
      </button>
      <div className="hidden truncate text-xs text-muted-foreground @3xl:block">
        <TimeAgo date={workflow.updatedAt} />
      </div>
      <div className="relative z-10 flex shrink-0 items-center [&_button]:opacity-100">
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
            ...STATUSES.filter(
              (s) => s !== workflow.status && (s !== 'paused' || workflow.status === 'live')
            ).map((s) => ({
              label: intl.formatMessage(
                s === 'live' && needsSetup ? M.resolve : STATUS_ACTION_LABEL[s]
              ),
              onSelect: () =>
                s === 'live' && needsSetup ? onNavigate(workflow.id) : onSetStatus(s),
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
      </div>
    </div>
  )
}
