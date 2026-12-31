import { Suspense, lazy, useEffect, useRef, useState, type ComponentProps } from 'react'
import { useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowRightIcon,
  ArrowUturnLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FaceSmileIcon,
  LockClosedIcon,
  MapPinIcon,
} from '@heroicons/react/24/solid'
import { PencilSquareIcon, TrashIcon, CheckIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { CheckBadgeIcon } from '@heroicons/react/24/solid'
import { Avatar } from '@/components/ui/avatar'
import { ReactionChip } from '@/components/shared/reaction-chip'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { TimeAgo } from '@/components/ui/time-ago'
import { REACTION_EMOJIS } from '@/lib/shared/db-types'
import {
  addReactionFn,
  getCommentPermissionsFn,
  removeReactionFn,
} from '@/lib/server/functions/comments'
import { useEditComment } from '@/lib/client/mutations/portal-comments'
import {
  AttachFilesButton,
  AttachFilesField,
  useAttachFiles,
  LazyRichTextEditor,
  RichTextEditorPlaceholder,
} from '@/components/ui/lazy-rich-text-editor'
import { attachmentRefusalCodeOf } from '@/lib/shared/files/attachment-refusal'
import type { CommentReactionCount } from '@/lib/shared'
import type { PublicCommentView } from '@/lib/client/queries/portal-detail'
import { cn } from '@/lib/shared/utils'
import { StatusBadge } from '@/components/ui/status-badge'
import { CommentContent, useCommentDoc } from '@/components/public/comment-content'
import { AuthorHoverCard } from '@/components/public/author-hover-card'
import { AdminAuthorHoverCard } from '@/components/admin/admin-author-hover-card'
import {
  CommentForm,
  type CreateCommentMutation,
  attachFieldFor,
  type AttachFrom,
} from './comment-form'
import { COMMENT_EDITOR_FEATURES } from './comment-editor-features'
import type { ReplyPolicy, TiptapContent } from '@/lib/shared/db-types'
import type { PostCommentId, PostId, PrincipalId } from '@quackback/ids'
import { InlineModerationActions } from '@/components/shared/inline-moderation-actions'
import { useApproveComment, useRejectComment } from '@/lib/client/mutations/moderation'
import { useOpenedOnce } from '@/lib/client/hooks/use-opened-once'
import { errorText } from '@/lib/client/error-text'

// The file cards load only for a comment that has files.
const SessionCommentAttachments = lazy(() =>
  import('@/components/shared/files/post-attachments').then((m) => ({
    default: m.SessionCommentAttachments,
  }))
)

// Asked only when someone deletes a comment, so it loads on first use.
const LazyConfirmDialog = lazy(() =>
  import('@/components/shared/confirm-dialog').then((m) => ({ default: m.ConfirmDialog }))
)

function ConfirmDialog(props: ComponentProps<typeof LazyConfirmDialog>) {
  return (
    <Suspense fallback={null}>
      <LazyConfirmDialog {...props} />
    </Suspense>
  )
}

/**
 * Groups root-level comments so consecutive private comments are wrapped
 * in a single PrivateNoteCard. Public comments render individually.
 */
function renderGroupedComments(
  comments: PublicCommentView[],
  itemProps: Omit<CommentItemProps, 'comment' | 'depth' | 'insidePrivateCard'>
) {
  const groups: Array<
    | { type: 'public'; comment: PublicCommentView }
    | { type: 'private'; comments: PublicCommentView[] }
  > = []

  for (const comment of comments) {
    if (comment.isPrivate) {
      const lastGroup = groups[groups.length - 1]
      if (lastGroup?.type === 'private') {
        lastGroup.comments.push(comment)
      } else {
        groups.push({ type: 'private', comments: [comment] })
      }
    } else {
      groups.push({ type: 'public', comment })
    }
  }

  return groups.map((group, i) => {
    if (group.type === 'public') {
      return <CommentItem key={group.comment.id} {...itemProps} comment={group.comment} />
    }

    return (
      <PrivateNoteCard key={`private-group-${i}`}>
        {group.comments.map((comment) => (
          <CommentItem key={comment.id} {...itemProps} comment={comment} insidePrivateCard />
        ))}
      </PrivateNoteCard>
    )
  })
}

function PrivateNoteCard({ children }: { children: React.ReactNode }) {
  const intl = useIntl()
  return (
    <div className="rounded-lg border border-amber-500/25 bg-amber-500/[0.04] dark:bg-amber-950/30 overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-2 border-b border-amber-500/20 bg-amber-500/[0.06] dark:bg-amber-500/[0.08]">
        <LockClosedIcon className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
        <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
          {intl.formatMessage({
            id: 'portal.commentThread.internalNote',
            defaultMessage: 'Internal note',
          })}
        </span>
        <span className="text-xs text-amber-600/60 dark:text-amber-500/50">
          &middot;{' '}
          {intl.formatMessage({
            id: 'portal.commentThread.internalNoteHint',
            defaultMessage: 'only visible to your team',
          })}
        </span>
      </div>
      <div className="px-3 py-1 space-y-0">{children}</div>
    </div>
  )
}

interface CommentThreadProps {
  postId: PostId
  comments: PublicCommentView[]
  allowCommenting?: boolean
  /**
   * Commenting is denied for a signed-in viewer by the board's tier (authz, not
   * authn): show "You don't have access" instead of a sign-in prompt.
   */
  noAccess?: boolean
  /**
   * The board's reply rule, as reported by the server. `'author-only'` narrows
   * the `noAccess` notice from the generic tier denial to "this thread belongs
   * to its author". Undefined (admin mode, legacy payloads) means `'anyone'`.
   */
  replyPolicy?: ReplyPolicy
  user?: { name: string | null; email: string; principalId?: PrincipalId }
  /** Logo URL for the team badge (from branding settings) */
  teamBadgeLogoUrl?: string
  /** Workspace name shown in the team-badge tooltip ("{name} Member") */
  teamBadgeLabel?: string
  /** Message to show when comments are locked (overrides "Sign in to comment") */
  lockedMessage?: string
  /** Called when unauthenticated user tries to comment */
  onAuthRequired?: () => void
  /** React Query mutation for creating comments with optimistic updates */
  createComment?: CreateCommentMutation
  /** ID of the pinned comment (for showing pinned indicator) */
  pinnedCommentId?: string | null
  // Admin mode props
  /** Enable comment pinning (admin only) */
  canPinComments?: boolean
  /** Callback when comment is pinned */
  onPinComment?: (commentId: PostCommentId) => void
  /** Callback when comment is unpinned */
  onUnpinComment?: () => void
  /** Whether pin/unpin is in progress */
  isPinPending?: boolean
  // Status change props (admin only)
  /** Available statuses for the comment form status selector */
  statuses?: Array<{ id: string; name: string; color: string }>
  /** Current post status ID */
  currentStatusId?: string | null
  /** Whether the current user is a team member */
  isTeamMember?: boolean
  /** Link comment authors to a profile behind a hover card. */
  linkAuthors?: boolean
  /** Destination for author links. Admin uses the enriched hover card. */
  authorLinkTo?: 'portal' | 'admin'
  /** Hide the comment form area entirely (for readonly previews) */
  hideCommentForm?: boolean
  /** Callback when a comment is deleted */
  onDeleteComment?: (commentId: PostCommentId) => void
  /** ID of the comment currently being deleted (for loading state) */
  deletingCommentId?: PostCommentId | null
  /** Callback when a comment is restored (team only) */
  onRestoreComment?: (commentId: PostCommentId) => void
  /** ID of the comment currently being restored */
  restoringCommentId?: PostCommentId | null
  /** When set, comment composers expose image insert. */
  onImageUpload?: (file: File) => Promise<string>
  /** When set, a signed-in commenter attaches files, on new comments and edits. */
  attachFrom?: AttachFrom
  canModerate?: boolean
}

export function CommentThread({
  postId,
  comments,
  allowCommenting = true,
  noAccess = false,
  replyPolicy,
  user,
  teamBadgeLogoUrl,
  teamBadgeLabel,
  lockedMessage,
  onAuthRequired,
  createComment,
  pinnedCommentId,
  canPinComments = false,
  onPinComment,
  onUnpinComment,
  isPinPending = false,
  statuses,
  currentStatusId,
  isTeamMember,
  linkAuthors = false,
  authorLinkTo = 'portal',
  hideCommentForm = false,
  onDeleteComment,
  deletingCommentId,
  onRestoreComment,
  restoringCommentId,
  onImageUpload,
  attachFrom,
  canModerate = false,
}: CommentThreadProps) {
  const intl = useIntl()
  const sortedComments = [...comments].sort((a, b) => {
    // Pinned comment always first
    if (pinnedCommentId) {
      if (a.id === pinnedCommentId) return -1
      if (b.id === pinnedCommentId) return 1
    }
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  })

  function renderCommentArea() {
    if (hideCommentForm) return null

    if (allowCommenting) {
      return (
        <CommentForm
          postId={postId}
          user={user}
          createComment={createComment}
          statuses={statuses}
          currentStatusId={currentStatusId}
          isTeamMember={isTeamMember}
          onImageUpload={onImageUpload}
          attachFrom={attachFrom}
        />
      )
    }

    if (lockedMessage) {
      return (
        <div className="flex items-center justify-center gap-3 py-4 px-4 bg-muted/30 [border-radius:var(--radius)] border border-border/30">
          <LockClosedIcon className="h-4 w-4 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">{lockedMessage}</p>
        </div>
      )
    }

    // Signed in but denied by the board's comment tier (segments/team) — an
    // authorization failure, not authentication. State it; no sign-in affordance.
    // An author-only board names its rule instead: the viewer's account is fine,
    // this thread just isn't theirs. Signed-out viewers fall through to the
    // sign-in CTA below, since they may yet sign in as the author.
    if (noAccess) {
      return (
        <div className="flex items-center justify-center gap-3 py-4 px-4 bg-muted/30 [border-radius:var(--radius)] border border-border/30">
          <p className="text-sm text-muted-foreground">
            {replyPolicy === 'author-only'
              ? intl.formatMessage({
                  id: 'portal.commentThread.authorOnlyReplies',
                  defaultMessage: 'Only the post author and team members can reply on this board',
                })
              : intl.formatMessage({
                  id: 'portal.commentThread.noAccess',
                  defaultMessage: "You don't have access to comment on this board",
                })}
          </p>
        </div>
      )
    }

    return (
      <div className="flex items-center justify-center gap-3 py-4 px-4 bg-muted/30 [border-radius:var(--radius)] border border-border/30">
        <p className="text-sm text-muted-foreground">
          {intl.formatMessage({
            id: 'portal.commentThread.signInToComment',
            defaultMessage: 'Sign in to comment',
          })}
        </p>
        <Button variant="outline" size="sm" onClick={onAuthRequired}>
          {intl.formatMessage({ id: 'portal.commentThread.signIn', defaultMessage: 'Sign in' })}
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {renderCommentArea()}

      {comments.length === 0 ? (
        <p className="text-muted-foreground text-center py-4">
          {intl.formatMessage({
            id: 'portal.commentThread.empty',
            defaultMessage: 'No comments yet. Be the first to share your thoughts.',
          })}
        </p>
      ) : (
        <div className="space-y-4">
          {renderGroupedComments(sortedComments, {
            postId,
            allowCommenting,
            user,
            teamBadgeLogoUrl,
            teamBadgeLabel,
            createComment,
            pinnedCommentId,
            canPinComments,
            onPinComment,
            onUnpinComment,
            isPinPending,
            isTeamMember,
            linkAuthors,
            authorLinkTo,
            onDeleteComment,
            deletingCommentId,
            onRestoreComment,
            restoringCommentId,
            onImageUpload,
            attachFrom,
            canModerate,
          })}
        </div>
      )}
    </div>
  )
}

interface CommentItemProps {
  postId: PostId
  comment: PublicCommentView
  allowCommenting: boolean
  depth?: number
  user?: { name: string | null; email: string; principalId?: PrincipalId }
  teamBadgeLogoUrl?: string
  teamBadgeLabel?: string
  createComment?: CreateCommentMutation
  pinnedCommentId?: string | null
  // Admin mode props
  canPinComments?: boolean
  onPinComment?: (commentId: PostCommentId) => void
  onUnpinComment?: () => void
  isPinPending?: boolean
  /** Whether the current user is a team member */
  isTeamMember?: boolean
  /** Link the author name to a profile behind a hover card. */
  linkAuthors?: boolean
  authorLinkTo?: 'portal' | 'admin'
  /** Callback when a comment is deleted */
  onDeleteComment?: (commentId: PostCommentId) => void
  /** ID of the comment currently being deleted */
  deletingCommentId?: PostCommentId | null
  /** Callback when a comment is restored (team only) */
  onRestoreComment?: (commentId: PostCommentId) => void
  /** ID of the comment currently being restored */
  restoringCommentId?: PostCommentId | null
  /** Whether this comment is rendered inside a PrivateNoteCard (suppresses per-comment private styling) */
  insidePrivateCard?: boolean
  onImageUpload?: (file: File) => Promise<string>
  attachFrom?: AttachFrom
  canModerate?: boolean
}

const MAX_NESTING_DEPTH = 5

/**
 * What the server lets the author do with their own comment. Same query key
 * as useCommentPermissions, read here without that hooks module so the post
 * page loads nothing extra.
 */
function useOwnCommentPermissions(commentId: PostCommentId, enabled: boolean) {
  return useQuery({
    queryKey: ['comments', 'permissions', commentId],
    queryFn: async (): Promise<{ canEdit: boolean; canDelete: boolean }> => {
      try {
        return await getCommentPermissionsFn({ data: { commentId } })
      } catch {
        return { canEdit: false, canDelete: false }
      }
    },
    enabled,
    staleTime: 30 * 1000,
  })
}

/** Whether a teammate has replied under this comment (live replies only, as the server counts). */
function hasTeamReply(comment: PublicCommentView): boolean {
  return comment.replies.some((r) => !r.deletedAt && (r.isTeamMember || hasTeamReply(r)))
}

function CommentItem({
  postId,
  comment,
  allowCommenting,
  depth = 0,
  user,
  teamBadgeLogoUrl,
  teamBadgeLabel,
  createComment,
  pinnedCommentId,
  canPinComments = false,
  onPinComment,
  onUnpinComment,
  isPinPending = false,
  isTeamMember,
  linkAuthors = false,
  authorLinkTo = 'portal',
  onDeleteComment,
  deletingCommentId,
  onRestoreComment,
  restoringCommentId,
  insidePrivateCard = false,
  onImageUpload,
  attachFrom,
  canModerate = false,
}: CommentItemProps) {
  const intl = useIntl()
  const approveComment = useApproveComment(postId)
  const rejectComment = useRejectComment(postId)
  const [showReplyForm, setShowReplyForm] = useState(false)
  // The reply composer, and the editor it brings, mounts when Reply first opens it.
  const replyFormMounted = useOpenedOnce(showReplyForm)
  const [isCollapsed, setIsCollapsed] = useState(false)
  const [reactions, setReactions] = useState<CommentReactionCount[]>(comment.reactions)
  const [isPending, setIsPending] = useState(false)
  const [showEmojiPicker, setShowEmojiPicker] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [editContent, setEditContent] = useState(comment.content)
  const editJsonRef = useRef<TiptapContent | null>(comment.contentJson ?? null)
  const [editError, setEditError] = useState<string | null>(null)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const deleteConfirmMounted = useOpenedOnce(deleteConfirmOpen)

  // Null while a legacy markdown-only row's parse loads, once editing starts.
  const editInitialJson = useCommentDoc(comment.content, comment.contentJson, isEditing)

  const editMutation = useEditComment({
    commentId: comment.id as PostCommentId,
    postId,
  })
  // The comment's files, edited with its words.
  const editAttach = useAttachFiles(comment.attachments)
  const [editMediaPending, setEditMediaPending] = useState(false)
  const EditAttachField = attachFrom ? attachFieldFor(attachFrom) : null

  useEffect(() => {
    setReactions(comment.reactions)
  }, [comment.reactions])

  const isDeleted = !!comment.deletedAt
  const canNest = depth < MAX_NESTING_DEPTH
  const hasReplies = comment.replies.length > 0
  const isPinned = pinnedCommentId === comment.id
  // Can pin: admin mode enabled, team member comment, root-level (no parent), not deleted, not private
  const canPin =
    canPinComments &&
    comment.isTeamMember &&
    !comment.parentId &&
    depth === 0 &&
    !isDeleted &&
    !comment.isPrivate
  // Can edit/delete: not already deleted, and the viewer is a team member or
  // the author. The author loses both once a teammate replies: hidden at once
  // when the thread shows the reply, and otherwise as the server answers (a
  // reply the author cannot see locks the comment too). The server re-checks.
  const isAuthor = !!user?.principalId && comment.principalId === user.principalId
  const lockedByTeamReply = hasTeamReply(comment)
  const { data: ownPermissions } = useOwnCommentPermissions(
    comment.id as PostCommentId,
    isAuthor && !isTeamMember && !isDeleted && !lockedByTeamReply
  )
  const authorMayEdit = isAuthor && !lockedByTeamReply && ownPermissions?.canEdit !== false
  const authorMayDelete = isAuthor && !lockedByTeamReply && ownPermissions?.canDelete !== false
  const canEdit = !isDeleted && (isTeamMember || authorMayEdit)
  const canDelete = !isDeleted && !!onDeleteComment && (isTeamMember || authorMayDelete)
  const isBeingDeleted = deletingCommentId === comment.id
  // Can restore: deleted, team member, and restore handler provided
  const canRestore = isDeleted && isTeamMember && !!onRestoreComment
  const isBeingRestored = restoringCommentId === comment.id

  async function handleReaction(emoji: string): Promise<void> {
    setShowEmojiPicker(false)
    setIsPending(true)
    try {
      const hasReacted = reactions.some((r) => r.emoji === emoji && r.hasReacted)
      const fn = hasReacted ? removeReactionFn : addReactionFn
      const result = await fn({
        data: { commentId: comment.id, emoji },
      })
      setReactions(result.reactions)
    } catch (error) {
      console.error('Failed to update reaction:', error)
    } finally {
      setIsPending(false)
    }
  }

  async function handleSaveEdit(): Promise<void> {
    const trimmed = editContent.trim()
    if (!trimmed) return
    if (editAttach.holdSubmit || editMediaPending) return
    setEditError(null)
    try {
      await editMutation.mutateAsync({
        content: trimmed,
        contentJson: editJsonRef.current,
        attachments: editAttach.attachments,
      })
      setIsEditing(false)
      editAttach.reset()
    } catch (err) {
      const refusal = attachmentRefusalCodeOf(err)
      editAttach.setRefusal(refusal)
      if (refusal) return
      setEditError(
        errorText(
          err,
          intl.formatMessage({
            id: 'portal.commentThread.editFailed',
            defaultMessage: 'Failed to save edit',
          })
        )
      )
    }
  }

  // Deleted comment placeholder (portal view - when not a team member admin)
  if (isDeleted && !isTeamMember) {
    return (
      <div
        id={`comment-${comment.id}`}
        className="group/thread scroll-mt-20 transition-colors duration-500"
      >
        <div
          className={cn(
            'relative',
            depth > 0 &&
              'ms-4 ps-4 before:absolute before:start-0 before:top-0 before:bottom-0 before:w-px before:bg-border/50'
          )}
        >
          <div className="py-2">
            <div className="flex items-center gap-2">
              <Avatar className="h-8 w-8 shrink-0 opacity-40" fallback="?" />
              <span className="text-sm text-muted-foreground italic">
                {intl.formatMessage({
                  id: 'portal.commentThread.deleted',
                  defaultMessage: '[deleted]',
                })}
              </span>
              <span className="text-muted-foreground text-xs">·</span>
              <TimeAgo date={comment.createdAt} className="text-xs text-muted-foreground" />
            </div>
            <p className="text-sm mt-1.5 ms-10 text-muted-foreground italic">
              {comment.isRemovedByTeam
                ? intl.formatMessage({
                    id: 'portal.commentThread.removed',
                    defaultMessage: '[removed]',
                  })
                : intl.formatMessage({
                    id: 'portal.commentThread.deleted',
                    defaultMessage: '[deleted]',
                  })}
            </p>
            {/* Collapse toggle for replies */}
            {hasReplies && (
              <div className="flex items-center gap-1 mt-2 ms-10">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 text-muted-foreground hover:text-foreground"
                  onClick={() => setIsCollapsed(!isCollapsed)}
                >
                  {isCollapsed ? (
                    <ChevronRightIcon className="rtl:-scale-x-100 h-4 w-4" />
                  ) : (
                    <ChevronDownIcon className="h-4 w-4" />
                  )}
                </Button>
              </div>
            )}
          </div>

          {/* Nested replies (still rendered for thread continuity) */}
          <div
            className="grid transition-all duration-200 ease-out"
            style={{
              gridTemplateRows: !isCollapsed && hasReplies ? '1fr' : '0fr',
              opacity: !isCollapsed && hasReplies ? 1 : 0,
            }}
          >
            <div className="overflow-hidden">
              <div className="space-y-3">
                {comment.replies.map((reply) => (
                  <CommentItem
                    key={reply.id}
                    postId={postId}
                    comment={reply}
                    allowCommenting={allowCommenting}
                    depth={depth + 1}
                    user={user}
                    teamBadgeLogoUrl={teamBadgeLogoUrl}
                    teamBadgeLabel={teamBadgeLabel}
                    createComment={createComment}
                    pinnedCommentId={pinnedCommentId}
                    canPinComments={canPinComments}
                    onPinComment={onPinComment}
                    onUnpinComment={onUnpinComment}
                    isPinPending={isPinPending}
                    isTeamMember={isTeamMember}
                    linkAuthors={linkAuthors}
                    authorLinkTo={authorLinkTo}
                    onDeleteComment={onDeleteComment}
                    deletingCommentId={deletingCommentId}
                    onRestoreComment={onRestoreComment}
                    restoringCommentId={restoringCommentId}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      id={`comment-${comment.id}`}
      className="group/thread scroll-mt-20 transition-colors duration-500"
    >
      {/* Thread container with visual thread line */}
      <div
        className={cn(
          'relative',
          depth > 0 &&
            'ms-4 ps-4 before:absolute before:start-0 before:top-0 before:bottom-0 before:w-px before:bg-border/50'
        )}
      >
        {/* Comment content — pinned highlight wraps only the comment, not replies */}
        <div
          className={cn(
            'py-2',
            isPinned && 'bg-primary/[0.04] border border-primary/15 rounded-lg px-3 -mx-3',
            comment.moderationState === 'pending' &&
              'rounded-lg border border-amber-500/25 bg-amber-500/[0.04] px-3 -mx-3',
            isDeleted && isTeamMember && 'opacity-50'
          )}
        >
          <div className="flex items-center gap-2">
            <Avatar
              className="h-8 w-8 shrink-0"
              src={comment.avatarUrl}
              name={comment.authorName}
              fallbackClassName="text-xs"
            />
            {linkAuthors && comment.principalId ? (
              authorLinkTo === 'admin' ? (
                <AdminAuthorHoverCard
                  principalId={comment.principalId}
                  displayName={comment.authorName}
                  className="font-medium text-sm"
                >
                  {comment.authorName ||
                    intl.formatMessage({
                      id: 'portal.commentThread.authorFallback',
                      defaultMessage: 'Anonymous',
                    })}
                </AdminAuthorHoverCard>
              ) : (
                <AuthorHoverCard
                  principalId={comment.principalId}
                  displayName={comment.authorName}
                  className="font-medium text-sm"
                >
                  {comment.authorName ||
                    intl.formatMessage({
                      id: 'portal.commentThread.authorFallback',
                      defaultMessage: 'Anonymous',
                    })}
                </AuthorHoverCard>
              )
            ) : (
              <span className="font-medium text-sm">
                {comment.authorName ||
                  intl.formatMessage({
                    id: 'portal.commentThread.authorFallback',
                    defaultMessage: 'Anonymous',
                  })}
              </span>
            )}
            {comment.isTeamMember && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    className="inline-flex items-center justify-center h-5 w-5 rounded-md bg-primary/15 text-primary-ink cursor-default"
                    aria-label={intl.formatMessage(
                      {
                        id: 'portal.commentThread.teamBadgeAria',
                        defaultMessage: '{name} Member',
                      },
                      {
                        name:
                          teamBadgeLabel ??
                          intl.formatMessage({
                            id: 'portal.commentThread.teamBadgeFallbackName',
                            defaultMessage: 'Team',
                          }),
                      }
                    )}
                  >
                    {teamBadgeLogoUrl ? (
                      <img
                        src={teamBadgeLogoUrl}
                        alt=""
                        className="h-4 w-4 rounded-sm object-contain"
                      />
                    ) : (
                      <CheckBadgeIcon className="h-4 w-4" />
                    )}
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  {intl.formatMessage(
                    {
                      id: 'portal.commentThread.teamBadge',
                      defaultMessage: '{name} Member',
                    },
                    {
                      name:
                        teamBadgeLabel ??
                        intl.formatMessage({
                          id: 'portal.commentThread.teamBadgeFallbackName',
                          defaultMessage: 'Team',
                        }),
                    }
                  )}
                </TooltipContent>
              </Tooltip>
            )}
            {comment.isPrivate && !insidePrivateCard && (
              <Badge className="text-[11px] px-1.5 py-0 bg-amber-500/15 text-amber-700 dark:text-amber-400 border-0">
                <LockClosedIcon className="h-2.5 w-2.5 me-0.5" />
                {intl.formatMessage({
                  id: 'portal.commentThread.internalNote',
                  defaultMessage: 'Internal note',
                })}
              </Badge>
            )}
            {isPinned && (
              <Badge className="text-[11px] px-1.5 py-0 bg-primary/15 text-primary-ink border-0">
                <MapPinIcon className="h-2.5 w-2.5 me-0.5" />
                {intl.formatMessage({
                  id: 'portal.commentThread.pinnedBadge',
                  defaultMessage: 'Pinned',
                })}
              </Badge>
            )}
            <span className="text-muted-foreground text-xs">·</span>
            <TimeAgo date={comment.createdAt} className="text-xs text-muted-foreground" />
            {comment.isEdited && (
              <span className="text-xs text-muted-foreground">
                {intl.formatMessage({
                  id: 'portal.commentThread.edited',
                  defaultMessage: '(edited)',
                })}
              </span>
            )}
          </div>

          {/* Comment content — switches to an edit form when isEditing */}
          {isEditing ? (
            <div className="mt-1.5 ms-10">
              <div
                data-testid="edit-comment-editor"
                className="rounded-lg border border-border/50 bg-background overflow-hidden focus-within:border-border focus-within:ring-1 focus-within:ring-ring/20 transition-colors px-3 py-2"
                onKeyDownCapture={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault()
                    void handleSaveEdit()
                  } else if (e.key === 'Escape') {
                    setIsEditing(false)
                    setEditContent(comment.content)
                    editJsonRef.current = comment.contentJson ?? null
                    setEditError(null)
                    editAttach.reset()
                  }
                }}
              >
                {editInitialJson ? (
                  <Suspense fallback={<RichTextEditorPlaceholder minHeight="64px" />}>
                    <LazyRichTextEditor
                      value={editInitialJson}
                      className="typed-field"
                      borderless
                      minHeight="64px"
                      autofocus="end"
                      features={COMMENT_EDITOR_FEATURES}
                      onImageUpload={onImageUpload}
                      onVideoUpload={onImageUpload}
                      onMediaPendingChange={setEditMediaPending}
                      disabled={editMutation.isPending}
                      onDocumentChange={(document) => {
                        editJsonRef.current = document.json() as TiptapContent
                        setEditContent(document.markdown())
                      }}
                    />
                  </Suspense>
                ) : (
                  <RichTextEditorPlaceholder minHeight="64px" />
                )}
              </div>
              {EditAttachField && (
                <AttachFilesField
                  control={editAttach}
                  Field={EditAttachField}
                  initial={comment.attachments}
                />
              )}
              {editError && <p className="text-xs text-destructive mt-1">{editError}</p>}
              <div className="flex items-center gap-2 mt-2">
                <Button
                  size="sm"
                  className="h-7 px-3 text-xs"
                  onClick={handleSaveEdit}
                  disabled={
                    editMutation.isPending ||
                    editAttach.holdSubmit ||
                    editMediaPending ||
                    !editContent.trim()
                  }
                >
                  <CheckIcon className="h-3 w-3 me-1" />
                  {editMutation.isPending
                    ? intl.formatMessage({
                        id: 'portal.commentThread.saving',
                        defaultMessage: 'Saving…',
                      })
                    : intl.formatMessage({
                        id: 'portal.commentThread.save',
                        defaultMessage: 'Save',
                      })}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-3 text-xs"
                  onClick={() => {
                    setIsEditing(false)
                    setEditContent(comment.content)
                    editJsonRef.current = comment.contentJson ?? null
                    setEditError(null)
                    editAttach.reset()
                  }}
                  disabled={editMutation.isPending}
                >
                  <XMarkIcon className="h-3 w-3 me-1" />
                  {intl.formatMessage({
                    id: 'portal.commentThread.cancel',
                    defaultMessage: 'Cancel',
                  })}
                </Button>
                {EditAttachField && (
                  <AttachFilesButton
                    control={editAttach}
                    disabled={editMutation.isPending}
                    className="size-7"
                  />
                )}
              </div>
            </div>
          ) : (
            <CommentContent
              content={comment.content}
              contentJson={comment.contentJson ?? null}
              className="written text-sm mt-1.5 ms-10 text-foreground leading-relaxed"
            />
          )}
          {!isDeleted && !(isEditing && EditAttachField) && comment.attachments?.length ? (
            <Suspense fallback={null}>
              <SessionCommentAttachments
                commentId={comment.id}
                attachments={comment.attachments}
                className="mt-2 ms-10"
              />
            </Suspense>
          ) : null}
          {comment.moderationState === 'pending' && (
            <InlineModerationActions
              pending
              noun="comment"
              forAuthor={isAuthor && !canModerate}
              className="mt-2 ms-10"
              busy={approveComment.isPending || rejectComment.isPending}
              onApprove={canModerate ? () => approveComment.mutate(comment.id) : undefined}
              onReject={
                canModerate ? () => rejectComment.mutate({ commentId: comment.id }) : undefined
              }
            />
          )}

          {/* Status change indicator */}
          {comment.statusChange && (
            <div className="flex items-center gap-1.5 ms-10 mt-1.5 text-xs text-muted-foreground">
              <ArrowRightIcon className="rtl:-scale-x-100 h-3 w-3 shrink-0" />
              <span>
                {intl.formatMessage({
                  id: 'portal.commentThread.changedStatusTo',
                  defaultMessage: 'changed status to',
                })}
              </span>
              <StatusBadge
                name={comment.statusChange.toName}
                color={comment.statusChange.toColor}
              />
            </div>
          )}

          {/* Actions row: expand/collapse, reactions, reply - always visible */}
          <div className="flex items-center gap-1 mt-2 ms-10">
            {/* Expand/Collapse button - first item, icon only */}
            {hasReplies && (
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 text-muted-foreground hover:text-foreground"
                onClick={() => setIsCollapsed(!isCollapsed)}
              >
                {isCollapsed ? (
                  <ChevronRightIcon className="rtl:-scale-x-100 h-4 w-4" />
                ) : (
                  <ChevronDownIcon className="h-4 w-4" />
                )}
              </Button>
            )}

            {/* Existing reactions — hover shows who reacted. */}
            {!isDeleted &&
              reactions.map((reaction) => (
                <ReactionChip
                  key={reaction.emoji}
                  emoji={reaction.emoji}
                  count={reaction.count}
                  hasReacted={reaction.hasReacted}
                  reactors={reaction.reactors}
                  disabled={isPending}
                  onToggle={() => handleReaction(reaction.emoji)}
                />
              ))}

            {/* Add reaction button */}
            {!isDeleted && (
              <Popover open={showEmojiPicker} onOpenChange={setShowEmojiPicker}>
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
                    disabled={isPending}
                    data-testid="add-reaction-button"
                  >
                    <FaceSmileIcon className="h-3.5 w-3.5" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-2" align="start" data-testid="emoji-picker">
                  <div className="flex gap-1">
                    {REACTION_EMOJIS.map((emoji) => (
                      <button
                        key={emoji}
                        data-testid="emoji-option"
                        onClick={() => handleReaction(emoji)}
                        className="h-8 w-8 flex items-center justify-center rounded hover:bg-muted text-lg transition-colors"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>
            )}

            {/* Reply button */}
            {!isDeleted && allowCommenting && canNest && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={() => setShowReplyForm(!showReplyForm)}
                data-testid="reply-button"
              >
                <ArrowUturnLeftIcon className="h-3 w-3 me-1" />
                {intl.formatMessage({ id: 'portal.commentThread.reply', defaultMessage: 'Reply' })}
              </Button>
            )}

            {/* Pin/Unpin button (admin only) */}
            {canPin && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={
                  isPinned ? onUnpinComment : () => onPinComment?.(comment.id as PostCommentId)
                }
                disabled={isPinPending}
              >
                <MapPinIcon className="h-3 w-3 me-1" />
                {isPinned
                  ? intl.formatMessage({
                      id: 'portal.commentThread.unpin',
                      defaultMessage: 'Unpin',
                    })
                  : intl.formatMessage({ id: 'portal.commentThread.pin', defaultMessage: 'Pin' })}
              </Button>
            )}

            {/* Restore button (admin only, for deleted comments) */}
            {canRestore && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={() => onRestoreComment!(comment.id as PostCommentId)}
                disabled={isBeingRestored}
              >
                <ArrowUturnLeftIcon className="h-3 w-3 me-1" />
                {isBeingRestored
                  ? intl.formatMessage({
                      id: 'portal.commentThread.restoring',
                      defaultMessage: 'Restoring...',
                    })
                  : intl.formatMessage({
                      id: 'portal.commentThread.restore',
                      defaultMessage: 'Restore',
                    })}
              </Button>
            )}

            {/* Edit button */}
            {canEdit && !isEditing && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setIsEditing(true)
                  setEditContent(comment.content)
                }}
              >
                <PencilSquareIcon className="h-3 w-3 me-1" />
                {intl.formatMessage({ id: 'portal.commentThread.edit', defaultMessage: 'Edit' })}
              </Button>
            )}

            {/* Delete button */}
            {canDelete && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs text-muted-foreground hover:text-destructive"
                onClick={() => setDeleteConfirmOpen(true)}
                disabled={isBeingDeleted}
              >
                <TrashIcon className="h-3 w-3 me-1" />
                {isBeingDeleted
                  ? intl.formatMessage({
                      id: 'portal.commentThread.deleting',
                      defaultMessage: 'Deleting...',
                    })
                  : intl.formatMessage({
                      id: 'portal.commentThread.delete',
                      defaultMessage: 'Delete',
                    })}
              </Button>
            )}
            {canDelete && deleteConfirmMounted && (
              <ConfirmDialog
                open={deleteConfirmOpen}
                onOpenChange={setDeleteConfirmOpen}
                title={intl.formatMessage({
                  id: 'portal.commentThread.deleteConfirmTitle',
                  defaultMessage: 'Delete this comment?',
                })}
                description={intl.formatMessage({
                  id: 'portal.commentThread.deleteConfirmDescription',
                  defaultMessage: "It will be removed from the thread. This can't be undone.",
                })}
                confirmLabel={intl.formatMessage({
                  id: 'portal.commentThread.delete',
                  defaultMessage: 'Delete',
                })}
                cancelLabel={intl.formatMessage({
                  id: 'portal.commentThread.keepIt',
                  defaultMessage: 'Keep it',
                })}
                variant="destructive"
                isPending={isBeingDeleted}
                onConfirm={() => {
                  onDeleteComment!(comment.id as PostCommentId)
                  setDeleteConfirmOpen(false)
                }}
              />
            )}
          </div>

          {/* Reply form */}
          <div
            className="grid transition-all duration-200 ease-out"
            style={{
              gridTemplateRows: showReplyForm ? '1fr' : '0fr',
              opacity: showReplyForm ? 1 : 0,
            }}
          >
            <div className="overflow-hidden">
              {replyFormMounted && (
                <div className="mt-3 ms-10 max-w-lg p-3 bg-muted/30 [border-radius:var(--radius)] border border-border/30">
                  <CommentForm
                    postId={postId}
                    parentId={comment.id}
                    onSuccess={() => setShowReplyForm(false)}
                    onCancel={() => setShowReplyForm(false)}
                    user={user}
                    createComment={createComment}
                    isTeamMember={isTeamMember}
                    defaultPrivate={comment.isPrivate}
                    onImageUpload={onImageUpload}
                    attachFrom={attachFrom}
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Nested replies */}
        <div
          className="grid transition-all duration-200 ease-out"
          style={{
            gridTemplateRows: !isCollapsed && hasReplies ? '1fr' : '0fr',
            opacity: !isCollapsed && hasReplies ? 1 : 0,
          }}
        >
          <div className="overflow-hidden">
            <div className="space-y-3">
              {comment.replies.map((reply) => (
                <CommentItem
                  key={reply.id}
                  postId={postId}
                  comment={reply}
                  allowCommenting={allowCommenting}
                  depth={depth + 1}
                  user={user}
                  teamBadgeLogoUrl={teamBadgeLogoUrl}
                  createComment={createComment}
                  pinnedCommentId={pinnedCommentId}
                  canPinComments={canPinComments}
                  onPinComment={onPinComment}
                  onUnpinComment={onUnpinComment}
                  isPinPending={isPinPending}
                  isTeamMember={isTeamMember}
                  linkAuthors={linkAuthors}
                  authorLinkTo={authorLinkTo}
                  onDeleteComment={onDeleteComment}
                  deletingCommentId={deletingCommentId}
                  onRestoreComment={onRestoreComment}
                  restoringCommentId={restoringCommentId}
                  insidePrivateCard={insidePrivateCard}
                  onImageUpload={onImageUpload}
                  attachFrom={attachFrom}
                  canModerate={canModerate}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
