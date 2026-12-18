/**
 * Web-source grounding for Quackback AI.
 *
 * A `KnowledgeSource` (see `./retrieval-sources`) over admin-added
 * `assistant_web_sources` rows (see `./web-source.service`): pages crawled
 * from public URLs at add time, searched by passage. Each page is split into
 * passages (`assistant_knowledge_chunks`) at add time; retrieval ranks
 * passages, keeps the best one per page, and returns it as the excerpt.
 *
 * Ranking blends a word-search keyword arm (`./keyword-search`: a passage
 * containing any of the question's words, in the passage or the page title,
 * scored by the share of words it contains) with pgvector cosine over the
 * passage's embedding when a query embedding is available; the semantic arm
 * scores a shortlist of the nearest passages taken from the hnsw index (`webShortlistQuery`) when the index fills it,
 * and every passage otherwise (see `./vector-search`). A page with no passages (a row from before passages existed,
 * until the startup backfill chunks it) is searched whole-row by keyword.
 *
 * Each page says which assistants may use it: the public ceiling (the Agent)
 * reads only pages with the Agent flag, the team ceiling (Copilot, Slack, the
 * Home chat) only those with the Copilot flag (`./knowledge-availability`),
 * in every query below, the shortlist's eligibility included. The citation
 * links back to the original external URL; a page the Agent may not use is
 * flagged internal for the copilot leak gate.
 */
import {
  db,
  assistantKnowledgeChunks,
  assistantWebSources,
  and,
  eq,
  inArray,
  sql,
} from '@/lib/server/db'
import type { SQL } from 'drizzle-orm'
import { generateEmbedding } from '@/lib/server/domains/embeddings/embedding.service'
import { fetchShortlist } from './vector-search'
import {
  KEYWORD_PASSAGE_SHORTLIST,
  keywordCoverageMet,
  keywordMatch,
  keywordMatchArms,
  keywordScore,
  keywordScoreFromCount,
  keywordSearch,
  keywordWordCount,
  type KeywordSearch,
} from './keyword-search'
import type { ContentAudience } from './audience'
import { sideForCeiling, webSourceAvailableTo, type AssistantSide } from './knowledge-availability'
import {
  KNOWLEDGE_SEMANTIC_SHORTLIST,
  KNOWLEDGE_SNIPPET_CHARS,
  passageExcerpt,
  type KnowledgeSource,
  type RetrievedItem,
} from './retrieval-sources'

/** Default number of web sources retrieved per query. */
export const WEB_SOURCES_TOP_K = 5

/** Blend weights for the hybrid score, as for documents. */
export const WEB_SOURCES_KEYWORD_WEIGHT = 0.4
export const WEB_SOURCES_SEMANTIC_WEIGHT = 0.6

/** Cosine-similarity floor for the semantic arm. Passages below it are absent. */
export const WEB_SOURCES_SEMANTIC_SIMILARITY_FLOOR = 0.35

export interface RetrievedWebSource {
  id: string
  url: string
  title: string
  /** The best passage (heading first), or the start of the page when it has none. */
  excerpt: string
  score: number
  /** Whether the Agent may use it; a page it may not is flagged internal. */
  availableToAgent: boolean
  updatedAt: Date
}

/**
 * How much of a page with no passages its keyword arm reads, under the
 * tsvector size limit.
 */
const WHOLE_ROW_KEYWORD_CHARS = 100_000

/**
 * The web passages that contain any of the question's words, in the passage
 * or the page title. A set of ids, each half on one table, so the passage
 * half is answered from the passage GIN index. Visibility is applied by the
 * caller's WHERE.
 */
function webWordHits(search: KeywordSearch | null): SQL {
  const c = assistantKnowledgeChunks
  const w = assistantWebSources
  if (!search) return sql`false`
  // One SELECT per arm, so the full-text arm keeps its index.
  const selects = [
    ...keywordMatchArms(search, sql`to_tsvector('simple', ${c.content})`, sql`${c.content}`).map(
      (arm) => sql`SELECT ${c.id} FROM ${c} WHERE ${c.webSourceId} IS NOT NULL AND ${arm}`
    ),
    ...keywordMatchArms(search, sql`to_tsvector('simple', ${w.title})`, sql`${w.title}`).map(
      (arm) =>
        sql`SELECT ${c.id} FROM ${c} WHERE ${c.webSourceId} IN (SELECT ${w.id} FROM ${w} WHERE ${arm})`
    ),
  ]
  return sql`${c.id} IN (${sql.join(selects, sql` UNION `)})`
}

/**
 * The nearest embedded web passages, walked off the web-passage hnsw index,
 * each with whether its page is enabled and available to `side`. Rows of
 * `id`, `eligible`, for
 * `fetchShortlist`. Written bare, with the index's own predicate, so the
 * planner can answer it from the index.
 */
export function webShortlistQuery(vector: string, size: number, side: AssistantSide): SQL {
  const c = assistantKnowledgeChunks
  const w = assistantWebSources
  return sql`
    SELECT nearest.id, COALESCE(${w.enabled} AND ${webSourceAvailableTo(side)}, false) AS eligible
    FROM (
      SELECT ${c.id} AS id, ${c.webSourceId} AS web_source_id FROM ${c}
      WHERE ${c.embedding} IS NOT NULL AND ${c.webSourceId} IS NOT NULL
      ORDER BY ${c.embedding} <=> ${vector}::vector
      LIMIT ${size}
    ) AS nearest
    LEFT JOIN ${w} ON ${w.id} = nearest.web_source_id`
}

/**
 * The best passage of each matching enabled page. The keyword arm counts the
 * question's words in the title and the passage together, so the passage
 * with more of them wins within its page; ties go to the earliest passage.
 * With a shortlist (`ids`) the semantic arm scores only those passages; with `ids` null it
 * scores every passage, as before the shortlist existed.
 */
export async function rankWebPassages(
  side: AssistantSide,
  search: KeywordSearch | null,
  vector: string | null,
  minScore: number,
  ids: string[] | null
): Promise<RetrievedWebSource[]> {
  const c = assistantKnowledgeChunks
  const w = assistantWebSources
  const anyWord = webWordHits(search)
  // Each full-text word is counted from the indexes (one scan per word for
  // the whole query), so a passage's text is parsed only once, for the
  // density. A substring word is looked for in the passage and the title.
  const wordCount = keywordWordCount(search, (word) =>
    word.kind === 'word'
      ? sql`(
          ${c.id} IN (SELECT ${c.id} FROM ${c} WHERE ${c.webSourceId} IS NOT NULL AND to_tsvector('simple', ${c.content}) @@ ${word.query})
          OR ${c.webSourceId} IN (SELECT ${w.id} FROM ${w} WHERE to_tsvector('simple', ${w.title}) @@ ${word.query})
        )`
      : sql`(${c.content} LIKE ${word.pattern} OR ${w.title} LIKE ${word.pattern})`
  )
  const keyword = keywordScoreFromCount(
    search,
    wordCount,
    sql`(to_tsvector('simple', ${w.title}) || to_tsvector('simple', ${c.content}))`
  )
  // The passages with the most words, of pages this search may read, a page's
  // best passage before any page's second; the ids are fixed before any
  // passage's text is parsed for its score.
  const keywordHit = search
    ? sql`${c.id} IN (
        SELECT ${c.id} FROM ${c} INNER JOIN ${w} ON ${w.id} = ${c.webSourceId}
        WHERE ${w.enabled} AND ${webSourceAvailableTo(side)}
          AND ${anyWord} AND ${keywordCoverageMet(search, wordCount)}
        ORDER BY row_number() OVER (PARTITION BY ${c.webSourceId} ORDER BY ${wordCount} DESC, ${c.ordinal}),
          ${wordCount} DESC
        LIMIT ${KEYWORD_PASSAGE_SHORTLIST}
      )`
    : sql`false`
  const semantic = vector ? sql`(1 - (${c.embedding} <=> ${vector}::vector))` : null
  const score = semantic
    ? sql<number>`(${WEB_SOURCES_KEYWORD_WEIGHT}::float8 * ${keyword} + ${WEB_SOURCES_SEMANTIC_WEIGHT}::float8 * COALESCE(${semantic}, 0))`
    : sql<number>`${keyword}`
  const inShortlist = ids ? sql`${inArray(c.id, ids)} AND ` : sql``
  const matched = semantic
    ? sql`(${keywordHit} OR (${inShortlist}${c.embedding} IS NOT NULL AND ${semantic} > ${minScore}))`
    : keywordHit

  const rows = await db
    .selectDistinctOn([c.webSourceId], {
      id: w.id,
      url: w.url,
      title: w.title,
      heading: c.heading,
      content: c.content,
      score: score.as('score'),
      availableToAgent: w.availableToAgent,
      updatedAt: w.updatedAt,
    })
    .from(c)
    .innerJoin(w, eq(w.id, c.webSourceId))
    .where(and(eq(w.enabled, true), webSourceAvailableTo(side), matched))
    .orderBy(c.webSourceId, sql`score DESC`, c.ordinal)

  return rows.map((r) => ({
    id: r.id,
    url: r.url,
    title: r.title,
    excerpt: passageExcerpt(r.heading, r.content),
    score: Number(r.score),
    availableToAgent: r.availableToAgent,
    updatedAt: r.updatedAt,
  }))
}

/** Passage search: the shortlist when the index fills it, else every passage. */
async function passageQuery(
  side: AssistantSide,
  search: KeywordSearch | null,
  vector: string | null,
  minScore: number,
  shortlist: number
): Promise<RetrievedWebSource[]> {
  const ids = vector
    ? await fetchShortlist(webShortlistQuery(vector, shortlist, side), shortlist)
    : null
  return rankWebPassages(side, search, vector, minScore, ids)
}

/** Enabled pages with no passages yet, searched whole-row by keyword as before. */
async function wholeRowQuery(
  side: AssistantSide,
  search: KeywordSearch | null,
  hybrid: boolean,
  topK: number
): Promise<RetrievedWebSource[]> {
  const w = assistantWebSources
  // No index: these rows wait for the startup backfill to split them.
  const plain = sql`${w.title} || ' ' || left(${w.content}, ${WHOLE_ROW_KEYWORD_CHARS}::int)`
  const text = sql`to_tsvector('simple', ${plain})`
  const keyword = keywordScore(search, text, plain)
  // With a query embedding, passages score on both arms; a whole row has only
  // the keyword arm, weighted the same, so the two kinds rank on one scale.
  const score = hybrid
    ? sql<number>`(${WEB_SOURCES_KEYWORD_WEIGHT}::float8 * ${keyword})`
    : sql<number>`${keyword}`

  const rows = await db
    .select({
      id: w.id,
      url: w.url,
      title: w.title,
      content: sql<string>`left(${w.content}, ${KNOWLEDGE_SNIPPET_CHARS})`,
      score,
      availableToAgent: w.availableToAgent,
      updatedAt: w.updatedAt,
    })
    .from(w)
    .where(
      and(
        eq(w.enabled, true),
        webSourceAvailableTo(side),
        sql`NOT EXISTS (SELECT 1 FROM ${assistantKnowledgeChunks} WHERE ${assistantKnowledgeChunks.webSourceId} = ${w.id})`,
        keywordMatch(search, text, plain),
        sql`${keyword} > 0`
      )
    )
    .orderBy(sql`${score} DESC`, sql`${w.updatedAt} DESC`)
    .limit(topK)

  return rows.map((r) => ({
    id: r.id,
    url: r.url,
    title: r.title,
    excerpt: r.content ?? '',
    score: Number(r.score),
    availableToAgent: r.availableToAgent,
    updatedAt: r.updatedAt,
  }))
}

/**
 * Retrieve the top-k most relevant enabled web sources for a query, each
 * with its best passage, reading only pages available to the ceiling's
 * assistant (`sideForCeiling`). Always returns an array; empty means nothing
 * relevant (or nothing enabled) was found.
 */
export async function retrieveWebSources(
  query: string,
  ceiling: ContentAudience,
  options: { topK?: number; minScore?: number; shortlist?: number } = {}
): Promise<RetrievedWebSource[]> {
  const topK = options.topK ?? WEB_SOURCES_TOP_K
  const embedding = await generateEmbedding(query, { pipelineStep: 'assistant_web_source_query' })
  // Substring words are read off every passage's text, unindexed: only when
  // there is no embedding to find passages by meaning instead.
  const search = keywordSearch(query, { substrings: !embedding })
  const vector = embedding ? `[${embedding.join(',')}]` : null
  const side = sideForCeiling(ceiling)

  const [passages, wholeRows] = await Promise.all([
    passageQuery(
      side,
      search,
      vector,
      options.minScore ?? WEB_SOURCES_SEMANTIC_SIMILARITY_FLOOR,
      options.shortlist ?? KNOWLEDGE_SEMANTIC_SHORTLIST
    ),
    wholeRowQuery(side, search, vector !== null, topK),
  ])
  return [...passages, ...wholeRows]
    .sort((a, b) => b.score - a.score || b.updatedAt.getTime() - a.updatedAt.getTime())
    .slice(0, topK)
}

/**
 * The web-source `KnowledgeSource`: wraps `retrieveWebSources`, mapping its
 * rows onto `RetrievedItem`. Dynamically imported by `resolveKnowledgeSources`
 * only when 'webpage' is in the turn's enabled-source set. The citation URL
 * is the original external page URL — that is the whole point of the source
 * (the customer can open the page the answer came from). A page the Agent may
 * not use is flagged internal for the copilot leak gate.
 */
export const webpageKnowledgeSource: KnowledgeSource = {
  sourceType: 'webpage',
  async retrieve(query, ceiling, opts) {
    const rows = await retrieveWebSources(query, ceiling, { topK: opts.topK })
    return rows.map((w): RetrievedItem => ({
      id: w.id,
      sourceType: 'webpage' as const,
      title: w.title,
      excerpt: w.excerpt,
      score: w.score,
      updatedAt: w.updatedAt.toISOString(),
      citation: {
        type: 'webpage' as const,
        id: w.id,
        title: w.title,
        url: w.url,
        ...(w.availableToAgent ? {} : { internal: true }),
      },
    }))
  },
}
