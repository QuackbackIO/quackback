/**
 * The languages of articles in the admin list: one state per language for
 * each article, and the "Languages" filter.
 */
import {
  db,
  and,
  count,
  eq,
  inArray,
  isNull,
  helpCenterArticleTranslations,
  helpCenterArticles,
  sql,
} from '@/lib/server/db'
import type { SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { ArticleLanguageFilter } from '@/lib/shared/schemas/help-center'

/** One language of an article in the list. */
export type ArticleLanguageState = 'published' | 'draft' | 'needs_update' | 'missing'

export interface ArticleLanguageSummary {
  locale: string
  state: ArticleLanguageState
}

/**
 * A translation waits for a person: it is a draft, its article has changed
 * since it was made, or an AI update of it has not been published. The
 * translation is the table aliased `kt`, written raw, so the article's
 * columns can be remapped (see `articleLanguageFilterCondition`).
 */
export function translationToReview(): SQL {
  const a = helpCenterArticles
  return sql`(kt.locale <> ${a.locale} AND (
    kt.status = 'draft'
    OR kt.source_revision < ${a.textRevision}
    OR kt.pending_title IS NOT NULL
  ))`
}

/** How many translations wait for a review, by language. */
export async function countTranslationsToReview(): Promise<Map<string, number>> {
  const kt = alias(helpCenterArticleTranslations, 'kt')
  const rows = await db
    .select({ locale: kt.locale, waiting: count() })
    .from(kt)
    .innerJoin(helpCenterArticles, eq(helpCenterArticles.id, kt.articleId))
    .where(and(isNull(helpCenterArticles.deletedAt), translationToReview()))
    .groupBy(kt.locale)
  return new Map(rows.map(({ locale, waiting }) => [locale, waiting]))
}

/**
 * For each article, the state of each help center language other than its
 * own: missing, needs update (behind its article, or an AI update waiting),
 * else its publish state.
 */
export async function listArticleLanguageSummaries(
  articles: ReadonlyArray<{ id: string; locale: string; textRevision: number }>,
  locales: readonly string[]
): Promise<Map<string, ArticleLanguageSummary[]>> {
  const result = new Map<string, ArticleLanguageSummary[]>()
  if (articles.length === 0 || locales.length === 0) return result
  const t = helpCenterArticleTranslations
  const rows = await db
    .select({
      articleId: t.articleId,
      locale: t.locale,
      status: t.status,
      sourceRevision: t.sourceRevision,
      pending: sql<boolean>`${t.pendingTitle} IS NOT NULL`,
    })
    .from(t)
    .where(
      and(
        inArray(
          t.articleId,
          articles.map((a) => a.id as never)
        ),
        inArray(t.locale, [...locales])
      )
    )
  const byKey = new Map(rows.map((r) => [`${r.articleId}:${r.locale}`, r]))
  for (const article of articles) {
    result.set(
      article.id,
      locales
        .filter((locale) => locale !== article.locale)
        .map((locale) => {
          const row = byKey.get(`${article.id}:${locale}`)
          if (!row) return { locale, state: 'missing' as const }
          if (row.pending || row.sourceRevision < article.textRevision) {
            return { locale, state: 'needs_update' as const }
          }
          return { locale, state: row.status }
        })
    )
  }
  return result
}

/**
 * The list condition for the "Languages" filter, over the help center's
 * languages. Used inside the relational query builder, which remaps every
 * column object onto the article alias, so the inner table's columns are
 * written raw and only the article's are column objects.
 */
function articleLanguageFilterCondition(
  filter: ArticleLanguageFilter,
  locales: readonly string[]
): SQL {
  if (locales.length === 0) return sql`false`
  const a = helpCenterArticles
  const list = sql.join(
    locales.map((l) => sql`${l}`),
    sql`, `
  )
  if (filter === 'to_review') {
    return sql`EXISTS (
      SELECT 1 FROM kb_article_translations kt
      WHERE kt.article_id = ${a.id}
        AND kt.locale IN (${list})
        AND ${translationToReview()}
    )`
  }
  return sql`EXISTS (
    SELECT 1 FROM unnest(ARRAY[${list}]::text[]) AS l(locale)
    WHERE l.locale <> ${a.locale}
      AND NOT EXISTS (
        SELECT 1 FROM kb_article_translations kt
        WHERE kt.article_id = ${a.id} AND kt.locale = l.locale
      )
  )`
}

/** The "Languages" filter over the help center's languages, or the one named. */
export async function articleLanguageFilter(
  filter: ArticleLanguageFilter,
  language?: string
): Promise<SQL> {
  if (language) return articleLanguageFilterCondition(filter, [language])
  const { getHelpCenterConfig } = await import('@/lib/server/domains/settings/settings.service')
  const { locales } = await getHelpCenterConfig()
  return articleLanguageFilterCondition(filter, [locales.default, ...locales.additional])
}
