import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl'
import { memo } from 'react'
import { PostCard } from '@/components/public/post-card'
import { Square2StackIcon } from '@heroicons/react/24/outline'
import type { PostListItem, PostStatusEntity } from '@/lib/shared/db-types'

/** The words a row adds to its card. */
const messages = {
  select: { id: 'admin.feedback.row.select', defaultMessage: 'Select {title}' },
} satisfies Record<string, MessageDescriptor>

interface FeedbackRowProps {
  post: PostListItem
  statuses: PostStatusEntity[]
  duplicateCount?: number
  /** Opens a post; stable across renders so the row renders only for its own post. */
  onOpen: (postId: string) => void
  /** Multi-select for the bulk bar; without it the row has no checkbox. */
  selected?: boolean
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
  onSelectChange,
  onSelectIntent,
}: FeedbackRowProps) {
  const intl = useIntl()
  // The select box is always there, first in the row, and hidden by opacity
  // only (globals.css .qb-row-select): keyboard and screen reader users reach
  // it in order. Its space is the row's left padding.
  return (
    <div
      className={onSelectChange ? 'relative flex items-center ps-9' : 'relative flex items-center'}
    >
      {onSelectChange && (
        <input
          type="checkbox"
          className="qb-row-select"
          checked={selected}
          onChange={(e) => onSelectChange(post, e.target.checked)}
          onPointerEnter={onSelectIntent}
          onFocus={onSelectIntent}
          aria-label={intl.formatMessage(messages.select, { title: post.title })}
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
