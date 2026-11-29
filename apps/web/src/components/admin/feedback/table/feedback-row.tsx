import { memo } from 'react'
import { PostCard } from '@/components/public/post-card'
import { Square2StackIcon } from '@heroicons/react/24/outline'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/shared/utils'
import type { PostListItem, PostStatusEntity } from '@/lib/shared/db-types'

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
}: FeedbackRowProps) {
  return (
    <div className="group relative flex items-center">
      {onSelectChange && (
        // Reserves its width on every row so the cards stay aligned; the box
        // shows on hover or focus, and stays while a selection is active.
        <div
          className={cn(
            'flex items-center self-stretch pl-3 pr-1 transition-opacity',
            selectionActive || selected
              ? 'opacity-100'
              : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
          )}
        >
          <Checkbox
            checked={selected}
            onCheckedChange={(checked) => onSelectChange(post, checked === true)}
            aria-label={`Select ${post.title}`}
          />
        </div>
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
