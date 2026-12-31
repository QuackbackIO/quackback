import {
  db,
  helpCenterCategories,
  helpCenterArticles,
  principal,
  user,
  eq,
  and,
  asc,
  sql,
  inArray,
} from '@/lib/server/db'
import type { KbCategoryId } from '@quackback/ids'
import { ANONYMOUS_ACTOR, type Actor } from '@/lib/server/policy/types'
import { helpCenterVisibilityConditions } from './help-center-search.service'
import { AUTHOR_IS_API_KEY, withPublicArticleAuthors } from './help-center.article-authors'
import { resolveUserAvatarUrl } from '@/lib/server/domains/principals/principal-display'

/**
 * What a collection page shows of each article. One shape for the single and
 * the batched read, aliased so it also works as a subquery's columns.
 */
const publicCategoryArticleColumns = {
  id: helpCenterArticles.id,
  urlId: helpCenterArticles.urlId,
  slug: helpCenterArticles.slug,
  title: helpCenterArticles.title,
  description: helpCenterArticles.description,
  locale: helpCenterArticles.locale,
  position: helpCenterArticles.position,
  publishedAt: helpCenterArticles.publishedAt,
  readingTimeMinutes:
    sql<number>`GREATEST(1, ROUND(length(${helpCenterArticles.content}) / 1200.0))`.as(
      'reading_time_minutes'
    ),
  authorName: principal.displayName,
  authorAvatarUrl: principal.avatarUrl,
  authorAvatarKey: principal.avatarKey,
  authorUserImage: user.image,
  authorUserImageKey: user.imageKey,
  authorPrincipalId: helpCenterArticles.principalId,
  authorIsApiKey: AUTHOR_IS_API_KEY.as('author_is_api_key'),
}

// A view updates the article row. Keep tied neighbours stable across reads
// and use the same order to choose which articles fit in a collection.
const categoryArticleOrder = sql`
  ${helpCenterArticles.position} ASC,
  ${helpCenterArticles.publishedAt} ASC,
  ${helpCenterArticles.urlId} ASC
`

export async function listPublicArticlesForCategory(
  categoryId: string,
  viewer: Actor = ANONYMOUS_ACTOR
) {
  // Join category so the shared public predicate can enforce isPublic +
  // non-deleted on the category side too. Without the join, an admin
  // marking a category private only hid it from the public nav; direct
  // category-id article lookups still returned the children.
  const rows = await db
    .select(publicCategoryArticleColumns)
    .from(helpCenterArticles)
    .innerJoin(helpCenterCategories, eq(helpCenterCategories.id, helpCenterArticles.categoryId))
    .leftJoin(principal, eq(principal.id, helpCenterArticles.principalId))
    .leftJoin(user, eq(user.id, principal.userId))
    .where(
      and(
        eq(helpCenterArticles.categoryId, categoryId as KbCategoryId),
        ...helpCenterVisibilityConditions('public', viewer)
      )
    )
    .orderBy(categoryArticleOrder)

  return withPublicArticleAuthors(
    rows.map(
      ({ authorAvatarKey, authorUserImage, authorUserImageKey, authorAvatarUrl, ...rest }) => ({
        ...rest,
        authorAvatarUrl: resolveUserAvatarUrl({
          userImage: authorUserImage,
          userImageKey: authorUserImageKey,
          principalAvatarUrl: authorAvatarUrl,
          principalAvatarKey: authorAvatarKey,
        }),
      })
    )
  )
}

/** Per-category cap for the batched category-articles load. Category pages
 *  render a bounded list, so this keeps a pathological category from dragging
 *  the whole page down. */
export const CATEGORY_ARTICLES_CAP = 200

/** One article row as returned by {@link listPublicArticlesForCategory}. */
export type PublicCategoryArticle = Awaited<
  ReturnType<typeof listPublicArticlesForCategory>
>[number]

/**
 * Batched multi-category variant of {@link listPublicArticlesForCategory}:
 * loads the published, publicly-visible articles for every given category in a
 * single query and returns them grouped by category id, each list ordered as
 * the category page expects (position, publish time, then public ID) and capped at
 * {@link CATEGORY_ARTICLES_CAP}. Collapses the previous one-RPC-per-subcategory
 * waterfall on the help-center category page.
 */
export async function listPublicArticlesForCategories(
  categoryIds: string[],
  viewer: Actor = ANONYMOUS_ACTOR
): Promise<Map<string, PublicCategoryArticle[]>> {
  const grouped = new Map<string, PublicCategoryArticle[]>()
  if (categoryIds.length === 0) return grouped

  // Rank within each category by the page's ordering, then keep only the first
  // CATEGORY_ARTICLES_CAP per category. Same select shape + visibility gate as
  // the single-category query so both stay in lockstep.
  const ranked = db
    .select({
      categoryId: helpCenterArticles.categoryId,
      ...publicCategoryArticleColumns,
      rn: sql<number>`ROW_NUMBER() OVER (
        PARTITION BY ${helpCenterArticles.categoryId}
        ORDER BY ${categoryArticleOrder}
      )`.as('rn'),
    })
    .from(helpCenterArticles)
    .innerJoin(helpCenterCategories, eq(helpCenterCategories.id, helpCenterArticles.categoryId))
    .leftJoin(principal, eq(principal.id, helpCenterArticles.principalId))
    .leftJoin(user, eq(user.id, principal.userId))
    .where(
      and(
        inArray(helpCenterArticles.categoryId, categoryIds as KbCategoryId[]),
        ...helpCenterVisibilityConditions('public', viewer)
      )
    )
    .as('ranked')

  const rows = await db
    .select({
      categoryId: ranked.categoryId,
      id: ranked.id,
      urlId: ranked.urlId,
      slug: ranked.slug,
      title: ranked.title,
      description: ranked.description,
      locale: ranked.locale,
      position: ranked.position,
      publishedAt: ranked.publishedAt,
      readingTimeMinutes: ranked.readingTimeMinutes,
      authorName: ranked.authorName,
      authorAvatarUrl: ranked.authorAvatarUrl,
      authorAvatarKey: ranked.authorAvatarKey,
      authorUserImage: ranked.authorUserImage,
      authorUserImageKey: ranked.authorUserImageKey,
      authorPrincipalId: ranked.authorPrincipalId,
      authorIsApiKey: ranked.authorIsApiKey,
    })
    .from(ranked)
    .where(sql`${ranked.rn} <= ${CATEGORY_ARTICLES_CAP}`)
    .orderBy(asc(ranked.categoryId), asc(ranked.rn))

  const shown = await withPublicArticleAuthors(
    rows.map(({ authorAvatarKey, authorUserImage, authorUserImageKey, ...article }) => ({
      ...article,
      authorAvatarUrl: resolveUserAvatarUrl({
        userImage: authorUserImage,
        userImageKey: authorUserImageKey,
        principalAvatarUrl: article.authorAvatarUrl,
        principalAvatarKey: authorAvatarKey,
      }),
    }))
  )
  for (const { categoryId, ...article } of shown) {
    if (!categoryId) continue
    const list = grouped.get(categoryId) ?? []
    list.push(article as PublicCategoryArticle)
    grouped.set(categoryId, list)
  }
  return grouped
}
