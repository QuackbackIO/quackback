import { useEffect, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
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
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { TICKET_FORM_FIELD_TYPES } from '@/lib/shared/tickets'
import { applyTicketOptionRenames } from '@/lib/shared/ticket-form'
import type { TicketFormField, TicketFormFieldType } from '@/lib/shared/tickets'
import type { TicketFormFieldPatch } from '@/lib/shared/ticket-form'
import { ticketFormFieldSchema, deriveFieldKey, uniqueFieldKey } from './form-field-schema'
import { FIELD_TYPE_LABELS } from './ticket-words'

/** The dialog that adds or edits one custom field of a ticket type. */
interface FieldDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  field: (TicketFormField & TicketFormFieldPatch) | null
  originalField?: TicketFormField | null
  internal: boolean
  existingKeys: string[]
  onSubmit: (field: TicketFormFieldPatch) => void
}

export function FieldDialog({
  open,
  onOpenChange,
  field,
  originalField = field,
  internal,
  existingKeys,
  onSubmit,
}: FieldDialogProps) {
  const intl = useIntl()
  const [label, setLabel] = useState('')
  const [fieldType, setFieldType] = useState<TicketFormFieldType>('text')
  const [required, setRequired] = useState(false)
  const [visibleToCustomer, setVisibleToCustomer] = useState(true)
  const [optionNames, setOptionNames] = useState<string[]>([])
  const [optionsText, setOptionsText] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setError(null)
    if (field) {
      setLabel(field.label)
      setFieldType(field.type)
      setRequired(field.required)
      setVisibleToCustomer(field.visibleToCustomer)
      setOptionNames(field.options ?? [])
      setOptionsText('')
    } else {
      setLabel('')
      setFieldType('text')
      setRequired(false)
      setVisibleToCustomer(!internal)
      setOptionNames([])
      setOptionsText('')
    }
  }, [open, field, internal])

  function submit(e: React.FormEvent) {
    e.preventDefault()
    // This dialog portals out of the type dialog's form, but React still
    // bubbles the submit through the component tree to that outer form.
    e.stopPropagation()
    const options =
      fieldType === 'select'
        ? [...optionNames, ...optionsText.split('\n')].map((o) => o.trim()).filter(Boolean)
        : undefined

    // Preserve an existing field's key; derive a fresh unique one otherwise.
    const key = field ? field.key : uniqueFieldKey(deriveFieldKey(label), existingKeys)

    // A field can be opened more than once before its type is saved.
    // Track each row back to the name in the persisted form.
    const optionRenames = options
      ? optionNames.flatMap((name, i) => {
          const current = field?.options?.[i]
          const from = field?.optionRenames?.find((r) => r.to === current)?.from ?? current
          const to = name.trim()
          return from && originalField?.options?.includes(from) && to && to !== from
            ? [{ from, to }]
            : []
        })
      : []
    const draft: TicketFormFieldPatch = {
      ...(optionRenames.length ? { optionRenames } : {}),
      key,
      label: label.trim(),
      type: fieldType,
      required,
      visibleToCustomer: internal ? false : visibleToCustomer,
      order: field?.order ?? existingKeys.length,
      ...(options ? { options } : {}),
    }

    // The shared schema's own sentences are English: each rule it can break
    // here is worded in the teammate's language.
    if (fieldType === 'select' && !options?.length) {
      setError(
        intl.formatMessage({
          id: 'admin.settings.tickets.fields.needsOption',
          defaultMessage: 'A select field needs at least one option',
        })
      )
      return
    }
    if (
      options &&
      (new Set(options).size !== options.length ||
        !applyTicketOptionRenames(originalField ?? undefined, draft))
    ) {
      setError(
        intl.formatMessage({
          id: 'admin.shell.errorNotice.code.duplicateName',
          defaultMessage: 'That name is already in use',
        })
      )
      return
    }
    if (!ticketFormFieldSchema.safeParse(draft).success) {
      setError(
        intl.formatMessage({
          id: 'admin.settings.tickets.fields.invalid',
          defaultMessage: 'Check the field name: it can be at most 120 characters.',
        })
      )
      return
    }
    onSubmit(draft)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {field ? (
              <FormattedMessage
                id="admin.settings.tickets.fields.edit"
                defaultMessage="Edit field"
              />
            ) : (
              <FormattedMessage id="admin.settings.tickets.fields.add" defaultMessage="Add field" />
            )}
          </DialogTitle>
          <DialogDescription>
            <FormattedMessage
              id="admin.settings.tickets.fields.dialogDescription"
              defaultMessage="Custom fields appear on this type's New ticket form."
            />
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="field-label">
              <FormattedMessage
                id="admin.settings.tickets.fields.name"
                defaultMessage="Field name"
              />
            </Label>
            <Input
              id="field-label"
              dir="auto"
              className="typed-field"
              value={label}
              maxLength={120}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'admin.settings.tickets.fields.namePlaceholder',
                defaultMessage: 'e.g. Order number',
              })}
              required
            />
          </div>

          <div className="space-y-2">
            <Label>
              <FormattedMessage id="admin.settings.tickets.fields.type" defaultMessage="Type" />
            </Label>
            <Select value={fieldType} onValueChange={(v) => setFieldType(v as TicketFormFieldType)}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TICKET_FORM_FIELD_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {intl.formatMessage(FIELD_TYPE_LABELS[t])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {fieldType === 'select' && (
            <div className="space-y-2">
              <Label htmlFor="field-options">
                <FormattedMessage
                  id="admin.settings.tickets.fields.options"
                  defaultMessage="Options"
                />
              </Label>
              {optionNames.map((name, i) => (
                <Input
                  key={i}
                  dir="auto"
                  className="typed-field"
                  aria-label={field?.options?.[i]}
                  value={name}
                  onChange={(e) =>
                    setOptionNames(
                      optionNames.map((v, index) => (i === index ? e.target.value : v))
                    )
                  }
                />
              ))}
              <Textarea
                id="field-options"
                dir="auto"
                className="typed-field"
                value={optionsText}
                rows={3}
                onChange={(e) => setOptionsText(e.target.value)}
                placeholder={intl.formatMessage({
                  id: 'admin.settings.tickets.fields.optionsPlaceholder',
                  defaultMessage: 'One option per line',
                })}
              />
            </div>
          )}

          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={required}
              onCheckedChange={(v) => setRequired(v === true)}
              data-in-label
            />
            <FormattedMessage
              id="admin.settings.tickets.fields.required"
              defaultMessage="Required"
            />
          </label>

          {!internal && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={visibleToCustomer}
                onCheckedChange={(v) => setVisibleToCustomer(v === true)}
                data-in-label
              />
              <FormattedMessage
                id="admin.settings.tickets.fields.showOnForm"
                defaultMessage="Show to customers on the New ticket form"
              />
            </label>
          )}

          {error && <p className="text-xs text-destructive">{error}</p>}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
            </Button>
            <Button type="submit" disabled={!label.trim()}>
              {field ? (
                <FormattedMessage
                  id="admin.settings.tickets.fields.save"
                  defaultMessage="Save field"
                />
              ) : (
                <FormattedMessage
                  id="admin.settings.tickets.fields.add"
                  defaultMessage="Add field"
                />
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
