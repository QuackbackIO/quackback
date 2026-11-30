/**
 * The Change status dialog's content, loaded when a status is first picked
 * (see change-status-dialog.tsx, which owns the dialog itself). It shows the
 * move, takes an optional comment posted as the caller's own, and a "Notify N
 * followers" box that is ticked on every open. N is the number of people the
 * status email would reach (statusEmailFollowerSummaryFn), read again on every
 * open; for many posts each person counts once and gets one email per post
 * they follow.
 */
import { useEffect, useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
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
import {
  useBulkChangePostStatus,
  type BulkPostStatusSummary,
} from '@/lib/client/mutations/post-bulk-status'
import { STATUS_CHANGE_MAX_POSTS, STATUS_CHANGE_TOO_MANY } from '@/lib/shared/status-change-limit'
import type { ChangeStatusDialogProps } from './change-status-dialog'

/**
 * Every word the dialog shows, in one place, so moving them into the admin
 * message catalogue later is mechanical.
 */
const messages = {
  title: 'Change status',
  bulkTitle: (count: number) => `Change status of ${count} ${count === 1 ? 'post' : 'posts'}`,
  noStatus: 'No status',
  mixedStatuses: 'Mixed statuses',
  to: 'to',
  commentLabel: 'Comment (optional)',
  commentHelper: 'Posted on the post as your comment.',
  bulkCommentHelper: 'Posted on each post as your comment.',
  notify: (count: number) => `Notify ${count} ${count === 1 ? 'follower' : 'followers'}`,
  notifyCountUnknown: 'Notify followers',
  notifyHelper:
    'One email and one in-app notice, with the new status and your comment. Untick to change status quietly.',
  bulkNotifyHelper:
    'Each person gets one email and one in-app notice per post they follow, with the new status and your comment. Untick to change status quietly.',
  noFollowers: 'No followers to notify',
  alreadyThere: (count: number, status: string) =>
    count === 1
      ? `1 post is already ${status} and stays as it is.`
      : `${count} posts are already ${status} and stay as they are.`,
  cancel: 'Cancel',
  confirm: 'Change status',
  bulkConfirm: (count: number) => `Change ${count} ${count === 1 ? 'post' : 'posts'}`,
  bulkPending: (count: number) => `Changing ${count} ${count === 1 ? 'post' : 'posts'}…`,
  mentionsStillEmailed: 'People you mention still get an email.',
  failed: (changed: number, total: number) => `Changed ${changed} of ${total} posts. Not changed:`,
  bulkDone: (count: number) => `Changed ${count} ${count === 1 ? 'post' : 'posts'}`,
  close: 'Close',
  outcomeUnknown:
    "Couldn't confirm the change. It may have gone through: check the list before trying again.",
  singleError: 'Could not change the status. Try again.',
  unknownError: 'Unknown error',
} as const

/**
 * Whether a comment @-mentions someone: an @ that starts a word, not the @ of
 * an email address.
 */
export function commentMentionsSomeone(comment: string): boolean {
  return /(^|[^\p{L}\p{N}_.@+-])@[\p{L}\p{N}_]/u.test(comment)
}

/**
 * A typed refusal from the server (below 500): nothing was changed. Anything
 * else (a dropped connection, a server error) leaves the outcome unknown, as
 * the server may have finished the change.
 */
function isRefusal(err: unknown): boolean {
  const status = (err as { statusCode?: unknown } | null)?.statusCode
  return typeof status === 'number' && status < 500
}

function reasonOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : messages.unknownError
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
  posts: postsAtOpen,
  statusId,
  statuses,
  onDone,
  onBusyChange,
}: ContentProps) {
  // The posts as they were when the dialog opened: the change itself moves
  // their status (optimistically), which must not redraw the dialog as it closes.
  const [posts] = useState(postsAtOpen)
  const ids = useId()
  const [comment, setComment] = useState('')
  const [notify, setNotify] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // A partial failure, kept as it was when the batch finished (the caller may
  // drop the changed posts from `posts` once told).
  const [outcomeUnknown, setOutcomeUnknown] = useState(false)
  const [failures, setFailures] = useState<{
    total: number
    changed: number
    items: { title: string; reason: string }[]
  } | null>(null)

  const single = useChangePostStatusId()
  const bulk = useBulkChangePostStatus()
  const pending = single.isPending || bulk.isPending
  // While the change is in flight the dialog cannot be dismissed.
  useEffect(() => onBusyChange(pending), [pending, onBusyChange])

  const isBulk = posts.length > 1
  // A post already at the new status is not changed, so nobody would be told.
  const targets = posts.filter((p) => p.statusId !== statusId)
  const unchanged = posts.length - targets.length
  const targetIds = targets.map((p) => p.id)

  // One change covers at most STATUS_CHANGE_MAX_POSTS posts; above it nothing is asked or sent.
  const tooMany = targetIds.length > STATUS_CHANGE_MAX_POSTS
  const followers = useQuery({
    queryKey: ['admin', 'status-email-followers', ...targetIds],
    queryFn: () => statusEmailFollowerSummaryFn({ data: { postIds: targetIds } }),
    enabled: open && targetIds.length > 0 && !tooMany,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
  // People, not emails: each person counts once however many posts they follow.
  const followerCount = followers.data?.people ?? null
  // A refused count (the server's typed error) stops the change: what it
  // would send is unknown.
  const refused = tooMany
    ? STATUS_CHANGE_TOO_MANY
    : followers.error
      ? reasonOf(followers.error)
      : null

  const statusById = new Map(statuses.map((s) => [s.id as string, s]))
  const to = statusById.get(statusId)
  const fromIds = new Set(posts.map((p) => p.statusId))
  const from = fromIds.size === 1 ? statusById.get([...fromIds][0] ?? '') : undefined

  const close = () => onOpenChange(false)

  async function confirm() {
    setError(null)
    const options = {
      comment: comment.trim() || undefined,
      notifySubscribers: notify,
    }
    if (!isBulk) {
      const [post] = targets
      if (!post) return close()
      try {
        await single.mutateAsync({ postId: post.id, statusId, ...options })
        onDone?.({ succeeded: [post.id], failed: [] })
        close()
      } catch {
        setError(messages.singleError)
      }
      return
    }
    let summary: BulkPostStatusSummary
    try {
      summary = await bulk.mutateAsync({ postIds: targetIds, statusId, ...options })
    } catch (err) {
      if (!isRefusal(err)) {
        setOutcomeUnknown(true)
        return
      }
      summary = { succeeded: [], failed: targetIds.map((id) => ({ id, reason: reasonOf(err) })) }
    }
    onDone?.(summary)
    if (summary.failed.length === 0) {
      toast.success(messages.bulkDone(summary.succeeded.length))
      close()
      return
    }
    const titles = new Map(targets.map((p) => [p.id as string, p.title]))
    setFailures({
      total: targets.length,
      changed: summary.succeeded.length,
      items: summary.failed.map((f) => ({ title: titles.get(f.id) ?? f.id, reason: f.reason })),
    })
  }

  if (outcomeUnknown) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{messages.bulkTitle(targets.length)}</DialogTitle>
          <DialogDescription>{messages.outcomeUnknown}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={close}>{messages.close}</Button>
        </DialogFooter>
      </>
    )
  }

  if (failures) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{messages.bulkTitle(failures.total)}</DialogTitle>
          <DialogDescription>{messages.failed(failures.changed, failures.total)}</DialogDescription>
        </DialogHeader>
        <ul className="max-h-60 space-y-2 overflow-y-auto text-sm">
          {failures.items.map((f, i) => (
            <li key={i} className="rounded-md border border-border/60 px-3 py-2">
              <p className="font-medium">{f.title}</p>
              <p className="text-muted-foreground text-xs">{f.reason}</p>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button onClick={close}>{messages.close}</Button>
        </DialogFooter>
      </>
    )
  }

  const commentId = `${ids}-comment`
  const notifyId = `${ids}-notify`
  const notifyHelpId = `${ids}-notify-help`

  return (
    <>
      <DialogHeader>
        <DialogTitle>{isBulk ? messages.bulkTitle(posts.length) : messages.title}</DialogTitle>
        <DialogDescription render={<div />} className="flex flex-wrap items-center gap-2 pt-1">
          <StatusChip
            name={from ? from.name : isBulk ? messages.mixedStatuses : messages.noStatus}
            color={from?.color}
          />
          <ArrowRightIcon className="size-4 text-muted-foreground" aria-hidden="true" />
          <span className="sr-only">{messages.to}</span>
          <StatusChip name={to?.name ?? messages.noStatus} color={to?.color} />
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4">
        {unchanged > 0 && isBulk ? (
          <p className="text-muted-foreground text-sm">
            {messages.alreadyThere(unchanged, to?.name ?? '')}
          </p>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor={commentId}>{messages.commentLabel}</Label>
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
            {isBulk ? messages.bulkCommentHelper : messages.commentHelper}
          </p>
        </div>

        {followerCount === 0 ? (
          <p className="text-muted-foreground text-sm">{messages.noFollowers}</p>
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
                  ? messages.notifyCountUnknown
                  : messages.notify(followerCount)}
              </Label>
            </div>
            <p id={notifyHelpId} className="text-muted-foreground pl-6 text-xs">
              {isBulk ? messages.bulkNotifyHelper : messages.notifyHelper}
            </p>
            {!notify && commentMentionsSomeone(comment) ? (
              <p className="text-muted-foreground pl-6 text-xs">{messages.mentionsStillEmailed}</p>
            ) : null}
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
          {messages.cancel}
        </Button>
        <Button
          onClick={confirm}
          disabled={pending || targets.length === 0 || refused !== null}
          aria-busy={pending || undefined}
        >
          {isBulk
            ? bulk.isPending
              ? messages.bulkPending(targets.length)
              : messages.bulkConfirm(targets.length)
            : messages.confirm}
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
