import { useEffect, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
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
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { ColorPickerGrid, ColorHexInput, randomColor } from '@/components/shared/color-picker'
import { TICKET_TYPES } from '@/lib/shared/db-types'
import type { TicketType } from '@/lib/shared/db-types'
import type { TicketFormField, TicketTypeDTO } from '@/lib/shared/tickets'
import { ticketTypeLabel } from '@/components/admin/inbox/ticket-chips'
import { createTicketTypeFn, updateTicketTypeFn } from '@/lib/server/functions/ticket-types'
import { errorText } from '@/lib/client/error-text'
import { FieldsEditor } from './fields-editor'

/** The dialog that creates or edits a ticket type: its identity and the field editor. */
interface TypeEditorDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Null = creating. */
  type: TicketTypeDTO | null
  onSaved: () => Promise<void>
}

export function TypeEditorDialog({ open, onOpenChange, type, onSaved }: TypeEditorDialogProps) {
  const intl = useIntl()
  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const [category, setCategory] = useState<TicketType>('customer')
  const [icon, setIcon] = useState('')
  const [color, setColor] = useState(randomColor())
  const [intakeVisible, setIntakeVisible] = useState(true)
  const [isDefault, setIsDefault] = useState(false)
  const [fields, setFields] = useState<TicketFormField[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const editing = type !== null
  // CATEGORY LOCK: once tickets reference the type its category is fixed:
  // recategorizing would silently rewrite behavior on ticket history.
  const categoryInUse = editing && (type.ticketCount ?? 0) > 0
  // The live default can't be unset directly (the category must always resolve
  // a default); promote another type instead.
  const defaultLocked = editing && type.isDefault && !type.archived
  const categoryLocked = categoryInUse || defaultLocked

  useEffect(() => {
    if (!open) return
    setError(null)
    if (type) {
      setName(type.name)
      setSlug(type.slug)
      setCategory(type.category)
      setIcon(type.icon ?? '')
      setColor(type.color)
      setIntakeVisible(type.intakeVisible)
      setIsDefault(type.isDefault)
      setFields(type.fields)
    } else {
      setName('')
      setSlug('')
      setCategory('customer')
      setIcon('')
      setColor(randomColor())
      setIntakeVisible(true)
      setIsDefault(false)
      setFields([])
    }
  }, [open, type])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) return
    setSubmitting(true)
    setError(null)
    try {
      const wasArchived = new Set(type?.archivedFields?.map((f) => f.key))
      const ordered = fields.map((f, i) => ({
        ...f,
        order: i,
        ...(wasArchived.has(f.key) ? { restore: true as const } : {}),
      }))
      if (editing) {
        await updateTicketTypeFn({
          data: {
            id: type.id,
            name: name.trim(),
            slug: slug.trim() || undefined,
            ...(categoryLocked ? {} : { category }),
            icon: icon.trim() || null,
            color,
            intakeVisible,
            ...(defaultLocked ? {} : { isDefault }),
            fields: ordered,
          },
        })
        toast.success(
          intl.formatMessage(
            { id: 'admin.settings.tickets.typeDialog.saved', defaultMessage: 'Saved "{name}"' },
            { name: name.trim() }
          )
        )
      } else {
        await createTicketTypeFn({
          data: {
            name: name.trim(),
            category,
            slug: slug.trim() || undefined,
            icon: icon.trim() || null,
            color,
            intakeVisible,
            isDefault,
            fields: ordered,
          },
        })
        toast.success(
          intl.formatMessage(
            { id: 'admin.settings.tickets.typeDialog.created', defaultMessage: 'Created "{name}"' },
            { name: name.trim() }
          )
        )
      }
      await onSaved()
      onOpenChange(false)
    } catch (err) {
      setError(
        errorText(
          err,
          intl.formatMessage({
            id: 'admin.settings.tickets.typeDialog.saveFailed',
            defaultMessage: 'Failed to save type',
          })
        )
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {editing ? (
              <FormattedMessage
                id="admin.settings.tickets.typeDialog.editTitle"
                defaultMessage="Edit type"
              />
            ) : (
              <FormattedMessage
                id="admin.settings.tickets.typeDialog.newTitle"
                defaultMessage="New type"
              />
            )}
          </DialogTitle>
          <DialogDescription>
            <FormattedMessage
              id="admin.settings.tickets.typeDialog.description"
              defaultMessage="Behavior comes from the category; fields are yours."
            />
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-5">
          <div className="grid sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="ticket-type-name">
                <FormattedMessage
                  id="admin.settings.tickets.typeDialog.name"
                  defaultMessage="Name"
                />
              </Label>
              <Input
                id="ticket-type-name"
                dir="auto"
                className="typed-field"
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
                placeholder={intl.formatMessage({
                  id: 'admin.settings.tickets.typeDialog.namePlaceholder',
                  defaultMessage: 'e.g. Bug report',
                })}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ticket-type-slug">
                <FormattedMessage
                  id="admin.settings.tickets.typeDialog.slug"
                  defaultMessage="Slug"
                />
              </Label>
              <Input
                id="ticket-type-slug"
                dir="ltr"
                className="typed-field"
                value={slug}
                maxLength={64}
                onChange={(e) => setSlug(e.target.value)}
                placeholder={intl.formatMessage({
                  id: 'admin.settings.tickets.typeDialog.slugPlaceholder',
                  defaultMessage: 'auto-generated from name',
                })}
              />
              <p className="text-[11px] text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.tickets.typeDialog.slugHint"
                  defaultMessage="Lowercase letters, digits, underscores. Stable key for API + workflows."
                />
              </p>
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>
                <FormattedMessage
                  id="admin.settings.tickets.typeDialog.category"
                  defaultMessage="Category"
                />
              </Label>
              <Select
                value={category}
                onValueChange={(v) => setCategory(v as TicketType)}
                disabled={categoryLocked}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TICKET_TYPES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {ticketTypeLabel(c, intl)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {categoryInUse && (
                <p className="text-[11px] text-muted-foreground">
                  <FormattedMessage
                    id="admin.settings.tickets.typeDialog.locked"
                    defaultMessage="{count, plural, one {Locked: # ticket uses this type. Archive it and create a new type instead.} other {Locked: # tickets use this type. Archive it and create a new type instead.}}"
                    values={{ count: type.ticketCount ?? 0 }}
                  />
                </p>
              )}
            </div>
            <div className="grid grid-cols-[64px_1fr] gap-3">
              <div className="space-y-2">
                <Label htmlFor="ticket-type-icon">
                  <FormattedMessage
                    id="admin.settings.tickets.typeDialog.icon"
                    defaultMessage="Icon"
                  />
                </Label>
                <Input
                  id="ticket-type-icon"
                  value={icon}
                  maxLength={16}
                  onChange={(e) => setIcon(e.target.value)}
                  placeholder="🐛"
                  className="text-center"
                />
              </div>
              <div className="space-y-2">
                <Label>
                  <FormattedMessage
                    id="admin.settings.tickets.typeDialog.color"
                    defaultMessage="Color"
                  />
                </Label>
                <ColorHexInput color={color} onColorChange={setColor} />
              </div>
            </div>
          </div>

          <ColorPickerGrid selectedColor={color} onColorChange={setColor} />

          <SettingRows>
            {category === 'customer' && (
              <SettingRow
                label={intl.formatMessage({
                  id: 'admin.settings.tickets.typeDialog.intake',
                  defaultMessage: 'Show on portal and Messenger intake',
                })}
                htmlFor="ticket-type-intake"
                control={
                  <Switch
                    id="ticket-type-intake"
                    checked={intakeVisible}
                    onCheckedChange={setIntakeVisible}
                  />
                }
              />
            )}
            <SettingRow
              label={intl.formatMessage(
                {
                  id: 'admin.settings.tickets.typeDialog.defaultFor',
                  defaultMessage: 'Default for {category} tickets',
                },
                { category: ticketTypeLabel(category, intl) }
              )}
              description={
                defaultLocked
                  ? intl.formatMessage({
                      id: 'admin.settings.tickets.typeDialog.defaultLocked',
                      defaultMessage:
                        'This is the category default. Set another type as default to change it.',
                    })
                  : undefined
              }
              htmlFor="ticket-type-default"
              control={
                <Switch
                  id="ticket-type-default"
                  checked={isDefault}
                  onCheckedChange={setIsDefault}
                  disabled={defaultLocked}
                />
              }
            />
          </SettingRows>

          <FieldsEditor
            typeId={type?.id}
            originalFields={[...(type?.fields ?? []), ...(type?.archivedFields ?? [])]}
            category={category}
            fields={fields}
            onChange={setFields}
          />

          {error && <p className="text-xs text-destructive">{error}</p>}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
            </Button>
            <Button type="submit" disabled={submitting || !name.trim()}>
              {submitting ? (
                <FormattedMessage
                  id="admin.settings.tickets.typeDialog.saving"
                  defaultMessage="Saving…"
                />
              ) : editing ? (
                <FormattedMessage
                  id="admin.settings.tickets.typeDialog.saveChanges"
                  defaultMessage="Save changes"
                />
              ) : (
                <FormattedMessage
                  id="admin.settings.tickets.typeDialog.create"
                  defaultMessage="Create type"
                />
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
