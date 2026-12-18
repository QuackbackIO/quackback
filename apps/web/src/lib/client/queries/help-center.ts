/**
 * Help Center Queries
 *
 * Query key factories and query options for help center data.
 */

import type { ArticleLanguageFilter } from '@/lib/shared/schemas/help-center'
import { queryOptions, infiniteQueryOptions, keepPreviousData } from '@tanstack/react-query'
import type { KbArticleId } from '@quackback/ids'
import { canonicalArticleTypeId } from '@/lib/shared/widget/article-ref'
import {
  listCategoriesFn,
  listPublicCategoriesFn,
  listArticlesFn,
  listArticlePerformanceFn,
  listSearchTermsFn,
  listPublicArticlesFn,
  listPublicArticlesForCategoryFn,
  getArticleFn,
  getPublicArticleBySlugFn,
  listArticleFeedbackReasonsFn,
} from '@/lib/server/functions/help-center'

const STALE_TIME_SHORT = 30 * 1000
const STALE_TIME_MEDIUM = 60 * 1000

export const helpCenterKeys = {
  all: ['help-center'] as const,
  categories: () => [...helpCenterKeys.all, 'categories'] as const,
  categoriesList: (options: { showDeleted?: boolean } = {}) =>
    [...helpCenterKeys.categories(), options] as const,
  publicCategories: () => [...helpCenterKeys.all, 'public-categories'] as const,
  articles: () => [...helpCenterKeys.all, 'articles'] as const,
  articleLists: () => [...helpCenterKeys.articles(), 'list'] as const,
  articleList: (filters: {
    categoryId?: string
    status?: string
    sort?: string
    showDeleted?: boolean
  }) => [...helpCenterKeys.articleLists(), filters] as const,
  articlePerformance: () => [...helpCenterKeys.articles(), 'performance'] as const,
  searchTerms: () => [...helpCenterKeys.all, 'search-terms'] as const,
  articleDetails: () => [...helpCenterKeys.articles(), 'detail'] as const,
  articleDetail: (id: KbArticleId) =>
    [...helpCenterKeys.articleDetails(), canonicalArticleTypeId(id) ?? id] as const,
  /** The editor's language bar for one article: each language's state. */
  articleLanguages: (id: string) =>
    [...helpCenterKeys.all, 'article-languages', canonicalArticleTypeId(id) ?? id] as const,
  articleFeedbackReasons: (id: KbArticleId) =>
    [...helpCenterKeys.articleDetail(id), 'feedback-reasons'] as const,
  public: () => [...helpCenterKeys.all, 'public'] as const,
  publicArticleList: (categoryId?: string) =>
    [...helpCenterKeys.public(), 'list', categoryId] as const,
  publicArticleDetail: (slug: string) => [...helpCenterKeys.public(), 'detail', slug] as const,
}

// ============================================================================
// Admin Queries
// ============================================================================

export const helpCenterQueries = {
  categories: (options: { showDeleted?: boolean } = {}) =>
    queryOptions({
      queryKey: helpCenterKeys.categoriesList(options),
      queryFn: () => listCategoriesFn({ data: { showDeleted: options.showDeleted } }),
      staleTime: STALE_TIME_SHORT,
    }),

  articleList: (params: {
    categoryId?: string
    status?: 'draft' | 'published' | 'all'
    search?: string
    sort?: 'newest' | 'oldest'
    showDeleted?: boolean
    languages?: ArticleLanguageFilter
    language?: string
  }) =>
    infiniteQueryOptions({
      queryKey: helpCenterKeys.articleList(params),
      queryFn: ({ pageParam }) =>
        listArticlesFn({
          data: {
            categoryId: params.categoryId,
            status: params.status,
            search: params.search,
            sort: params.sort,
            cursor: pageParam,
            limit: 20,
            showDeleted: params.showDeleted,
            languages: params.languages,
            language: params.language,
          },
        }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
      // NOTE (QC-2): no `maxPages` — one-directional keyset cursor, no reverse
      // cursor available server-side (see help-center.article.query.ts).
      staleTime: STALE_TIME_SHORT,
      placeholderData: keepPreviousData,
    }),

  articlePerformance: () =>
    queryOptions({
      queryKey: helpCenterKeys.articlePerformance(),
      queryFn: () => listArticlePerformanceFn({ data: {} }),
      staleTime: STALE_TIME_MEDIUM,
    }),

  searchTerms: () =>
    queryOptions({
      queryKey: helpCenterKeys.searchTerms(),
      queryFn: () => listSearchTermsFn({ data: {} }),
      staleTime: STALE_TIME_MEDIUM,
    }),

  articleDetail: (id: KbArticleId) =>
    queryOptions({
      queryKey: helpCenterKeys.articleDetail(id),
      queryFn: () => getArticleFn({ data: { id } }),
      staleTime: STALE_TIME_MEDIUM,
    }),

  articleFeedbackReasons: (id: KbArticleId) =>
    queryOptions({
      queryKey: helpCenterKeys.articleFeedbackReasons(id),
      queryFn: () => listArticleFeedbackReasonsFn({ data: { articleId: id } }),
      staleTime: STALE_TIME_MEDIUM,
    }),
}

// ============================================================================
// Public Queries
// ============================================================================

export const publicHelpCenterQueries = {
  categories: () =>
    queryOptions({
      queryKey: helpCenterKeys.publicCategories(),
      queryFn: () => listPublicCategoriesFn({ data: {} }),
      staleTime: STALE_TIME_MEDIUM,
    }),

  articleList: (categoryId?: string) =>
    infiniteQueryOptions({
      queryKey: helpCenterKeys.publicArticleList(categoryId),
      queryFn: ({ pageParam }) =>
        listPublicArticlesFn({
          data: {
            categoryId,
            cursor: pageParam,
            limit: 20,
          },
        }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
      staleTime: STALE_TIME_MEDIUM,
    }),

  articleBySlug: (slug: string) =>
    queryOptions({
      queryKey: helpCenterKeys.publicArticleDetail(slug),
      queryFn: () => getPublicArticleBySlugFn({ data: { slug } }),
      staleTime: STALE_TIME_MEDIUM,
    }),

  articlesForCategory: (categoryId: string) =>
    queryOptions({
      queryKey: [...helpCenterKeys.public(), 'category-articles', categoryId] as const,
      queryFn: () => listPublicArticlesForCategoryFn({ data: { categoryId } }),
      staleTime: STALE_TIME_MEDIUM,
    }),
}
