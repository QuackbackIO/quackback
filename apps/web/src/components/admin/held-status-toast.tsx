/**
 * The toast a roadmap drag shows: the move is saved, and its followers are
 * told once the hold runs out (STATUS_NOTICE_HOLD_SECONDS). Until then the
 * teammate can add a comment (sent with the notice, in one email), choose
 * quiet, or undo the move.
 */
import { useEffect, useState } from 'react'
import { RawIntlProvider, useIntl, type IntlShape, type MessageDescriptor } from 'react-intl'
import { toast } from 'sonner'
import { STATUS_NOTICE_HOLD_MS, STATUS_NOTICE_HOLD_SECONDS } from '@/lib/shared/status-change-limit'

const messages = {
  moved: { id: 'admin.roadmap.heldStatus.moved', defaultMessage: 'Moved to {status}.' },
  willNotify: {
    id: 'admin.roadmap.heldStatus.willNotify',
    defaultMessage:
      '{count, plural, one {# follower} other {# followers}} will be notified in {seconds} seconds.',
  },
  noFollowers: {
    id: 'admin.roadmap.heldStatus.noFollowers',
    defaultMessage: 'No followers to notify.',
  },
  quiet: { id: 'admin.roadmap.heldStatus.quiet', defaultMessage: "Followers won't be notified." },
  addComment: { id: 'admin.roadmap.heldStatus.addComment', defaultMessage: 'Add comment' },
  dontNotify: { id: 'admin.roadmap.heldStatus.dontNotify', defaultMessage: "Don't notify" },
  undo: { id: 'admin.roadmap.heldStatus.undo', defaultMessage: 'Undo' },
  dontNotifyFailed: {
    id: 'admin.roadmap.heldStatus.dontNotifyFailed',
    defaultMessage: "Couldn't stop the notification. It may already have gone out.",
  },
} satisfies Record<string, MessageDescriptor>

export interface HeldStatusToastOptions {
  /**
   * The page's intl: the toast renders in the root Toaster, outside the admin
   * IntlProvider, so it takes the page's language with it.
   */
  intl: IntlShape
  /** One toast per post: a second drag of the same post replaces it. */
  postId: string
  statusName: string
  notifyAt?: string
  followers: number
  /**
   * Resolves true once the Change status dialog opened. False (the notice
   * already went out, or the hold could not be paused): the toast stays, so
   * Don't notify and Undo are still there for this move.
   */
  onAddComment: () => Promise<boolean>
  /** Resolves true when the held notice was cancelled. */
  onDontNotify: () => Promise<boolean>
  /** Absent when there is nothing to go back to. `quiet`: Don't notify was chosen. */
  onUndo?: (quiet: boolean) => void
}

function toastIdFor(postId: string): string {
  return `held-status-${postId}`
}

export function dismissHeldStatusToast(postId: string): void {
  toast.dismiss(toastIdFor(postId))
}

export function showHeldStatusToast(options: HeldStatusToastOptions): void {
  const { intl, ...toastProps } = options
  const id = toastIdFor(options.postId)
  toast.custom(
    () => (
      <RawIntlProvider value={intl}>
        <HeldStatusToast key={toastProps.notifyAt} {...toastProps} toastId={id} />
      </RawIntlProvider>
    ),
    { id, duration: STATUS_NOTICE_HOLD_MS }
  )
}

export function HeldStatusToast({
  toastId,
  notifyAt,
  statusName,
  followers,
  onAddComment,
  onDontNotify,
  onUndo,
}: Omit<HeldStatusToastOptions, 'intl'> & { toastId: string }) {
  const intl = useIntl()
  const [quiet, setQuiet] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const deadline = notifyAt ? Date.parse(notifyAt) : NaN
  const [now, setNow] = useState(() => Date.now())
  const remaining = Number.isFinite(deadline)
    ? Math.min(STATUS_NOTICE_HOLD_SECONDS, Math.max(0, Math.ceil((deadline - now) / 1000)))
    : STATUS_NOTICE_HOLD_SECONDS
  const counting = !!followers && !quiet && !failed && Number.isFinite(deadline) && remaining > 0
  useEffect(() => {
    if (!counting) return
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [counting, deadline])
  async function dontNotify() {
    setBusy(true)
    try {
      const cancelled = await onDontNotify()
      setQuiet(cancelled)
      setFailed(!cancelled)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const detail = failed
    ? intl.formatMessage(messages.dontNotifyFailed)
    : quiet
      ? intl.formatMessage(messages.quiet)
      : followers > 0
        ? intl.formatMessage(messages.willNotify, {
            count: followers,
            seconds: remaining,
          })
        : intl.formatMessage(messages.noFollowers)
  const button =
    'rounded-md px-2 py-1 text-xs font-medium transition-colors hover:bg-muted disabled:opacity-50'

  return (
    <div
      role="status"
      data-testid="held-status-toast"
      className="w-[var(--width,356px)] max-w-[calc(100vw-2rem)] rounded-[var(--radius)] border border-border bg-popover p-4 text-sm text-popover-foreground shadow-lg"
    >
      <p>
        <span className="font-medium">
          {intl.formatMessage(messages.moved, { status: statusName })}
        </span>{' '}
        <span aria-live="off">
          {!remaining && !quiet && !failed && followers > 0
            ? intl.formatMessage({
                id: 'admin.roadmap.notice.ended',
                defaultMessage: 'Notification hold ended.',
              })
            : detail}
        </span>
      </p>
      {counting && (
        <div aria-hidden="true" className="mt-2 h-1 rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-primary motion-safe:transition-[width]"
            style={{ width: `${(100 * remaining) / STATUS_NOTICE_HOLD_SECONDS}%` }}
          />
        </div>
      )}
      <div className="mt-2 flex flex-wrap justify-end gap-1">
        {!quiet && (!followers || remaining > 0) && (
          <button
            type="button"
            className={button}
            onClick={() => {
              void onAddComment().then((opened) => {
                if (opened) toast.dismiss(toastId)
              })
            }}
          >
            {intl.formatMessage(messages.addComment)}
          </button>
        )}
        {remaining > 0 && !quiet && !failed && (
          <button type="button" className={button} disabled={busy} onClick={dontNotify}>
            {intl.formatMessage(messages.dontNotify)}
          </button>
        )}
        {onUndo && (
          <button
            type="button"
            className={button}
            onClick={() => {
              toast.dismiss(toastId)
              onUndo(quiet)
            }}
          >
            {intl.formatMessage(messages.undo)}
          </button>
        )}
      </div>
    </div>
  )
}
