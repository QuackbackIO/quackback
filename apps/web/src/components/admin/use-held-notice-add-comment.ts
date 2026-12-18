/**
 * "Add comment" on a roadmap drag's toast: the Change status dialog for that
 * move, with the held notice's clock stopped while it is open.
 *
 * - The dialog opens only once the hold is paused. If the notice has already
 *   gone out (or the pause fails), it says so and does not open, so a comment
 *   can never add a second email to the plain one.
 * - Confirmed with a comment: the server sends one email with it (nothing to
 *   do here). Confirmed without one: the paused notice is released now.
 *   Closed without confirming: also released now.
 */
import { useRef, useState } from 'react'
import { defineMessages, useIntl } from 'react-intl'
import { toast } from 'sonner'
import type { PostId, PostStatusId } from '@quackback/ids'
import { toastError } from '@/lib/client/error-notice'
import type { ChangeStatusDialogPost } from '@/components/admin/feedback/change-status-dialog'

const messages = defineMessages({
  alreadySent: {
    id: 'admin.roadmap.heldStatus.alreadySent',
    defaultMessage: 'Followers have already been notified. Add your comment on the post.',
  },
  pauseFailed: {
    id: 'admin.roadmap.heldStatus.pauseFailed',
    defaultMessage: "Couldn't hold the notification. Try again.",
  },
})

interface AddCommentState {
  open: boolean
  post: ChangeStatusDialogPost
  statusId: PostStatusId
  /** The held notice the comment replaces; null when nothing is held. */
  token: string | null
}

// Loaded when used, so the roadmap page carries none of it.
async function pause(data: { id: PostId; token: string; paused: boolean }) {
  const { pauseHeldStatusNoticeFn } = await import('@/lib/server/functions/post-status-hold')
  return pauseHeldStatusNoticeFn({ data })
}

export function useHeldNoticeAddComment() {
  const intl = useIntl()
  const [state, setState] = useState<AddCommentState | null>(null)
  // Read synchronously by the close that follows a confirm in the same tick.
  const confirmed = useRef(false)

  function release(postId: PostId, token: string) {
    void pause({ id: postId, token, paused: false }).catch((err: unknown) =>
      toastError(err, intl.formatMessage(messages.pauseFailed))
    )
  }

  async function open(
    post: ChangeStatusDialogPost,
    statusId: PostStatusId,
    token: string | null
  ): Promise<boolean> {
    if (token) {
      try {
        const { waiting } = await pause({ id: post.id, token, paused: true })
        if (!waiting) {
          toast(intl.formatMessage(messages.alreadySent))
          return false
        }
      } catch (err) {
        toastError(err, intl.formatMessage(messages.pauseFailed))
        return false
      }
    }
    confirmed.current = false
    setState({ open: true, post, statusId, token })
    return true
  }

  function onOpenChange(next: boolean) {
    if (!next && state?.open && !confirmed.current && state.token) {
      release(state.post.id, state.token)
    }
    setState((s) => (s ? { ...s, open: next } : s))
  }

  function onDone(sent: { comment: boolean; notifySubscribers: boolean }) {
    confirmed.current = true
    // Without a comment the server changes nothing; the paused notice goes
    // out now (or was dropped already, when notify was unticked).
    if (state?.token && !sent.comment && sent.notifySubscribers) {
      release(state.post.id, state.token)
    }
  }

  return { state, open, onOpenChange, onDone }
}
