import { useInfiniteQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  useState,
  useCallback,
  useEffect,
  useMemo,
  startTransition,
  Suspense,
  type ReactNode,
} from 'react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/shared/spinner'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState } from '@/components/shared/empty-state'
import { InboxLayout } from '@/components/admin/feedback/inbox-layout'
import { AdminListHeader } from '@/components/admin/admin-list-header'
import { useInfiniteScroll } from '@/lib/client/hooks/use-infinite-scroll'
import { useDebouncedSearch } from '@/components/shared/search-input'
import { useOpenedOnce } from '@/lib/client/hooks/use-opened-once'
import { lazyWithPreload } from '@/lib/client/lazy-with-preload'
import { NewButton } from '@/components/shared/new-button'
import {
  ChangelogFiltersPanel,
  ChangelogFilterButton,
  useChangelogSortOptions,
  type ChangelogSort,
} from './changelog-filters'
import { useChangelogFilters } from './use-changelog-filters'
import { ChangelogListItem } from './changelog-list-item'
import { ChangelogTopViewed } from './changelog-top-viewed'
import { changelogQueries } from '@/lib/client/queries/changelog'
import { useDeleteChangelog } from '@/lib/client/mutations/changelog'
import { Route } from '@/routes/admin/changelog'
import type { ChangelogId } from '@quackback/ids'
import { FormattedMessage, useIntl } from 'react-intl'
import { DocumentTextIcon } from '@heroicons/react/24/solid'

// The create dialog carries the editor and the entry form, which outweigh the
// list; it loads on first open, or ahead of it when the pointer or focus
// reaches the New entry button.
const { Component: CreateChangelogDialog, preload: preloadCreateChangelogDialog } = lazyWithPreload(
  () => import('./create-changelog-dialog'),
  'CreateChangelogDialog'
)

/** The New entry button and the create dialog it opens. */
function NewChangelogEntryButton({ label }: { label?: ReactNode }) {
  const [open, setOpen] = useState(false)
  // Kept mounted after the first open so closing animates.
  const opened = useOpenedOnce(open)
  return (
    <>
      <NewButton
        noun="entry"
        aria-haspopup="dialog"
        onPointerEnter={preloadCreateChangelogDialog}
        onFocus={preloadCreateChangelogDialog}
        onClick={() => setOpen(true)}
      >
        {label ?? (
          <FormattedMessage id="admin.changelog.list.newEntry" defaultMessage="New entry" />
        )}
      </NewButton>
      {opened && (
        <Suspense fallback={null}>
          <CreateChangelogDialog open={open} onOpenChange={setOpen} />
        </Suspense>
      )}
    </>
  )
}

function ChangelogSkeleton() {
  return (
    <div className="p-3">
      <div className="overflow-hidden divide-y divide-border/50 border-y border-t-transparent border-border/50">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="p-4">
            <Skeleton className="h-5 w-16 rounded-full mb-1" />
            <Skeleton className="h-5 w-3/4 mb-1" />
            <Skeleton className="h-3 w-full mb-2.5" />
            <div className="flex items-center gap-2">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-3 w-20" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export function ChangelogList() {
  const intl = useIntl()
  const navigate = useNavigate({ from: Route.fullPath })
  const search = Route.useSearch()
  const { filters, setFilters, hasActiveFilters } = useChangelogFilters()
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [entryToDelete, setEntryToDelete] = useState<ChangelogId | null>(null)

  const deleteChangelogMutation = useDeleteChangelog()
  const sortOptions = useChangelogSortOptions()
  const formatSortLabel = useCallback(
    (label: string) =>
      intl.formatMessage(
        { id: 'admin.changelog.list.sort', defaultMessage: 'Sort: {label}' },
        { label }
      ),
    [intl]
  )

  const { value: searchValue, setValue: setSearchValue } = useDebouncedSearch({
    externalValue: filters.search,
    onChange: (search) => setFilters({ search }),
  })

  const { data, fetchNextPage, hasNextPage, isFetchingNextPage, isLoading } = useInfiniteQuery(
    changelogQueries.list({ status: filters.status, sort: filters.sort })
  )

  const loadMoreRef = useInfiniteScroll({
    hasMore: !!hasNextPage,
    isFetching: isLoading || isFetchingNextPage,
    onLoadMore: fetchNextPage,
    rootMargin: '0px',
    threshold: 0.1,
  })

  // Keyboard "/" to focus search
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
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
      if (e.key === '/') {
        e.preventDefault()
        document.querySelector<HTMLInputElement>('[data-search-input]')?.focus()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  const allEntries = data?.pages.flatMap((page) => page.items) ?? []

  // Client-side search filtering; the server returns the chosen order
  const entries = useMemo(() => {
    const q = filters.search?.toLowerCase()
    return q
      ? allEntries.filter(
          (e) =>
            e.title.toLowerCase().includes(q) ||
            e.content.toLowerCase().includes(q) ||
            e.author?.name.toLowerCase().includes(q)
        )
      : allEntries
  }, [allEntries, filters.search])

  // Navigate to entry via URL for shareable links
  const handleEdit = useCallback(
    (id: ChangelogId) => {
      startTransition(() => {
        navigate({
          to: '/admin/changelog',
          search: { ...search, entry: id },
        })
      })
    },
    [navigate, search]
  )

  const handleDelete = (id: ChangelogId) => {
    setEntryToDelete(id)
    setDeleteDialogOpen(true)
  }

  const confirmDelete = () => {
    if (entryToDelete) {
      deleteChangelogMutation.mutate(entryToDelete, {
        onSuccess: () => {
          setDeleteDialogOpen(false)
          setEntryToDelete(null)
        },
      })
    }
  }

  return (
    <>
      <InboxLayout
        headerTitle={intl.formatMessage({
          id: 'admin.nav.changelog',
          defaultMessage: 'Changelog',
        })}
        filters={
          <ChangelogFiltersPanel
            status={filters.status}
            onStatusChange={(status) => setFilters({ status })}
          />
        }
        hasActiveFilters={hasActiveFilters}
      >
        <div className="max-w-5xl w-full flex flex-col flex-1 min-h-0">
          {/* Header */}
          <AdminListHeader
            searchValue={searchValue}
            onSearchChange={setSearchValue}
            searchPlaceholder={intl.formatMessage({
              id: 'admin.changelog.list.searchPlaceholder',
              defaultMessage: 'Search entries…',
            })}
            sortOptions={sortOptions}
            formatSortLabel={formatSortLabel}
            activeSort={filters.sort}
            onSortChange={(sort) => setFilters({ sort: sort as ChangelogSort })}
            filters={
              <ChangelogFilterButton
                status={filters.status}
                onStatusChange={(status) => setFilters({ status })}
              />
            }
            action={<NewChangelogEntryButton />}
          />

          {/* Top viewed */}
          {!hasActiveFilters && !filters.search && (
            <div className="px-3 pt-3">
              <ChangelogTopViewed onSelect={handleEdit} />
            </div>
          )}

          {/* List */}
          {isLoading ? (
            <ChangelogSkeleton />
          ) : entries.length === 0 ? (
            <EmptyState
              icon={DocumentTextIcon}
              title={
                filters.search
                  ? intl.formatMessage({
                      id: 'admin.changelog.list.noSearchMatch',
                      defaultMessage: 'No changelog entries match your search',
                    })
                  : hasActiveFilters
                    ? intl.formatMessage({
                        id: 'admin.changelog.list.noFilterMatch',
                        defaultMessage: 'No changelog entries match your filters',
                      })
                    : intl.formatMessage({
                        id: 'admin.empty.changelog.title',
                        defaultMessage: 'No updates yet',
                      })
              }
              action={
                !hasActiveFilters && !filters.search ? (
                  <NewChangelogEntryButton
                    label={
                      <FormattedMessage
                        id="admin.empty.changelog.action"
                        defaultMessage="Write an update"
                      />
                    }
                  />
                ) : undefined
              }
              className="h-48"
            />
          ) : (
            <div className="p-3">
              <div className="overflow-hidden divide-y divide-border/50 border-y border-t-transparent border-border/50">
                {entries.map((entry, index) => (
                  <div
                    key={entry.id}
                    className="animate-in fade-in slide-in-from-bottom-1 duration-200 fill-mode-backwards"
                    style={{ animationDelay: `${Math.min(index * 30, 150)}ms` }}
                  >
                    <ChangelogListItem
                      id={entry.id}
                      title={entry.title}
                      content={entry.content}
                      status={entry.status}
                      notifyOnPublish={entry.notifyOnPublish}
                      notificationClaimed={entry.notificationClaimed}
                      publishedAt={entry.publishedAt}
                      displayDate={entry.displayDate}
                      createdAt={entry.createdAt}
                      author={entry.author}
                      linkedPosts={entry.linkedPosts}
                      onEdit={handleEdit}
                      onDelete={handleDelete}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Infinite scroll trigger */}
          {hasNextPage && (
            <div ref={loadMoreRef} className="px-3 pb-3 flex justify-center">
              {isFetchingNextPage ? (
                <Spinner />
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => fetchNextPage()}
                  className="text-muted-foreground"
                >
                  <FormattedMessage id="admin.changelog.list.loadMore" defaultMessage="Load more" />
                </Button>
              )}
            </div>
          )}
        </div>
      </InboxLayout>

      {/* Delete confirmation dialog */}
      <ConfirmDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        title={intl.formatMessage({
          id: 'admin.changelog.delete.title',
          defaultMessage: 'Delete changelog entry?',
        })}
        description={intl.formatMessage({
          id: 'admin.changelog.delete.description',
          defaultMessage: 'The entry will be deleted from your changelog and its feed.',
        })}
        confirmLabel={intl.formatMessage({
          id: 'admin.changelog.delete.confirm',
          defaultMessage: 'Delete',
        })}
        variant="destructive"
        isPending={deleteChangelogMutation.isPending}
        onConfirm={confirmDelete}
      />
    </>
  )
}
