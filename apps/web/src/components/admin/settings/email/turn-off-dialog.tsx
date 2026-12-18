/**
 * Asks before an email that reaches customers or subscribers is turned off
 * for the whole workspace. Loaded only when first needed.
 */
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { defineMessages, useIntl } from 'react-intl'
import type { EmailPurposeId } from '@quackback/email/purposes'
import { turnOffCopy, type EmailRowDef } from './email-rows'

const messages = defineMessages({
  cancel: { id: 'admin.settings.workspace.email.turnOff.cancel', defaultMessage: 'Cancel' },
  confirm: { id: 'admin.settings.workspace.email.turnOff.confirm', defaultMessage: 'Turn off' },
})

export function TurnOffDialog({
  confirming,
  onConfirm,
  onClose,
}: {
  /** The row being turned off and the copies that stops; null when closed. */
  confirming: { row: EmailRowDef; stopping: readonly EmailPurposeId[] } | null
  onConfirm: (row: EmailRowDef) => void
  onClose: () => void
}) {
  const intl = useIntl()
  const row = confirming?.row ?? null
  const copy = confirming ? turnOffCopy(intl, confirming.row, confirming.stopping) : null
  return (
    <AlertDialog open={row !== null} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        {copy && row && (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>{copy.title}</AlertDialogTitle>
              <AlertDialogDescription>{copy.body}</AlertDialogDescription>
            </AlertDialogHeader>
            <p className="rounded-md bg-muted px-3 py-2.5 text-sm text-foreground">{copy.note}</p>
            <AlertDialogFooter>
              <AlertDialogCancel>{intl.formatMessage(messages.cancel)}</AlertDialogCancel>
              <AlertDialogAction onClick={() => onConfirm(row)}>
                {intl.formatMessage(messages.confirm)}
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  )
}
