/**
 * The DnD custom-field editor for one ticket type (convergence Phase 4) —
 * extracted from ticket-types-manager.tsx. Reorder by drag, add/edit/delete
 * through the field dialog, per-field customer visibility on customer-category
 * types. Field validity is gated by the shared `ticketFormFieldSchema` (its
 * superRefine rejects duplicate keys); a fresh field's key is derived unique
 * up front (`uniqueFieldKey`), an existing field keeps its key.
 */
import { lazy, Suspense, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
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
import {
  ArchiveBoxIcon,
  Bars3Icon,
  PencilSquareIcon,
  PlusIcon,
  TrashIcon,
} from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import type { TicketType } from '@/lib/shared/db-types'
import type { TicketFormField } from '@/lib/shared/tickets'
import { ticketFieldUsageFn } from '@/lib/server/functions/ticket-types'
import { FieldDialog } from './ticket-field-dialog'
import { FIELD_TYPE_LABELS } from './ticket-words'

const ArchiveFieldDialog = lazy(
  () => import('@/components/admin/settings/fields/archive-field-dialog')
)

export interface FieldsEditorProps {
  category: TicketType
  /** The saved type; absent for a new one. */
  typeId?: string
  /** The type's saved fields, archived ones included. A saved field is
   *  archived rather than deleted; both apply when the type is saved. */
  originalFields?: TicketFormField[]
  fields: TicketFormField[]
  onChange: (next: TicketFormField[]) => void
}

export function FieldsEditor({
  category,
  typeId,
  originalFields,
  fields,
  onChange,
}: FieldsEditorProps) {
  // Only customer-category fields can be customer-visible; internal categories
  // force visibleToCustomer false (customers never see internal tickets).
  const intl = useIntl()
  const internal = category !== 'customer'
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<TicketFormField | null>(null)
  const [toDelete, setToDelete] = useState<TicketFormField | null>(null)
  const [toArchive, setToArchive] = useState<TicketFormField | null>(null)
  const isSaved = (field: TicketFormField) =>
    !!typeId && !!originalFields?.some((f) => f.key === field.key)
  const archived = originalFields?.filter((f) => !fields.some((g) => g.key === f.key)) ?? []

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIndex = fields.findIndex((f) => f.key === active.id)
    const newIndex = fields.findIndex((f) => f.key === over.id)
    if (oldIndex === -1 || newIndex === -1) return
    onChange(arrayMove(fields, oldIndex, newIndex))
  }

  function toggleVisible(field: TicketFormField, visibleToCustomer: boolean) {
    onChange(fields.map((f) => (f.key === field.key ? { ...f, visibleToCustomer } : f)))
  }

  function removeField(field: TicketFormField) {
    onChange(fields.filter((f) => f.key !== field.key))
  }

  function saveField(draft: TicketFormField) {
    const exists = fields.some((f) => f.key === draft.key)
    onChange(exists ? fields.map((f) => (f.key === draft.key ? draft : f)) : [...fields, draft])
  }

  return (
    <div className="space-y-2 rounded-lg border border-border/50 p-3">
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium text-muted-foreground">
          <FormattedMessage id="admin.settings.tickets.fields.title" defaultMessage="Fields" />
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setEditing(null)
            setDialogOpen(true)
          }}
        >
          <PlusIcon className="h-4 w-4" />{' '}
          <FormattedMessage id="admin.settings.tickets.fields.add" defaultMessage="Add field" />
        </Button>
      </div>

      <FixedFieldRow
        label={intl.formatMessage({
          id: 'admin.settings.tickets.fields.subject',
          defaultMessage: 'Subject',
        })}
        typeLabel={intl.formatMessage(FIELD_TYPE_LABELS.text)}
      />
      <FixedFieldRow
        label={intl.formatMessage({
          id: 'admin.settings.tickets.fields.details',
          defaultMessage: 'Details',
        })}
        typeLabel={intl.formatMessage(FIELD_TYPE_LABELS.long_text)}
      />

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={fields.map((f) => f.key)} strategy={verticalListSortingStrategy}>
          <div className="space-y-1.5">
            {fields.map((field) => (
              <FieldRow
                key={field.key}
                field={field}
                internal={internal}
                onToggleVisible={(v) => toggleVisible(field, v)}
                onEdit={() => {
                  setEditing(field)
                  setDialogOpen(true)
                }}
                archives={isSaved(field)}
                onRemove={() => (isSaved(field) ? setToArchive(field) : setToDelete(field))}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>

      {fields.length === 0 && (
        <p className="py-1 text-xs text-muted-foreground">
          <FormattedMessage
            id="admin.settings.tickets.fields.empty"
            defaultMessage="No custom fields yet."
          />
        </p>
      )}

      {archived.map((field) => (
        <div
          key={field.key}
          className="flex items-center gap-3 rounded-md border border-border/50 px-3 py-2"
        >
          <span className="w-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground" dir="auto">
            {field.label}
          </span>
          <Badge variant="subtle">
            <FormattedMessage
              id="admin.settings.tickets.types.archivedBadge"
              defaultMessage="Archived"
            />
          </Badge>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              const { archivedAt: _, ...restored } = field
              onChange([...fields, restored])
            }}
          >
            <FormattedMessage id="admin.settings.tickets.types.restore" defaultMessage="Restore" />
          </Button>
        </div>
      ))}

      <FieldDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        field={editing}
        originalField={(originalFields ?? fields).find((f) => f.key === editing?.key) ?? null}
        internal={internal}
        existingKeys={[...fields, ...archived].map((f) => f.key)}
        onSubmit={saveField}
      />

      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
        variant="destructive"
        title={intl.formatMessage({
          id: 'admin.settings.tickets.fields.deleteTitle',
          defaultMessage: 'Delete field?',
        })}
        description={
          toDelete
            ? intl.formatMessage(
                {
                  id: 'admin.settings.tickets.fields.deleteDescription',
                  defaultMessage:
                    '"{name}" is removed from this type\'s New ticket form when you save the type. Answers already on tickets are kept.',
                },
                { name: toDelete.label }
              )
            : undefined
        }
        confirmLabel={intl.formatMessage({
          id: 'admin.settings.tickets.fields.deleteConfirm',
          defaultMessage: 'Delete field',
        })}
        onConfirm={() => {
          if (toDelete) removeField(toDelete)
          setToDelete(null)
        }}
      />

      {toArchive && typeId && (
        <Suspense fallback={null}>
          <ArchiveFieldDialog
            field={`${typeId}.${toArchive.key}`}
            loadUsage={() => ticketFieldUsageFn({ data: { id: typeId, key: toArchive.key } })}
            title={intl.formatMessage(
              {
                id: 'admin.settings.tickets.fields.archiveTitle',
                defaultMessage: 'Archive "{label}"?',
              },
              { label: toArchive.label }
            )}
            description={intl.formatMessage({
              id: 'admin.settings.tickets.fields.archiveDescription',
              defaultMessage:
                'The field leaves this type’s forms when you save the type. Answers are kept, and you can restore it at any time.',
            })}
            confirmLabel={intl.formatMessage({
              id: 'admin.settings.tickets.fields.archive',
              defaultMessage: 'Archive field',
            })}
            onClose={() => setToArchive(null)}
            onConfirm={() => {
              removeField(toArchive)
              setToArchive(null)
            }}
          />
        </Suspense>
      )}
    </div>
  )
}

/** Built-in Subject / Details rows: always present, never editable. */
function FixedFieldRow({ label, typeLabel }: { label: string; typeLabel: string }) {
  return (
    <div className="flex items-center gap-3 rounded-md border border-dashed border-border/50 px-3 py-2">
      <span className="w-4 shrink-0" />
      <span className="flex-1 text-sm">{label}</span>
      <Badge variant="outline">{typeLabel}</Badge>
      <Badge variant="subtle">
        <FormattedMessage id="admin.settings.tickets.fields.builtIn" defaultMessage="Built-in" />
      </Badge>
    </div>
  )
}

interface FieldRowProps {
  field: TicketFormField
  internal: boolean
  onToggleVisible: (visible: boolean) => void
  onEdit: () => void
  /** The field is saved, so removing it archives it. */
  archives: boolean
  onRemove: () => void
}

function FieldRow({ field, internal, onToggleVisible, onEdit, archives, onRemove }: FieldRowProps) {
  const intl = useIntl()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: field.key,
  })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="group/field flex items-center gap-3 rounded-md border border-border/50 bg-card px-3 py-2"
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        className="w-4 shrink-0 touch-none cursor-grab active:cursor-grabbing"
        aria-label={intl.formatMessage(
          { id: 'admin.settings.tickets.fields.reorder', defaultMessage: 'Reorder {name}' },
          { name: field.label }
        )}
      >
        <Bars3Icon className="h-4 w-4 text-muted-foreground opacity-0 group-hover/field:opacity-100" />
      </button>

      <span className="flex-1 min-w-0 truncate text-sm" dir="auto">
        {field.label}
      </span>
      <Badge variant="outline">{intl.formatMessage(FIELD_TYPE_LABELS[field.type])}</Badge>
      {field.required && (
        <Badge variant="subtle">
          <FormattedMessage id="admin.settings.tickets.fields.required" defaultMessage="Required" />
        </Badge>
      )}

      {internal ? (
        // Internal tickets are never shown to customers, so there is nothing to toggle.
        <span className="w-16" aria-hidden />
      ) : (
        <span className="flex items-center gap-1.5">
          <span className="text-xs text-muted-foreground">
            <FormattedMessage id="admin.settings.tickets.fields.visible" defaultMessage="Visible" />
          </span>
          <Switch
            checked={field.visibleToCustomer}
            onCheckedChange={onToggleVisible}
            aria-label={intl.formatMessage(
              {
                id: 'admin.settings.tickets.fields.showToCustomers',
                defaultMessage: 'Show {name} to customers',
              },
              { name: field.label }
            )}
          />
        </span>
      )}

      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-7 w-7 text-muted-foreground opacity-0 group-hover/field:opacity-100"
        onClick={onEdit}
        title={intl.formatMessage({
          id: 'admin.settings.tickets.fields.edit',
          defaultMessage: 'Edit field',
        })}
      >
        <PencilSquareIcon className="h-3.5 w-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-7 w-7 text-muted-foreground opacity-0 group-hover/field:opacity-100 hover:text-destructive"
        onClick={onRemove}
        title={
          archives
            ? intl.formatMessage({
                id: 'admin.settings.tickets.fields.archive',
                defaultMessage: 'Archive field',
              })
            : intl.formatMessage({
                id: 'admin.settings.tickets.fields.delete',
                defaultMessage: 'Delete field',
              })
        }
      >
        {archives ? (
          <ArchiveBoxIcon className="h-3.5 w-3.5" />
        ) : (
          <TrashIcon className="h-3.5 w-3.5" />
        )}
      </Button>
    </div>
  )
}
