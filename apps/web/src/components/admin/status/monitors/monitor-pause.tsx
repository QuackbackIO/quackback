import { useState } from 'react'
import { useIntl } from 'react-intl'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { toastError } from '@/lib/client/error-notice'
import { useSetStatusMonitorPaused } from '@/lib/client/mutations/status'
import type { StatusComponentAdmin } from '@/lib/client/queries/status'
import { failedLine } from './monitor-labels'

/** A pause ends unposted downtime. Resuming can be a single click. */
export function useMonitorPause(component: StatusComponentAdmin | null, paused: boolean) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const mutation = useSetStatusMonitorPaused()
  async function change(next: boolean) {
    if (!component) return
    try {
      await mutation.mutateAsync({ id: component.id, paused: next })
      setOpen(false)
    } catch (error) {
      toastError(error, failedLine(intl))
    }
  }

  return {
    pending: mutation.isPending,
    toggle: () => (paused ? void change(false) : setOpen(true)),
    dialog: (
      <ConfirmDialog
        open={open && !paused}
        onOpenChange={setOpen}
        title={intl.formatMessage(
          {
            id: 'admin.status.monitors.pauseTitle',
            defaultMessage: 'Pause {name}?',
          },
          { name: component?.name ?? '' }
        )}
        description={intl.formatMessage({
          id: 'admin.status.monitors.pauseHelp',
          defaultMessage:
            'Checks stop and unpublished downtime ends. The manual status applies. This monitor still counts toward your plan.',
        })}
        confirmLabel={intl.formatMessage({
          id: 'admin.status.monitors.pause',
          defaultMessage: 'Pause',
        })}
        isPending={mutation.isPending}
        onConfirm={() => change(true)}
      />
    ),
  }
}
