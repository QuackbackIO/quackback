import { FormattedMessage } from 'react-intl'
import { memo } from 'react'
import { PostCard } from '@/components/public/post-card'
import { Square2StackIcon } from '@heroicons/react/24/outline'
import type { PostListItem, PostStatusEntity } from '@/lib/shared/db-types'

interface FeedbackRowProps {
  post: PostListItem
  statuses: PostStatusEntity[]
  duplicateCount?: number
  /** Opens a post; stable across renders so the row renders only for its own post. */
  onOpen: (postId: string) => void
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
}: FeedbackRowProps) {
  // Hovering fills the whole row out to the edges of the list pane (the
  // page's 16/24px inset), the support inbox's row fill, in place of the
  // card's own fainter hover.
  return (
    <div className="relative isolate flex items-center before:pointer-events-none before:absolute before:inset-y-0 before:-inset-x-4 lg:before:-inset-x-6 before:-z-10 before:transition-colors hover:before:bg-muted/60 [&_.post-card:hover]:bg-transparent">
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
          <span className="absolute top-3 end-3 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-medium border text-muted-foreground bg-muted/40 border-border/40">
            <Square2StackIcon className="h-3.5 w-3.5" />
            <FormattedMessage
              id="admin.feedback.row.duplicates"
              defaultMessage={'{count, plural, one {# duplicate} other {# duplicates}}'}
              values={{ count: duplicateCount }}
            />
          </span>
        )}
      </div>
    </div>
  )
})
