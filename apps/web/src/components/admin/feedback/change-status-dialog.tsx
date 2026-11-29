/**
 * The Change status dialog: every admin status change goes through it, for one
 * post (the post modal's and roadmap modal's status picker) or many (the inbox
 * bulk bar). It shows the move, takes an optional comment posted as the
 * caller's own, and a "Notify N followers" box that is ticked on every open.
 * N is the server's count of the followers the status email would reach
 * (the post detail's statusEmailFollowers panel), read again each time the
 * dialog opens; for many posts it is the sum over the posts that change.
 */
import { useEffect, useId, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowRightIcon } from '@heroicons/react/16/solid'
import {
  Dialog,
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
import { fetchPostWithDetails } from '@/lib/server/functions/posts'
import {
  useBulkChangePostStatus,
  useChangePostStatusId,
  type BulkPostStatusSummary,
} from '@/lib/client/mutations/posts'
import type { PostStatusEntity } from '@/lib/shared/db-types'
import type { PostId, PostStatusId } from '@quackback/ids'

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
  failed: (changed: number, total: number) => `Changed ${changed} of ${total} posts. Not changed:`,
  bulkDone: (count: number) => `Changed ${count} ${count === 1 ? 'post' : 'posts'}`,
  close: 'Close',
  singleError: 'Could not change the status. Try again.',
  unknownError: 'Unknown error',
} as const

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
  onDone?: (summary: BulkPostStatusSummary) => void
}

/** Requests in flight at once while counting followers over a selection. */
const COUNT_CONCURRENCY = 4

/**
 * Followers the status email would reach over these posts, or null when any
 * post's count is not available (no answer, or a panel left out).
 */
async function statusEmailFollowerTotal(postIds: PostId[]): Promise<number | null> {
  const counts: (number | undefined)[] = []
  let next = 0
  async function worker() {
    while (next < postIds.length) {
      const index = next++
      const post = await fetchPostWithDetails({
        data: { id: postIds[index], panels: ['statusEmailFollowers'] },
      })
      counts[index] = post.panels?.statusEmailFollowers
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(COUNT_CONCURRENCY, postIds.length) }, () => worker())
  )
  if (counts.some((c) => typeof c !== 'number')) return null
  return (counts as number[]).reduce((sum, c) => sum + c, 0)
}

function reasonOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : messages.unknownError
}

export function ChangeStatusDialog(props: ChangeStatusDialogProps) {
  // A fresh form on every open: the comment empty and "Notify" ticked again.
  // Starts at 1 when mounted open, so the form stays rendered while it closes.
  const [session, setSession] = useState(props.open ? 1 : 0)
  const wasOpen = useRef(props.open)
  useEffect(() => {
    if (props.open && !wasOpen.current) setSession((s) => s + 1)
    wasOpen.current = props.open
  }, [props.open])

  return (
    <Dialog open={props.open} onOpenChange={(open) => props.onOpenChange(open)}>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        {props.open || session > 0 ? <ChangeStatusForm key={session} {...props} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function ChangeStatusForm({
  open,
  onOpenChange,
  posts: postsAtOpen,
  statusId,
  statuses,
  onDone,
}: ChangeStatusDialogProps) {
  // The posts as they were when the dialog opened: the change itself moves
  // their status (optimistically), which must not redraw the dialog as it closes.
  const [posts] = useState(postsAtOpen)
  const ids = useId()
  const [comment, setComment] = useState('')
  const [notify, setNotify] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // A partial failure, kept as it was when the batch finished (the caller may
  // drop the changed posts from `posts` once told).
  const [failures, setFailures] = useState<{
    total: number
    changed: number
    items: { title: string; reason: string }[]
  } | null>(null)

  const single = useChangePostStatusId()
  const bulk = useBulkChangePostStatus()
  const pending = single.isPending || bulk.isPending

  const isBulk = posts.length > 1
  // A post already at the new status is not changed, so nobody would be told.
  const targets = posts.filter((p) => p.statusId !== statusId)
  const unchanged = posts.length - targets.length
  const targetIds = targets.map((p) => p.id)

  const followers = useQuery({
    queryKey: ['admin', 'status-email-followers', ...targetIds],
    queryFn: () => statusEmailFollowerTotal(targetIds),
    enabled: open && targetIds.length > 0,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
  const followerCount = followers.data ?? null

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
    const summary = await bulk
      .mutateAsync({ postIds: targetIds, statusId, ...options })
      .catch((err: unknown): BulkPostStatusSummary => ({
        succeeded: [],
        failed: targetIds.map((id) => ({ id, reason: reasonOf(err) })),
      }))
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
          </div>
        )}

        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={close} disabled={pending}>
          {messages.cancel}
        </Button>
        <Button onClick={confirm} disabled={pending || targets.length === 0}>
          {isBulk ? messages.bulkConfirm(targets.length) : messages.confirm}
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
