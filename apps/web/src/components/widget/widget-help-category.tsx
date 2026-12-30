import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FormattedMessage, useIntl } from 'react-intl'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ChevronRightIcon } from '@heroicons/react/24/solid'
import { CategoryIcon } from '@/components/help-center/category-icon'
import { getChildCategories } from '@/components/help-center/help-center-utils'
import { WidgetHelpArticleListSkeleton } from './widget-skeletons'
import {
  shouldLeaveUnavailableHelpCategory,
  widgetHelpCategoriesQuery,
  widgetHelpCategoryArticlesQuery,
} from './widget-help-query'
import { useWidgetAuth } from './widget-auth-provider'
import { contentLangProps } from '@/lib/shared/i18n'

interface WidgetHelpCategoryProps {
  categoryId: string
  categoryName: string
  categoryIcon: string | null
  onArticleSelect: (articleSlug: string) => void
  /** A subcategory was picked from this collection. */
  onCategorySelect?: (categoryId: string, categoryName: string, categoryIcon: string | null) => void
  /** Identity change dropped this collection — return to Help. */
  onCategoryUnavailable?: () => void
}

export function WidgetHelpCategory({
  categoryId,
  categoryName,
  categoryIcon,
  onArticleSelect,
  onCategorySelect,
  onCategoryUnavailable,
}: WidgetHelpCategoryProps) {
  const { locale } = useIntl()
  const { sessionVersion } = useWidgetAuth()
  const articlesQuery = useQuery(
    widgetHelpCategoryArticlesQuery(categoryId, sessionVersion, locale)
  )
  // The collection list already has every category's description and icon;
  // read them from that cache so the header carries context (and an icon even
  // when we arrived from an article's eyebrow, which only knows id + name).
  const categoriesQuery = useQuery(widgetHelpCategoriesQuery(sessionVersion, locale))
  const category = categoriesQuery.data?.find((c) => c.id === categoryId)
  // Same list the help center's collection page draws its sections from:
  // direct children only, already sorted and limited to ones with articles.
  const subcategories = categoriesQuery.data
    ? getChildCategories(categoriesQuery.data, categoryId)
    : []

  useEffect(() => {
    if (!onCategoryUnavailable || !categoriesQuery.isSuccess) return
    if (!shouldLeaveUnavailableHelpCategory(categoryId, categoriesQuery.data, sessionVersion)) {
      return
    }
    onCategoryUnavailable()
  }, [
    categoriesQuery.data,
    categoriesQuery.isSuccess,
    categoryId,
    onCategoryUnavailable,
    sessionVersion,
  ])
  const icon = categoryIcon ?? category?.icon ?? null
  // With subcategories the collection's own articles are only part of it;
  // the list's count covers the whole subtree.
  const articleCount =
    subcategories.length > 0
      ? category?.articleCount
      : (articlesQuery.data?.length ?? category?.articleCount)
  const hasArticles = !!articlesQuery.data && articlesQuery.data.length > 0

  return (
    <div className="flex flex-col h-full">
      {/* Category header */}
      <div className="px-3 pt-2 pb-2 shrink-0 border-b border-border/30">
        <div className="flex items-center gap-2">
          {icon && <CategoryIcon icon={icon} className="w-5 h-5 shrink-0" />}
          <h3 className="text-sm font-semibold text-foreground min-w-0 flex-1 truncate">
            {categoryName}
          </h3>
          {articleCount !== undefined && (
            <span className="shrink-0 text-[11px] text-muted-foreground/60 tabular-nums">
              <FormattedMessage
                id="widget.help.articleCount"
                defaultMessage="{count, plural, one {# article} other {# articles}}"
                values={{ count: articleCount }}
              />
            </span>
          )}
        </div>
        {category?.description && (
          <p className="mt-1 text-xs text-muted-foreground/70 line-clamp-2 leading-relaxed">
            {category.description}
          </p>
        )}
      </div>

      <ScrollArea scrollBarClassName="w-1.5" className="flex-1 min-h-0 h-full">
        <div className="px-3 pt-1 pb-3">
          {subcategories.length > 0 && (
            <ul className={hasArticles ? 'mb-1 pb-1 border-b border-border/30' : undefined}>
              {subcategories.map((sub) => (
                <li key={sub.id}>
                  <button
                    type="button"
                    onClick={() => onCategorySelect?.(sub.id, sub.name, sub.icon)}
                    className="w-full text-start flex items-center gap-2.5 rounded-lg hover:bg-muted/30 transition-colors px-2.5 py-2.5 cursor-pointer group"
                  >
                    <CategoryIcon icon={sub.icon} className="w-5 h-5 shrink-0" />
                    <div className="flex-1 min-w-0">
                      <h3
                        {...contentLangProps(sub.locale)}
                        className="text-sm font-medium text-foreground line-clamp-1 leading-snug"
                      >
                        {sub.name}
                      </h3>
                      <p className="text-[11px] text-muted-foreground/60 mt-0.5 tabular-nums">
                        <FormattedMessage
                          id="widget.help.articleCount"
                          defaultMessage="{count, plural, one {# article} other {# articles}}"
                          values={{ count: sub.articleCount }}
                        />
                      </p>
                    </div>
                    <ChevronRightIcon className="w-3.5 h-3.5 text-muted-foreground/40 group-hover:text-muted-foreground/70 shrink-0 transition-colors rtl:rotate-180" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {articlesQuery.isLoading && <WidgetHelpArticleListSkeleton />}

          {!articlesQuery.isLoading && !hasArticles && subcategories.length === 0 && (
            <div className="flex flex-col items-center justify-center py-8 text-center px-4">
              <p className="text-sm font-medium text-muted-foreground/70">
                <FormattedMessage
                  id="widget.help.noArticlesInCategory"
                  defaultMessage="No articles in this category"
                />
              </p>
            </div>
          )}

          {!articlesQuery.isLoading && articlesQuery.data && articlesQuery.data.length > 0 && (
            <div className="space-y-0.5">
              {articlesQuery.data.map((article) => (
                <button
                  key={article.id}
                  type="button"
                  onClick={() => onArticleSelect(article.slug)}
                  className="w-full text-start flex items-center gap-2 rounded-lg hover:bg-muted/30 transition-colors px-2.5 py-2.5 cursor-pointer group"
                >
                  <div className="flex-1 min-w-0">
                    <h3
                      {...contentLangProps(article.locale)}
                      className="text-sm font-medium text-foreground line-clamp-2 leading-snug"
                    >
                      {article.title}
                    </h3>
                    {article.description && (
                      <p
                        {...contentLangProps(article.locale)}
                        className="text-xs text-muted-foreground/70 mt-0.5 line-clamp-2 leading-relaxed"
                      >
                        {article.description}
                      </p>
                    )}
                  </div>
                  <ChevronRightIcon className="rtl:-scale-x-100 w-3.5 h-3.5 text-muted-foreground/40 group-hover:text-muted-foreground/70 shrink-0 transition-colors" />
                </button>
              ))}
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  )
}
