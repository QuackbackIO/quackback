/**
 * Help Center Hybrid Search Service
 *
 * Combines tsvector keyword search with pgvector semantic search
 * for improved article discovery. Falls back to keyword-only search
 * when embedding generation is unavailable.
 * A question's Chinese, Japanese, Thai or Korean words also match as substrings
 * (see help-center-unspaced-match.ts).
 */

import {
  db,
  helpCenterArticles,
  helpCenterCategories,
  helpCenterArticleTranslations,
  helpCenterCategoryTranslations,
  and,
  eq,
  isNull,
  isNotNull,
  lte,
  ne,
  sql,
  regconfigForLocale,
  localeRegconfigCaseSql,
} from '@/lib/server/db'
import type { AnyColumn, SQL } from 'drizzle-orm'
import { DEFAULT_LOCALE } from '@/lib/shared/i18n'
import { closestOfferedLocale } from '@/lib/shared/help-center-url'
import { ANONYMOUS_ACTOR, type Actor } from '@/lib/server/policy/types'
import { segmentGateFilter } from '@/lib/server/policy/segment-gate'
import { generateKbQueryEmbedding } from './help-center-embedding.service'
import { logSearchQuery } from './help-center.search-analytics'
import {
  articleUnspacedScore,
  keywordHitConditions,
  byScore,
  orUnspacedHit,
  unspacedWordScore,
  withUnspacedScore,
} from './help-center-unspaced-match'
import { substringPatterns, textFilterByRowLocale } from './help-center-keyword-match'
import { searchVectorMatches, searchVectorOf } from './help-center-search-vector'

export const KEYWORD_WEIGHT = 0.4
export const SEMANTIC_WEIGHT = 0.6

/**
 * Cosine-similarity floor for semantic matches: rows below it are simply absent
 * from results. Shared with the assistant's retrieval module so search and AI
 * answers agree on what "relevant" means. Tuned for text-embedding-3-small,
 * whose clearly-relevant matches sit around 0.4+ and unrelated ones below 0.3;
 * the earlier 0.5 cut valid matches (e.g. paraphrased questions) while adding no
 * precision. Stays above RELATED_SIMILARITY_FLOOR so near-misses can still be
 * suggested on a no-answer.
 */
export const SEMANTIC_SIMILARITY_FLOOR = 0.35

/**
 * ts_rank floor for keyword matches. OR-of-terms matching (see {@link orTermsTsQuery})
 * trades AND's precision for recall, so a lone incidental term ("password" in an
 * unrelated query) would otherwise linger; this floor drops those weak matches so
 * an empty keyword result still means "nothing relevant". Tuned empirically.
 */
export const KEYWORD_RANK_FLOOR = 0.3

/**
 * Corpus-specific stopwords: the product's own name appears in nearly every
 * article, so as a query term it is pure noise that inflates the keyword score
 * of unrelated articles. Dropped before building the tsquery.
 */
const CORPUS_STOPWORDS = new Set(['quackback'])

/**
 * Build an OR-of-terms tsquery. websearch_to_tsquery ANDs every term by default,
 * so one extra word a natural-language question carries that the article lacks
 * ("How do I *actually*…") drops the whole match. Joining terms with websearch's
 * "or" operator matches on ANY term and lets ts_rank reward articles that hit
 * more of them. English stopwords, stemming, and punctuation are handled by
 * websearch; an empty query yields a match-nothing tsquery.
 */
export function orTermsTsQuery(query: string) {
  return sql`websearch_to_tsquery('english', ${orTermsText(query)})`
}

function orTermsText(query: string): string {
  return query
    .trim()
    .split(/\s+/)
    .filter((w) => w && !CORPUS_STOPWORDS.has(w.toLowerCase().replace(/[^a-z0-9]/g, '')))
    .join(' or ')
}

/**
 * {@link orTermsTsQuery} for main-language help center articles: each row is
 * matched with its own language's text-search config, the one its
 * search_vector_v2 was built with (kb_articles.locale, the workspace's main
 * language). The query must run against `kb_articles` unaliased.
 */
export function orTermsTsQueryForArticles(query: string) {
  const regconfig = sql.raw(localeRegconfigCaseSql('"kb_articles"."locale"'))
  return sql`websearch_to_tsquery(${regconfig}, ${orTermsText(query)})`
}

/**
 * The text-search config of each row's language column `locale`, as SQL.
 * Takes the column itself, so it also works where a query aliases the table.
 */
export function regconfigByLocale(locale: SQL | AnyColumn): SQL {
  const [head, tail] = localeRegconfigCaseSql('\u0000').split('\u0000')
  return sql`${sql.raw(head!)}${locale}${sql.raw(tail!)}`
}

/** The search as written (websearch syntax, every word required), each row in its own language. */
export function websearchTsQueryByLocale(locale: SQL | AnyColumn, search: string) {
  return sql`websearch_to_tsquery(${regconfigByLocale(locale)}, ${search})`
}

/**
 * A plain text filter (no score) over main-language articles, each in its
 * own language: its search vector, or a substring for a language without
 * spaces between words. An id subquery, so it also works where a query
 * aliases the table (the relational `findMany`): the vector read names the
 * table itself.
 */
export function articleTextFilter(search: string): SQL {
  const matching = db
    .select({ id: helpCenterArticles.id })
    .from(helpCenterArticles)
    .where(
      textFilterByRowLocale({
        locale: helpCenterArticles.locale,
        title: helpCenterArticles.title,
        content: helpCenterArticles.content,
        vectorMatch: searchVectorMatches(
          helpCenterArticles,
          websearchTsQueryByLocale(helpCenterArticles.locale, search)
        ),
        patterns: substringPatterns(search),
      })
    )
  return sql`${helpCenterArticles.id} IN ${matching}`
}

/**
 * Same OR-of-terms construction as {@link orTermsTsQuery}, but keyed off a
 * locale's regconfig (domains/languages §2) instead of hardcoded 'english' --
 * used against kb_article_translations.search_vector_v2, which is itself
 * generated with the same per-locale config (see LOCALE_TO_REGCONFIG /
 * localeRegconfigCaseSql in packages/db/src/schema/kb.ts).
 */
export function orTermsTsQueryForLocale(query: string, locale: string) {
  const regconfig = regconfigForLocale(locale)
  return sql`websearch_to_tsquery(${regconfig}::regconfig, ${orTermsText(query)})`
}

/** Which slice of the knowledge base a caller may see. */
export type HelpCenterAudience = 'public' | 'team'

/**
 * THE visibility predicate for help-center content, parameterized by
 * audience. `public` is the public help-center slice (published, not
 * scheduled-future, not deleted, category public and not deleted, and the
 * category's segment gate admits `viewer`); `team` keeps drafts and
 * private/gated categories but never soft-deleted rows.
 *
 * `viewer` drives the per-category segment gate ([] = everyone; see
 * policy/segment-gate.ts). It is required so no public read path can forget
 * to decide who is asking — pass ANONYMOUS_ACTOR for genuinely viewer-less
 * surfaces (sitemap), which fail closed and see only ungated content.
 *
 * Every article query that joins helpCenterCategories must build its
 * predicate from this single owner: search, retrieval (AI answers), and
 * direct lookups must agree, or content hidden on one surface becomes
 * discoverable through another.
 */
export function helpCenterVisibilityConditions(audience: HelpCenterAudience, viewer: Actor) {
  const base = [isNull(helpCenterArticles.deletedAt), isNull(helpCenterCategories.deletedAt)]
  if (audience === 'team') return base
  return [
    ...base,
    isNotNull(helpCenterArticles.publishedAt),
    lte(helpCenterArticles.publishedAt, new Date()),
    eq(helpCenterCategories.isPublic, true),
    segmentGateFilter(viewer, helpCenterCategories.segmentIds),
    // Per-article gate layers on the category gate: the reader must pass both.
    segmentGateFilter(viewer, helpCenterArticles.segmentIds),
  ]
}

/**
 * EXISTS-form of the 'public' branch of {@link helpCenterVisibilityConditions},
 * for article queries that cannot join helpCenterCategories (e.g. relational
 * findMany in the list reader). Must stay in lockstep with that owner.
 *
 * The kb_categories references are RAW identifiers, not drizzle column
 * objects: the relational query builder rewrites every embedded column ref
 * onto the root table's alias, which would silently remap these onto
 * kb_articles ("column kb_articles.is_public does not exist" at best, a
 * wrong-table predicate at worst). `${helpCenterArticles.categoryId}` is the
 * one ref that SHOULD track the root alias, so it stays a column object.
 * Pinned by the segment-gate integration test.
 */
export function publicCategoryExistsCondition(viewer: Actor) {
  const gate = segmentGateFilter(viewer, sql.raw('"kb_categories"."segment_ids"'))
  // The article-level gate refs kb_articles itself, so it stays a column
  // object: the relational builder rewrites it onto the root alias, which is
  // the correct table here (same treatment as the categoryId ref below).
  const articleGate = segmentGateFilter(viewer, helpCenterArticles.segmentIds)
  return sql`EXISTS (
    SELECT 1 FROM "kb_categories"
    WHERE "kb_categories"."id" = ${helpCenterArticles.categoryId}
      AND "kb_categories"."deleted_at" IS NULL
      AND "kb_categories"."is_public" = true
      AND ${gate}
  ) AND ${articleGate}`
}

export interface HybridSearchResult {
  id: string
  urlId: number
  slug: string
  title: string
  description: string | null
  content: string
  categoryId: string
  categorySlug: string
  categoryName: string
  score: number
}

/**
 * Combine keyword and semantic search scores.
 *
 * When both scores are available, applies weighted combination (0.4 keyword + 0.6 semantic).
 * When only one score is available, returns that score directly.
 * Returns 0 when both are null.
 */
export function computeHybridScore(
  keywordScore: number | null,
  semanticScore: number | null
): number {
  if (keywordScore != null && semanticScore != null) {
    return KEYWORD_WEIGHT * keywordScore + SEMANTIC_WEIGHT * semanticScore
  }
  if (keywordScore != null) return keywordScore
  if (semanticScore != null) return semanticScore
  return 0
}

/**
 * Execute hybrid search combining keyword and semantic matching.
 *
 * 1. Generates a query embedding via Gemini (may return null if AI is unavailable)
 * 2. If embedding is available: runs a hybrid query combining tsvector + pgvector
 * 3. If embedding is unavailable: falls back to keyword-only search
 */
export async function hybridSearch(
  query: string,
  limit = 10,
  viewer: Actor = ANONYMOUS_ACTOR
): Promise<HybridSearchResult[]> {
  const queryEmbedding = await generateKbQueryEmbedding(query, {
    pipelineStep: 'kb_search_query_embedding',
  })

  if (queryEmbedding) {
    return hybridQuery(query, queryEmbedding, limit, viewer)
  }

  return keywordOnlyQuery(query, limit, viewer)
}

/**
 * Hybrid query: combines tsvector keyword search with pgvector semantic similarity.
 */
async function hybridQuery(
  query: string,
  embedding: number[],
  limit: number,
  viewer: Actor
): Promise<HybridSearchResult[]> {
  const vectorStr = `[${embedding.join(',')}]`
  const tsQuery = orTermsTsQueryForArticles(query)
  const unspaced = articleUnspacedScore(query, KEYWORD_RANK_FLOOR)
  const keyword = withUnspacedScore(
    sql`COALESCE(ts_rank(${searchVectorOf(helpCenterArticles)}, ${tsQuery}), 0)`,
    unspaced
  )

  const results = await db
    .select({
      id: helpCenterArticles.id,
      urlId: helpCenterArticles.urlId,
      slug: helpCenterArticles.slug,
      title: helpCenterArticles.title,
      description: helpCenterArticles.description,
      content: helpCenterArticles.content,
      categoryId: helpCenterArticles.categoryId,
      categorySlug: helpCenterCategories.slug,
      categoryName: helpCenterCategories.name,
      combinedScore: sql<number>`(
        ${KEYWORD_WEIGHT} * ${keyword} +
        ${SEMANTIC_WEIGHT} * COALESCE(1 - (${helpCenterArticles.embedding} <=> ${vectorStr}::vector), 0)
      )`.as('combined_score'),
    })
    .from(helpCenterArticles)
    .innerJoin(
      helpCenterCategories,
      sql`${helpCenterArticles.categoryId} = ${helpCenterCategories.id}`
    )
    .where(
      and(
        // Public slice via the shared owner (helpCenterVisibilityConditions):
        // search must match direct lookup or a hidden slug becomes
        // discoverable via search even when direct lookup denies. The viewer
        // drives the segment gate IN SQL, so restricted rows never enter the
        // ranked pool (pagination stays correct; nothing leaks post-slice).
        ...helpCenterVisibilityConditions('public', viewer),
        // A keyword hit must clear the ts_rank floor (OR-of-terms otherwise
        // admits a lone incidental term); a semantic hit above the cosine
        // floor always qualifies.
        sql`(
          (
            ${searchVectorMatches(helpCenterArticles, tsQuery)}
            AND ts_rank(${searchVectorOf(helpCenterArticles)}, ${tsQuery}) > ${KEYWORD_RANK_FLOOR}
          )${orUnspacedHit(unspaced, KEYWORD_RANK_FLOOR)}
          OR (
            ${helpCenterArticles.embedding} IS NOT NULL
            AND 1 - (${helpCenterArticles.embedding} <=> ${vectorStr}::vector) > ${SEMANTIC_SIMILARITY_FLOOR}
          )
        )`
      )
    )
    .orderBy(byScore('combined_score', sql`${helpCenterArticles.id}`, unspaced))
    .limit(limit)

  return results.map((r) => ({
    id: r.id,
    urlId: r.urlId,
    slug: r.slug,
    title: r.title,
    description: r.description,
    content: r.content,
    categoryId: r.categoryId,
    categorySlug: r.categorySlug,
    categoryName: r.categoryName,
    score: Number(r.combinedScore),
  }))
}

// ============================================================================
// Ranked id search (REST + MCP parity)
// ============================================================================

export interface RankedArticleSearchOptions {
  audience: HelpCenterAudience
  /**
   * Viewer for the 'public' audience's segment gate. Defaults to
   * ANONYMOUS_ACTOR (fail closed: only ungated content). Irrelevant for
   * 'team', which bypasses the gate.
   */
  viewer?: Actor
  /** Size of the ranked pool. Callers paginate by slicing into it. */
  limit?: number
  categoryId?: string
  status?: 'draft' | 'published' | 'all'
}

/** Ranked pool size for list-search pagination. */
export const RANKED_SEARCH_POOL = 50

/**
 * Hybrid-ranked article ids for list search (REST articles list, MCP search).
 * Same scoring as hybridSearch, with a parameterized visibility predicate so
 * team surfaces keep their draft/private access. Falls back to keyword-only
 * ranking when embeddings are unavailable.
 */
export async function searchArticleIdsRanked(
  query: string,
  options: RankedArticleSearchOptions
): Promise<string[]> {
  const { audience, categoryId, status } = options
  const limit = options.limit ?? RANKED_SEARCH_POOL

  const conditions = helpCenterVisibilityConditions(audience, options.viewer ?? ANONYMOUS_ACTOR)
  if (categoryId) {
    conditions.push(eq(helpCenterArticles.categoryId, categoryId as never))
  }
  // Public visibility already narrows to published; the status filter only
  // matters for team callers.
  if (audience === 'team') {
    if (status === 'published') {
      conditions.push(isNotNull(helpCenterArticles.publishedAt))
      conditions.push(lte(helpCenterArticles.publishedAt, new Date()))
    } else if (status === 'draft') {
      conditions.push(isNull(helpCenterArticles.publishedAt))
    }
  }

  const tsQuery = orTermsTsQueryForArticles(query)
  const queryEmbedding = await generateKbQueryEmbedding(query, {
    pipelineStep: 'kb_search_query_embedding',
  })

  const unspaced = articleUnspacedScore(query, KEYWORD_RANK_FLOOR)
  const fullTextMatch = sql`(
    ${searchVectorMatches(helpCenterArticles, tsQuery)}
    AND ts_rank(${searchVectorOf(helpCenterArticles)}, ${tsQuery}) > ${KEYWORD_RANK_FLOOR}
  )`
  const keywordMatch = unspaced
    ? sql`(${fullTextMatch} OR ${unspaced} > ${KEYWORD_RANK_FLOOR})`
    : fullTextMatch

  let scoreExpr
  let matchCondition
  if (queryEmbedding) {
    const vectorStr = `[${queryEmbedding.join(',')}]`
    const keyword = withUnspacedScore(
      sql`COALESCE(ts_rank(${searchVectorOf(helpCenterArticles)}, ${tsQuery}), 0)`,
      unspaced
    )
    scoreExpr = sql<number>`(
      ${KEYWORD_WEIGHT} * ${keyword} +
      ${SEMANTIC_WEIGHT} * COALESCE(1 - (${helpCenterArticles.embedding} <=> ${vectorStr}::vector), 0)
    )`.as('rank_score')
    matchCondition = sql`(
      ${keywordMatch}
      OR (
        ${helpCenterArticles.embedding} IS NOT NULL
        AND 1 - (${helpCenterArticles.embedding} <=> ${vectorStr}::vector) > ${SEMANTIC_SIMILARITY_FLOOR}
      )
    )`
  } else {
    scoreExpr = withUnspacedScore(
      sql`ts_rank(${searchVectorOf(helpCenterArticles)}, ${tsQuery})`,
      unspaced
    ).as('rank_score')
    matchCondition = unspaced
      ? keywordHitConditions(helpCenterArticles, tsQuery, unspaced, KEYWORD_RANK_FLOOR)[0]
      : keywordMatch
  }

  const rows = await db
    .select({ id: helpCenterArticles.id, score: scoreExpr })
    .from(helpCenterArticles)
    .innerJoin(
      helpCenterCategories,
      sql`${helpCenterArticles.categoryId} = ${helpCenterCategories.id}`
    )
    .where(and(...conditions, matchCondition))
    .orderBy(byScore('rank_score', sql`${helpCenterArticles.id}`, unspaced))
    .limit(limit)

  return rows.map((r) => r.id as string)
}

/**
 * Keyword-only fallback when embedding generation is unavailable.
 */
async function keywordOnlyQuery(
  query: string,
  limit: number,
  viewer: Actor
): Promise<HybridSearchResult[]> {
  const tsQuery = orTermsTsQueryForArticles(query)
  const unspaced = articleUnspacedScore(query, KEYWORD_RANK_FLOOR)

  const results = await db
    .select({
      id: helpCenterArticles.id,
      urlId: helpCenterArticles.urlId,
      slug: helpCenterArticles.slug,
      title: helpCenterArticles.title,
      description: helpCenterArticles.description,
      content: helpCenterArticles.content,
      categoryId: helpCenterArticles.categoryId,
      categorySlug: helpCenterCategories.slug,
      categoryName: helpCenterCategories.name,
      score: withUnspacedScore(
        sql`ts_rank(${searchVectorOf(helpCenterArticles)}, ${tsQuery})`,
        unspaced
      ).as('score'),
    })
    .from(helpCenterArticles)
    .innerJoin(
      helpCenterCategories,
      sql`${helpCenterArticles.categoryId} = ${helpCenterCategories.id}`
    )
    .where(
      and(
        ...helpCenterVisibilityConditions('public', viewer),
        ...keywordHitConditions(helpCenterArticles, tsQuery, unspaced, KEYWORD_RANK_FLOOR)
      )
    )
    .orderBy(byScore('score', sql`${helpCenterArticles.id}`, unspaced))
    .limit(limit)

  return results.map((r) => ({
    id: r.id,
    urlId: r.urlId,
    slug: r.slug,
    title: r.title,
    description: r.description,
    content: r.content,
    categoryId: r.categoryId,
    categorySlug: r.categorySlug,
    categoryName: r.categoryName,
    score: Number(r.score),
  }))
}

// ============================================================================
// Per-locale search (domains/languages §2)
// ============================================================================

/**
 * Keyword-only search for an ADDITIONAL locale, over each article's version
 * in it: its published translation, or its own text when that is in the
 * locale (an article left in a former main language). Embeddings stay
 * main-language only (a cost decision, not a correctness one), so there is
 * no semantic component here -- this is the per-locale analogue of
 * {@link keywordOnlyQuery}, not of the full hybrid query. Only published,
 * public, non-deleted articles are eligible (the shared visibility predicate
 * gates the base row).
 */
async function keywordOnlyQueryForLocale(
  query: string,
  locale: string,
  limit: number,
  viewer: Actor
): Promise<HybridSearchResult[]> {
  const tsQuery = orTermsTsQueryForLocale(query, locale)
  const t = helpCenterArticleTranslations
  const a = helpCenterArticles
  const search = (from: typeof a | typeof t, inLocale: SQL | undefined) => {
    const unspaced = unspacedWordScore(
      query,
      sql`${from.title}`,
      sql`${from.content}`,
      KEYWORD_RANK_FLOOR
    )
    return db
      .select({
        id: a.id,
        urlId: a.urlId,
        slug: a.slug,
        title: sql<string>`${from.title}`,
        description: sql<string | null>`${from.description}`,
        content: sql<string>`${from.content}`,
        categoryId: a.categoryId,
        categorySlug: helpCenterCategories.slug,
        categoryName: sql<string>`COALESCE(NULLIF(${helpCenterCategoryTranslations.name}, ''), ${helpCenterCategories.name})`,
        score: withUnspacedScore(sql`ts_rank(${searchVectorOf(from)}, ${tsQuery})`, unspaced).as(
          'score'
        ),
      })
      .from(a)
      .leftJoin(t, and(eq(t.articleId, a.id), eq(t.locale, locale)))
      .innerJoin(helpCenterCategories, sql`${a.categoryId} = ${helpCenterCategories.id}`)
      .leftJoin(
        helpCenterCategoryTranslations,
        and(
          eq(helpCenterCategoryTranslations.categoryId, helpCenterCategories.id),
          eq(helpCenterCategoryTranslations.locale, locale)
        )
      )
      .where(
        and(
          inLocale,
          ...helpCenterVisibilityConditions('public', viewer),
          ...keywordHitConditions(
            from,
            tsQuery,
            unspaced,
            KEYWORD_RANK_FLOOR,
            sql`${from.locale} = ${locale}`
          )
        )
      )
      .orderBy(byScore('score', sql`${a.id}`, unspaced))
      .limit(limit)
  }

  const [ownText, translated] = await Promise.all([
    // An article whose own text is in the locale is read in it, never in a translation.
    search(a, eq(a.locale, locale)),
    search(t, and(ne(a.locale, locale), eq(t.status, 'published'))),
  ])
  return [...ownText, ...translated]
    .sort((x, y) => Number(y.score) - Number(x.score) || x.id.localeCompare(y.id))
    .slice(0, limit)
    .map((r) => ({ ...r, score: Number(r.score) }))
}

/**
 * Locale-dispatching entry point for the public /hc search box. The main
 * language keeps the full hybrid (keyword + semantic) search unchanged;
 * additional locales get keyword-only search against their translations.
 *
 * Every call is a visitor search, so the query + result count are logged
 * (fire-and-forget) for the admin search-term analytics.
 */
export async function hybridSearchForLocale(
  query: string,
  locale: string,
  limit = 10,
  viewer: Actor = ANONYMOUS_ACTOR
): Promise<HybridSearchResult[]> {
  const { getHelpCenterConfig } = await import('@/lib/server/domains/settings/settings.service')
  const mainLanguage = (await getHelpCenterConfig()).locales?.default ?? DEFAULT_LOCALE
  const results =
    locale === mainLanguage
      ? await hybridSearch(query, limit, viewer)
      : await keywordOnlyQueryForLocale(query, locale, limit, viewer)
  logSearchQuery({ query, locale, resultsCount: results.length })
  return results
}

/**
 * A caller-supplied locale (portal route param, widget's own UI locale) is
 * only honored when that locale is actually enabled for this help center --
 * otherwise every translation-table query would just come back empty and
 * search would silently look broken. A language the help center lacks reads
 * another regional form of it when one is offered, and the default locale
 * otherwise.
 */
export function resolveSearchLocale(
  requestedLocale: string | undefined,
  enabledAdditionalLocales: string[],
  defaultLocale: string
): string {
  if (!requestedLocale || requestedLocale === defaultLocale) return defaultLocale
  return closestOfferedLocale(requestedLocale, enabledAdditionalLocales) ?? defaultLocale
}
