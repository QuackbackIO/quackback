import { FormattedMessage, useIntl, type IntlShape, type MessageDescriptor } from 'react-intl'
import { useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { PostId } from '@quackback/ids'
import type { ActivityType } from '@/lib/shared/types'
import { activityQueries } from '@/lib/client/queries/activity'
import { useUnmergePost } from '@/lib/client/mutations/post-merge'
import { CompactPostCard } from '@/components/shared/compact-post-card'
import { Button } from '@/components/ui/button'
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
import { Skeleton } from '@/components/ui/skeleton'
import { TimeAgo } from '@/components/ui/time-ago'
import {
  PlusIcon,
  TrashIcon,
  ArrowUturnLeftIcon,
  UserIcon,
  TagIcon,
  LockClosedIcon,
  LockOpenIcon,
  ChatBubbleLeftIcon,
  HandThumbUpIcon,
  FolderIcon,
  LinkIcon,
  ArrowRightIcon,
  BellIcon,
} from '@heroicons/react/16/solid'
import { IconGitMerge } from '@tabler/icons-react'
import { sourceTypeLabel } from '@/components/admin/feedback/source-type-icon'
import { getLatestMergeStateByDuplicateId } from './post-activity-timeline.utils'
import { toastError } from '@/lib/client/error-notice'

// ============================================
// Types
// ============================================

interface ActivityItem {
  id: string
  postId: string
  principalId: string | null
  type: string
  metadata: Record<string, unknown>
  createdAt: string
  actorName: string | null
}

// ============================================
// Activity type display config
// ============================================

interface ActivityDisplayConfig {
  icon: React.ComponentType<{ className?: string }>
  label: (intl: IntlShape, metadata: Record<string, unknown>, actor: ReactNode) => ReactNode
  detail?: (metadata: Record<string, unknown>) => React.ReactNode
}

/** Who did it: the actor's name, or the system's word for itself. */
function actorLabel(intl: IntlShape, name: string | null): ReactNode {
  return name
    ? written(name)
    : intl.formatMessage({ id: 'admin.feedback.activity.system', defaultMessage: 'System' })
}

/** A name or title someone wrote, inside a sentence: it keeps its own direction. */
function written(text: string): ReactNode {
  return <span dir="auto">{text}</span>
}

/** A feedback suggestion's kind, as the "via … suggestion" note names it. */
const SUGGESTION_VIA: Record<string, MessageDescriptor> = {
  create_post: {
    id: 'admin.feedback.activity.viaCreateSuggestion',
    defaultMessage: 'via create suggestion',
  },
  vote_on_post: {
    id: 'admin.feedback.activity.viaVoteSuggestion',
    defaultMessage: 'via vote suggestion',
  },
  duplicate_post: {
    id: 'admin.feedback.activity.viaMergeSuggestion',
    defaultMessage: 'via merge suggestion',
  },
}

const ACTIVITY_CONFIG: Partial<Record<ActivityType, ActivityDisplayConfig>> = {
  'post.created': {
    icon: PlusIcon,
    label: (intl, m, actor) =>
      m.source === 'feedback_suggestion'
        ? intl.formatMessage(
            {
              id: 'admin.feedback.activity.createdFromFeedback',
              defaultMessage: '{actor} created this post from feedback',
            },
            { actor }
          )
        : intl.formatMessage(
            { id: 'admin.feedback.activity.created', defaultMessage: '{actor} created this post' },
            { actor }
          ),
    detail: (m) => {
      if (m.source === 'feedback_suggestion') {
        const via = SUGGESTION_VIA[m.suggestionType as string]
        return m.suggestionType ? (
          <span className="text-xs text-muted-foreground">
            {via ? (
              <FormattedMessage {...via} />
            ) : (
              <FormattedMessage
                id="admin.feedback.activity.viaSuggestion"
                defaultMessage="via {kind} suggestion"
                values={{ kind: m.suggestionType as string }}
              />
            )}
          </span>
        ) : null
      }
      return m.boardName ? (
        <FormattedMessage
          id="admin.feedback.activity.inBoard"
          defaultMessage="in {board}"
          values={{ board: <span dir="auto">{m.boardName as string}</span> }}
        />
      ) : undefined
    },
  },
  'vote.proxy': {
    icon: HandThumbUpIcon,
    label: (intl, m, actor) => {
      const voter = m.voterName as string | undefined
      return voter
        ? intl.formatMessage(
            {
              id: 'admin.feedback.activity.votedOnBehalf',
              defaultMessage: '{actor} voted on behalf of {voter}',
            },
            { actor, voter: written(voter) }
          )
        : intl.formatMessage(
            {
              id: 'admin.feedback.activity.proxyVote',
              defaultMessage: '{actor} added a proxy vote',
            },
            { actor }
          )
    },
    detail: (m) => {
      const st = m.sourceType as string | undefined
      return st ? <SourceNote sourceType={st} /> : null
    },
  },
  'vote.removed': {
    icon: HandThumbUpIcon,
    label: (intl, m, actor) => {
      const voter = m.voterName as string | undefined
      return voter
        ? intl.formatMessage(
            {
              id: 'admin.feedback.activity.removedVoterVote',
              defaultMessage: "{actor} removed {voter}'s vote",
            },
            { actor, voter: written(voter) }
          )
        : intl.formatMessage(
            { id: 'admin.feedback.activity.removedVote', defaultMessage: '{actor} removed a vote' },
            { actor }
          )
    },
  },
  'subscriber.added': {
    icon: BellIcon,
    label: (intl, m, actor) => {
      const subscriber = m.subscriberName as string | undefined
      return subscriber
        ? intl.formatMessage(
            {
              id: 'admin.feedback.activity.subscribedSomeone',
              defaultMessage: '{actor} subscribed {subscriber}',
            },
            { actor, subscriber: written(subscriber) }
          )
        : intl.formatMessage(
            {
              id: 'admin.feedback.activity.addedSubscriber',
              defaultMessage: '{actor} added a subscriber',
            },
            { actor }
          )
    },
  },
  'subscriber.removed': {
    icon: BellIcon,
    label: (intl, m, actor) => {
      const subscriber = m.subscriberName as string | undefined
      return subscriber
        ? intl.formatMessage(
            {
              id: 'admin.feedback.activity.unsubscribedSomeone',
              defaultMessage: '{actor} unsubscribed {subscriber}',
            },
            { actor, subscriber: written(subscriber) }
          )
        : intl.formatMessage(
            {
              id: 'admin.feedback.activity.removedSubscriber',
              defaultMessage: '{actor} removed a subscriber',
            },
            { actor }
          )
    },
  },
  'post.deleted': {
    icon: TrashIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        { id: 'admin.feedback.activity.postDeleted', defaultMessage: '{actor} deleted this post' },
        { actor }
      ),
  },
  'post.restored': {
    icon: ArrowUturnLeftIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        {
          id: 'admin.feedback.activity.postRestored',
          defaultMessage: '{actor} restored this post',
        },
        { actor }
      ),
  },
  'external.status_changed': {
    icon: LinkIcon,
    label: (intl, m) => {
      const reference = m.externalDisplayId as string | undefined
      const status = m.externalStatus as string | undefined
      const transition = m.transition as string | undefined
      // One sentence per case: "a linked issue" and "a new status" agree with
      // the verb differently in each language.
      if (transition === 'closed' || transition === 'reopened') {
        return reference
          ? intl.formatMessage(
              {
                id: 'admin.feedback.activity.externalTransition',
                defaultMessage:
                  '{reference} {transition, select, closed {was closed} other {was reopened}}',
              },
              { reference: written(reference), transition }
            )
          : intl.formatMessage(
              {
                id: 'admin.feedback.activity.linkedIssueTransition',
                defaultMessage:
                  'A linked issue {transition, select, closed {was closed} other {was reopened}}',
              },
              { transition }
            )
      }
      if (reference) {
        return status
          ? intl.formatMessage(
              {
                id: 'admin.feedback.activity.externalMoved',
                defaultMessage: '{reference} moved to "{status}"',
              },
              { reference: written(reference), status: written(status) }
            )
          : intl.formatMessage(
              {
                id: 'admin.feedback.activity.externalMovedNew',
                defaultMessage: '{reference} moved to a new status',
              },
              { reference: written(reference) }
            )
      }
      return status
        ? intl.formatMessage(
            {
              id: 'admin.feedback.activity.linkedIssueMoved',
              defaultMessage: 'A linked issue moved to "{status}"',
            },
            { status: written(status) }
          )
        : intl.formatMessage(
            {
              id: 'admin.feedback.activity.linkedIssueMovedNew',
              defaultMessage: 'A linked issue moved to a new status',
            },
            {}
          )
    },
    detail: (m) => {
      const url = m.externalUrl as string | undefined
      if (!url) return null
      return (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="text-xs text-muted-foreground underline underline-offset-2"
        >
          <FormattedMessage id="admin.feedback.activity.viewIssue" defaultMessage="View issue" />
        </a>
      )
    },
  },
  'status.changed': {
    icon: ChatBubbleLeftIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        { id: 'admin.feedback.activity.statusChanged', defaultMessage: '{actor} changed status' },
        { actor }
      ),
    detail: (m) => {
      const from = m.fromName as string | undefined
      const to = m.toName as string | undefined
      if (!from && !to) return null
      return (
        <span className="text-xs text-muted-foreground">
          {from && (
            <span
              dir="auto"
              className="inline-block rounded px-1.5 py-0.5 text-[11px] font-medium me-1"
              style={{
                backgroundColor: `${(m.fromColor as string) ?? '#888'}20`,
                color: (m.fromColor as string) ?? '#888',
              }}
            >
              {from}
            </span>
          )}
          <ArrowRightIcon className="mx-0.5 inline size-3 rtl:-scale-x-100" aria-hidden />
          {to && (
            <span
              dir="auto"
              className="inline-block rounded px-1.5 py-0.5 text-[11px] font-medium ms-1"
              style={{
                backgroundColor: `${(m.toColor as string) ?? '#888'}20`,
                color: (m.toColor as string) ?? '#888',
              }}
            >
              {to}
            </span>
          )}
        </span>
      )
    },
  },
  'post.board_changed': {
    icon: FolderIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        {
          id: 'admin.feedback.activity.boardChanged',
          defaultMessage: '{actor} moved to a different board',
        },
        { actor }
      ),
    detail: (m) => {
      const from = m.fromBoardName as string | undefined
      const to = m.toBoardName as string | undefined
      if (!from && !to) return null
      return (
        <span className="text-xs text-muted-foreground">
          <span dir="auto">{from}</span>{' '}
          <ArrowRightIcon className="inline size-3 rtl:-scale-x-100" aria-hidden />{' '}
          <span dir="auto">{to}</span>
        </span>
      )
    },
  },
  'post.merged_in': {
    icon: IconGitMerge,
    label: (intl, _, actor) =>
      intl.formatMessage(
        { id: 'admin.feedback.activity.mergedIn', defaultMessage: '{actor} merged in a post' },
        { actor }
      ),
    // Detail rendered by MergedInCard below (not the standard detail function)
  },
  'post.merged_away': {
    icon: IconGitMerge,
    label: (intl, _, actor) =>
      intl.formatMessage(
        {
          id: 'admin.feedback.activity.mergedAway',
          defaultMessage: '{actor} merged this into another post',
        },
        { actor }
      ),
    detail: (m) => (
      <span dir="auto" className="text-xs text-muted-foreground truncate">
        {m.canonicalPostTitle as string}
      </span>
    ),
  },
  'post.unmerged': {
    icon: ArrowUturnLeftIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        { id: 'admin.feedback.activity.unmerged', defaultMessage: '{actor} unmerged a post' },
        { actor }
      ),
    detail: (m) => (
      <span dir="auto" className="text-xs text-muted-foreground truncate">
        {m.otherPostTitle as string}
      </span>
    ),
  },
  'owner.assigned': {
    icon: UserIcon,
    label: (intl, m, actor) => {
      const owner = m.ownerName as string | undefined
      return owner
        ? intl.formatMessage(
            { id: 'admin.feedback.activity.assigned', defaultMessage: '{actor} assigned {owner}' },
            { actor, owner: written(owner) }
          )
        : intl.formatMessage(
            {
              id: 'admin.feedback.activity.assignedSomeone',
              defaultMessage: '{actor} assigned someone',
            },
            { actor }
          )
    },
    detail: (m) =>
      m.previousOwnerName ? (
        <span className="text-xs text-muted-foreground">
          <FormattedMessage
            id="admin.feedback.activity.previously"
            defaultMessage="Previously: {name}"
            values={{ name: written(m.previousOwnerName as string) }}
          />
        </span>
      ) : null,
  },
  'owner.unassigned': {
    icon: UserIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        { id: 'admin.feedback.activity.unassigned', defaultMessage: '{actor} removed assignee' },
        { actor }
      ),
    detail: (m) =>
      m.previousOwnerName ? (
        <span className="text-xs text-muted-foreground">
          <FormattedMessage
            id="admin.feedback.activity.previously"
            defaultMessage="Previously: {name}"
            values={{ name: written(m.previousOwnerName as string) }}
          />
        </span>
      ) : null,
  },
  'tags.added': {
    icon: TagIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        { id: 'admin.feedback.activity.tagsAdded', defaultMessage: '{actor} added tags' },
        { actor }
      ),
    detail: (m) => {
      const names = m.tagNames as string[] | undefined
      if (!names?.length) return null
      return (
        <span className="flex flex-wrap gap-1">
          {names.map((name) => (
            <span
              key={name}
              dir="auto"
              className="inline-block rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground"
            >
              {name}
            </span>
          ))}
        </span>
      )
    },
  },
  'tags.removed': {
    icon: TagIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        { id: 'admin.feedback.activity.tagsRemoved', defaultMessage: '{actor} removed tags' },
        { actor }
      ),
    detail: (m) => {
      const names = m.tagNames as string[] | undefined
      if (!names?.length) return null
      return (
        <span className="flex flex-wrap gap-1">
          {names.map((name) => (
            <span
              key={name}
              dir="auto"
              className="inline-block rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground line-through"
            >
              {name}
            </span>
          ))}
        </span>
      )
    },
  },
  'comments.locked': {
    icon: LockClosedIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        { id: 'admin.feedback.activity.commentsLocked', defaultMessage: '{actor} locked comments' },
        { actor }
      ),
  },
  'comments.unlocked': {
    icon: LockOpenIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        {
          id: 'admin.feedback.activity.commentsUnlocked',
          defaultMessage: '{actor} unlocked comments',
        },
        { actor }
      ),
  },
  'comment.pinned': {
    icon: ChatBubbleLeftIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        {
          id: 'admin.feedback.activity.commentPinned',
          defaultMessage: '{actor} pinned a response',
        },
        { actor }
      ),
  },
  'comment.unpinned': {
    icon: ChatBubbleLeftIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        {
          id: 'admin.feedback.activity.commentUnpinned',
          defaultMessage: '{actor} unpinned the response',
        },
        { actor }
      ),
  },
  'comment.deleted': {
    icon: TrashIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        {
          id: 'admin.feedback.activity.commentDeleted',
          defaultMessage: '{actor} deleted their comment',
        },
        { actor }
      ),
  },
  'comment.removed': {
    icon: TrashIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        {
          id: 'admin.feedback.activity.commentRemoved',
          defaultMessage: '{actor} removed a comment',
        },
        { actor }
      ),
  },
  'comment.restored': {
    icon: ArrowUturnLeftIcon,
    label: (intl, _, actor) =>
      intl.formatMessage(
        {
          id: 'admin.feedback.activity.commentRestored',
          defaultMessage: '{actor} restored a comment',
        },
        { actor }
      ),
  },
}

/** "via <source>" under a proxy vote, the source worded in the page language. */
function SourceNote({ sourceType }: { sourceType: string }) {
  const intl = useIntl()
  return (
    <span className="text-xs text-muted-foreground">
      <FormattedMessage
        id="admin.feedback.activity.viaSource"
        defaultMessage="via {source}"
        values={{ source: sourceTypeLabel(sourceType, intl) }}
      />
    </span>
  )
}

// ============================================
// Merged-in inline card (with unmerge action)
// ============================================

function MergedInCard({ activity, isUnmerged }: { activity: ActivityItem; isUnmerged: boolean }) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const unmerge = useUnmergePost()
  const [confirmOpen, setConfirmOpen] = useState(false)

  const duplicatePostId = activity.metadata.duplicatePostId as string | undefined
  const title =
    (activity.metadata.duplicatePostTitle as string) ||
    intl.formatMessage({ id: 'admin.feedback.activity.untitled', defaultMessage: 'Untitled' })
  const voteCount = (activity.metadata.duplicateVoteCount as number) ?? 0
  const authorName = activity.metadata.duplicateAuthorName as string | null

  const handleUnmerge = async () => {
    if (!duplicatePostId) return
    try {
      await unmerge.mutateAsync(duplicatePostId as PostId)
      queryClient.invalidateQueries({ queryKey: ['activity', 'post'] })
      toast.success(
        intl.formatMessage({
          id: 'admin.feedback.activity.postUnmergedSuccessfully',
          defaultMessage: 'Post unmerged successfully',
        })
      )
    } catch (err) {
      toastError(
        err,
        intl.formatMessage({
          id: 'admin.feedback.activity.unmergeFailed',
          defaultMessage: 'Failed to unmerge post',
        })
      )
    } finally {
      setConfirmOpen(false)
    }
  }

  const unmergeAction =
    duplicatePostId && !isUnmerged ? (
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setConfirmOpen(true)}
        disabled={unmerge.isPending}
        className="text-xs shrink-0"
      >
        <FormattedMessage id="admin.feedback.activity.unmerge" defaultMessage="Unmerge" />
      </Button>
    ) : undefined

  return (
    <>
      <CompactPostCard
        title={title}
        voteCount={voteCount}
        authorName={authorName}
        actions={unmergeAction}
        className="mt-1.5"
      />

      <AlertDialog open={confirmOpen} onOpenChange={(open) => !open && setConfirmOpen(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <FormattedMessage
                id="admin.feedback.activity.unmergeThisPost"
                defaultMessage="Unmerge this post?"
              />
            </AlertDialogTitle>
            <AlertDialogDescription>
              <FormattedMessage
                id="admin.feedback.activity.unmergeDescription"
                defaultMessage="<b>{title}</b> will be restored as independent feedback. Its votes will no longer count toward this post."
                values={{
                  title,
                  b: (chunks) => <span className="font-medium text-foreground">{chunks}</span>,
                }}
              />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={unmerge.isPending}>
              <FormattedMessage id="admin.feedback.activity.cancel" defaultMessage="Cancel" />
            </AlertDialogCancel>
            <AlertDialogAction onClick={handleUnmerge} disabled={unmerge.isPending}>
              {unmerge.isPending ? (
                <FormattedMessage
                  id="admin.feedback.activity.unmerging"
                  defaultMessage="Unmerging…"
                />
              ) : (
                <FormattedMessage id="admin.feedback.activity.unmerge" defaultMessage="Unmerge" />
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

// ============================================
// Component
// ============================================

function ActivityEntry({
  activity,
  mergeStateByDuplicateId,
}: {
  activity: ActivityItem
  mergeStateByDuplicateId: Map<string, boolean>
}) {
  const intl = useIntl()
  const config = ACTIVITY_CONFIG[activity.type as ActivityType]
  if (!config) return null

  const Icon = config.icon
  const label = config.label(intl, activity.metadata, actorLabel(intl, activity.actorName))
  const detail = activity.type === 'post.merged_in' ? null : config.detail?.(activity.metadata)
  const duplicatePostId = activity.metadata.duplicatePostId as string | undefined

  const isUnmerged =
    activity.type === 'post.merged_in' && !!duplicatePostId
      ? mergeStateByDuplicateId.get(duplicatePostId) === true
      : false

  return (
    <div className="flex items-start gap-3 py-2.5">
      <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted">
        <Icon className="h-3.5 w-3.5 text-muted-foreground" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <p className="text-sm text-foreground">{label}</p>
          <TimeAgo date={activity.createdAt} className="shrink-0 text-xs text-muted-foreground" />
        </div>
        {detail && <div className="mt-0.5">{detail}</div>}
        {activity.type === 'post.merged_in' && (
          <MergedInCard activity={activity} isUnmerged={isUnmerged} />
        )}
      </div>
    </div>
  )
}

export function PostActivityTimeline({ postId }: { postId: PostId }) {
  const { data, isLoading } = useQuery(activityQueries.forPost(postId))
  const activities = data as unknown as ActivityItem[] | undefined
  const mergeStateByDuplicateId = getLatestMergeStateByDuplicateId(activities ?? [])

  if (isLoading) {
    return (
      <div className="space-y-3 px-6 py-4">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="flex items-start gap-3">
            <Skeleton className="h-6 w-6 rounded-full" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          </div>
        ))}
      </div>
    )
  }

  if (!activities?.length) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center">
        <p className="text-sm text-muted-foreground">
          <FormattedMessage
            id="admin.feedback.activity.noActivityRecordedYet"
            defaultMessage="No activity recorded yet"
          />
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          <FormattedMessage
            id="admin.feedback.activity.activityWillAppearHere"
            defaultMessage="Activity will appear here as changes are made to this post"
          />
        </p>
      </div>
    )
  }

  return (
    <div className="divide-y divide-border px-6">
      {activities.map((activity) => (
        <ActivityEntry
          key={activity.id}
          activity={activity}
          mergeStateByDuplicateId={mergeStateByDuplicateId}
        />
      ))}
    </div>
  )
}
