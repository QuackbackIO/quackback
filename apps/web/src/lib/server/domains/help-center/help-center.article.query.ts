import {
  db,
  helpCenterCategories,
  helpCenterArticles,
  eq,
  and,
  isNull,
  isNotNull,
  lte,
  lt,
  gt,
  or,
  desc,
  asc,
  sql,
  inArray,
} from '@/lib/server/db'
import type { KbArticleId, KbCategoryId, PrincipalId } from '@quackback/ids'
import { ANONYMOUS_ACTOR, type Actor } from '@/lib/server/policy/types'
import { checkCursorAnchor, type CursorPolicy } from '@/lib/server/pagination'
import type {
  HelpCenterArticleWithCategory,
  ListArticlesParams,
  ArticleListResult,
} from './help-center.types'
import {
  searchArticleIdsRanked,
  helpCenterVisibilityConditions,
  publicCategoryExistsCondition,
  RANKED_SEARCH_POOL,
  articleTextFilter,
} from './help-center-search.service'

import { loadAuthors } from '@/lib/server/domains/principals/principal-display'
export {
  listPublicArticlesForCategory,
  CATEGORY_ARTICLES_CAP,
  type PublicCategoryArticle,
  listPublicArticlesForCategories,
} from './help-center.category-articles.query'

/**
 * Who a list query serves. `team` (default) is the admin/MCP/REST surface:
 * drafts and private/gated categories included. `public` narrows to the
 * public help-center slice, with `viewer` driving the category segment gate
 * (defaults to ANONYMOUS_ACTOR — fail closed).
 */
export interface ArticleListScope {
  audience?: 'team' | 'public'
  /** Keyword search avoids provider calls for instant navigation. */
  searchMode?: 'hybrid' | 'keyword'
  viewer?: Actor
}

// ============================================================================
// Article Queries
// ============================================================================

// The list query intentionally excludes heavy columns (contentJson,
// embedding, searchVector) — the list UI only needs metadata + a short
// preview of `content`.
const LIST_COLUMNS = {
  id: true,
  urlId: true,
  categoryId: true,
  slug: true,
  title: true,
  description: true,
  locale: true,
  textRevision: true,
  position: true,
  content: true,
  principalId: true,
  segmentIds: true,
  publishedAt: true,
  viewCount: true,
  helpfulCount: true,
  notHelpfulCount: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} as const

export async function listArticles(
  params: ListArticlesParams & CursorPolicy,
  scope: ArticleListScope = {}
): Promise<ArticleListResult> {
  const {
    categoryId,
    status = 'all',
    search,
    cursor,
    limit = 20,
    showDeleted = false,
    sort = 'newest',
    languages,
    language,
  } = params
  const { audience = 'team', viewer = ANONYMOUS_ACTOR } = scope
  const now = new Date()

  // Text search rides the same hybrid ranking as the public help center
  // (keyword + semantic), with the caller's scope (team keeps drafts and
  // private categories; public narrows to the viewer's slice).
  // The trash view keeps the plain keyword filter below: soft-deleted rows
  // are excluded from ranking by design.
  const searchTerm = search?.trim()
  if (searchTerm && !showDeleted && !languages && scope.searchMode !== 'keyword') {
    return listArticlesRanked(searchTerm, {
      categoryId,
      status,
      cursor,
      limit,
      audience,
      viewer,
      strictCursor: params.strictCursor,
    })
  }

  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()

  const conditions = showDeleted
    ? [
        isNotNull(helpCenterArticles.deletedAt),
        sql`${helpCenterArticles.deletedAt} >= ${thirtyDaysAgo}`,
      ]
    : [isNull(helpCenterArticles.deletedAt)]

  if (categoryId) {
    conditions.push(eq(helpCenterArticles.categoryId, categoryId as KbCategoryId))
  }

  // Public scope: the parent category must be live, public, and admit the
  // viewer's segments (EXISTS form of the shared visibility owner — the
  // relational findMany below has no category join to hang it on).
  if (audience === 'public') {
    conditions.push(publicCategoryExistsCondition(viewer))
  }

  if (!showDeleted) {
    if (status === 'published') {
      conditions.push(isNotNull(helpCenterArticles.publishedAt))
      conditions.push(lte(helpCenterArticles.publishedAt, now))
    } else if (status === 'draft') {
      conditions.push(isNull(helpCenterArticles.publishedAt))
    }
  }

  if (languages) {
    const { articleLanguageFilter } = await import('./help-center-translation-list')
    conditions.push(await articleLanguageFilter(languages, language))
  }

  if (searchTerm) conditions.push(articleTextFilter(searchTerm))

  if (cursor) {
    const cursorEntry = await db.query.helpCenterArticles.findFirst({
      where: eq(helpCenterArticles.id, cursor as KbArticleId),
      // A JS Date truncates PostgreSQL microseconds and would skip the
      // remaining rows of an import created in the same transaction.
      columns: { id: true },
      extras: { cursorTime: sql<string>`${helpCenterArticles.createdAt}::text`.as('cursor_time') },
    })
    checkCursorAnchor(cursorEntry, params)
    if (cursorEntry) {
      const after = sort === 'oldest' ? gt : lt
      const boundary = sql`${cursorEntry.cursorTime}::timestamptz`
      conditions.push(
        or(
          after(helpCenterArticles.createdAt, boundary),
          and(
            eq(helpCenterArticles.createdAt, boundary),
            after(helpCenterArticles.id, cursorEntry.id)
          )
        )!
      )
    }
  }

  const orderByClause =
    sort === 'oldest'
      ? [asc(helpCenterArticles.createdAt), asc(helpCenterArticles.id)]
      : [desc(helpCenterArticles.createdAt), desc(helpCenterArticles.id)]

  const articles = await db.query.helpCenterArticles.findMany({
    where: and(...conditions),
    orderBy: orderByClause,
    limit: limit + 1,
    columns: LIST_COLUMNS,
  })

  const hasMore = articles.length > limit
  const items = hasMore ? articles.slice(0, limit) : articles
  const resolved = await resolveArticleRelations(items, audience)

  return {
    items: resolved,
    nextCursor: hasMore && items.length > 0 ? items[items.length - 1].id : null,
    hasMore,
  }
}

/**
 * Search branch of listArticles: rank ids with the shared hybrid scorer,
 * paginate by slicing the ranked pool after the cursor, then load rows and
 * restore rank order.
 */
async function listArticlesRanked(
  searchTerm: string,
  opts: CursorPolicy & {
    categoryId?: string
    status: 'draft' | 'published' | 'all'
    cursor?: string
    limit: number
    audience: 'team' | 'public'
    viewer: Actor
  }
): Promise<ArticleListResult> {
  const rankedIds = await searchArticleIdsRanked(searchTerm, {
    audience: opts.audience,
    viewer: opts.viewer,
    categoryId: opts.categoryId,
    status: opts.status,
    limit: RANKED_SEARCH_POOL,
  })

  let window = rankedIds
  if (opts.cursor) {
    const idx = window.indexOf(opts.cursor)
    checkCursorAnchor(idx >= 0, opts)
    window = idx >= 0 ? window.slice(idx + 1) : []
  }
  const pageIds = window.slice(0, opts.limit)
  const hasMore = window.length > opts.limit

  const rows =
    pageIds.length > 0
      ? await db.query.helpCenterArticles.findMany({
          where: inArray(helpCenterArticles.id, pageIds as KbArticleId[]),
          columns: LIST_COLUMNS,
        })
      : []

  const rowById = new Map(rows.map((r) => [r.id as string, r]))
  const ordered = pageIds.flatMap((id) => {
    const row = rowById.get(id)
    return row ? [row] : []
  })
  const resolved = await resolveArticleRelations(ordered, opts.audience)

  return {
    items: resolved,
    nextCursor: hasMore && pageIds.length > 0 ? pageIds[pageIds.length - 1] : null,
    hasMore,
  }
}

type ArticleListRow = Omit<HelpCenterArticleWithCategory, 'contentJson' | 'category' | 'author'>

/**
 * Batch resolve categories and authors for a page of article rows. For the
 * public help center an article an API key wrote shows the support team, or a
 * personal key's creator, never the key's own name (the customer view of
 * loadAuthors, from the same read); the team's lists keep the key's name.
 */
async function resolveArticleRelations(
  items: ArticleListRow[],
  audience: 'team' | 'public'
): Promise<HelpCenterArticleWithCategory[]> {
  const categoryIds = [...new Set(items.map((a) => a.categoryId))]
  const principalIds = [
    ...new Set(items.map((a) => a.principalId).filter(Boolean)),
  ] as PrincipalId[]

  const [categories, authors] = await Promise.all([
    categoryIds.length > 0
      ? db.query.helpCenterCategories.findMany({
          where: inArray(helpCenterCategories.id, categoryIds),
          columns: { id: true, urlId: true, slug: true, name: true },
        })
      : [],
    loadAuthors(principalIds, { forCustomer: audience === 'public' }),
  ])

  const categoryMap = new Map(categories.map((c) => [c.id, c]))

  return items.map((article) => {
    const cat = categoryMap.get(article.categoryId)
    const author = article.principalId ? authors.get(article.principalId) : null
    return {
      ...article,
      // contentJson is omitted from the list query for performance — consumers
      // that need the full JSON (e.g. article detail page) call getArticleById.
      contentJson: null,
      category: cat
        ? { id: cat.id as KbCategoryId, urlId: cat.urlId, slug: cat.slug, name: cat.name }
        : { id: article.categoryId as KbCategoryId, urlId: 0, slug: '', name: 'Unknown' },
      author: author?.displayName
        ? {
            id: author.principalId as PrincipalId,
            name: author.displayName,
            avatarUrl: author.avatarUrl,
          }
        : null,
    }
  })
}

export async function listPublicArticles(
  params: CursorPolicy & {
    categoryId?: string
    search?: string
    searchMode?: ArticleListScope['searchMode']
    cursor?: string
    limit?: number
  },
  viewer: Actor = ANONYMOUS_ACTOR
): Promise<ArticleListResult> {
  const { searchMode, ...filters } = params
  return listArticles(
    { ...filters, status: 'published' },
    { audience: 'public', viewer, searchMode }
  )
}

/**
 * Top published articles across all public categories, ranked by view count.
 * Powers the help-center homepage "Popular articles" list. Falls back to most
 * recently published on ties (e.g. a fresh install where every count is 0).
 */
export async function listPopularPublicArticles(limit: number, viewer: Actor = ANONYMOUS_ACTOR) {
  return db
    .select({
      id: helpCenterArticles.id,
      urlId: helpCenterArticles.urlId,
      slug: helpCenterArticles.slug,
      title: helpCenterArticles.title,
      categorySlug: helpCenterCategories.slug,
      categoryName: helpCenterCategories.name,
    })
    .from(helpCenterArticles)
    .innerJoin(helpCenterCategories, eq(helpCenterCategories.id, helpCenterArticles.categoryId))
    .where(and(...helpCenterVisibilityConditions('public', viewer)))
    .orderBy(desc(helpCenterArticles.viewCount), desc(helpCenterArticles.publishedAt))
    .limit(limit)
}
