/**
 * Shared knowledge-base retrieval for AI answers.
 *
 * The single retrieval module behind help-center Ask AI (and, later, the
 * assistant's search tool). Audience-scoped article and passage retrieval:
 * semantic (pgvector cosine over kb_articles.embedding) when a query
 * embedding is available, keyword (tsvector) otherwise; a question's
 * Chinese, Japanese, Thai or Korean words also match as substrings of the article
 * (articleUnspacedScore), with or without an embedding. Results below the
 * similarity floor are simply absent, so an empty result means "no relevant
 * articles" and callers must NOT invoke a model for it.
 *
 * Visibility comes from the help-center's shared predicate
 * (helpCenterVisibilityConditions), so private content can never become
 * discoverable through AI answers.
 */

import { nativePassageSearch } from './native-passage-search'
import { keywordSearch } from './keyword-search'
import { db, helpCenterArticles, helpCenterCategories, and, sql } from '@/lib/server/db'
import { ANONYMOUS_ACTOR, type Actor } from '@/lib/server/policy/types'
import {
  searchVectorMatches,
  searchVectorOf,
} from '@/lib/server/domains/help-center/help-center-search-vector'
import { generateKbQueryEmbedding } from '@/lib/server/domains/help-center/help-center-embedding.service'
import {
  helpCenterVisibilityConditions,
  KEYWORD_WEIGHT,
  SEMANTIC_WEIGHT,
  SEMANTIC_SIMILARITY_FLOOR,
  KEYWORD_RANK_FLOOR,
  orTermsTsQueryForArticles,
  type HelpCenterAudience,
} from '@/lib/server/domains/help-center/help-center-search.service'
import {
  articleUnspacedScore,
  byScore,
  keywordHitConditions,
  orUnspacedHit,
  withUnspacedScore,
} from '@/lib/server/domains/help-center/help-center-unspaced-match'

/**
 * A softer cosine floor for "related" near-misses. Below the answer floor, so
 * these articles are not good enough to answer from, but relevant enough to
 * suggest as next steps when Ask AI can't answer. Semantic path only.
 */
export const RELATED_SIMILARITY_FLOOR = 0.3

export interface RetrievedKbArticle {
  id: string
  urlId: number
  slug: string
  title: string
  content: string
  categoryId: string
  categorySlug: string
  categoryName: string
  score: number
  /**
   * Whether this article would also clear the 'public' audience filter (a
   * public category, published, and not scheduled for the future). The
   * source-adapter boundary (retrieval-sources.ts) uses this to flag a
   * team-only row as internal for the copilot leak gate. Always true when
   * `audience: 'public'` was requested (the filter already guarantees it);
   * meaningful only on the wider 'team' query.
   */
  isPublic: boolean
  /** The row's last-update timestamp, for the copilot citation freshness line
   *  (see RetrievedItem.updatedAt in retrieval-sources.ts). */
  updatedAt: Date
}

export interface RetrieveKbArticlesOptions {
  audience?: HelpCenterAudience
  /**
   * Viewer for the 'public' audience's per-category segment gate. Defaults to
   * ANONYMOUS_ACTOR, which fails closed: with no resolvable viewer, articles
   * under segment-gated categories are simply excluded from retrieval.
   * Irrelevant for 'team' (gate bypassed).
   */
  viewer?: Actor
  topK?: number
  /**
   * Minimum cosine similarity for the semantic path (default: the answer
   * floor). Lower it to surface "related" near-misses for suggestions.
   * Ignored on the keyword fallback, whose ts_rank scale is unrelated.
   */
  minScore?: number
  /**
   * Minimum ts_rank for the keyword path (default {@link KEYWORD_RANK_FLOOR}).
   * Keyword matching is OR-of-terms, so a single incidental term keeps an
   * off-topic article in the pool; this floor drops those weak matches to keep
   * an empty result meaningful ("nothing relevant") on the keyword-only path.
   */
  keywordRankFloor?: number
}

/** Default number of articles stuffed into the synthesis context. */
export const KB_ASK_TOP_K = 5

/** Per-article content budget for the synthesis context (trimmed in SQL). */
export const KB_ASK_CONTEXT_CHARS = 4000

/** Select the article content pre-trimmed to the context budget, so whole
 *  long articles never cross the wire just to be sliced in JS. */
const trimmedContent = () =>
  sql<string>`left(${helpCenterArticles.content}, ${KB_ASK_CONTEXT_CHARS})`

/**
 * Retrieve the top-k most relevant knowledge-base articles for a query.
 *
 * Uses semantic similarity when the embedding service can embed the query;
 * falls back to keyword ranking when embeddings are unavailable.
 * Always returns an array; empty means nothing relevant was found.
 */
export async function retrieveKbArticles(
  query: string,
  options: RetrieveKbArticlesOptions = {}
): Promise<RetrievedKbArticle[]> {
  const audience = options.audience ?? 'public'
  const viewer = options.viewer ?? ANONYMOUS_ACTOR
  const topK = options.topK ?? KB_ASK_TOP_K
  const minScore = options.minScore ?? SEMANTIC_SIMILARITY_FLOOR
  const keywordRankFloor = options.keywordRankFloor ?? KEYWORD_RANK_FLOOR

  const embedding = await generateKbQueryEmbedding(query, {
    pipelineStep: 'kb_retrieval_query_embedding',
  })

  const rows = embedding
    ? await hybridQuery(query, embedding, audience, viewer, topK, minScore, keywordRankFloor)
    : await keywordQuery(query, audience, viewer, topK, keywordRankFloor)

  return rows.map((r) => ({
    id: r.id,
    urlId: r.urlId,
    slug: r.slug,
    title: r.title,
    content: r.content ?? '',
    categoryId: r.categoryId,
    categorySlug: r.categorySlug,
    categoryName: r.categoryName,
    score: Number(r.score),
    isPublic: r.isPublic,
    updatedAt: r.updatedAt,
  }))
}

interface RetrievalRow {
  id: string
  urlId: number
  slug: string
  title: string
  content: string
  categoryId: string
  categorySlug: string
  categoryName: string
  score: number
  isPublic: boolean
  updatedAt: Date
}

/** The same predicates the 'public' branch of {@link helpCenterVisibilityConditions}
 *  requires, computed per row so a 'team' query (which admits both) can tell them
 *  apart. Includes the segment gate's everyone-case: an article under a
 *  segment-gated category is NOT public-to-everyone, so the copilot leak gate
 *  must treat it as internal on team-ceiling retrievals. */
const isPublicRow = () =>
  sql<boolean>`(${helpCenterCategories.isPublic} AND jsonb_array_length(${helpCenterCategories.segmentIds}) = 0 AND jsonb_array_length(${helpCenterArticles.segmentIds}) = 0 AND ${helpCenterArticles.publishedAt} IS NOT NULL AND ${helpCenterArticles.publishedAt} <= now())`

/**
 * Hybrid retrieval: an article matches on a keyword hit OR a semantic hit above
 * the floor, and is ranked by the same weighted blend the help-center search box
 * uses (keyword ts_rank + cosine similarity). Pure-semantic retrieval missed
 * natural-language questions whose phrasing scored just under the cosine floor
 * even when the exact article existed; the keyword arm and blended ranking
 * recover those without lowering the grounding bar. The floor still gates the
 * semantic arm, so `minScore` (0.3 for "related" near-misses) widens recall the
 * same way it did before.
 */
async function hybridQuery(
  query: string,
  embedding: number[],
  audience: HelpCenterAudience,
  viewer: Actor,
  topK: number,
  minScore: number,
  rankFloor: number
): Promise<RetrievalRow[]> {
  const vectorStr = `[${embedding.join(',')}]`
  const tsQuery = orTermsTsQueryForArticles(query)
  const unspaced = articleUnspacedScore(query, rankFloor)
  const semantic = sql<number>`COALESCE(1 - (${helpCenterArticles.embedding} <=> ${vectorStr}::vector), 0)`
  const keyword = withUnspacedScore(
    sql`COALESCE(ts_rank(${searchVectorOf(helpCenterArticles)}, ${tsQuery}), 0)`,
    unspaced
  )
  const combined = sql<number>`(${KEYWORD_WEIGHT} * ${keyword} + ${SEMANTIC_WEIGHT} * ${semantic})`

  const passages = nativePassageSearch(
    'article',
    helpCenterArticles.id,
    keywordSearch(query),
    vectorStr,
    minScore
  )
  return db
    .select({
      id: helpCenterArticles.id,
      urlId: helpCenterArticles.urlId,
      slug: helpCenterArticles.slug,
      title: helpCenterArticles.title,
      content: passages.excerpt(trimmedContent()),
      categoryId: helpCenterArticles.categoryId,
      categorySlug: helpCenterCategories.slug,
      categoryName: helpCenterCategories.name,
      score: passages.rank(combined).as('score'),
      isPublic: isPublicRow().as('is_public_row'),
      updatedAt: helpCenterArticles.updatedAt,
    })
    .from(helpCenterArticles)
    .innerJoin(
      helpCenterCategories,
      sql`${helpCenterArticles.categoryId} = ${helpCenterCategories.id}`
    )
    .where(
      and(
        ...helpCenterVisibilityConditions(audience, viewer),
        // A keyword match must clear the same ts_rank floor as the keyword-only
        // path (OR-of-terms otherwise admits a lone incidental term); a semantic
        // match above the cosine floor always qualifies.
        sql`(
          (
            ${searchVectorMatches(helpCenterArticles, tsQuery)}
            AND ts_rank(${searchVectorOf(helpCenterArticles)}, ${tsQuery}) > ${rankFloor}
          )${orUnspacedHit(unspaced, rankFloor)}
          OR (
            ${helpCenterArticles.embedding} IS NOT NULL
            AND 1 - (${helpCenterArticles.embedding} <=> ${vectorStr}::vector) > ${minScore}
          ) OR ${passages.hit}
        )`
      )
    )
    .orderBy(byScore('score', sql`${helpCenterArticles.id}`, unspaced))
    .limit(topK)
}

async function keywordQuery(
  query: string,
  audience: HelpCenterAudience,
  viewer: Actor,
  topK: number,
  rankFloor: number
): Promise<RetrievalRow[]> {
  const tsQuery = orTermsTsQueryForArticles(query)
  const unspaced = articleUnspacedScore(query, rankFloor)
  const rank = withUnspacedScore(
    sql`ts_rank(${searchVectorOf(helpCenterArticles)}, ${tsQuery})`,
    unspaced
  )

  const passages = nativePassageSearch('article', helpCenterArticles.id, keywordSearch(query))
  return db
    .select({
      id: helpCenterArticles.id,
      urlId: helpCenterArticles.urlId,
      slug: helpCenterArticles.slug,
      title: helpCenterArticles.title,
      content: passages.excerpt(trimmedContent()),
      categoryId: helpCenterArticles.categoryId,
      categorySlug: helpCenterCategories.slug,
      categoryName: helpCenterCategories.name,
      score: passages.rank(rank).as('score'),
      isPublic: isPublicRow().as('is_public_row'),
      updatedAt: helpCenterArticles.updatedAt,
    })
    .from(helpCenterArticles)
    .innerJoin(
      helpCenterCategories,
      sql`${helpCenterArticles.categoryId} = ${helpCenterCategories.id}`
    )
    .where(
      and(
        ...helpCenterVisibilityConditions(audience, viewer),
        sql`(${and(...keywordHitConditions(helpCenterArticles, tsQuery, unspaced, rankFloor))} OR ${passages.hit})`
      )
    )
    .orderBy(byScore('score', sql`${helpCenterArticles.id}`, unspaced))
    .limit(topK)
}
