/**
 * The toast a teammate's quick status change in the portal shows (the feed's
 * status dropdown, the post page's team actions). The change is saved and its
 * followers are told when the hold runs out; until then the toast offers Undo
 * (a quiet change back: nobody is told anything) and Don't notify.
 */
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import type { PostId } from '@quackback/ids'
import { cancelHeldStatusNoticeFn } from '@/lib/server/functions/posts'
import { toastError } from '@/lib/client/error-notice'
import { STATUS_NOTICE_HOLD_MS, STATUS_NOTICE_HOLD_SECONDS } from '@/lib/shared/status-notice-hold'

export interface HeldNotice {
  token: string
  followers: number
}

export function useHeldStatusNoticeToast() {
  const intl = useIntl()

  return function showHeldStatusNoticeToast(opts: {
    postId: PostId
    /** The toast's first line, e.g. "Status updated". */
    message: string
    heldNotice: HeldNotice | null | undefined
    undoLabel: string
    /** Absent when there is nothing to go back to. */
    onUndo?: () => void
  }): void {
    const held = opts.heldNotice
    toast(opts.message, {
      id: `held-status-${opts.postId}`,
      duration: STATUS_NOTICE_HOLD_MS,
      description:
        held && held.followers > 0
          ? intl.formatMessage(
              {
                id: 'portal.statusNotice.willNotify',
                defaultMessage:
                  '{count, plural, one {# follower} other {# followers}} will be notified in {seconds} seconds.',
              },
              { count: held.followers, seconds: STATUS_NOTICE_HOLD_SECONDS }
            )
          : undefined,
      action: opts.onUndo ? { label: opts.undoLabel, onClick: opts.onUndo } : undefined,
      cancel: held
        ? {
            label: intl.formatMessage({
              id: 'portal.statusNotice.dontNotify',
              defaultMessage: "Don't notify",
            }),
            onClick: () => {
              void cancelHeldStatusNoticeFn({ data: { id: opts.postId, token: held.token } })
                .then(({ cancelled }) => {
                  if (cancelled)
                    toast(
                      intl.formatMessage({
                        id: 'portal.statusNotice.quiet',
                        defaultMessage: "Followers won't be notified.",
                      })
                    )
                })
                .catch((err: unknown) =>
                  toastError(
                    err,
                    intl.formatMessage({
                      id: 'portal.postDetail.team.actionFailed',
                      defaultMessage: 'Something went wrong',
                    })
                  )
                )
            },
          }
        : undefined,
    })
  }
}
