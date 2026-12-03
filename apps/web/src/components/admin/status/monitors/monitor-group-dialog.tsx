import { useEffect, useState } from 'react'
import { useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { toastError } from '@/lib/client/error-notice'
import { failedLine } from './monitor-labels'
import { useCreateStatusGroup, useUpdateStatusGroup } from '@/lib/client/mutations/status'

/** New group, or Rename for `group`. */
export function GroupNameDialog({
  group,
  open,
  onOpenChange,
}: {
  group: { id: string; name: string } | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const intl = useIntl()
  const [name, setName] = useState('')
  const create = useCreateStatusGroup()
  const update = useUpdateStatusGroup()
  const pending = create.isPending || update.isPending

  useEffect(() => {
    if (open) setName(group?.name ?? '')
  }, [open, group])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return
    try {
      if (group) await update.mutateAsync({ id: group.id, name: trimmed })
      else await create.mutateAsync({ name: trimmed })
      onOpenChange(false)
    } catch (error) {
      toastError(error, failedLine(intl))
    }
  }

  const title = group
    ? intl.formatMessage({
        id: 'admin.status.monitors.groupDialog.rename',
        defaultMessage: 'Rename group',
      })
    : intl.formatMessage({ id: 'admin.status.monitors.newGroup', defaultMessage: 'New group' })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="status-group-name">
              {intl.formatMessage({
                id: 'admin.status.monitors.groupDialog.name',
                defaultMessage: 'Name',
              })}
            </Label>
            <Input
              id="status-group-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {intl.formatMessage({ id: 'admin.status.monitors.cancel', defaultMessage: 'Cancel' })}
            </Button>
            <Button type="submit" disabled={!name.trim() || pending}>
              {group
                ? intl.formatMessage({
                    id: 'admin.status.monitors.save',
                    defaultMessage: 'Save changes',
                  })
                : intl.formatMessage({
                    id: 'admin.status.monitors.groupDialog.create',
                    defaultMessage: 'Create group',
                  })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
