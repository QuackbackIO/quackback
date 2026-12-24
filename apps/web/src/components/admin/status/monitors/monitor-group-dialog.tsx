import { useEffect, useState } from 'react'
import { useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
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

/**
 * New group, or Rename for `group`, with whether its monitors share one
 * incident when they go Down together.
 */
export function GroupNameDialog({
  group,
  open,
  onOpenChange,
}: {
  group: { id: string; name: string; shareIncident?: boolean } | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const intl = useIntl()
  const [name, setName] = useState('')
  const [shareIncident, setShareIncident] = useState(true)
  const create = useCreateStatusGroup()
  const update = useUpdateStatusGroup()
  const pending = create.isPending || update.isPending

  useEffect(() => {
    if (!open) return
    setName(group?.name ?? '')
    setShareIncident(group?.shareIncident ?? true)
  }, [open, group])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return
    try {
      if (group) await update.mutateAsync({ id: group.id, name: trimmed, shareIncident })
      else await create.mutateAsync({ name: trimmed, shareIncident })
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
              dir="auto"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              autoFocus
            />
          </div>
          <label className="flex items-start gap-3 text-sm">
            <Switch
              id="status-group-share-incident"
              checked={shareIncident}
              onCheckedChange={setShareIncident}
              className="mt-0.5"
            />
            <span>
              {intl.formatMessage({
                id: 'admin.status.monitors.groupDialog.shareIncident',
                defaultMessage: 'One incident for the group',
              })}
              <span className="block text-xs text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.status.monitors.groupDialog.shareIncidentHint',
                  defaultMessage:
                    'Monitors in this group that go down together share one incident, posted once.',
                })}
              </span>
            </span>
          </label>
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
