/**
 * Web-source grounding for Quinn.
 *
 * A `KnowledgeSource` (see `./retrieval-sources`) over admin-added
 * `assistant_web_sources` rows (see `./web-source.service`): pages crawled
 * from public URLs at add time, searched by passage. Each page is split into
 * passages (`assistant_knowledge_chunks`) at add time; retrieval ranks
 * passages, keeps the best one per page, and returns it as the excerpt.
 *
 * Ranking blends a per-term keyword arm (an ILIKE per query word over the
 * page title and the passage, scored by the share of words matched) with
 * pgvector cosine over the passage's embedding when a query embedding is
 * available; the semantic arm scores a shortlist of the nearest passages
 * taken from the hnsw index (`webShortlistQuery`) when the index fills it,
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
 * The query's words of 3+ characters, OR'd: a customer's question is a
 * sentence, and the useful signal is which of its content words the page
 * contains — requiring the whole phrase verbatim would match nothing.
 */
function queryTerms(query: string): string[] {
  const terms = query.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length >= 3)
  return terms.length > 0 ? terms : [query]
}

/** How many terms `columns` contain, as SQL. */
function termHits(terms: string[], columns: SQL[]): SQL<number> {
  const parts = terms.map((term) => {
    const pattern = `%${term}%`
    const any = sql.join(
      columns.map((column) => sql`${column} ILIKE ${pattern}`),
      sql` OR `
    )
    return sql`CASE WHEN (${any}) THEN 1.0 ELSE 0.0 END`
  })
  return sql<number>`(${sql.join(parts, sql` + `)})`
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
 * The best passage of each matching enabled page. The keyword arm is the
 * share of query words in the title or passage; ties go to the passage with
 * more of the words itself, then to the earliest passage. With a shortlist
 * (`ids`) the semantic arm scores only those passages; with `ids` null it
 * scores every passage, as before the shortlist existed.
 */
export async function rankWebPassages(
  side: AssistantSide,
  terms: string[],
  vector: string | null,
  minScore: number,
  ids: string[] | null
): Promise<RetrievedWebSource[]> {
  const c = assistantKnowledgeChunks
  const w = assistantWebSources
  const keyword = sql`(${termHits(terms, [sql`${w.title}`, sql`${c.content}`])} / ${terms.length}::float8)`
  const contentHits = termHits(terms, [sql`${c.content}`])
  const semantic = vector ? sql`(1 - (${c.embedding} <=> ${vector}::vector))` : null
  const score = semantic
    ? sql<number>`(${WEB_SOURCES_KEYWORD_WEIGHT}::float8 * ${keyword} + ${WEB_SOURCES_SEMANTIC_WEIGHT}::float8 * COALESCE(${semantic}, 0))`
    : sql<number>`${keyword}`
  const inShortlist = ids ? sql`${inArray(c.id, ids)} AND ` : sql``
  const matched = semantic
    ? sql`(${keyword} > 0 OR (${inShortlist}${c.embedding} IS NOT NULL AND ${semantic} > ${minScore}))`
    : sql`${keyword} > 0`

  const rows = await db
    .selectDistinctOn([c.webSourceId], {
      id: w.id,
      url: w.url,
      title: w.title,
      heading: c.heading,
      content: c.content,
      score,
      availableToAgent: w.availableToAgent,
      updatedAt: w.updatedAt,
    })
    .from(c)
    .innerJoin(w, eq(w.id, c.webSourceId))
    .where(and(eq(w.enabled, true), webSourceAvailableTo(side), matched))
    .orderBy(c.webSourceId, sql`${score} DESC`, sql`${contentHits} DESC`, c.ordinal)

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
  terms: string[],
  vector: string | null,
  minScore: number,
  shortlist: number
): Promise<RetrievedWebSource[]> {
  const ids = vector
    ? await fetchShortlist(webShortlistQuery(vector, shortlist, side), shortlist)
    : null
  return rankWebPassages(side, terms, vector, minScore, ids)
}

/** Enabled pages with no passages yet, searched whole-row by keyword as before. */
async function wholeRowQuery(
  side: AssistantSide,
  terms: string[],
  hybrid: boolean,
  topK: number
): Promise<RetrievedWebSource[]> {
  const w = assistantWebSources
  const keyword = sql`(${termHits(terms, [sql`${w.title}`, sql`${w.content}`])} / ${terms.length}::float8)`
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
  const terms = queryTerms(query)
  const embedding = await generateEmbedding(query, { pipelineStep: 'assistant_web_source_query' })
  const vector = embedding ? `[${embedding.join(',')}]` : null
  const side = sideForCeiling(ceiling)

  const [passages, wholeRows] = await Promise.all([
    passageQuery(
      side,
      terms,
      vector,
      options.minScore ?? WEB_SOURCES_SEMANTIC_SIMILARITY_FLOOR,
      options.shortlist ?? KNOWLEDGE_SEMANTIC_SHORTLIST
    ),
    wholeRowQuery(side, terms, vector !== null, topK),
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
