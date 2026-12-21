import { useRef } from 'react'
import { useIntl } from 'react-intl'
import { ChevronUpIcon } from '@heroicons/react/24/solid'
import { usePostVote } from '@/lib/client/hooks/use-post-vote'
import { toast } from 'sonner'
import { cn } from '@/lib/shared/utils'
import type { PostId } from '@quackback/ids'

// The refusal a blocked person gets (person-blocked.ts), matched by its code.
// Kept local so this file loads no extra module.
const isBlockedRefusal = (err: unknown): boolean =>
  (err as { code?: unknown } | null)?.code === 'BLOCKED'

interface VoteButtonProps {
  postId: PostId
  voteCount: number
  /** Structurally disabled (e.g. merged post) — visually dimmed, no interaction */
  disabled?: boolean
  /** Called when unauthenticated user clicks — button looks normal, clicking triggers this */
  onAuthRequired?: () => void
  /**
   * Reason a signed-in viewer cannot vote (board tier — authz, not auth). When
   * set: the button is dimmed, clicking is a no-op, and the reason shows as a
   * hover tooltip ("You don't have access to vote on this board").
   */
  noAccessReason?: string
  /** Async callback before voting (e.g. anonymous sign-in). Return false to cancel. */
  onBeforeVote?: () => Promise<boolean>
  /** Compact horizontal variant for inline use */
  compact?: boolean
  /** Pill variant — vertical, self-stretches to parent height */
  pill?: boolean
  /** Static display with no interactivity */
  readonly?: boolean
  /** The board is read-only: the count shows and voting is closed. */
  closed?: boolean
}

export function VoteButton({
  postId,
  voteCount: initialVoteCount,
  disabled = false,
  onAuthRequired,
  onBeforeVote,
  noAccessReason,
  compact = false,
  pill = false,
  readonly = false,
  closed = false,
}: VoteButtonProps): React.ReactElement {
  const intl = useIntl()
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
  const arrow = useRef<SVGSVGElement>(null)
  const { voteCount, hasVoted, isPending, handleVote } = usePostVote({
    postId,
    voteCount: initialVoteCount,
    enabled: !readonly && !closed,
    onError: sayIfBlocked,
    onVoteConfirmed: () => {
      if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
        arrow.current?.animate?.(
          [
            { transform: 'translateY(0)' },
            { transform: 'translateY(-3px)' },
            { transform: 'translateY(0)' },
          ],
          { duration: 260, easing: 'ease-out' }
        )
    },
  })

  const displayCount = readonly || closed ? initialVoteCount : voteCount
  const isHandlingRef = useRef(false)

  async function handleClick(): Promise<void> {
    if (disabled) return
    // Denied by the board tier for a signed-in viewer — the tooltip explains
    // why; do nothing (never fire a vote the server would reject).
    if (noAccessReason) return
    if (onAuthRequired) {
      onAuthRequired()
      return
    }
    if (isHandlingRef.current) return
    if (onBeforeVote) {
      isHandlingRef.current = true
      try {
        const proceed = await onBeforeVote()
        if (!proceed) return
      } finally {
        isHandlingRef.current = false
      }
    }
    handleVote()
  }

  const isInteractive = !readonly && !closed && !disabled && !noAccessReason

  const sharedClassName = cn(
    'relative flex items-center justify-center',
    'border rounded-md',
    compact
      ? 'flex-row gap-1 py-1.5 px-2.5 text-xs'
      : pill
        ? 'flex-col self-stretch px-3.5 py-1.5 gap-1'
        : 'flex-col w-12 py-2 gap-0.5',
    'bg-muted/40 text-muted-foreground',
    isInteractive && 'group transition-colors duration-200 cursor-pointer',
    isInteractive &&
      (hasVoted
        ? 'border-post-card-voted/60 bg-post-card-voted/15 bg-clip-padding text-primary-ink'
        : 'border-border/50 hover:border-border hover:bg-muted/60 hover:text-foreground/80'),
    (readonly || disabled) && 'border-border/50',
    isInteractive && isPending && 'opacity-70 cursor-wait',
    disabled && 'cursor-not-allowed opacity-50',
    !disabled && noAccessReason && 'cursor-not-allowed opacity-60'
  )

  const chevron = (
    <ChevronUpIcon
      ref={arrow}
      className={cn(
        compact || pill ? 'h-3.5 w-3.5' : 'h-4 w-4',
        isInteractive && 'transition-transform duration-200',
        isInteractive && hasVoted && 'fill-post-card-voted',
        isInteractive && !isPending && 'group-hover:-translate-y-0.5'
      )}
    />
  )

  const count = (
    <span
      data-testid="vote-count"
      className={cn(
        'font-semibold tabular-nums',
        compact || pill ? 'text-xs' : 'text-sm',
        isInteractive && hasVoted ? 'text-primary-ink' : 'text-foreground'
      )}
    >
      {displayCount}
    </span>
  )

  if (closed) {
    return (
      <div
        data-testid="vote-button"
        aria-label={intl.formatMessage(
          {
            id: 'portal.postCard.vote.ariaClosed',
            defaultMessage: '{count, plural, one {# vote} other {# votes}}, voting closed',
          },
          { count: initialVoteCount }
        )}
        className={cn(sharedClassName, 'cursor-not-allowed opacity-60')}
      >
        {chevron}
        {count}
      </div>
    )
  }

  if (readonly) {
    return (
      <div
        data-testid="vote-button"
        aria-label={`${displayCount} votes`}
        className={sharedClassName}
      >
        {chevron}
        {count}
      </div>
    )
  }

  return (
    <button
      type="button"
      data-testid="vote-button"
      aria-label={
        hasVoted
          ? intl.formatMessage(
              {
                id: 'portal.postCard.vote.ariaRemoveVote',
                defaultMessage: 'Remove vote ({count, plural, one {# vote} other {# votes}})',
              },
              { count: voteCount }
            )
          : intl.formatMessage(
              {
                id: 'portal.postCard.vote.ariaVote',
                defaultMessage:
                  'Vote for this post ({count, plural, one {# vote} other {# votes}})',
              },
              { count: voteCount }
            )
      }
      aria-pressed={hasVoted}
      aria-disabled={disabled || noAccessReason ? true : undefined}
      title={noAccessReason}
      className={sharedClassName}
      onClick={handleClick}
      disabled={isPending || disabled}
    >
      {chevron}
      {count}
    </button>
  )
}
