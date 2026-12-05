import { useState, type CSSProperties } from 'react'
import { useIntl } from 'react-intl'
import { Link } from '@tanstack/react-router'
import {
  ChevronUpIcon,
  ChatBubbleLeftIcon,
  EllipsisHorizontalIcon,
  PencilIcon,
  TrashIcon,
  LinkIcon,
  ArrowTopRightOnSquareIcon,
} from '@heroicons/react/24/solid'
import { toast } from 'sonner'
import { contentPreview } from '@/lib/shared/utils/string'
import { useAuthPopoverSafe } from '@/components/auth/auth-popover-context'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { StatusBadge } from '@/components/ui/status-badge'
import { StatusDropdown } from '@/components/shared/status-dropdown'
import { TimeAgo } from '@/components/ui/time-ago'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import type { PostStatusEntity } from '@/lib/shared/db-types'
import { usePostVote } from '@/lib/client/hooks/use-post-vote'
import { cn } from '@/lib/shared/utils'
import { useEnsureAnonSession } from '@/lib/client/hooks/use-ensure-anon-session'
import { AuthorHoverCard } from '@/components/public/author-hover-card'
import type { ChangelogId, PostId, PostStatusId, PrincipalId } from '@quackback/ids'
import { InlineModerationActions } from '@/components/shared/inline-moderation-actions'
import { useListedPostTitle } from '@/lib/client/hooks/use-post-translations'
import { usePostTranslationOn } from '@/lib/client/hooks/use-root-context'
import { contentLangProps } from '@/lib/shared/i18n'

// The refusal a blocked person gets (person-blocked.ts), matched by its code.
// Kept local so this file loads no extra module.
const isBlockedRefusal = (err: unknown): boolean =>
  (err as { code?: unknown } | null)?.code === 'BLOCKED'

interface PostCardProps {
  id: PostId
  title: string
  content: string | null
  statusId: PostStatusId | null
  statuses: PostStatusEntity[]
  voteCount: number
  commentCount: number
  authorName: string | null
  authorAvatarUrl?: string | null
  /**
   * Author's principal id. When present in portal mode, the author
   * name/avatar link to the public profile with a lazy hover card. Omit (or
   * null) for anonymous authors without a resolvable profile. Ignored in admin
   * (onClick) mode — admin rendering is unchanged.
   */
  authorPrincipalId?: PrincipalId | null
  createdAt: Date | string
  boardSlug: string
  tags: { id: string; name: string; color?: string }[]
  /** Portal: makes each tag a button that filters the feed by it. */
  onTagClick?: (tagId: string) => void
  /** Portal: the published changelog entry that announced this post. */
  changelogEntry?: { id: ChangelogId; title: string } | null

  // Portal mode props
  /**
   * Whether the viewer is a signed-in real (non-anonymous) user. A denied vote
   * for a real user shows the "no access" tooltip; for an anonymous/no-session
   * viewer it opens the login dialog.
   */
  isAuthenticated?: boolean
  /** Whether the user can vote (true if authenticated or anonymous voting enabled) */
  canVote?: boolean
  /** The board is read-only: votes are shown and no longer taken. */
  votingClosed?: boolean
  /** Whether the current user is the author of this post */
  isCurrentUserAuthor?: boolean
  /** Whether the user can edit this post */
  canEdit?: boolean
  /** Whether the user can delete this post */
  canDelete?: boolean
  /** Reason why editing is not allowed (shown in tooltip) */
  editReason?: string
  /** Reason why deletion is not allowed (shown in tooltip) */
  deleteReason?: string
  /** Callback when user clicks edit */
  onEdit?: () => void
  /** Callback when user clicks delete */
  onDelete?: () => void

  // Admin mode props
  /**
   * Render the status badge as an editable dropdown. Independent of admin
   * mode (which is driven by `onClick`): the portal passes this to let team
   * members with `post.set_status` change status inline while keeping Link
   * navigation and the author quick-actions.
   */
  canChangeStatus?: boolean
  /** Callback when status changes (required if canChangeStatus) */
  onStatusChange?: (statusId: PostStatusId) => void
  /** Whether status update is in progress */
  isUpdatingStatus?: boolean
  /** Admin mode: the card calls this instead of linking to the post */
  onClick?: () => void
  /** Hover state handlers for quick actions visibility */
  onMouseEnter?: () => void
  onMouseLeave?: () => void
  /** Whether to show quick actions (controlled by parent hover state) */
  showQuickActions?: boolean
  /** Whether to show avatar in meta row */
  showAvatar?: boolean
  moderationState?: 'published' | 'pending' | string | null
  canModerate?: boolean
  /** A held post is shown to its author: tell them it waits for review. */
  pendingForAuthor?: boolean
  moderationBusy?: boolean
  onApprove?: () => void
  onReject?: () => void
}

export function PostCard({
  id,
  title,
  content,
  statusId,
  statuses,
  voteCount,
  commentCount,
  authorName,
  authorAvatarUrl,
  authorPrincipalId,
  createdAt,
  boardSlug,
  tags,
  onTagClick,
  changelogEntry,
  isAuthenticated = true,
  canVote = true,
  votingClosed = false,
  isCurrentUserAuthor = false,
  canEdit = false,
  canDelete = false,
  editReason,
  deleteReason,
  onEdit,
  onDelete,
  canChangeStatus = false,
  onStatusChange,
  isUpdatingStatus = false,
  onClick,
  onMouseEnter,
  onMouseLeave,
  showQuickActions = false,
  showAvatar = true,
  moderationState,
  canModerate = false,
  pendingForAuthor = false,
  moderationBusy = false,
  onApprove,
  onReject,
}: PostCardProps): React.ReactElement {
  // Safe hook - returns null in admin context where AuthPopoverProvider isn't available
  const intl = useIntl()
  const authPopover = useAuthPopoverSafe()
  // "Admin mode" here means the inbox list rendering: modal-style navigation
  // (onClick instead of a title link) plus the admin quick-actions overlay. It
  // is deliberately NOT tied to canChangeStatus: the public portal grants
  // status editing to team members via canChangeStatus while keeping the title
  // link and the author quick-actions (edit/delete), so the two are split.
  const isAdminMode = !!onClick
  // In the admin list, names and what people wrote keep their own direction,
  // as workspace data does across the admin. The portal's cards keep the
  // page's alignment, and each text reads in its own order ("written").
  const writtenDir = isAdminMode ? 'auto' : undefined
  const listed = useListedPostTitle('portal', id, title, usePostTranslationOn() && !isAdminMode)
  const writtenClass = isAdminMode ? undefined : 'written'
  const currentStatus = statuses.find((s) => s.id === statusId)
  const isDone = currentStatus?.category === 'complete' || currentStatus?.category === 'closed'
  const createdAtDate = typeof createdAt === 'string' ? new Date(createdAt) : createdAt

  // Vote handling - only used in portal mode
  // A blocked person's vote is refused; say why, in their language.
  const sayIfBlocked = (err: unknown) => {
    if (!isBlockedRefusal(err)) return
    toast.error(
      intl.formatMessage({
        id: 'portal.blocked',
        defaultMessage: "You can't post, vote or comment here.",
      })
    )
  }
  const {
    voteCount: currentVoteCount,
    hasVoted: currentHasVoted,
    isPending: isVotePending,
    handleVote,
  } = usePostVote({ postId: id, voteCount, onError: sayIfBlocked })

  const [isAnonSigningIn, setIsAnonSigningIn] = useState(false)
  const ensureAnonSession = useEnsureAnonSession()

  async function handleVoteClick(e: React.MouseEvent): Promise<void> {
    e.stopPropagation()
    if (votingClosed) return
    if (!canVote) {
      // Signed in but denied by the board's vote tier (segments/team) — an
      // authorization failure, not authentication. The button's tooltip
      // explains; do nothing (never fire a vote the server would reject).
      if (isAuthenticated) return
      // Anonymous on a board that requires sign-in.
      authPopover?.openAuthPopover({ mode: 'login' })
      return
    }
    if (!isAuthenticated && canVote) {
      // Anonymous voting: sign in silently, then vote
      if (isAnonSigningIn) return
      setIsAnonSigningIn(true)
      try {
        const ok = await ensureAnonSession()
        if (!ok) return
      } finally {
        setIsAnonSigningIn(false)
      }
      handleVote()
      return
    }
    handleVote(e)
  }

  async function handleCopyLink(): Promise<void> {
    try {
      const url = `${window.location.origin}/admin/feedback?post=${id}`
      await navigator.clipboard.writeText(url)
      toast.success(
        intl.formatMessage({
          id: 'portal.postCard.toast.linkCopied',
          defaultMessage: 'Link copied to clipboard',
        })
      )
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'portal.postCard.toast.linkCopyFailed',
          defaultMessage: 'Failed to copy link',
        })
      )
    }
  }

  // Signed-in viewer denied by the board's vote tier (authz): dim + tooltip,
  // no sign-in prompt. Anonymous denial is handled by the click → login path.
  const voteNoAccess = isAuthenticated && !canVote
  const voteNoAccessMsg = voteNoAccess
    ? intl.formatMessage({
        id: 'portal.vote.noAccess',
        defaultMessage: "You don't have access to vote on this board",
      })
    : undefined

  // Vote button - always interactive
  const voteButton = (
    <button
      type="button"
      data-testid="vote-button"
      title={voteNoAccessMsg}
      aria-disabled={voteNoAccess || votingClosed || undefined}
      aria-label={
        votingClosed
          ? intl.formatMessage(
              {
                id: 'portal.postCard.vote.ariaClosed',
                defaultMessage: '{count, plural, one {# vote} other {# votes}}, voting closed',
              },
              { count: currentVoteCount }
            )
          : currentHasVoted
            ? intl.formatMessage(
                {
                  id: 'portal.postCard.vote.ariaRemoveVote',
                  defaultMessage: 'Remove vote ({count, plural, one {# vote} other {# votes}})',
                },
                { count: currentVoteCount }
              )
            : intl.formatMessage(
                {
                  id: 'portal.postCard.vote.ariaVote',
                  defaultMessage:
                    'Vote for this post ({count, plural, one {# vote} other {# votes}})',
                },
                { count: currentVoteCount }
              )
      }
      aria-pressed={currentHasVoted}
      onClick={handleVoteClick}
      disabled={isVotePending || isAnonSigningIn || votingClosed}
      className={cn(
        'group/vote flex flex-col items-center justify-center shrink-0 rounded-md border transition-colors duration-200',
        'w-12 py-2 gap-0.5',
        currentHasVoted
          ? 'post-card__vote--voted text-primary-ink border-post-card-voted/60 bg-post-card-voted/15 bg-clip-padding'
          : 'bg-muted/40 text-muted-foreground border-border/50',
        // Hover affordances only when the button is actionable (not denied).
        !currentHasVoted &&
          !voteNoAccess &&
          !votingClosed &&
          'hover:border-border hover:bg-muted/60 hover:text-foreground/80',
        (isVotePending || isAnonSigningIn) && 'opacity-70 cursor-wait',
        (voteNoAccess || votingClosed) && 'cursor-not-allowed opacity-60'
      )}
    >
      <ChevronUpIcon
        className={cn(
          'transition-transform duration-200 h-4 w-4',
          currentHasVoted && 'fill-post-card-voted',
          !isVotePending && !voteNoAccess && !votingClosed && 'group-hover/vote:-translate-y-0.5'
        )}
      />
      <span
        data-testid="vote-count"
        className={cn('font-semibold tabular-nums text-sm', !currentHasVoted && 'text-foreground')}
      >
        {currentVoteCount}
      </span>
    </button>
  )

  // Status display - editable dropdown in admin, static badge in portal
  const statusDisplay =
    canChangeStatus && onStatusChange ? (
      <StatusDropdown
        currentStatus={currentStatus}
        statuses={statuses}
        onStatusChange={onStatusChange}
        disabled={isUpdatingStatus}
        variant="badge"
      />
    ) : currentStatus ? (
      <StatusBadge
        name={currentStatus.name}
        color={currentStatus.color}
        className={changelogEntry ? undefined : 'mb-1'}
      />
    ) : null

  // Admin quick actions (status dropdown button + more actions)
  const adminQuickActions = isAdminMode && showQuickActions && (
    <div
      className={cn(
        'absolute end-2 top-1/2 -translate-y-1/2',
        'flex items-center gap-0.5',
        'transition-opacity duration-150'
      )}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Status dropdown (button variant) */}
      {canChangeStatus && onStatusChange && (
        <StatusDropdown
          currentStatus={currentStatus}
          statuses={statuses}
          onStatusChange={onStatusChange}
          disabled={isUpdatingStatus}
          variant="button"
        />
      )}

      {/* More actions */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 hover:bg-muted/50"
            aria-label={intl.formatMessage({
              id: 'portal.postCard.quickActions.open',
              defaultMessage: 'Open post actions',
            })}
          >
            <EllipsisHorizontalIcon className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem onClick={() => window.open(`/b/${boardSlug}/posts/${id}`, '_blank')}>
            <ArrowTopRightOnSquareIcon className="h-4 w-4" />
            {intl.formatMessage({
              id: 'portal.postCard.quickActions.viewInPortal',
              defaultMessage: 'View in Portal',
            })}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={handleCopyLink}>
            <LinkIcon className="h-4 w-4" />
            {intl.formatMessage({
              id: 'portal.postCard.quickActions.copyLink',
              defaultMessage: 'Copy Link',
            })}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )

  // Portal author quick actions (edit/delete)
  const portalQuickActions = !isAdminMode && isCurrentUserAuthor && (
    <div className="absolute end-2 top-1/2 -translate-y-1/2">
      <TooltipProvider>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="p-1 -m-1 rounded hover:bg-muted/50 transition-colors"
              aria-label={intl.formatMessage({
                id: 'portal.postCard.quickActions.options',
                defaultMessage: 'Post options',
              })}
            >
              <EllipsisHorizontalIcon className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {canEdit ? (
              <DropdownMenuItem onClick={() => onEdit?.()}>
                <PencilIcon className="h-4 w-4" />
                {intl.formatMessage({
                  id: 'portal.postCard.quickActions.edit',
                  defaultMessage: 'Edit',
                })}
              </DropdownMenuItem>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuItem disabled>
                    <PencilIcon className="h-4 w-4" />
                    {intl.formatMessage({
                      id: 'portal.postCard.quickActions.edit',
                      defaultMessage: 'Edit',
                    })}
                  </DropdownMenuItem>
                </TooltipTrigger>
                <TooltipContent side="left">
                  <p>
                    {editReason ||
                      intl.formatMessage({
                        id: 'portal.postCard.editNotAllowed',
                        defaultMessage: 'Edit not allowed',
                      })}
                  </p>
                </TooltipContent>
              </Tooltip>
            )}
            {canDelete ? (
              <DropdownMenuItem variant="destructive" onClick={() => onDelete?.()}>
                <TrashIcon className="h-4 w-4" />
                {intl.formatMessage({
                  id: 'portal.postCard.quickActions.delete',
                  defaultMessage: 'Delete',
                })}
              </DropdownMenuItem>
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuItem disabled>
                    <TrashIcon className="h-4 w-4" />
                    {intl.formatMessage({
                      id: 'portal.postCard.quickActions.delete',
                      defaultMessage: 'Delete',
                    })}
                  </DropdownMenuItem>
                </TooltipTrigger>
                <TooltipContent side="left">
                  <p>
                    {deleteReason ||
                      intl.formatMessage({
                        id: 'portal.postCard.deleteNotAllowed',
                        defaultMessage: 'Delete not allowed',
                      })}
                  </p>
                </TooltipContent>
              </Tooltip>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </TooltipProvider>
    </div>
  )

  // Author meta (avatar + name). In portal mode with a resolvable
  // principal, it links to the public profile behind a lazy hover card; in
  // admin (onClick) mode it stays inert so admin rendering is unchanged.
  const authorFallback = intl.formatMessage({
    id: 'portal.postCard.authorFallback',
    defaultMessage: 'Anonymous',
  })
  const authorInner = (
    <>
      {showAvatar && (
        <Avatar
          className="h-5 w-5"
          src={authorAvatarUrl}
          name={authorName}
          fallbackClassName="bg-muted text-xs"
        />
      )}
      <span dir={writtenDir} className={cn(writtenClass, !showAvatar && 'text-muted-foreground')}>
        {authorName || authorFallback}
      </span>
    </>
  )
  const authorMeta =
    !isAdminMode && authorPrincipalId ? (
      <AuthorHoverCard
        principalId={authorPrincipalId}
        displayName={authorName}
        className="inline-flex items-center gap-2 text-muted-foreground"
      >
        {authorInner}
      </AuthorHoverCard>
    ) : (
      authorInner
    )

  // In portal mode the title is the card's only link. `.post-card__link`
  // (globals.css) stretches it over the card and lifts every other control
  // above it, so nothing nests inside an <a>.
  const titleText = isAdminMode ? (
    title
  ) : (
    <Link
      to="/b/$slug/posts/$postId"
      params={{ slug: boardSlug, postId: id }}
      className="post-card__link"
      {...(listed.translated ? contentLangProps(intl.locale) : {})}
    >
      {listed.title}
    </Link>
  )

  const tagClassName =
    'inline-flex items-center px-1.5 py-0 rounded text-[11px] font-medium text-readable'

  const cardContent = (
    <div className="flex items-start p-4 gap-4">
      {/* Vote column */}
      {voteButton}

      {/* Main content */}
      <div className="flex-1 min-w-0">
        {/* Status badge/dropdown - above title */}
        {changelogEntry ? (
          <div className="mb-1 flex items-center gap-2">
            {statusDisplay}
            <Link
              to="/changelog/$entryId"
              params={{ entryId: changelogEntry.id }}
              title={changelogEntry.title}
              className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              {intl.formatMessage({
                id: 'portal.postCard.inChangelog',
                defaultMessage: 'In the changelog',
              })}
            </Link>
          </div>
        ) : (
          statusDisplay
        )}
        {/* Title */}
        <h3
          dir={writtenDir}
          className={cn(
            'font-heading font-semibold text-base line-clamp-1',
            writtenClass,
            isDone ? 'text-muted-foreground' : 'text-foreground'
          )}
        >
          {titleText}
        </h3>

        {/* Description */}
        {content && (
          <p
            dir={writtenDir}
            className={cn('text-sm text-muted-foreground line-clamp-1 mt-1', writtenClass)}
          >
            {contentPreview(content)}
          </p>
        )}

        {/* Tags */}
        {tags.length > 0 && (
          <div className="flex items-center gap-1 mt-1.5">
            {tags.slice(0, 3).map((tag) => {
              // The tag's colour as a tint behind it, and as text at a readable lightness.
              const style = {
                backgroundColor: tag.color + '20',
                '--ink': tag.color,
              } as CSSProperties
              return onTagClick ? (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() => onTagClick(tag.id)}
                  className={cn(
                    tagClassName,
                    'hover:brightness-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                  )}
                  style={style}
                >
                  <span dir={writtenDir} className={writtenClass}>
                    {tag.name}
                  </span>
                </button>
              ) : (
                <span
                  key={tag.id}
                  dir={writtenDir}
                  className={cn(tagClassName, writtenClass)}
                  style={style}
                >
                  {tag.name}
                </span>
              )
            })}
            {tags.length > 3 && (
              <span className="text-xs text-muted-foreground">+{tags.length - 3}</span>
            )}
          </div>
        )}

        {/* Meta row */}
        <div className="flex items-center text-muted-foreground gap-2 text-xs mt-2.5">
          {authorMeta}
          <span className="text-muted-foreground">·</span>
          <TimeAgo date={createdAtDate} className="text-muted-foreground" />
          {commentCount > 0 && (
            <span className="flex items-center gap-1 text-muted-foreground ms-auto">
              <ChatBubbleLeftIcon className="h-3.5 w-3.5" />
              {commentCount}
            </span>
          )}
        </div>
        {moderationState === 'pending' && (
          <div className="mt-2.5" onClick={(e) => e.stopPropagation()}>
            <InlineModerationActions
              pending
              noun="post"
              forAuthor={(pendingForAuthor || isCurrentUserAuthor) && !canModerate}
              busy={moderationBusy}
              onApprove={canModerate ? onApprove : undefined}
              onReject={canModerate ? onReject : undefined}
            />
          </div>
        )}
      </div>

      {/* Quick actions */}
      {adminQuickActions}
      {portalQuickActions}
    </div>
  )

  const rootClassName =
    'post-card cursor-pointer transition-colors relative group hover:bg-muted/20'

  return (
    <div
      data-qb-edit="type"
      className={rootClassName}
      onClick={onClick}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      data-post-id={id}
      data-done={isDone || undefined}
    >
      {cardContent}
    </div>
  )
}
