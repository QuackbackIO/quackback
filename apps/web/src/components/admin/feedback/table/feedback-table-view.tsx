import { FormattedMessage, defineMessages, useIntl, type MessageDescriptor } from 'react-intl'
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useInfiniteScroll } from '@/lib/client/hooks/use-infinite-scroll'
import { useDebouncedSearch } from '@/lib/client/hooks/use-debounced-search'
import { Spinner } from '@/components/shared/spinner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { AdminListHeader } from '@/components/admin/admin-list-header'
import { InboxEmptyState } from '@/components/admin/feedback/inbox-empty-state'
import { ActiveFiltersBar, AddFilterButton } from '@/components/admin/feedback/active-filters-bar'
import { FeedbackRow } from './feedback-row'
import type { ChangeStatusDialogPost } from '@/components/admin/feedback/change-status-dialog'
import { LoadBoundary, lazyWithPreload } from '@/lib/client/lazy-with-preload'
import { toastError } from '@/lib/client/error-notice'
import type { BulkPostStatusSummary } from '@/lib/client/mutations/post-bulk-status'

// The bulk bar loads once a row's checkbox is reached (hover or focus) or a
// post is selected, not with the list. React keeps a failed lazy component
// failed, so a failure swaps in a fresh one and the next try imports again.
const loadBulkBar = () =>
  lazyWithPreload(() => import('./feedback-bulk-action-bar'), 'FeedbackBulkActionBar')
let bulkBar = loadBulkBar()
const preloadBulkBar = () => bulkBar.preload()
// The Change status dialog loads once the bar's status control is reached, or
// a status is picked; the list itself carries none of it. Same swap on failure.
const importStatusDialog = () => import('@/components/admin/feedback/change-status-dialog')
const loadStatusDialog = () => lazyWithPreload(importStatusDialog, 'ChangeStatusDialog')
let statusDialog = loadStatusDialog()
function preloadStatusDialog() {
  void importStatusDialog()
    .then((m) => m.preloadChangeStatusDialog())
    .catch(() => {})
}
const loadErrors = defineMessages({
  bulkBar: {
    id: 'admin.feedback.list.bulkActionsLoadError',
    defaultMessage: "Couldn't load bulk actions",
  },
  statusDialog: {
    id: 'admin.feedback.list.changeStatusLoadError',
    defaultMessage: "Couldn't open Change status",
  },
})
import type { PostListItem, PostStatusEntity, Board, PostTag } from '@/lib/shared/db-types'
import type { TeamMember } from '@/lib/shared/types'
import type { SegmentListItem } from '@/lib/client/hooks/use-segments-queries'
import type { InboxFilters } from '@/components/admin/feedback/use-inbox-filters'
import type { WidenedSearch } from '@/lib/shared/types/filters'
import type { PostId, PostStatusId } from '@quackback/ids'

interface FeedbackTableViewProps {
  posts: PostListItem[]
  statuses: PostStatusEntity[]
  boards: Board[]
  tags: PostTag[]
  members: TeamMember[]
  segments?: SegmentListItem[]
  filters: InboxFilters
  onFiltersChange: (updates: Partial<InboxFilters>) => void
  hasMore: boolean
  isLoading: boolean
  isLoadingMore: boolean
  /** Opens a post from its row; keep it stable, or every row renders again. */
  onNavigateToPost: (id: string) => void
  onLoadMore: () => void
  hasActiveFilters: boolean
  onClearFilters: () => void
  /** Extra controls after the Filter control (e.g. saved views) */
  headerFilters?: React.ReactNode
  /** The primary action, on the right of the toolbar */
  headerAction?: React.ReactNode
  onToggleStatus: (slug: string) => void
  onToggleBoard: (id: string) => void
  onToggleSegment?: (id: string) => void
  /** Duplicate counts per post (for badges) */
  duplicateCountByPostId?: Map<PostId, number>
  /** Set when no post matched every word of the search and it was widened. */
  searchMode?: WidenedSearch
}

const SORT_OPTIONS: { value: string; label: MessageDescriptor }[] = [
  { value: 'newest', label: { id: 'admin.feedback.list.sort.newest', defaultMessage: 'Newest' } },
  { value: 'oldest', label: { id: 'admin.feedback.list.sort.oldest', defaultMessage: 'Oldest' } },
  { value: 'votes', label: { id: 'admin.feedback.list.sort.votes', defaultMessage: 'Top votes' } },
  {
    value: 'priority',
    label: { id: 'admin.feedback.list.sort.priority', defaultMessage: 'Priority' },
  },
]

/** Best match leads the options while searching; it has nothing to rank otherwise. */
const SEARCH_SORT_OPTIONS = [
  {
    value: 'relevance',
    label: { id: 'admin.feedback.list.sort.relevance', defaultMessage: 'Best match' },
  },
  ...SORT_OPTIONS,
]

const WIDENED_SEARCH_NOTES: Record<WidenedSearch, MessageDescriptor> = {
  most: {
    id: 'admin.feedback.list.widened.most',
    defaultMessage: 'No post has all your words. Showing posts with most of them.',
  },
  similar: {
    id: 'admin.feedback.list.widened.similar',
    defaultMessage: 'No exact matches. Showing posts with a similar spelling.',
  },
}

interface FeedbackListHeaderProps {
  search: string | undefined
  sort: InboxFilters['sort']
  onFiltersChange: (updates: Partial<InboxFilters>) => void
  filters?: ReactNode
  action?: ReactNode
  children?: ReactNode
}

/**
 * The search box's text lives here, so a keystroke renders the header and not
 * the list below it; the debounced value reaches the URL through the filters.
 */
function FeedbackListHeader({
  search,
  sort,
  onFiltersChange,
  filters,
  action,
  children,
}: FeedbackListHeaderProps) {
  const intl = useIntl()
  const handleSortChange = useCallback(
    (value: string) => onFiltersChange({ sort: value as InboxFilters['sort'] }),
    [onFiltersChange]
  )
  // One list per search state and language, so typing renders no sort menu.
  const searching = !!search
  const sortOptions = useMemo(
    () =>
      (searching ? SEARCH_SORT_OPTIONS : SORT_OPTIONS).map((option) => ({
        value: option.value,
        label: intl.formatMessage(option.label),
      })),
    [searching, intl]
  )
  const { value: searchValue, setValue: setSearchValue } = useDebouncedSearch({
    externalValue: search,
    onChange: (next) => onFiltersChange({ search: next }),
  })

  return (
    <AdminListHeader
      searchValue={searchValue}
      onSearchChange={setSearchValue}
      searchPlaceholder={intl.formatMessage({
        id: 'admin.feedback.list.search',
        defaultMessage: 'Search posts…',
      })}
      sortOptions={sortOptions}
      activeSort={sort === 'relevance' && !search ? 'newest' : sort}
      onSortChange={handleSortChange}
      filters={filters}
      action={action}
    >
      {children}
    </AdminListHeader>
  )
}

function TableSkeleton() {
  return (
    <div className="p-3">
      <div className="overflow-hidden divide-y divide-border/50 border-y border-t-transparent border-border/50">
        {Array.from({ length: 6 }).map((_, rowIdx) => (
          <div key={rowIdx} className="flex py-1 px-3">
            {/* Vote button */}
            <Skeleton className="w-13 h-14 rounded-lg shrink-0 self-center mx-3" />
            {/* Content */}
            <div className="flex-1 min-w-0 px-3 py-2.5">
              {/* Status badge */}
              <Skeleton className="h-5 w-16 rounded-full mb-1" />
              {/* Title */}
              <Skeleton className="h-4 w-3/4 mb-1" />
              {/* Description */}
              <Skeleton className="h-3 w-full mb-1.5" />
              {/* Tags */}
              <div className="flex items-center gap-1 mb-1.5">
                <Skeleton className="h-4 w-12 rounded-full" />
                <Skeleton className="h-4 w-14 rounded-full" />
              </div>
              {/* Meta row: author · time · comments · board */}
              <div className="flex items-center gap-2">
                <Skeleton className="h-3 w-16" />
                <Skeleton className="h-3 w-14" />
                <Skeleton className="h-3 w-10" />
                <Skeleton className="h-3 w-16" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export function FeedbackTableView({
  posts,
  statuses,
  boards,
  tags,
  members,
  segments,
  filters,
  onFiltersChange,
  hasMore,
  isLoading,
  isLoadingMore,
  onNavigateToPost,
  onLoadMore,
  hasActiveFilters,
  onClearFilters,
  headerFilters,
  headerAction,
  onToggleStatus,
  onToggleBoard,
  duplicateCountByPostId,
  onToggleSegment,
  searchMode,
}: FeedbackTableViewProps): React.ReactElement {
  const intl = useIntl()
  const loadMoreRef = useInfiniteScroll({
    hasMore,
    isFetching: isLoading || isLoadingMore,
    onLoadMore,
    rootMargin: '0px',
    threshold: 0.1,
  })

  // Multi-selection behind the bulk bar, by post id so it survives loading
  // more rows and filter changes; each entry keeps the row's title and status
  // as last seen, for the Change status dialog.
  const [selected, setSelected] = useState<ReadonlyMap<PostId, ChangeStatusDialogPost>>(
    () => new Map()
  )
  const [bulkStatus, setBulkStatus] = useState<{ open: boolean; statusId: PostStatusId | null }>({
    open: false,
    statusId: null,
  })
  // A bulk bar that failed to load is tried again on the next selection change.
  const [barAttempt, setBarAttempt] = useState(0)
  const barFailed = useRef(false)
  const handleSelectChange = useCallback((post: PostListItem, isSelected: boolean) => {
    if (barFailed.current) {
      barFailed.current = false
      setBarAttempt((n) => n + 1)
    }
    setSelected((prev) => {
      const next = new Map(prev)
      if (isSelected) {
        next.set(post.id, { id: post.id, title: post.title, statusId: post.statusId })
      } else {
        next.delete(post.id)
      }
      return next
    })
  }, [])
  // The selection is of the list on screen: a new filter, search or board
  // starts it again rather than acting on posts the list no longer shows.
  const filtersKey = JSON.stringify(filters)
  const [selectionFilters, setSelectionFilters] = useState(filtersKey)
  if (selectionFilters !== filtersKey) {
    setSelectionFilters(filtersKey)
    if (selected.size > 0) setSelected(new Map())
  }

  // A selected post still on screen shows its current status, not the one it had when picked.
  const selectedPosts = [...selected.values()].map((entry) => {
    const row = posts.find((p) => p.id === entry.id)
    return row ? { id: row.id, title: row.title, statusId: row.statusId } : entry
  })
  // Posts that changed leave the selection; any that failed stay selected.
  const handleBulkDone = useCallback((summary: BulkPostStatusSummary) => {
    setSelected((prev) => {
      const next = new Map(prev)
      for (const id of summary.succeeded) next.delete(id)
      return next
    })
  }, [])

  const FeedbackBulkActionBar = bulkBar.Component
  const ChangeStatusDialog = statusDialog.Component

  // Keyboard navigation
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // Ignore if in input/textarea/contenteditable
      const target = e.target as HTMLElement
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target.isContentEditable
      ) {
        if (e.key === 'Escape') {
          target.blur()
        }
        return
      }

      switch (e.key) {
        case '/':
          e.preventDefault()
          document.querySelector<HTMLInputElement>('[data-search-input]')?.focus()
          break
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  const headerContent = (
    <FeedbackListHeader
      search={filters.search}
      sort={filters.sort}
      onFiltersChange={onFiltersChange}
      filters={
        <>
          <AddFilterButton
            filters={filters}
            boards={boards}
            tags={tags}
            statuses={statuses}
            members={members}
            segments={segments}
            onToggleStatus={onToggleStatus}
            onToggleBoard={onToggleBoard}
            onToggleSegment={onToggleSegment}
            onFiltersChange={onFiltersChange}
          />
          {headerFilters}
        </>
      }
      action={headerAction}
    >
      <ActiveFiltersBar
        filters={filters}
        onFiltersChange={onFiltersChange}
        onClearAll={onClearFilters}
        boards={boards}
        tags={tags}
        statuses={statuses}
        members={members}
        segments={segments}
      />
    </FeedbackListHeader>
  )

  // Filter posts by duplicates if active. No counts yet means they are still
  // loading: list nothing until they arrive, never every post.
  const duplicateCountsPending = !!filters.hasDuplicates && !duplicateCountByPostId
  const filteredPosts = filters.hasDuplicates
    ? posts.filter((p) => (duplicateCountByPostId?.get(p.id) ?? 0) > 0)
    : posts
  const isSearchingForDuplicateMatches =
    !!filters.hasDuplicates &&
    filteredPosts.length === 0 &&
    (duplicateCountsPending || hasMore || isLoadingMore)

  useEffect(() => {
    if (isSearchingForDuplicateMatches && !duplicateCountsPending && !isLoading && !isLoadingMore) {
      onLoadMore()
    }
  }, [isSearchingForDuplicateMatches, duplicateCountsPending, isLoading, isLoadingMore, onLoadMore])

  if (isLoading) {
    return (
      <div className="max-w-5xl w-full">
        {headerContent}
        <TableSkeleton />
      </div>
    )
  }

  if (filteredPosts.length === 0 && !isSearchingForDuplicateMatches) {
    return (
      <div className="max-w-5xl w-full">
        {headerContent}
        <InboxEmptyState
          type={hasActiveFilters ? 'no-results' : 'no-posts'}
          onClearFilters={hasActiveFilters ? onClearFilters : undefined}
        />
      </div>
    )
  }

  if (isSearchingForDuplicateMatches) {
    return (
      <div className="max-w-5xl w-full">
        {headerContent}
        <div className="px-3 py-12 flex flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
          <Spinner />
          <p>
            <FormattedMessage
              id="admin.feedback.list.searchingForPostsWith"
              defaultMessage="Searching for posts with duplicate suggestions…"
            />
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="max-w-5xl w-full">
      {headerContent}

      {searchMode && (
        <p className="px-6 pt-3 text-sm text-muted-foreground">
          <FormattedMessage {...WIDENED_SEARCH_NOTES[searchMode]} />
        </p>
      )}

      {/* Post List */}
      <div className="p-3">
        <div
          className="overflow-hidden divide-y divide-border/50 border-y border-t-transparent border-border/50"
          data-selecting={selected.size > 0 ? '' : undefined}
        >
          {filteredPosts.map((post, index) => (
            <div
              key={post.id}
              className="animate-in fade-in slide-in-from-bottom-1 duration-200 fill-mode-backwards"
              style={{ animationDelay: `${Math.min(index * 30, 150)}ms` }}
            >
              <FeedbackRow
                post={post}
                statuses={statuses}
                duplicateCount={duplicateCountByPostId?.get(post.id)}
                onOpen={onNavigateToPost}
                selected={selected.has(post.id)}
                onSelectChange={handleSelectChange}
                onSelectIntent={preloadBulkBar}
              />
            </div>
          ))}
        </div>
      </div>

      {/* Load more trigger */}
      {hasMore && (
        <div ref={loadMoreRef} className="px-3 pb-3 flex justify-center">
          {isLoadingMore ? (
            <Spinner />
          ) : (
            <Button
              variant="ghost"
              size="sm"
              onClick={onLoadMore}
              className="text-muted-foreground"
            >
              <FormattedMessage id="admin.feedback.list.loadMore" defaultMessage="Load more" />
            </Button>
          )}
        </div>
      )}

      {selected.size > 0 && (
        <LoadBoundary
          key={barAttempt}
          onError={(error) => {
            bulkBar = loadBulkBar()
            barFailed.current = true
            toastError(error, intl.formatMessage(loadErrors.bulkBar))
          }}
        >
          <Suspense fallback={null}>
            <FeedbackBulkActionBar
              count={selected.size}
              statuses={statuses}
              onStatusIntent={preloadStatusDialog}
              onClear={() => setSelected(new Map())}
              onChangeStatus={(statusId) =>
                setBulkStatus({ open: true, statusId: statusId as PostStatusId })
              }
            />
          </Suspense>
        </LoadBoundary>
      )}
      {bulkStatus.statusId && (
        <LoadBoundary
          onError={(error) => {
            // Closed, with a fresh loader: the next status pick tries again.
            statusDialog = loadStatusDialog()
            setBulkStatus({ open: false, statusId: null })
            toastError(error, intl.formatMessage(loadErrors.statusDialog))
          }}
        >
          <Suspense fallback={null}>
            <ChangeStatusDialog
              open={bulkStatus.open}
              onOpenChange={(open) => setBulkStatus((s) => ({ ...s, open }))}
              posts={selectedPosts}
              statusId={bulkStatus.statusId}
              statuses={statuses}
              onDone={handleBulkDone}
            />
          </Suspense>
        </LoadBoundary>
      )}
    </div>
  )
}
