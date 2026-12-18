import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useMutation, useSuspenseQuery, useQueryClient } from '@tanstack/react-query'
import { AUTOSAVE } from '@/lib/client/autosave'
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Bars3Icon, LockClosedIcon } from '@heroicons/react/24/solid'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { RowDot, SettingsList, SettingsListRow } from '@/components/admin/settings/settings-list'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { TICKET_STAGES, TICKET_STATUS_CATEGORIES } from '@/lib/shared/db-types'
import type { TicketStatusEntity, TicketStatusCategory, TicketStage } from '@/lib/shared/db-types'
import {
  createTicketStatusFn,
  updateTicketStatusFn,
  reorderTicketStatusesFn,
  deleteTicketStatusFn,
} from '@/lib/server/functions/tickets'
import { ticketStatusesQuery, ticketStageLabelsQuery } from './queries'
import { CATEGORY_LABELS, CATEGORY_SLA, HIDDEN, HIDDEN_STAGE, refusalWords } from './ticket-words'
import { StatusDialog } from './ticket-status-dialog'
import { toastError, toastErrorLine } from '@/lib/client/error-notice'

const KEY = ticketStatusesQuery.queryKey

export type StatusDraft = {
  name: string
  color: string
  category: TicketStatusCategory
  publicStage: TicketStage | null
}

export function TicketStatusList({
  creating,
  onCreatingChange,
}: {
  /** The page header's "New status" button opens the editor for a fresh status. */
  creating: boolean
  onCreatingChange: (creating: boolean) => void
}) {
  const intl = useIntl()
  const qc = useQueryClient()
  const { data: statuses } = useSuspenseQuery(ticketStatusesQuery)
  const { data: stageLabels } = useSuspenseQuery(ticketStageLabelsQuery)

  const [pendingId, setPendingId] = useState<string | null>(null)
  const [editing, setEditing] = useState<TicketStatusEntity | null>(null)
  const [toDelete, setToDelete] = useState<TicketStatusEntity | null>(null)
  const dialogOpen = creating || editing !== null

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const byCategory = TICKET_STATUS_CATEGORIES.reduce(
    (acc, category) => {
      acc[category] = statuses.filter((s) => s.category === category)
      return acc
    },
    {} as Record<TicketStatusCategory, TicketStatusEntity[]>
  )

  function writeCache(next: TicketStatusEntity[]) {
    qc.setQueryData(KEY, next)
  }

  // Reorders and stage changes save on change; the global handler toasts a
  // failure, so these only restore the previous order or stage.
  const reorderMutation = useMutation({
    meta: AUTOSAVE,
    mutationFn: (orderedIds: string[]) => reorderTicketStatusesFn({ data: { orderedIds } }),
  })
  const stageMutation = useMutation({
    meta: AUTOSAVE,
    mutationFn: (input: { id: string; publicStage: TicketStage | null }) =>
      updateTicketStatusFn({ data: input }),
  })

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const activeStatus = statuses.find((s) => s.id === active.id)
    if (!activeStatus) return
    const group = byCategory[activeStatus.category]
    const oldIndex = group.findIndex((s) => s.id === active.id)
    const newIndex = group.findIndex((s) => s.id === over.id)
    if (newIndex === -1) return

    const reordered = arrayMove(group, oldIndex, newIndex)
    const others = statuses.filter((s) => s.category !== activeStatus.category)
    writeCache([...others, ...reordered.map((s, i) => ({ ...s, position: i }))])
    reorderMutation.mutateAsync(reordered.map((s) => s.id)).catch(() => writeCache(statuses))
  }

  function setPublicStage(status: TicketStatusEntity, value: string) {
    const publicStage = value === HIDDEN ? null : (value as TicketStage)
    setPendingId(status.id)
    writeCache(statuses.map((s) => (s.id === status.id ? { ...s, publicStage } : s)))
    // Per-call rollback: each save restores only its own status, so overlapping
    // saves on the shared mutation cannot drop one another's rollback.
    stageMutation
      .mutateAsync({ id: status.id, publicStage })
      .then((saved) =>
        writeCache(
          (qc.getQueryData<TicketStatusEntity[]>(KEY) ?? statuses).map((s) =>
            s.id === status.id ? saved : s
          )
        )
      )
      .catch(() =>
        writeCache(
          (qc.getQueryData<TicketStatusEntity[]>(KEY) ?? statuses).map((s) =>
            s.id === status.id ? { ...s, publicStage: status.publicStage } : s
          )
        )
      )
      .finally(() => setPendingId((id) => (id === status.id ? null : id)))
  }

  async function handleSubmit(draft: StatusDraft) {
    if (editing) {
      const saved = await updateTicketStatusFn({ data: { id: editing.id, ...draft } })
      writeCache(
        (qc.getQueryData<TicketStatusEntity[]>(KEY) ?? statuses).map((s) =>
          s.id === editing.id ? saved : s
        )
      )
    } else {
      const created = await createTicketStatusFn({ data: draft })
      writeCache([...(qc.getQueryData<TicketStatusEntity[]>(KEY) ?? statuses), created])
    }
  }

  async function handleDelete() {
    if (!toDelete) return
    try {
      await deleteTicketStatusFn({ data: { id: toDelete.id } })
      writeCache(
        (qc.getQueryData<TicketStatusEntity[]>(KEY) ?? statuses).filter((s) => s.id !== toDelete.id)
      )
    } catch (error) {
      const refusal = refusalWords(intl, error)
      if (refusal) {
        toastErrorLine(refusal)
        return
      }
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.settings.tickets.statuses.deleteFailed',
          defaultMessage: 'Failed to delete status',
        })
      )
    } finally {
      setToDelete(null)
    }
  }

  return (
    <>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        {TICKET_STATUS_CATEGORIES.map((category) => {
          const group = byCategory[category]
          if (group.length === 0) return null
          return (
            <SettingsCard
              key={category}
              title={`${intl.formatMessage(CATEGORY_LABELS[category])} · ${intl.formatMessage(CATEGORY_SLA[category])}`}
              flush
            >
              <SortableContext
                items={group.map((s) => s.id)}
                strategy={verticalListSortingStrategy}
              >
                <SettingsList>
                  {group.map((status) => (
                    <StatusRow
                      key={status.id}
                      status={status}
                      stageLabels={stageLabels}
                      canDelete={!status.isDefault}
                      lastInCategory={group.length === 1}
                      busy={pendingId === status.id}
                      onStageChange={(v) => setPublicStage(status, v)}
                      onEdit={() => setEditing(status)}
                      onDelete={() => setToDelete(status)}
                    />
                  ))}
                </SettingsList>
              </SortableContext>
            </SettingsCard>
          )
        })}
      </DndContext>

      <StatusDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!open) {
            setEditing(null)
            onCreatingChange(false)
          }
        }}
        status={editing}
        stageLabels={stageLabels}
        onSubmit={handleSubmit}
      />

      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={() => setToDelete(null)}
        title={intl.formatMessage({
          id: 'admin.settings.tickets.statuses.deleteTitle',
          defaultMessage: 'Delete status?',
        })}
        description={intl.formatMessage(
          {
            id: 'admin.settings.tickets.statuses.deleteDescription',
            defaultMessage: 'Delete "{name}"? Tickets using it must be reassigned first.',
          },
          { name: toDelete?.name ?? '' }
        )}
        confirmLabel={intl.formatMessage({
          id: 'admin.settings.tickets.statuses.deleteConfirm',
          defaultMessage: 'Delete status',
        })}
        variant="destructive"
        onConfirm={handleDelete}
      />
    </>
  )
}

interface StatusRowProps {
  status: TicketStatusEntity
  stageLabels: Record<TicketStage, string>
  canDelete: boolean
  lastInCategory: boolean
  busy: boolean
  onStageChange: (value: string) => void
  onEdit: () => void
  onDelete: () => void
}

function StatusRow({
  status,
  stageLabels,
  canDelete,
  lastInCategory,
  busy,
  onStageChange,
  onEdit,
  onDelete,
}: StatusRowProps) {
  const intl = useIntl()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: status.id,
  })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  }
  return (
    <div ref={setNodeRef} style={style}>
      <SettingsListRow
        grip={
          <button
            {...attributes}
            {...listeners}
            className="touch-none cursor-grab active:cursor-grabbing"
            aria-label={intl.formatMessage(
              { id: 'admin.settings.tickets.statuses.reorder', defaultMessage: 'Reorder {name}' },
              { name: status.name }
            )}
          >
            <Bars3Icon className="size-4 text-muted-foreground/70" />
          </button>
        }
        leading={<RowDot color={status.color} />}
        title={
          <span className="inline-flex items-center gap-1.5">
            <span dir="auto">{status.name}</span>
            {status.isDefault && (
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span
                      role="img"
                      aria-label={intl.formatMessage({
                        id: 'admin.settings.tickets.statuses.defaultStatus',
                        defaultMessage: 'Default status',
                      })}
                    >
                      <LockClosedIcon className="h-3 w-3 text-muted-foreground" />
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p>
                      <FormattedMessage
                        id="admin.settings.tickets.statuses.defaultHint"
                        defaultMessage="The default status for new tickets. It can't be deleted."
                      />
                    </p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )}
          </span>
        }
        actionsLabel={status.name}
        trailing={
          <Select
            value={status.publicStage ?? HIDDEN}
            onValueChange={onStageChange}
            disabled={busy}
          >
            <SelectTrigger
              size="sm"
              className="w-44"
              aria-label={intl.formatMessage(
                {
                  id: 'admin.settings.tickets.statuses.stageFor',
                  defaultMessage: 'Customer stage for {name}',
                },
                { name: status.name }
              )}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={HIDDEN}>
                <FormattedMessage {...HIDDEN_STAGE} />
              </SelectItem>
              {TICKET_STAGES.map((stage) => (
                <SelectItem key={stage} value={stage}>
                  <span dir="auto">{stageLabels[stage]}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
        actions={[
          {
            label: intl.formatMessage({
              id: 'admin.settings.tickets.statuses.edit',
              defaultMessage: 'Edit',
            }),
            onSelect: onEdit,
          },
          ...(canDelete
            ? [
                {
                  label: intl.formatMessage({
                    id: 'admin.settings.tickets.statuses.delete',
                    defaultMessage: 'Delete',
                  }),
                  destructive: true,
                  onSelect: onDelete,
                  disabled: lastInCategory,
                  hint: lastInCategory
                    ? intl.formatMessage({
                        id: 'admin.settings.tickets.statuses.keepOne',
                        defaultMessage: 'Keep at least one status in each category',
                      })
                    : undefined,
                },
              ]
            : []),
        ]}
      />
    </div>
  )
}
