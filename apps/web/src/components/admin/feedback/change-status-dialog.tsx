/**
 * The Change status dialog: every admin status change goes through it, for one
 * post (the post modal's and roadmap modal's status picker) or many (the inbox
 * bulk bar). This file is the light part pages carry: the dialog itself and
 * its open/close rules. The content (comment, "Notify N followers", the
 * change) is change-status-dialog-content.tsx, loaded when a status is first
 * picked, or earlier with `preloadChangeStatusDialog` from the trigger's hover
 * or focus.
 */
import { Suspense, useCallback, useState } from 'react'
import { defineMessages, useIntl } from 'react-intl'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { LoadBoundary, lazyWithPreload } from '@/lib/client/lazy-with-preload'
import { toastError } from '@/lib/client/error-notice'
import type { BulkPostStatusSummary } from '@/lib/client/mutations/post-bulk-status'
import type { PostStatusEntity } from '@/lib/shared/db-types'
import type { PostId, PostStatusId } from '@quackback/ids'

/** The words this part shows; the content keeps its own in the same shape. */
const messages = defineMessages({
  loadingTitle: { id: 'admin.feedback.changeStatus.title', defaultMessage: 'Change status' },
  loadError: {
    id: 'admin.feedback.changeStatus.loadError',
    defaultMessage: "Couldn't open Change status",
  },
})

export interface ChangeStatusDialogPost {
  id: PostId
  title: string
  statusId: PostStatusId | null
}

export interface ChangeStatusDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** One post, or the bulk selection. */
  posts: ChangeStatusDialogPost[]
  /** The status picked. */
  statusId: PostStatusId
  statuses: PostStatusEntity[]
  /** After the change finished, with which posts changed (also on partial failure). */
  onDone?: (
    summary: BulkPostStatusSummary,
    /** What the change carried: whether a comment went with it, and notify. */
    sent: { comment: boolean; notifySubscribers: boolean }
  ) => void
}

function loadContent() {
  return lazyWithPreload(
    () => import('./change-status-dialog-content'),
    'ChangeStatusDialogContent'
  )
}
// React keeps a failed lazy component failed, so a failure swaps in a fresh
// one and the next open tries the import again.
let content = loadContent()

/** Start loading the dialog's content (call from the trigger's hover or focus). */
export function preloadChangeStatusDialog(): void {
  content.preload()
}

export function ChangeStatusDialog(props: ChangeStatusDialogProps) {
  const { open, onOpenChange } = props
  const intl = useIntl()
  // A fresh form (new key) on every open: the comment empty and "Notify"
  // ticked again. Counted during render, so a reopen never shows the last
  // form for a frame; the form stays mounted while the dialog animates closed.
  const [session, setSession] = useState(open ? 1 : 0)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setSession(session + 1)
  }
  // A change in flight: Escape, the backdrop and Cancel do not close it.
  const [busy, setBusy] = useState(false)
  const handleBusy = useCallback((next: boolean) => setBusy(next), [])

  function handleLoadError(error: unknown) {
    content = loadContent()
    onOpenChange(false)
    toastError(error, intl.formatMessage(messages.loadError))
  }

  const Content = content.Component
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return
        onOpenChange(next)
      }}
    >
      {session > 0 && (
        <LoadBoundary key={session} onError={handleLoadError}>
          <Suspense
            fallback={
              <DialogContent className="sm:max-w-md" showCloseButton={false}>
                <DialogTitle>{intl.formatMessage(messages.loadingTitle)}</DialogTitle>
                <div className="min-h-60 animate-pulse bg-muted/20" aria-busy="true" />
              </DialogContent>
            }
          >
            <Content {...props} onBusyChange={handleBusy} />
          </Suspense>
        </LoadBoundary>
      )}
    </Dialog>
  )
}
