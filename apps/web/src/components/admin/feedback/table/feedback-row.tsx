import { memo, useState } from 'react'
import { PostCard } from '@/components/public/post-card'
import { Square2StackIcon } from '@heroicons/react/24/outline'
import type { PostListItem, PostStatusEntity } from '@/lib/shared/db-types'

/** The words a row adds to its card. */
const messages = {
  select: (title: string) => `Select ${title}`,
} as const

interface FeedbackRowProps {
  post: PostListItem
  statuses: PostStatusEntity[]
  duplicateCount?: number
  /** Opens a post; stable across renders so the row renders only for its own post. */
  onOpen: (postId: string) => void
  /** Multi-select for the bulk bar; without it the row has no checkbox. */
  selected?: boolean
  /** True once any row is selected: keeps every row's checkbox visible. */
  selectionActive?: boolean
  /** Stable across renders, like onOpen. */
  onSelectChange?: (post: PostListItem, selected: boolean) => void
  /** The pointer or focus reached a row's checkbox (start loading the bulk bar). */
  onSelectIntent?: () => void
}

/**
 * Memoized: every prop is stable while the row's post is unchanged, so a
 * keystroke in the search box or a URL change around the list renders no row.
 */
export const FeedbackRow = memo(function FeedbackRow({
  post,
  statuses,
  duplicateCount,
  onOpen,
  selected = false,
  selectionActive = false,
  onSelectChange,
  onSelectIntent,
}: FeedbackRowProps) {
  // The checkbox is drawn only once the pointer or focus reaches the row (or
  // a selection is active), so a list of rows ships no checkbox markup and
  // renders nothing extra on load. Its space is reserved by the row's padding.
  const [armed, setArmed] = useState(false)
  const showBox = !!onSelectChange && (armed || selected || selectionActive)
  const arm = onSelectChange && !armed ? () => setArmed(true) : undefined
  return (
    <div
      className={onSelectChange ? 'relative flex items-center pl-9' : 'relative flex items-center'}
      onPointerEnter={arm}
      onFocus={arm}
    >
      {showBox && (
        <input
          type="checkbox"
          checked={selected}
          onChange={(e) => onSelectChange(post, e.target.checked)}
          onPointerEnter={onSelectIntent}
          onFocus={onSelectIntent}
          aria-label={messages.select(post.title)}
          className="absolute left-3 top-1/2 size-4 -translate-y-1/2 cursor-pointer rounded-[4px] accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-muted-foreground/50"
        />
      )}
      <div className="relative flex-1 min-w-0">
        <PostCard
          // Core post data
          id={post.id}
          title={post.title}
          content={post.content}
          statusId={post.statusId}
          statuses={statuses}
          voteCount={post.voteCount}
          commentCount={post.commentCount}
          authorName={post.authorName}
          createdAt={post.createdAt}
          boardSlug={post.board.slug}
          tags={post.tags}
          // Admin mode - click to open modal
          onClick={() => onOpen(post.id)}
          // Admin doesn't need avatars in list view
          showAvatar={false}
        />
        {duplicateCount != null && duplicateCount > 0 && (
          <span className="absolute top-3 right-3 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-medium border text-muted-foreground bg-muted/40 border-border/40">
            <Square2StackIcon className="h-3.5 w-3.5" />
            {duplicateCount === 1 ? '1 duplicate' : `${duplicateCount} duplicates`}
          </span>
        )}
      </div>
    </div>
  )
})
