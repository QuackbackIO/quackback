import { useIntl, type MessageDescriptor } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { BookOpenIcon, ChartBarIcon, TrashIcon } from '@heroicons/react/16/solid'
import { PaneAddButton } from '@/components/shared/pane-add-button'
import { FilterSection } from '@/components/shared/filter-section'
import { FilterList } from '@/components/admin/feedback/single-select-filter-list'
import { HelpCenterCategoryTree, type CategoryActions } from './help-center-category-tree'
import { helpCenterQueries } from '@/lib/client/queries/help-center'
import type { HelpCenterStatusFilter } from './use-help-center-filters'
import type { KbCategoryId } from '@quackback/ids'
import { LanguageDot } from './article-language-bar'
import type { ArticleLanguageFilter } from '@/lib/shared/schemas/help-center'

interface HelpCenterFiltersProps {
  status: HelpCenterStatusFilter
  onStatusChange: (status: HelpCenterStatusFilter) => void
  selectedCategoryId: string | undefined
  onSelectCategory: (id: KbCategoryId | null) => void
  categoryActions: CategoryActions
  showDeleted?: boolean
  onShowDeletedChange?: (showDeleted: boolean | undefined) => void
  showPerformance?: boolean
  onShowPerformanceChange?: (showPerformance: boolean | undefined) => void
  /** Shown when the help center has more than one language. */
  languages?: ArticleLanguageFilter
  onLanguagesChange?: (languages: ArticleLanguageFilter | undefined) => void
}

const ARTICLE_STATUSES: Array<{
  id: HelpCenterStatusFilter
  name: MessageDescriptor
  color?: string
}> = [
  { id: 'all', name: { id: 'admin.helpCenter.filters.all', defaultMessage: 'All' } },
  {
    id: 'draft',
    name: { id: 'admin.helpCenter.filters.draft', defaultMessage: 'Draft' },
    color: '#6b7280',
  },
  {
    id: 'published',
    name: { id: 'admin.helpCenter.filters.published', defaultMessage: 'Published' },
    color: '#22c55e',
  },
]

export function HelpCenterFiltersPanel({
  status,
  onStatusChange,
  selectedCategoryId,
  onSelectCategory,
  categoryActions,
  showDeleted,
  onShowDeletedChange,
  showPerformance,
  onShowPerformanceChange,
  languages,
  onLanguagesChange,
}: HelpCenterFiltersProps) {
  const intl = useIntl()
  const { data: categories = [] } = useQuery(helpCenterQueries.categories())

  return (
    <div className="space-y-0">
      <FilterSection
        title={intl.formatMessage({
          id: 'admin.helpCenter.filters.status',
          defaultMessage: 'Status',
        })}
      >
        <FilterList
          items={ARTICLE_STATUSES.map((item) => ({ ...item, name: intl.formatMessage(item.name) }))}
          selectedIds={[status]}
          onSelect={(id) => onStatusChange(id as HelpCenterStatusFilter)}
          renderItem={(item) => (
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
                {item.color ? (
                  <span className="size-2.5 rounded-full" style={{ backgroundColor: item.color }} />
                ) : (
                  <BookOpenIcon className="size-4" />
                )}
              </span>
              <span className="truncate">{item.name}</span>
            </span>
          )}
        />
      </FilterSection>

      <FilterSection
        title={intl.formatMessage({
          id: 'admin.helpCenter.filters.categories',
          defaultMessage: 'Categories',
        })}
        action={
          <PaneAddButton
            label={intl.formatMessage({
              id: 'admin.helpCenter.filters.newCategory',
              defaultMessage: 'New category',
            })}
            onClick={() => categoryActions.onNew(null)}
          />
        }
      >
        <HelpCenterCategoryTree
          categories={categories}
          selectedId={selectedCategoryId}
          onNavigate={onSelectCategory}
          actions={categoryActions}
        />
      </FilterSection>

      {onLanguagesChange ? (
        <FilterSection
          title={intl.formatMessage({
            id: 'admin.helpCenter.filters.languages',
            defaultMessage: 'Languages',
          })}
        >
          <FilterList
            items={[
              {
                id: 'to_review',
                name: intl.formatMessage({
                  id: 'admin.helpCenter.filters.toReview',
                  defaultMessage: 'To review',
                }),
                color: '#f59e0b',
              },
              {
                id: 'missing',
                name: intl.formatMessage({
                  id: 'admin.helpCenter.filters.missingLanguage',
                  defaultMessage: 'Missing a language',
                }),
                color: undefined,
              },
            ]}
            selectedIds={languages ? [languages] : []}
            onSelect={(id) =>
              onLanguagesChange(languages === id ? undefined : (id as ArticleLanguageFilter))
            }
            renderItem={(item) => (
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span
                  className="flex size-4 shrink-0 items-center justify-center"
                  aria-hidden="true"
                >
                  <LanguageDot
                    state={item.id === 'missing' ? 'missing' : 'needs_update'}
                    className="size-2.5"
                  />
                </span>
                <span className="truncate">{item.name}</span>
              </span>
            )}
          />
        </FilterSection>
      ) : null}

      <FilterSection
        title={intl.formatMessage({
          id: 'admin.helpCenter.filters.other',
          defaultMessage: 'Other',
        })}
      >
        <FilterList
          items={[
            {
              id: 'performance',
              name: intl.formatMessage({
                id: 'admin.helpCenter.filters.performance',
                defaultMessage: 'Article performance',
              }),
              icon: ChartBarIcon,
            },
            {
              id: 'deleted',
              name: intl.formatMessage({
                id: 'admin.helpCenter.filters.deletedItems',
                defaultMessage: 'Deleted items',
              }),
              icon: TrashIcon,
            },
          ]}
          selectedIds={[
            ...(showPerformance ? ['performance'] : []),
            ...(showDeleted ? ['deleted'] : []),
          ]}
          onSelect={(id) => {
            if (id === 'deleted') {
              onShowDeletedChange?.(!showDeleted || undefined)
            } else {
              onShowPerformanceChange?.(!showPerformance || undefined)
            }
          }}
        />
      </FilterSection>
    </div>
  )
}
