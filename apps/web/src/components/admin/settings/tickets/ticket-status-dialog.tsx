import { useEffect, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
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
import { ColorPickerGrid, ColorHexInput, randomColor } from '@/components/shared/color-picker'
import { TICKET_STAGES, TICKET_STATUS_CATEGORIES } from '@/lib/shared/db-types'
import type { TicketStatusEntity, TicketStatusCategory, TicketStage } from '@/lib/shared/db-types'
import { errorText } from '@/lib/client/error-text'
import { CATEGORY_LABELS, CATEGORY_SLA, HIDDEN, HIDDEN_STAGE } from './ticket-words'
import type { StatusDraft } from './ticket-status-list'

/** The dialog that creates or edits a ticket status. */
interface StatusDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  status: TicketStatusEntity | null
  stageLabels: Record<TicketStage, string>
  onSubmit: (draft: StatusDraft) => Promise<void>
}

export function StatusDialog({
  open,
  onOpenChange,
  status,
  stageLabels,
  onSubmit,
}: StatusDialogProps) {
  const intl = useIntl()
  const [name, setName] = useState('')
  const [color, setColor] = useState(randomColor())
  const [category, setCategory] = useState<TicketStatusCategory>('open')
  const [publicStage, setPublicStage] = useState<TicketStage | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setError(null)
    if (status) {
      setName(status.name)
      setColor(status.color)
      setCategory(status.category)
      setPublicStage(status.publicStage)
    } else {
      setName('')
      setColor(randomColor())
      setCategory('open')
      setPublicStage(null)
    }
  }, [open, status])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) return
    setSubmitting(true)
    setError(null)
    try {
      await onSubmit({ name: name.trim(), color, category, publicStage })
      onOpenChange(false)
    } catch (err) {
      setError(
        errorText(
          err,
          intl.formatMessage({
            id: 'admin.settings.tickets.statusDialog.saveFailed',
            defaultMessage: 'Failed to save status',
          })
        )
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {status ? (
              <FormattedMessage
                id="admin.settings.tickets.statusDialog.editTitle"
                defaultMessage="Edit status"
              />
            ) : (
              <FormattedMessage
                id="admin.settings.tickets.statusDialog.newTitle"
                defaultMessage="New status"
              />
            )}
          </DialogTitle>
          <DialogDescription>
            <FormattedMessage
              id="admin.settings.tickets.statusDialog.description"
              defaultMessage="Statuses group into a category and optionally project to a customer-facing stage."
            />
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="ticket-status-name">
              <FormattedMessage
                id="admin.settings.tickets.statusDialog.name"
                defaultMessage="Name"
              />
            </Label>
            <Input
              id="ticket-status-name"
              dir="auto"
              className="typed-field"
              value={name}
              maxLength={50}
              onChange={(e) => setName(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'admin.settings.tickets.statusDialog.namePlaceholder',
                defaultMessage: 'e.g. Waiting on customer',
              })}
              required
            />
          </div>

          <div className="space-y-2">
            <Label>
              <FormattedMessage
                id="admin.settings.tickets.statusDialog.color"
                defaultMessage="Color"
              />
            </Label>
            <ColorPickerGrid selectedColor={color} onColorChange={setColor} />
            <ColorHexInput color={color} onColorChange={setColor} />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>
                <FormattedMessage
                  id="admin.settings.tickets.statusDialog.category"
                  defaultMessage="Category"
                />
              </Label>
              <Select
                value={category}
                onValueChange={(v) => setCategory(v as TicketStatusCategory)}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TICKET_STATUS_CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {intl.formatMessage(CATEGORY_LABELS[c])} ·{' '}
                      {intl.formatMessage(CATEGORY_SLA[c])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label>
                <FormattedMessage
                  id="admin.settings.tickets.statusDialog.customerStage"
                  defaultMessage="Customer stage"
                />
              </Label>
              <Select
                value={publicStage ?? HIDDEN}
                onValueChange={(v) => setPublicStage(v === HIDDEN ? null : (v as TicketStage))}
              >
                <SelectTrigger className="w-full">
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
            </div>
          </div>

          {error && <p className="text-xs text-destructive">{error}</p>}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
            </Button>
            <Button type="submit" disabled={submitting || !name.trim()}>
              {submitting ? (
                <FormattedMessage
                  id="admin.settings.tickets.statusDialog.saving"
                  defaultMessage="Saving…"
                />
              ) : status ? (
                <FormattedMessage
                  id="admin.settings.tickets.statusDialog.saveChanges"
                  defaultMessage="Save changes"
                />
              ) : (
                <FormattedMessage
                  id="admin.settings.tickets.statusDialog.create"
                  defaultMessage="Create status"
                />
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
