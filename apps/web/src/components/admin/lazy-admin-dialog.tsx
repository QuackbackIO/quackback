import { Suspense, useRef, useState, type ReactNode, type RefObject } from 'react'
import { FormattedMessage } from 'react-intl'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/shared/spinner'
import { LoadBoundary } from '@/lib/client/lazy-with-preload'
import { ERROR_NOTICE_MESSAGES, isModuleLoadError } from '@/lib/shared/describe-error'

// A successful lazy handle can open synchronously next time. A rejected one
// must be discarded even if the user closes the dialog instead of retrying.
export function createDialogLoader<T extends { Component: unknown }>(create: () => T) {
  let current: T | undefined
  return () => {
    const handle = (current ??= create())
    return {
      ...handle,
      invalidate() {
        if (current === handle) current = undefined
      },
    }
  }
}

/** An open dialog is immediately visible and dismissible, even on a cold
 * download. An interrupted load stays local to the action that started it. */
export function LazyAdminDialog<T>({
  load,
  open,
  openRef,
  onOpenChange,
  returnFocus,
  title,
  children,
}: {
  load: () => { Component: T; invalidate?: () => void }
  open: boolean
  /** A shortcut can close the dialog before the placeholder's cleanup runs. */
  openRef?: RefObject<boolean>
  onOpenChange: (open: boolean) => void
  returnFocus: RefObject<HTMLElement | null>
  title: ReactNode
  children: (DialogComponent: T) => ReactNode
}) {
  const [failed, setFailed] = useState(false)
  // The loaded dialog takes focus. Only restore it on dismissal.
  const dismissed = useRef(false)
  const [dialog, setDialog] = useState(load)

  function handleLoadError(error: unknown) {
    if (!(error instanceof Error && isModuleLoadError(error.message))) throw error
    dialog.invalidate?.()
    setFailed(true)
  }

  function restart() {
    dismissed.current = false
    setDialog(load())
    setFailed(false)
  }

  const placeholder = open ? (
    <Dialog
      open
      onOpenChange={(next) => {
        dismissed.current = !next
        onOpenChange(next)
      }}
    >
      <DialogContent
        className="sm:max-w-sm"
        finalFocus={() =>
          dismissed.current || openRef?.current === false ? (returnFocus.current ?? true) : false
        }
      >
        <DialogTitle className="pe-6">{title}</DialogTitle>
        {failed ? (
          <>
            <p role="alert" className="text-sm text-muted-foreground">
              <FormattedMessage
                id="admin.shell.errorNotice.connectionDescription"
                defaultMessage="Check your connection and try again."
              />
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => window.location.reload()}>
                <FormattedMessage {...ERROR_NOTICE_MESSAGES.reload} />
              </Button>
              <Button type="button" onClick={restart}>
                <FormattedMessage
                  id="admin.shell.notifications.error.retry"
                  defaultMessage="Retry"
                />
              </Button>
            </div>
          </>
        ) : (
          <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner size="sm" className="motion-reduce:animate-none" />
            <FormattedMessage id="ui.searchableInput.loading" defaultMessage="Loading…" />
          </div>
        )}
      </DialogContent>
    </Dialog>
  ) : null

  if (failed) return placeholder

  return (
    <LoadBoundary onError={handleLoadError}>
      <Suspense fallback={placeholder}>{children(dialog.Component)}</Suspense>
    </LoadBoundary>
  )
}
