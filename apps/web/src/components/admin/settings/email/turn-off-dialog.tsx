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
import { turnOffCopy, type EmailRowDef } from './email-rows'

const messages = {
  cancel: 'Cancel',
  confirm: 'Turn off',
}

export function TurnOffDialog({
  row,
  onConfirm,
  onClose,
}: {
  /** The row being turned off; null when closed. */
  row: EmailRowDef | null
  onConfirm: (row: EmailRowDef) => void
  onClose: () => void
}) {
  const copy = row ? turnOffCopy(row) : null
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
              <AlertDialogCancel>{messages.cancel}</AlertDialogCancel>
              <AlertDialogAction onClick={() => onConfirm(row)}>
                {messages.confirm}
              </AlertDialogAction>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  )
}
