import { memo, useEffect, useRef, useState } from 'react'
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
import { buttonVariants } from '@/components/ui/button'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { useOpenedOnce } from '@/lib/client/hooks/use-opened-once'
import { cn } from '@/lib/shared/utils'
import { WarningBox } from './warning-box'

interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  finalFocus?: React.RefObject<HTMLElement | null>
  description?: React.ReactNode
  warning?: { title: string; description?: React.ReactNode }
  confirmLabel?: string
  cancelLabel?: string
  variant?: 'default' | 'destructive'
  isPending?: boolean
  /** Holds the confirm action back until `children` (a typed name, say) is satisfied. */
  confirmDisabled?: boolean
  /** For long action labels: the buttons and their text wrap instead of running past the dialog. */
  wrapActions?: boolean
  onConfirm: () => void | Promise<void>
  children?: React.ReactNode
}

export const ConfirmDialog = memo(function ConfirmDialog({
  open,
  onOpenChange,
  finalFocus,
  title,
  description,
  warning,
  confirmLabel,
  cancelLabel,
  variant = 'default',
  isPending,
  confirmDisabled,
  wrapActions,
  onConfirm,
  children,
}: ConfirmDialogProps) {
  const intl = useOptionalIntl()
  const startedRef = useRef(false)
  const [started, setStarted] = useState(false)
  const wrapLabel = wrapActions && 'h-auto min-h-9 max-w-full whitespace-normal py-1.5'
  const busy = Boolean(isPending) || started
  const confirmRef = useRef<HTMLButtonElement>(null)
  const wasBusyRef = useRef(false)
  // The buttons are disabled while the action runs, which drops keyboard focus
  // to the page. If the dialog stays open afterwards, hand it back for a retry.
  useEffect(() => {
    if (wasBusyRef.current && !busy && open) {
      const active = document.activeElement
      if (
        !active ||
        active === document.body ||
        active === confirmRef.current?.closest('[role="alertdialog"]')
      )
        confirmRef.current?.focus()
    }
    wasBusyRef.current = busy
  }, [busy, open])
  // Mounted from the first open on (it has no trigger of its own), so the
  // confirm dialogs a list keeps per row cost nothing until one is asked for.
  const mounted = useOpenedOnce(open)

  function resetStarted() {
    startedRef.current = false
    setStarted(false)
  }

  if (!mounted) return null

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next, details) => {
        // Escape can arrive before the parent renders isPending. Keep the
        // confirmation and its retry state together until the request settles.
        if (!next && (startedRef.current || isPending)) {
          details.cancel()
          return
        }
        onOpenChange(next)
      }}
    >
      <AlertDialogContent finalFocus={finalFocus}>
        <AlertDialogHeader className="min-w-0 [overflow-wrap:anywhere]">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description && (
            <AlertDialogDescription asChild={typeof description !== 'string'}>
              {typeof description === 'string' ? description : <div>{description}</div>}
            </AlertDialogDescription>
          )}
        </AlertDialogHeader>

        {(warning || children) && (
          <div className="space-y-4">
            {warning && (
              <WarningBox
                variant={variant === 'destructive' ? 'destructive' : 'warning'}
                title={warning.title}
                description={warning.description}
              />
            )}
            {children}
          </div>
        )}

        <AlertDialogFooter className={cn(wrapActions && 'sm:flex-wrap-reverse')}>
          <AlertDialogCancel disabled={busy} className={cn(wrapLabel)}>
            {cancelLabel ?? intl.formatMessage({ id: 'common.cancel', defaultMessage: 'Cancel' })}
          </AlertDialogCancel>
          <AlertDialogAction
            ref={confirmRef}
            onClick={(event) => {
              if (busy || startedRef.current) {
                event.preventDefault()
                return
              }
              let result: void | Promise<void>
              try {
                result = onConfirm()
              } catch {
                return
              }
              if (result && typeof result.then === 'function') {
                event.preventDefault()
                startedRef.current = true
                setStarted(true)
                void result.catch(() => undefined).finally(resetStarted)
              }
            }}
            disabled={busy || confirmDisabled}
            className={cn(
              variant === 'destructive' && buttonVariants({ variant: 'destructive' }),
              wrapLabel
            )}
          >
            {confirmLabel ??
              intl.formatMessage({ id: 'common.confirm', defaultMessage: 'Confirm' })}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
})
