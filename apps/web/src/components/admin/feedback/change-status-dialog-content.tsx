/**
 * The Change status dialog's content, loaded when a status is first picked
 * (see change-status-dialog.tsx, which owns the dialog itself). It shows the
 * move, takes an optional comment posted as the caller's own, and a "Notify N
 * followers" box that is ticked on every open. N is the number of people the
 * status email would reach (statusEmailFollowerSummaryFn), read again on every
 * open.
 */
import { useEffect, useId, useState } from 'react'
import { useIntl, type IntlShape, type MessageDescriptor } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { ArrowRightIcon } from '@heroicons/react/16/solid'
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { StatusBadge } from '@/components/ui/status-badge'
import { statusEmailFollowerSummaryFn } from '@/lib/server/functions/posts'
import { useChangePostStatusId } from '@/lib/client/mutations/posts'
import type { ChangeStatusDialogProps } from './change-status-dialog'

const messages = {
  title: { id: 'admin.feedback.changeStatus.title', defaultMessage: 'Change status' },
  noStatus: { id: 'admin.feedback.changeStatus.noStatus', defaultMessage: 'No status' },
  to: { id: 'admin.feedback.changeStatus.to', defaultMessage: 'to' },
  commentLabel: {
    id: 'admin.feedback.changeStatus.commentLabel',
    defaultMessage: 'Comment (optional)',
  },
  commentHelper: {
    id: 'admin.feedback.changeStatus.commentHelper',
    defaultMessage: 'Posted on the post as your comment.',
  },
  notify: {
    id: 'admin.feedback.changeStatus.notify',
    defaultMessage: 'Notify {count, plural, one {# follower} other {# followers}}',
  },
  notifyCountUnknown: {
    id: 'admin.feedback.changeStatus.notifyCountUnknown',
    defaultMessage: 'Notify followers',
  },
  notifyHelper: {
    id: 'admin.feedback.changeStatus.notifyHelper',
    defaultMessage:
      'One email and one in-app notice, with the new status and your comment. Untick to change status quietly.',
  },
  noFollowers: {
    id: 'admin.feedback.changeStatus.noFollowers',
    defaultMessage: 'No followers to notify',
  },
  cancel: { id: 'admin.feedback.changeStatus.cancel', defaultMessage: 'Cancel' },
  confirm: { id: 'admin.feedback.changeStatus.confirm', defaultMessage: 'Change status' },
  singleError: {
    id: 'admin.feedback.changeStatus.singleError',
    defaultMessage: 'Could not change the status. Try again.',
  },
  unknownError: {
    id: 'admin.feedback.changeStatus.unknownError',
    defaultMessage: 'Unknown error',
  },
} satisfies Record<string, MessageDescriptor>

function reasonOf(err: unknown, intl: IntlShape): string {
  return err instanceof Error && err.message
    ? err.message
    : intl.formatMessage(messages.unknownError)
}

type ContentProps = ChangeStatusDialogProps & { onBusyChange: (busy: boolean) => void }

/** The dialog's content for one open; the caller mounts a fresh one on every open. */
export function ChangeStatusDialogContent(props: ContentProps) {
  return (
    <DialogContent className="sm:max-w-md" showCloseButton={false}>
      <ChangeStatusForm {...props} />
    </DialogContent>
  )
}

function ChangeStatusForm({
  open,
  onOpenChange,
  post: postAtOpen,
  statusId,
  statuses,
  onDone,
  onBusyChange,
}: ContentProps) {
  // The post as it was when the dialog opened: the change itself moves its
  // status (optimistically), which must not redraw the dialog as it closes.
  const [post] = useState(postAtOpen)
  const intl = useIntl()
  const ids = useId()
  const [comment, setComment] = useState('')
  const [notify, setNotify] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const change = useChangePostStatusId()
  const pending = change.isPending
  // While the change is in flight the dialog cannot be dismissed.
  useEffect(() => onBusyChange(pending), [pending, onBusyChange])

  // A post already at the new status is not changed, so nobody would be told.
  const changes = post.statusId !== statusId
  const followers = useQuery({
    queryKey: ['admin', 'status-email-followers', post.id],
    queryFn: () => statusEmailFollowerSummaryFn({ data: { postIds: [post.id] } }),
    enabled: open && changes,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
  const followerCount = followers.data?.people ?? null
  // A refused count (the server's typed error) stops the change: what it
  // would send is unknown.
  const refused = followers.error ? reasonOf(followers.error, intl) : null

  const statusById = new Map(statuses.map((s) => [s.id as string, s]))
  const to = statusById.get(statusId)
  const from = post.statusId ? statusById.get(post.statusId) : undefined

  const close = () => onOpenChange(false)

  async function confirm() {
    setError(null)
    if (!changes) return close()
    const options = {
      comment: comment.trim() || undefined,
      notifySubscribers: notify,
    }
    try {
      await change.mutateAsync({ postId: post.id, statusId, ...options })
      onDone?.({ comment: !!options.comment, notifySubscribers: notify })
      close()
    } catch {
      setError(intl.formatMessage(messages.singleError))
    }
  }

  const commentId = `${ids}-comment`
  const notifyId = `${ids}-notify`
  const notifyHelpId = `${ids}-notify-help`

  return (
    <>
      <DialogHeader>
        <DialogTitle>{intl.formatMessage(messages.title)}</DialogTitle>
        <DialogDescription render={<div />} className="flex flex-wrap items-center gap-2 pt-1">
          <StatusChip
            name={from?.name ?? intl.formatMessage(messages.noStatus)}
            color={from?.color}
          />
          <ArrowRightIcon
            className="size-4 text-muted-foreground rtl:-scale-x-100"
            aria-hidden="true"
          />
          <span className="sr-only">{intl.formatMessage(messages.to)}</span>
          <StatusChip name={to?.name ?? intl.formatMessage(messages.noStatus)} color={to?.color} />
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor={commentId}>{intl.formatMessage(messages.commentLabel)}</Label>
          <Textarea
            id={commentId}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            aria-describedby={`${commentId}-help`}
            rows={3}
            maxLength={5000}
            disabled={pending}
            className="min-h-20"
          />
          <p id={`${commentId}-help`} className="text-muted-foreground text-xs">
            {intl.formatMessage(messages.commentHelper)}
          </p>
        </div>

        {followerCount === 0 ? (
          <p className="text-muted-foreground text-sm">
            {intl.formatMessage(messages.noFollowers)}
          </p>
        ) : (
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <Checkbox
                id={notifyId}
                checked={notify}
                onCheckedChange={(checked) => setNotify(checked === true)}
                disabled={pending}
                aria-describedby={notifyHelpId}
                className="focus-visible:border-muted-foreground focus-visible:ring-muted-foreground/30"
              />
              <Label htmlFor={notifyId} className="font-normal">
                {followerCount === null
                  ? intl.formatMessage(messages.notifyCountUnknown)
                  : intl.formatMessage(messages.notify, { count: followerCount })}
              </Label>
            </div>
            <p id={notifyHelpId} className="text-muted-foreground ps-6 text-xs">
              {intl.formatMessage(messages.notifyHelper)}
            </p>
          </div>
        )}

        {error || refused ? (
          <p role="alert" className="text-destructive text-sm">
            {error ?? refused}
          </p>
        ) : null}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={close} disabled={pending}>
          {intl.formatMessage(messages.cancel)}
        </Button>
        <Button
          onClick={confirm}
          disabled={pending || !changes || refused !== null}
          aria-busy={pending || undefined}
        >
          {intl.formatMessage(messages.confirm)}
        </Button>
      </DialogFooter>
    </>
  )
}

function StatusChip({ name, color }: { name: string; color?: string | null }) {
  return (
    <span className="inline-flex items-center rounded-full border border-border/70 bg-muted/40 px-2.5 py-1">
      <StatusBadge name={name} color={color} />
    </span>
  )
}
