import { Suspense, useMemo, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import {
  QuestionMarkCircleIcon,
  PencilIcon,
  TrashIcon,
  EllipsisHorizontalIcon,
  ArrowUturnLeftIcon,
} from '@heroicons/react/24/outline'
import { CategoryIcon } from '@/components/help-center/category-icon'
import { Button } from '@/components/ui/button'
import { NewButton } from '@/components/shared/new-button'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/shared/spinner'
import { EmptyState } from '@/components/shared/empty-state'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { HelpCenterListItem } from './help-center-list-item'
import { ArticlePerformanceTable } from './article-performance-table'
import { SearchTermsTable } from './search-terms-table'
import type { CategoryActions } from './help-center-category-tree'
import { helpCenterQueries } from '@/lib/client/queries/help-center'
import { useRestoreCategory, useRestoreArticle } from '@/lib/client/mutations/help-center'
import { buildAncestorChain } from '@/lib/shared/help-center-tree'
import { useHelpCenterFilters } from './use-help-center-filters'
import { Route } from '@/routes/admin/help-center'
import {
  HelpCenterActiveFiltersBar,
  HelpCenterFilterButton,
} from './help-center-active-filters-bar'
import { useInfiniteScroll } from '@/lib/client/hooks/use-infinite-scroll'
import { AdminListHeader } from '@/components/admin/admin-list-header'
import { useDebouncedSearch } from '@/components/shared/search-input'
import { useOpenedOnce } from '@/lib/client/hooks/use-opened-once'
import { lazyWithPreload } from '@/lib/client/lazy-with-preload'

// The create dialog carries the editor and the article form, which outweigh
// the list; it loads on first open, or ahead of it when the pointer or focus
// reaches a New button.
const { Component: CreateArticleDialog, preload: preloadCreateArticleDialog } = lazyWithPreload(
  () => import('./create-article-dialog'),
  'CreateArticleDialog'
)
import { TimeAgo } from '@/components/ui/time-ago'
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl'
import type { KbArticleId } from '@quackback/ids'

const SORT_OPTIONS: { value: string; label: MessageDescriptor }[] = [
  {
    value: 'newest',
    label: { id: 'admin.helpCenter.finder.newest', defaultMessage: 'Newest' },
  },
  {
    value: 'oldest',
    label: { id: 'admin.helpCenter.finder.oldest', defaultMessage: 'Oldest' },
  },
]

function HelpCenterListSkeleton() {
  return (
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
  )
}

interface HelpCenterFinderProps {
  onEditArticle: (id: KbArticleId) => void
  onDeleteArticle: (id: KbArticleId) => void
  categoryActions: CategoryActions
}

export function HelpCenterFinder(props: HelpCenterFinderProps) {
  const search = Route.useSearch()

  const [term, setTerm] = useState<string | null>(null)
  if (search.deleted) {
    return <DeletedItemsView />
  }

  if (search.performance) {
    return (
      <div className="max-w-5xl w-full mx-auto">
        <ArticlePerformanceTable />
        <div className="px-3 pb-4 -mt-2">
          <SearchTermsTable onDraft={setTerm} />
          {term !== null && (
            <Suspense fallback={null}>
              <CreateArticleDialog
                open
                initialTitle={term}
                onOpenChange={(v) => {
                  if (!v) setTerm(null)
                }}
              />
            </Suspense>
          )}
        </div>
      </div>
    )
  }

  return <LiveHelpCenterFinder {...props} />
}

function LiveHelpCenterFinder({
  onEditArticle,
  onDeleteArticle,
  categoryActions,
}: HelpCenterFinderProps) {
  const intl = useIntl()
  const { filters, setFilters, clearFilters, hasActiveFilters } = useHelpCenterFilters()

  const [createArticleOpen, setCreateArticleOpen] = useState(false)
  // Kept mounted after the first open so closing animates.
  const createArticleOpened = useOpenedOnce(createArticleOpen)

  const { data: allCategories = [] } = useQuery(helpCenterQueries.categories())

  const ancestorChain = useMemo(() => {
    if (!filters.category) return []
    return buildAncestorChain(allCategories, filters.category)
  }, [allCategories, filters.category])

  const currentCategory = useMemo(
    () => ancestorChain[ancestorChain.length - 1] ?? null,
    [ancestorChain]
  )

  const categoryLabel = useMemo(
    () => (ancestorChain.length > 0 ? ancestorChain.map((c) => c.name).join(' › ') : undefined),
    [ancestorChain]
  )

  const { value: searchValue, setValue: setSearchValue } = useDebouncedSearch({
    externalValue: filters.search,
    onChange: (search) => setFilters({ search }),
  })

  const { data, fetchNextPage, hasNextPage, isFetchingNextPage, isLoading } = useInfiniteQuery({
    ...helpCenterQueries.articleList({
      categoryId: filters.category,
      status: filters.status === 'all' ? undefined : filters.status,
      search: filters.search,
      sort: filters.sort,
      languages: filters.languages,
      language: filters.language,
    }),
  })

  const loadMoreRef = useInfiniteScroll({
    hasMore: !!hasNextPage && !!filters.category,
    isFetching: isLoading || isFetchingNextPage,
    onLoadMore: fetchNextPage,
    rootMargin: '0px',
    threshold: 0.1,
  })

  const articles = useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data])

  const newArticleButton = (
    <NewButton
      noun="article"
      onPointerEnter={preloadCreateArticleDialog}
      onFocus={preloadCreateArticleDialog}
      onClick={() => setCreateArticleOpen(true)}
    >
      <FormattedMessage id="admin.helpCenter.finder.newArticle" defaultMessage="New article" />
    </NewButton>
  )
  const headerActions = currentCategory ? (
    <div className="flex items-center gap-2">
      <CategoryActionsDropdown
        onEdit={() => categoryActions.onEdit(currentCategory)}
        onDelete={() => categoryActions.onDelete(currentCategory)}
      />
      {newArticleButton}
    </div>
  ) : (
    newArticleButton
  )

  return (
    <div className="max-w-5xl w-full">
      <AdminListHeader
        searchValue={searchValue}
        onSearchChange={setSearchValue}
        searchPlaceholder={
          currentCategory
            ? intl.formatMessage(
                { id: 'admin.helpCenter.finder.searchIn', defaultMessage: 'Search in {name}…' },
                { name: currentCategory.name }
              )
            : intl.formatMessage({
                id: 'admin.helpCenter.finder.searchArticles',
                defaultMessage: 'Search articles…',
              })
        }
        sortOptions={SORT_OPTIONS.map((option) => ({
          value: option.value,
          label: intl.formatMessage(option.label),
        }))}
        activeSort={filters.sort}
        onSortChange={(sort) => setFilters({ sort: sort as 'newest' | 'oldest' })}
        filters={
          <HelpCenterFilterButton
            canAddStatus={filters.status === 'all'}
            canAddCategory={!filters.category}
            categories={allCategories}
            onSetStatus={(s) => setFilters({ status: s })}
            onSetCategory={(id) => setFilters({ category: id })}
          />
        }
        action={headerActions}
      >
        <HelpCenterActiveFiltersBar
          status={filters.status}
          category={filters.category}
          categoryLabel={categoryLabel}
          categories={allCategories}
          showDeleted={filters.showDeleted}
          onClearStatus={() => setFilters({ status: 'all' })}
          onClearCategory={() => setFilters({ category: undefined })}
          onClearShowDeleted={() => setFilters({ showDeleted: undefined })}
          onClearAll={clearFilters}
          onSetStatus={(s) => setFilters({ status: s })}
          onSetCategory={(id) => setFilters({ category: id })}
        />
      </AdminListHeader>

      <div className="px-3 pb-4 space-y-3">
        <div>
          {!isLoading && articles.length > 0 && (
            <div className="flex items-center justify-end px-4 pt-3 text-xs text-muted-foreground">
              {hasNextPage && filters.category
                ? intl.formatMessage(
                    {
                      id: 'admin.helpCenter.finder.articleCountMore',
                      defaultMessage: '{count, plural, one {#+ article} other {#+ articles}}',
                    },
                    { count: articles.length }
                  )
                : intl.formatMessage(
                    {
                      id: 'admin.helpCenter.finder.articleCount',
                      defaultMessage: '{count, plural, one {# article} other {# articles}}',
                    },
                    { count: articles.length }
                  )}
            </div>
          )}
          {isLoading ? (
            <div className="p-3">
              <HelpCenterListSkeleton />
            </div>
          ) : articles.length === 0 ? (
            <div
              className="px-4 py-8"
              data-tour={
                !filters.search && !hasActiveFilters && !currentCategory
                  ? 'help-center-empty'
                  : undefined
              }
            >
              <EmptyState
                icon={QuestionMarkCircleIcon}
                title={
                  filters.search
                    ? intl.formatMessage({
                        id: 'admin.helpCenter.finder.noArticlesMatchYour',
                        defaultMessage: 'No articles match your search',
                      })
                    : hasActiveFilters
                      ? intl.formatMessage({
                          id: 'admin.helpCenter.finder.noArticlesFiltered',
                          defaultMessage: 'No articles match your filters',
                        })
                      : currentCategory
                        ? intl.formatMessage({
                            id: 'admin.helpCenter.finder.noArticlesInCategory',
                            defaultMessage: 'No articles in this category yet',
                          })
                        : intl.formatMessage({
                            id: 'admin.empty.helpCenter.title',
                            defaultMessage: 'No articles yet',
                          })
                }
                action={
                  hasActiveFilters ? (
                    <Button variant="outline" size="sm" onClick={clearFilters}>
                      <FormattedMessage
                        id="admin.helpCenter.finder.clearAllFilters"
                        defaultMessage="Clear all filters"
                      />
                    </Button>
                  ) : !filters.search && !currentCategory ? (
                    <NewButton
                      noun="article"
                      onPointerEnter={preloadCreateArticleDialog}
                      onFocus={preloadCreateArticleDialog}
                      onClick={() => setCreateArticleOpen(true)}
                    >
                      <FormattedMessage
                        id="admin.empty.helpCenter.action"
                        defaultMessage="Write your first article"
                      />
                    </NewButton>
                  ) : (
                    newArticleButton
                  )
                }
                className="h-32"
              />
            </div>
          ) : (
            <div className="divide-y divide-border/50">
              {articles.map((article, index) => (
                <div
                  key={article.id}
                  className="animate-in fade-in slide-in-from-bottom-1 duration-200 fill-mode-backwards"
                  style={{ animationDelay: `${Math.min(index * 30, 150)}ms` }}
                >
                  <HelpCenterListItem
                    id={article.id as KbArticleId}
                    title={article.title}
                    description={article.description}
                    content={article.content}
                    publishedAt={article.publishedAt}
                    createdAt={article.createdAt}
                    category={article.category}
                    author={article.author}
                    viewCount={article.viewCount}
                    helpfulCount={article.helpfulCount}
                    languages={article.languages}
                    onEdit={onEditArticle}
                    onDelete={onDeleteArticle}
                  />
                </div>
              ))}
            </div>
          )}
          <div ref={loadMoreRef} />
          {filters.category && hasNextPage && (
            <div className="border-t border-border/50">
              <button
                type="button"
                onClick={() => fetchNextPage()}
                disabled={isFetchingNextPage}
                className="w-full text-center py-2 text-xs text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors"
              >
                {isFetchingNextPage
                  ? intl.formatMessage({
                      id: 'admin.helpCenter.finder.loading',
                      defaultMessage: 'Loading…',
                    })
                  : intl.formatMessage({
                      id: 'admin.helpCenter.finder.loadMoreArticles',
                      defaultMessage: 'Load more articles',
                    })}
              </button>
            </div>
          )}
        </div>
      </div>

      {createArticleOpened && (
        <Suspense fallback={null}>
          <CreateArticleDialog open={createArticleOpen} onOpenChange={setCreateArticleOpen} />
        </Suspense>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Deleted Items View
// ---------------------------------------------------------------------------

function DeletedItemsView() {
  const intl = useIntl()
  const { data: deletedCategories = [], isLoading: categoriesLoading } = useQuery(
    helpCenterQueries.categories({ showDeleted: true })
  )

  const { data: deletedArticlesData, isLoading: articlesLoading } = useInfiniteQuery({
    ...helpCenterQueries.articleList({ showDeleted: true }),
  })

  const deletedArticles = deletedArticlesData?.pages.flatMap((p) => p.items) ?? []

  const restoreCategoryMutation = useRestoreCategory()
  const restoreArticleMutation = useRestoreArticle()

  return (
    <div className="max-w-5xl w-full">
      <AdminListHeader
        searchValue=""
        onSearchChange={() => {}}
        searchPlaceholder={intl.formatMessage({
          id: 'admin.helpCenter.finder.deletedItems',
          defaultMessage: 'Deleted items',
        })}
      />

      <div className="px-3 pb-3 flex items-center justify-between">
        <h1 className="text-lg font-semibold">
          <FormattedMessage
            id="admin.helpCenter.finder.deletedItems"
            defaultMessage="Deleted items"
          />
        </h1>
      </div>

      {/* Deleted categories */}
      <section className="px-3 pb-4">
        <h2 className="text-[11px] font-semibold text-muted-foreground mb-2">
          <FormattedMessage
            id="admin.helpCenter.finder.deletedCategories"
            defaultMessage="Deleted categories"
          />
        </h2>
        {categoriesLoading ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : deletedCategories.length === 0 ? (
          <EmptyState
            icon={QuestionMarkCircleIcon}
            title={intl.formatMessage({
              id: 'admin.helpCenter.finder.noDeletedCategories',
              defaultMessage: 'No deleted categories',
            })}
            className="h-32"
          />
        ) : (
          <div className="overflow-hidden divide-y divide-border/50 border-y border-t-transparent border-border/50">
            {deletedCategories.map((cat) => (
              <div key={cat.id} className="flex items-center gap-3 px-4 py-3">
                <CategoryIcon icon={cat.icon} className="w-5 h-5 shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground truncate" dir="auto">
                    <span dir="auto">{cat.name}</span>
                  </p>
                  {cat.deletedAt && (
                    <p className="text-xs text-muted-foreground">
                      <FormattedMessage
                        id="admin.helpCenter.finder.deleted"
                        defaultMessage="Deleted {time}"
                        values={{ time: <TimeAgo date={cat.deletedAt as string} /> }}
                      />
                    </p>
                  )}
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => restoreCategoryMutation.mutate(cat.id)}
                  disabled={restoreCategoryMutation.isPending}
                >
                  <ArrowUturnLeftIcon className="h-3.5 w-3.5 me-1" />
                  <FormattedMessage id="admin.helpCenter.finder.restore" defaultMessage="Restore" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Deleted articles */}
      <section className="px-3 pb-4">
        <h2 className="text-[11px] font-semibold text-muted-foreground mb-2">
          <FormattedMessage
            id="admin.helpCenter.finder.deletedArticles"
            defaultMessage="Deleted articles"
          />
        </h2>
        {articlesLoading ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : deletedArticles.length === 0 ? (
          <EmptyState
            icon={QuestionMarkCircleIcon}
            title={intl.formatMessage({
              id: 'admin.helpCenter.finder.noDeletedArticles',
              defaultMessage: 'No deleted articles',
            })}
            className="h-32"
          />
        ) : (
          <div className="overflow-hidden divide-y divide-border/50 border-y border-t-transparent border-border/50">
            {deletedArticles.map((article) => (
              <div key={article.id} className="flex items-center gap-3 px-4 py-3">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground truncate" dir="auto">
                    <span dir="auto">{article.title}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    <span className="me-2" dir="auto">
                      <span dir="auto">{article.category.name}</span>
                    </span>
                    {article.deletedAt && (
                      <>
                        &middot;{' '}
                        <FormattedMessage
                          id="admin.helpCenter.finder.deletedAt"
                          defaultMessage={'Deleted {time}'}
                          values={{ time: <TimeAgo date={article.deletedAt} /> }}
                        />
                      </>
                    )}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => restoreArticleMutation.mutate(article.id as KbArticleId)}
                  disabled={restoreArticleMutation.isPending}
                >
                  <ArrowUturnLeftIcon className="h-3.5 w-3.5 me-1" />
                  <FormattedMessage
                    id="admin.helpCenter.finder.restore2"
                    defaultMessage="Restore"
                  />
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Header sub-components
// ---------------------------------------------------------------------------

interface CategoryActionsDropdownProps {
  onEdit: () => void
  onDelete: () => void
}

function CategoryActionsDropdown({ onEdit, onDelete }: CategoryActionsDropdownProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline">
          <EllipsisHorizontalIcon className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onEdit}>
          <PencilIcon className="h-4 w-4 me-2" />
          <FormattedMessage
            id="admin.helpCenter.finder.editCategory"
            defaultMessage="Edit category"
          />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onDelete} className="text-destructive focus:text-destructive">
          <TrashIcon className="h-4 w-4 me-2" />
          <FormattedMessage
            id="admin.helpCenter.finder.deleteCategory"
            defaultMessage="Delete category"
          />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
