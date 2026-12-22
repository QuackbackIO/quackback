import { useIntl } from 'react-intl'
import { useCallback, useMemo } from 'react'
import { useQueryClient, useQueries } from '@tanstack/react-query'
import { InboxLayout } from '@/components/admin/feedback/inbox-layout'
import { InboxFiltersPanel } from '@/components/admin/feedback/inbox-filters'
import { FeedbackLoadAlert } from '@/components/admin/feedback/feedback-load-error'
import { FeedbackTableView } from '@/components/admin/feedback/table'
import { CreatePostDialog } from '@/components/admin/feedback/create-post-dialog'
import { ModerationPendingBanner } from '@/components/admin/feedback/moderation-pending-banner'
import { useInboxFilters, type InboxFilters } from '@/components/admin/feedback/use-inbox-filters'
import { SavedViewsMenu } from '@/components/admin/feedback/saved-views-menu'
import { useInboxPosts, flattenInboxPosts, inboxKeys } from '@/lib/client/hooks/use-inbox-query'
import { useAdminSegments } from '@/lib/client/hooks/use-segments-queries'
import { mergeSuggestionQueries } from '@/lib/client/queries/signals'
import type { CurrentUser } from '@/lib/shared/types'
import type { Board, PostTag, PostStatusEntity } from '@/lib/shared/db-types'
import type { TeamMember } from '@/lib/shared/types'
import type { PostId } from '@quackback/ids'
import { useOpenPost } from '@/components/admin/feedback/use-open-post'
import { mergeDuplicateCounts } from '@/components/admin/feedback/duplicate-counts'

interface InboxContainerProps {
  boards: Board[]
  tags: PostTag[]
  statuses: PostStatusEntity[]
  members: TeamMember[]
  currentUser: CurrentUser
}

export function InboxContainer({
  boards,
  tags,
  statuses,
  members,
  currentUser,
}: InboxContainerProps) {
  const intl = useIntl()
  const queryClient = useQueryClient()

  // URL-based filter state
  const {
    filters,
    setFilters,
    clearFilters,
    hasActiveFilters,
    toggleBoard,
    toggleStatus,
    toggleSegment,
  } = useInboxFilters()

  // Segments data for filter UI
  const { data: segments } = useAdminSegments()

  // Server state - Posts list (with infinite query for pagination). The route
  // loader prefetches the default/unfiltered dataset into this same infinite
  // cache (QC-1: one shared query definition), so the unfiltered first paint
  // reads warm data; filtered views fetch on the client with keepPreviousData.
  const {
    data: postsData,
    isLoading,
    isLoadingError,
    error,
    refetch,
    isFetchingNextPage: isLoadingMore,
    hasNextPage: hasMore,
    fetchNextPage,
  } = useInboxPosts({ filters })

  const posts = useMemo(() => flattenInboxPosts(postsData), [postsData])

  // Fetch duplicate counts PER PAGE of the infinite query rather than keying one
  // query on the ever-growing flattened id array (QC-5): each page's id set is
  // stable once loaded, so its counts cache under a stable per-page key and only
  // a freshly-loaded page fires a new request — previously every "load more"
  // re-keyed and refetched counts for the entire accumulated list.
  const pageIdLists = useMemo(
    () => (postsData?.pages ?? []).map((page) => page.items.map((p) => p.id) as PostId[]),
    [postsData]
  )
  const countsQueries = useQueries({
    queries: pageIdLists.map((ids) => mergeSuggestionQueries.countsForPosts(ids)),
  })

  // Build a Map<postId, count> for efficient lookup, merging every page's counts.
  const duplicateCountByPostId = useMemo(
    () => mergeDuplicateCounts(countsQueries),
    // Keyed on a fingerprint of each page-query's status and last-updated
    // stamp so the memo recomputes only when counts actually change
    // (countsQueries is a fresh array each render).
    [countsQueries.map((q) => `${q.status}:${q.dataUpdatedAt}`).join(',')]
  )

  // Handlers
  const handleLoadMore = useCallback(() => {
    if (hasMore && !isLoadingMore) {
      fetchNextPage()
    }
  }, [hasMore, isLoadingMore, fetchNextPage])

  // Opens the modal by adding `post` to the URL and saves the rows for its
  // prev/next; stable, so the memoized rows ignore URL changes.
  const handleNavigateToPost = useOpenPost(posts)

  const refetchPosts = useCallback(() => {
    queryClient.invalidateQueries({
      queryKey: inboxKeys.list(filters),
    })
  }, [queryClient, filters])

  // Applying a saved view REPLACES the filter set: every key the view omits is
  // explicitly cleared (setFilters clears keys present-with-undefined), so a
  // previously active filter can't leak into the view. The search term rides
  // alongside — a view saves a filter set, not a query.
  const applyView = useCallback(
    (viewFilters: InboxFilters) => {
      setFilters({
        status: undefined,
        board: undefined,
        tags: undefined,
        segmentIds: undefined,
        owner: undefined,
        dateFrom: undefined,
        dateTo: undefined,
        minVotes: undefined,
        minComments: undefined,
        responded: undefined,
        updatedBefore: undefined,
        hasDuplicates: undefined,
        following: undefined,
        sort: undefined,
        showDeleted: undefined,
        ...viewFilters,
      })
    },
    [setFilters]
  )

  return (
    <InboxLayout
      hasActiveFilters={hasActiveFilters}
      headerTitle={intl.formatMessage({
        id: 'admin.feedback.inbox.title',
        defaultMessage: 'Feedback',
      })}
      filters={
        <InboxFiltersPanel
          filters={filters}
          onFiltersChange={setFilters}
          boards={boards}
          tags={tags}
          statuses={statuses}
          segments={segments}
        />
      }
    >
      <ModerationPendingBanner />
      <FeedbackTableView
        posts={posts}
        statuses={statuses}
        boards={boards}
        tags={tags}
        members={members}
        segments={segments}
        filters={filters}
        onFiltersChange={setFilters}
        hasMore={!!hasMore}
        isLoading={isLoading}
        loadError={
          // Keep the search and any open draft mounted. A failed background
          // refresh or next page still has usable rows.
          isLoadingError ? (
            <FeedbackLoadAlert error={error} onRetry={() => void refetch()} />
          ) : undefined
        }
        isLoadingMore={isLoadingMore}
        onNavigateToPost={handleNavigateToPost}
        onLoadMore={handleLoadMore}
        hasActiveFilters={hasActiveFilters}
        onClearFilters={clearFilters}
        onToggleStatus={toggleStatus}
        onToggleBoard={toggleBoard}
        onToggleSegment={toggleSegment}
        duplicateCountByPostId={duplicateCountByPostId}
        searchMode={postsData?.pages[0]?.searchMode}
        headerFilters={
          <SavedViewsMenu
            labels={[
              ...(filters.board ?? []).map((id) => boards.find((b) => b.id === id)?.name),
              ...(filters.status ?? []).map((slug) => statuses.find((s) => s.slug === slug)?.name),
              ...(filters.tags ?? []).map((id) => tags.find((t) => t.id === id)?.name),
            ].filter((label): label is string => !!label)}
            filters={filters}
            hasActiveFilters={hasActiveFilters}
            onApply={applyView}
          />
        }
        headerAction={
          <CreatePostDialog
            boards={boards}
            tags={tags}
            statuses={statuses}
            currentUser={currentUser}
            onPostCreated={refetchPosts}
          />
        }
      />
    </InboxLayout>
  )
}
