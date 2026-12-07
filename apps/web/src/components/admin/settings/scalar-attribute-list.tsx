import { useEffect, useState } from 'react'
import { defineMessages, FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { errorText } from '@/lib/client/error-text'
import { toastError } from '@/lib/client/error-notice'
import { AttributeList, type AttributeListItem } from './attribute-list'

const TYPE_WORDS = defineMessages({
  string: { id: 'admin.settings.dataFields.scalar.typeText', defaultMessage: 'Text' },
  number: { id: 'admin.settings.dataFields.scalar.typeNumber', defaultMessage: 'Number' },
  boolean: { id: 'admin.settings.dataFields.scalar.typeBoolean', defaultMessage: 'Boolean' },
  date: { id: 'admin.settings.dataFields.scalar.typeDate', defaultMessage: 'Date' },
  currency: { id: 'admin.settings.dataFields.scalar.typeCurrency', defaultMessage: 'Currency' },
})

const ATTRIBUTE_TYPES = [
  { value: 'string', label: TYPE_WORDS.string },
  { value: 'number', label: TYPE_WORDS.number },
  { value: 'boolean', label: TYPE_WORDS.boolean },
  { value: 'date', label: TYPE_WORDS.date },
  { value: 'currency', label: TYPE_WORDS.currency },
] as const

export type ScalarAttributeType = (typeof ATTRIBUTE_TYPES)[number]['value']

const CURRENCY_CODES = [
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'CAD',
  'AUD',
  'CHF',
  'CNY',
  'INR',
  'BRL',
] as const

export type CurrencyCode = (typeof CURRENCY_CODES)[number]

export interface ScalarAttributeFormValues {
  key: string
  label: string
  description: string
  type: ScalarAttributeType
  currencyCode: string
  externalKey: string
}

/** The fields the shared list reads from a stored attribute definition. */
export interface ScalarAttribute {
  id: string
  key: string
  label: string
  description: string | null
  type: string
  currencyCode: string | null
  externalKey: string | null
}

/** A fixed field listed ahead of the custom attributes. */
export interface BuiltinAttributeField {
  key: string
  label: string
  type: string
  description?: string
}

/** The copy that differs between the entities a list serves. */
export interface ScalarAttributeCopy {
  /** Dialog title when creating, e.g. "New user attribute". */
  createTitle: string
  keyHint: string
  keyPlaceholder: string
  labelPlaceholder: string
  descriptionPlaceholder: string
  /** The external system the mapping field names, e.g. "CDP". */
  externalSystem: string
  externalPlaceholder: string
  externalHint: string
  deleteDescription: string
}

interface ScalarAttributeListProps<T extends ScalarAttribute> {
  initialAttributes: T[]
  builtinFields: readonly BuiltinAttributeField[]
  copy: ScalarAttributeCopy
  emptyDescription?: string
  onCreate: (values: ScalarAttributeFormValues) => Promise<T>
  onUpdate: (id: T['id'], values: ScalarAttributeFormValues) => Promise<T>
  onDelete: (id: T['id']) => Promise<unknown>
  isCreating?: boolean
  isUpdating?: boolean
  isDeleting?: boolean
}

function typeLabel(intl: IntlShape, type: string, currencyCode?: string | null): string {
  const message = ATTRIBUTE_TYPES.find((t) => t.value === type)?.label
  const base = message ? intl.formatMessage(message) : type
  return type === 'currency' && currencyCode ? `${base} · ${currencyCode}` : base
}

interface AttributeFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  copy: ScalarAttributeCopy
  initialValues?: Partial<ScalarAttributeFormValues>
  isEditing?: boolean
  onSubmit: (values: ScalarAttributeFormValues) => Promise<void>
  isPending?: boolean
}

function AttributeFormDialog({
  open,
  onOpenChange,
  copy,
  initialValues,
  isEditing = false,
  onSubmit,
  isPending,
}: AttributeFormDialogProps) {
  const intl = useIntl()
  const [key, setKey] = useState(initialValues?.key ?? '')
  const [label, setLabel] = useState(initialValues?.label ?? '')
  const [description, setDescription] = useState(initialValues?.description ?? '')
  const [type, setType] = useState<ScalarAttributeType>(initialValues?.type ?? 'string')
  const [currencyCode, setCurrencyCode] = useState(initialValues?.currencyCode ?? 'USD')
  const [externalKey, setExternalKey] = useState(initialValues?.externalKey ?? '')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setError(null)
      setKey(initialValues?.key ?? '')
      setLabel(initialValues?.label ?? '')
      setDescription(initialValues?.description ?? '')
      setType(initialValues?.type ?? 'string')
      setCurrencyCode(initialValues?.currencyCode ?? 'USD')
      setExternalKey(initialValues?.externalKey ?? '')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    try {
      await onSubmit({ key, label, description, type, currencyCode, externalKey })
    } catch (err) {
      setError(
        errorText(
          err,
          isEditing
            ? intl.formatMessage({
                id: 'admin.settings.dataFields.scalar.saveFailed',
                defaultMessage: "Couldn't save the attribute.",
              })
            : intl.formatMessage({
                id: 'admin.settings.dataFields.scalar.createFailed',
                defaultMessage: "Couldn't create the attribute.",
              })
        )
      )
    }
  }

  const canSubmit = key.trim().length > 0 && label.trim().length > 0

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isEditing
              ? intl.formatMessage({
                  id: 'admin.settings.dataFields.scalar.editTitle',
                  defaultMessage: 'Edit attribute',
                })
              : copy.createTitle}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="attr-key">
              <FormattedMessage
                id="admin.settings.dataFields.scalar.keyLabel"
                defaultMessage="Key <muted>({hint})</muted>"
                values={{
                  hint: copy.keyHint,
                  muted: (chunks) => (
                    <span className="text-muted-foreground font-normal text-xs">{chunks}</span>
                  ),
                }}
              />
            </Label>
            <Input
              id="attr-key"
              value={key}
              onChange={(e) => setKey(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))}
              placeholder={copy.keyPlaceholder}
              dir="ltr"
              disabled={isEditing}
              className={isEditing ? 'text-muted-foreground' : ''}
              required
            />
            {!isEditing && (
              <p className="text-[11px] text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.dataFields.scalar.keyRules"
                  defaultMessage="Lowercase letters, numbers, underscores only. Cannot be changed after creation."
                />
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="attr-label">
              <FormattedMessage
                id="admin.settings.dataFields.scalar.displayLabel"
                defaultMessage="Display label"
              />
            </Label>
            <Input
              id="attr-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={copy.labelPlaceholder}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label>
              <FormattedMessage id="admin.settings.dataFields.scalar.type" defaultMessage="Type" />
            </Label>
            <Select value={type} onValueChange={(v) => setType(v as ScalarAttributeType)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ATTRIBUTE_TYPES.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {intl.formatMessage(t.label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {type === 'currency' && (
            <div className="space-y-1.5">
              <Label>
                <FormattedMessage
                  id="admin.settings.dataFields.scalar.typeCurrency"
                  defaultMessage="Currency"
                />
              </Label>
              <Select value={currencyCode} onValueChange={setCurrencyCode}>
                <SelectTrigger className="w-[120px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CURRENCY_CODES.map((code) => (
                    <SelectItem key={code} value={code}>
                      {code}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="attr-desc">
              <FormattedMessage
                id="admin.settings.dataFields.scalar.descriptionLabel"
                defaultMessage="Description <muted>(optional)</muted>"
                values={{
                  muted: (chunks) => (
                    <span className="text-muted-foreground font-normal">{chunks}</span>
                  ),
                }}
              />
            </Label>
            <Textarea
              id="attr-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={copy.descriptionPlaceholder}
              rows={2}
              className="resize-none text-sm"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="attr-external-key">
              <FormattedMessage
                id="admin.settings.dataFields.scalar.externalLabel"
                defaultMessage="{system} attribute name <muted>(optional)</muted>"
                values={{
                  system: copy.externalSystem,
                  muted: (chunks) => (
                    <span className="text-muted-foreground font-normal text-xs">{chunks}</span>
                  ),
                }}
              />
            </Label>
            <Input
              id="attr-external-key"
              value={externalKey}
              onChange={(e) => setExternalKey(e.target.value)}
              placeholder={copy.externalPlaceholder}
              dir="ltr"
            />
            <p className="text-[11px] text-muted-foreground">{copy.externalHint}</p>
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              <FormattedMessage
                id="admin.settings.dataFields.scalar.cancel"
                defaultMessage="Cancel"
              />
            </Button>
            <Button type="submit" disabled={!canSubmit || isPending}>
              {isPending
                ? intl.formatMessage({
                    id: 'admin.settings.dataFields.scalar.saving',
                    defaultMessage: 'Saving…',
                  })
                : isEditing
                  ? intl.formatMessage({
                      id: 'admin.settings.dataFields.scalar.saveChanges',
                      defaultMessage: 'Save changes',
                    })
                  : intl.formatMessage({
                      id: 'admin.settings.dataFields.scalar.create',
                      defaultMessage: 'Create attribute',
                    })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label)

/**
 * The attribute list behind Users and Companies: built-in fields first, then
 * the custom attributes, with create, edit and confirmed delete. Each entity
 * passes its own built-in fields, copy and mutations.
 */
export function ScalarAttributeList<T extends ScalarAttribute>({
  initialAttributes,
  builtinFields,
  copy,
  emptyDescription,
  onCreate,
  onUpdate,
  onDelete,
  isCreating,
  isUpdating,
  isDeleting,
}: ScalarAttributeListProps<T>) {
  const intl = useIntl()
  const [attributes, setAttributes] = useState(initialAttributes)
  const [createOpen, setCreateOpen] = useState(false)
  const [editTarget, setEditTarget] = useState<T | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<T | null>(null)

  const handleCreate = async (values: ScalarAttributeFormValues) => {
    const created = await onCreate(values)
    setAttributes((prev) => [...prev, created].sort(byLabel))
    setCreateOpen(false)
  }

  const handleUpdate = async (values: ScalarAttributeFormValues) => {
    if (!editTarget) return
    const updated = await onUpdate(editTarget.id, values)
    setAttributes((prev) => prev.map((a) => (a.id === updated.id ? updated : a)).sort(byLabel))
    setEditTarget(null)
  }

  const handleDelete = async () => {
    if (!deleteTarget) return
    try {
      await onDelete(deleteTarget.id)
    } catch (err) {
      toastError(
        err,
        intl.formatMessage({
          id: 'admin.settings.dataFields.scalar.deleteFailed',
          defaultMessage: "Couldn't delete the attribute.",
        })
      )
      return
    }
    setAttributes((prev) => prev.filter((a) => a.id !== deleteTarget.id))
    setDeleteTarget(null)
  }

  const items: AttributeListItem[] = [
    ...builtinFields.map((f) => ({
      id: `builtin:${f.key}`,
      label: f.label,
      attrKey: f.key,
      typeLabel: typeLabel(intl, f.type),
      description: f.description,
      builtin: true,
    })),
    ...attributes.map((a) => ({
      id: a.id,
      label: a.label,
      attrKey: a.key,
      typeLabel: typeLabel(intl, a.type, a.currencyCode),
      description: a.description,
      actions: [
        {
          label: intl.formatMessage({
            id: 'admin.settings.dataFields.scalar.edit',
            defaultMessage: 'Edit',
          }),
          onSelect: () => setEditTarget(a),
        },
        {
          label: intl.formatMessage({
            id: 'admin.settings.dataFields.scalar.delete',
            defaultMessage: 'Delete',
          }),
          onSelect: () => setDeleteTarget(a),
          destructive: true,
        },
      ],
    })),
  ]

  return (
    <AttributeList
      items={items}
      onNew={() => setCreateOpen(true)}
      emptyDescription={emptyDescription}
    >
      <AttributeFormDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        copy={copy}
        onSubmit={handleCreate}
        isPending={isCreating}
      />

      <AttributeFormDialog
        open={!!editTarget}
        onOpenChange={(open) => !open && setEditTarget(null)}
        copy={copy}
        isEditing
        initialValues={
          editTarget
            ? {
                key: editTarget.key,
                label: editTarget.label,
                description: editTarget.description ?? '',
                type: editTarget.type as ScalarAttributeType,
                currencyCode: editTarget.currencyCode ?? 'USD',
                externalKey: editTarget.externalKey ?? '',
              }
            : undefined
        }
        onSubmit={handleUpdate}
        isPending={isUpdating}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title={intl.formatMessage({
          id: 'admin.settings.dataFields.scalar.deleteTitle',
          defaultMessage: 'Delete attribute?',
        })}
        description={intl.formatMessage(
          {
            id: 'admin.settings.dataFields.scalar.deleteDescription',
            defaultMessage: '"{label}": {description}',
          },
          { label: deleteTarget?.label ?? '', description: copy.deleteDescription }
        )}
        confirmLabel={intl.formatMessage({
          id: 'admin.settings.dataFields.scalar.deleteConfirm',
          defaultMessage: 'Delete attribute',
        })}
        variant="destructive"
        isPending={isDeleting}
        onConfirm={handleDelete}
      />
    </AttributeList>
  )
}
