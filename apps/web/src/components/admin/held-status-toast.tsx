/**
 * The toast a roadmap drag shows: the move is saved, and its followers are
 * told once the hold runs out (STATUS_NOTICE_HOLD_SECONDS). Until then the
 * teammate can add a comment (sent with the notice, in one email), choose
 * quiet, or undo the move.
 */
import { useState } from 'react'
import { toast } from 'sonner'
import { STATUS_NOTICE_HOLD_MS, STATUS_NOTICE_HOLD_SECONDS } from '@/lib/shared/status-change-limit'

/** Every word the toast shows, in one place, for the admin catalogue later. */
const messages = {
  moved: (status: string) => `Moved to ${status}.`,
  willNotify: (count: number) =>
    `${count} ${count === 1 ? 'follower' : 'followers'} will be notified in ${STATUS_NOTICE_HOLD_SECONDS} seconds.`,
  noFollowers: 'No followers to notify.',
  quiet: "Followers won't be notified.",
  addComment: 'Add comment',
  dontNotify: "Don't notify",
  undo: 'Undo',
  dontNotifyFailed: "Couldn't stop the notification. It may already have gone out.",
} as const

export interface HeldStatusToastOptions {
  /** One toast per post: a second drag of the same post replaces it. */
  postId: string
  statusName: string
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
  const id = toastIdFor(options.postId)
  toast.custom(() => <HeldStatusToast {...options} toastId={id} />, {
    id,
    duration: STATUS_NOTICE_HOLD_MS,
  })
}

export function HeldStatusToast({
  toastId,
  statusName,
  followers,
  onAddComment,
  onDontNotify,
  onUndo,
}: HeldStatusToastOptions & { toastId: string }) {
  const [quiet, setQuiet] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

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
    ? messages.dontNotifyFailed
    : quiet
      ? messages.quiet
      : followers > 0
        ? messages.willNotify(followers)
        : messages.noFollowers
  const button =
    'rounded-md px-2 py-1 text-xs font-medium transition-colors hover:bg-muted disabled:opacity-50'

  return (
    <div
      role="status"
      data-testid="held-status-toast"
      className="w-[var(--width,356px)] max-w-[calc(100vw-2rem)] rounded-[var(--radius)] border border-border bg-popover p-4 text-sm text-popover-foreground shadow-lg"
    >
      <p>
        <span className="font-medium">{messages.moved(statusName)}</span> {detail}
      </p>
      <div className="mt-2 flex flex-wrap justify-end gap-1">
        {!quiet && (
          <button
            type="button"
            className={button}
            onClick={() => {
              void onAddComment().then((opened) => {
                if (opened) toast.dismiss(toastId)
              })
            }}
          >
            {messages.addComment}
          </button>
        )}
        {!quiet && !failed && (
          <button type="button" className={button} disabled={busy} onClick={dontNotify}>
            {messages.dontNotify}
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
            {messages.undo}
          </button>
        )}
      </div>
    </div>
  )
}
