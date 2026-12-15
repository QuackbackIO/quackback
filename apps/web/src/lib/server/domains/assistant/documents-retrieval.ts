/**
 * Knowledge-document grounding source for Quackback AI.
 *
 * A `KnowledgeSource` (see `./retrieval-sources`) over `assistant_documents`,
 * searched by passage: each document is split into passages
 * (`assistant_knowledge_chunks`, written at ingest by `document.service.ts`),
 * and retrieval ranks passages, keeps the best one per document, and returns
 * it as the excerpt. So a fact on page 30 of a manual reaches the model, not
 * the manual's first page.
 *
 * Ranking is the same hybrid as the changelog source: semantic (pgvector
 * cosine over the passage's embedding, or the whole document's while the
 * passage has none yet) blended with a word-search keyword arm when a query
 * embedding is available, keyword-only otherwise. The keyword arm
 * (`./keyword-search`) matches a passage that contains any of the question's
 * words, in the passage or the document title, and scores it by how many it
 * contains, so a search with no embedding model still ranks. The semantic arm scores
 * a shortlist of the nearest passages taken from the hnsw index
 * (`documentShortlistQuery`) when the index fills it, and every passage
 * otherwise (see `./vector-search`).
 *
 * Only `ready` documents are searched: one still being read, or one that
 * could not be read, has no text to give.
 *
 * A document with no passages (a row from before passages existed, until the
 * startup backfill chunks it) is searched whole-row as before, and both kinds
 * are merged on the same score.
 *
 * VISIBILITY: each document says which assistants may use it. The public
 * ceiling (the Agent) reads only documents with the Agent flag, the team
 * ceiling (Copilot, Slack, the Home chat) only those with the Copilot flag
 * (`./knowledge-availability`), in every query below, the shortlist's
 * eligibility included. A document has no public page, so its citation
 * carries the title with an empty URL; one the Agent may not use is flagged
 * internal for the copilot leak gate.
 */
import {
  db,
  assistantDocuments,
  assistantKnowledgeChunks,
  and,
  eq,
  inArray,
  isNull,
  sql,
} from '@/lib/server/db'
import type { SQL } from 'drizzle-orm'
import { generateEmbedding } from '@/lib/server/domains/embeddings/embedding.service'
import type { ContentAudience } from './audience'
import { documentAvailableTo, sideForCeiling, type AssistantSide } from './knowledge-availability'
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
import {
  KNOWLEDGE_SEMANTIC_SHORTLIST,
  KNOWLEDGE_SNIPPET_CHARS,
  passageExcerpt,
  type KnowledgeSource,
  type RetrievedItem,
} from './retrieval-sources'

/**
 * Blend weights for the hybrid score. Mirrors the changelog retrieval tuning.
 * Both arms are 0..1: the keyword arm is the share of the question's words a
 * passage contains (`./keyword-search`), the semantic arm cosine similarity.
 */
export const DOCUMENTS_KEYWORD_WEIGHT = 0.4
export const DOCUMENTS_SEMANTIC_WEIGHT = 0.6

/** Cosine-similarity floor for the semantic arm. Rows below it are absent. */
export const DOCUMENTS_SEMANTIC_SIMILARITY_FLOOR = 0.35

/** Default number of documents retrieved per query. */
export const DOCUMENTS_TOP_K = 5

/** Per-document content budget for a document with no passages (trimmed in SQL). */
export const DOCUMENTS_CONTEXT_CHARS = 4000

/**
 * How much of a document with no passages its keyword arm reads. A tsvector
 * has a 1 MB limit a whole document can pass; this stays well under it.
 */
const WHOLE_ROW_KEYWORD_CHARS = 100_000

export interface RetrievedDocument {
  id: string
  title: string
  /** The best passage (heading first), or the start of the document when it has none. */
  excerpt: string
  score: number
  /** Whether the Agent may use it; a document it may not is flagged internal. */
  availableToAgent: boolean
  /** The row's last-update timestamp, for the copilot citation freshness line. */
  updatedAt: Date
}

export interface RetrieveDocumentsOptions {
  topK?: number
  minScore?: number
  /** Nearest passages the semantic arm considers; see `KNOWLEDGE_SEMANTIC_SHORTLIST`. */
  shortlist?: number
}

interface Arms {
  /** The assistant the search is for; only documents available to it are read. */
  side: AssistantSide
  /** The question's words; null when it has none, and then nothing is a keyword hit. */
  keyword: KeywordSearch | null
  vector: string | null
  minScore: number
  shortlist: number
}

/**
 * The score of a passage: the keyword score alone with no query embedding,
 * else the weighted blend of the keyword score and cosine similarity.
 */
function score(arms: Pick<Arms, 'vector'>, keyword: SQL, embedding: SQL): SQL<number> {
  if (!arms.vector) return sql<number>`${keyword}`
  const semantic = sql`COALESCE(1 - (${embedding} <=> ${arms.vector}::vector), 0)`
  // The weights ride as query parameters, cast so postgres reads them as floats.
  return sql<number>`(${DOCUMENTS_KEYWORD_WEIGHT}::float8 * ${keyword} + ${DOCUMENTS_SEMANTIC_WEIGHT}::float8 * ${semantic})`
}

/** A row matches on a keyword hit, or a semantic hit above the floor. */
function matches(arms: Pick<Arms, 'vector' | 'minScore'>, keywordHit: SQL, embedding: SQL): SQL {
  if (!arms.vector) return keywordHit
  return sql`(${keywordHit} OR (${embedding} IS NOT NULL AND 1 - (${embedding} <=> ${arms.vector}::vector) > ${arms.minScore}))`
}

/**
 * The document passages that contain any of the question's words, in the
 * passage or in the document's title. Written as a set of ids, each half
 * on one table, so the passage half is answered from the passage GIN index
 * (`to_tsvector('simple', content)`, the same expression) rather than by
 * reading every passage. Visibility is applied by the caller's WHERE.
 */
function documentWordHits(search: KeywordSearch | null): SQL {
  const c = assistantKnowledgeChunks
  const d = assistantDocuments
  if (!search) return sql`false`
  // One SELECT per arm, so the full-text arm keeps its index.
  const selects = [
    ...keywordMatchArms(search, sql`to_tsvector('simple', ${c.content})`, sql`${c.content}`).map(
      (arm) => sql`SELECT ${c.id} FROM ${c} WHERE ${c.documentId} IS NOT NULL AND ${arm}`
    ),
    ...keywordMatchArms(search, sql`to_tsvector('simple', ${d.title})`, sql`${d.title}`).map(
      (arm) =>
        sql`SELECT ${c.id} FROM ${c} WHERE ${c.documentId} IN (SELECT ${d.id} FROM ${d} WHERE ${arm})`
    ),
  ]
  return sql`${c.id} IN (${sql.join(selects, sql` UNION `)})`
}

/**
 * The nearest embedded document passages, walked off the document-passage
 * hnsw index, each with whether its document may be searched by `side`
 * (live, ready and available to it). Rows of `id`, `eligible`, for
 * `fetchShortlist`.
 *
 * The `ORDER BY embedding <=> query LIMIT n` is written bare, with the
 * index's own predicate, so the planner can answer it from the index.
 */
export function documentShortlistQuery(vector: string, size: number, side: AssistantSide): SQL {
  const c = assistantKnowledgeChunks
  const d = assistantDocuments
  return sql`
    SELECT nearest.id, COALESCE(${d.id} IS NOT NULL AND ${d.deletedAt} IS NULL AND ${d.status} = 'ready' AND ${documentAvailableTo(side)}, false) AS eligible
    FROM (
      SELECT ${c.id} AS id, ${c.documentId} AS document_id FROM ${c}
      WHERE ${c.embedding} IS NOT NULL AND ${c.documentId} IS NOT NULL
      ORDER BY ${c.embedding} <=> ${vector}::vector
      LIMIT ${size}
    ) AS nearest
    LEFT JOIN ${d} ON ${d.id} = nearest.document_id`
}

/**
 * The passages a shortlisted search scores: the shortlist, keyword hits, and
 * the passages not embedded yet of the documents nearest by their whole
 * embedding (those rank on it until the embed job reaches them).
 */
function shortlistCandidates(
  vector: string,
  ids: string[],
  keywordHit: SQL,
  side: AssistantSide
): SQL {
  const c = assistantKnowledgeChunks
  const d = assistantDocuments
  return sql`(
    ${keywordHit}
    OR ${inArray(c.id, ids)}
    OR (${c.embedding} IS NULL AND ${c.documentId} IN (
      SELECT ${d.id} FROM ${d}
      WHERE ${d.embedding} IS NOT NULL AND ${d.deletedAt} IS NULL AND ${documentAvailableTo(side)}
      ORDER BY ${d.embedding} <=> ${vector}::vector
      LIMIT ${DOCUMENTS_TOP_K}
    ))
  )`
}

/**
 * The best passage of each matching document. With a shortlist (`ids`), only
 * the candidates above are scored; with `ids` null, every passage is, as
 * before the shortlist existed. A passage with no embedding yet ranks on its
 * document's embedding, so a document the embed job has not reached keeps
 * the semantic match it had before it was chunked. The keyword score counts
 * the question's words in the title and the passage together, so a passage
 * with more of them wins within its document; ties go to the earliest passage.
 */
export async function rankDocumentPassages(
  arms: Pick<Arms, 'side' | 'keyword' | 'vector' | 'minScore'>,
  ids: string[] | null
): Promise<RetrievedDocument[]> {
  const c = assistantKnowledgeChunks
  const d = assistantDocuments
  const anyWord = documentWordHits(arms.keyword)
  // Each full-text word is counted from the indexes (one scan per word for
  // the whole query), so a passage's text is parsed only once, for the
  // density. A substring word is looked for in the passage and the title.
  const matched = keywordWordCount(arms.keyword, (word) =>
    word.kind === 'word'
      ? sql`(
          ${c.id} IN (SELECT ${c.id} FROM ${c} WHERE ${c.documentId} IS NOT NULL AND to_tsvector('simple', ${c.content}) @@ ${word.query})
          OR ${c.documentId} IN (SELECT ${d.id} FROM ${d} WHERE to_tsvector('simple', ${d.title}) @@ ${word.query})
        )`
      : sql`(${c.content} LIKE ${word.pattern} OR ${d.title} LIKE ${word.pattern})`
  )
  const keyword = keywordScoreFromCount(
    arms.keyword,
    matched,
    sql`(to_tsvector('simple', ${d.title}) || to_tsvector('simple', ${c.content}))`
  )
  // The passages with the most words, of documents this search may read, a
  // document's best passage before any document's second; the ids are fixed
  // before any passage's text is parsed for its score.
  const keywordHit = arms.keyword
    ? sql`${c.id} IN (
        SELECT ${c.id} FROM ${c} INNER JOIN ${d} ON ${d.id} = ${c.documentId}
        WHERE ${d.deletedAt} IS NULL AND ${d.status} = 'ready' AND ${documentAvailableTo(arms.side)}
          AND ${anyWord} AND ${keywordCoverageMet(arms.keyword, matched)}
        ORDER BY row_number() OVER (PARTITION BY ${c.documentId} ORDER BY ${matched} DESC, ${c.ordinal}),
          ${matched} DESC
        LIMIT ${KEYWORD_PASSAGE_SHORTLIST}
      )`
    : sql`false`
  const embedding = sql`COALESCE(${c.embedding}, ${d.embedding})`
  const rowScore = score(arms, keyword, embedding)
  const candidate =
    arms.vector && ids ? shortlistCandidates(arms.vector, ids, keywordHit, arms.side) : undefined

  const rows = await db
    .selectDistinctOn([c.documentId], {
      id: d.id,
      title: d.title,
      heading: c.heading,
      content: c.content,
      score: rowScore.as('score'),
      availableToAgent: d.availableToAgent,
      updatedAt: d.updatedAt,
    })
    .from(c)
    .innerJoin(d, eq(d.id, c.documentId))
    .where(
      and(
        isNull(d.deletedAt),
        eq(d.status, 'ready'),
        documentAvailableTo(arms.side),
        candidate,
        matches(arms, keywordHit, embedding)
      )
    )
    // By the output column, so the score is computed once per passage.
    .orderBy(c.documentId, sql`score DESC`, c.ordinal)

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    excerpt: passageExcerpt(r.heading, r.content),
    score: Number(r.score),
    availableToAgent: r.availableToAgent,
    updatedAt: r.updatedAt,
  }))
}

/** Passage search: the shortlist when the index fills it, else every passage. */
async function passageQuery(arms: Arms): Promise<RetrievedDocument[]> {
  const ids = arms.vector
    ? await fetchShortlist(
        documentShortlistQuery(arms.vector, arms.shortlist, arms.side),
        arms.shortlist
      )
    : null
  return rankDocumentPassages(arms, ids)
}

/** Documents with no passages yet, searched whole-row as before passages existed. */
async function wholeRowQuery(arms: Arms, topK: number): Promise<RetrievedDocument[]> {
  const d = assistantDocuments
  // No index: these rows wait for the startup backfill to split them. The
  // content is capped, as a whole document can pass the tsvector size limit.
  const plain = sql`${d.title} || ' ' || left(${d.content}, ${WHOLE_ROW_KEYWORD_CHARS}::int)`
  const text = sql`to_tsvector('simple', ${plain})`
  const keyword = keywordScore(arms.keyword, text, plain)
  const embedding = sql`${d.embedding}`
  const rowScore = score(arms, keyword, embedding)

  const rows = await db
    .select({
      id: d.id,
      title: d.title,
      content: sql<string>`left(${d.content}, ${DOCUMENTS_CONTEXT_CHARS})`,
      score: rowScore,
      availableToAgent: d.availableToAgent,
      updatedAt: d.updatedAt,
    })
    .from(d)
    .where(
      and(
        isNull(d.deletedAt),
        // A document being read (or that could not be read) has no text to give.
        eq(d.status, 'ready'),
        documentAvailableTo(arms.side),
        sql`NOT EXISTS (SELECT 1 FROM ${assistantKnowledgeChunks} WHERE ${assistantKnowledgeChunks.documentId} = ${d.id})`,
        matches(
          arms,
          sql`(${keywordMatch(arms.keyword, text, plain)} AND ${keyword} > 0)`,
          embedding
        )
      )
    )
    .orderBy(sql`${rowScore} DESC`, sql`${d.updatedAt} DESC`)
    .limit(topK)

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    excerpt: (r.content ?? '').slice(0, KNOWLEDGE_SNIPPET_CHARS),
    score: Number(r.score),
    availableToAgent: r.availableToAgent,
    updatedAt: r.updatedAt,
  }))
}

/**
 * Retrieve the top-k most relevant knowledge documents for a query, each
 * with its best passage. Hybrid when a query embedding is available,
 * keyword (the question's words) otherwise. Only documents available to the ceiling's
 * assistant are read (`sideForCeiling`).
 */
export async function retrieveAssistantDocuments(
  query: string,
  ceiling: ContentAudience,
  options: RetrieveDocumentsOptions = {}
): Promise<RetrievedDocument[]> {
  const topK = options.topK ?? DOCUMENTS_TOP_K
  const embedding = await generateEmbedding(query, {
    pipelineStep: 'assistant_document_query',
  })
  const arms: Arms = {
    side: sideForCeiling(ceiling),
    // Substring words are read off every passage's text, unindexed: only
    // when there is no embedding to find passages by meaning instead.
    keyword: keywordSearch(query, { substrings: !embedding }),
    vector: embedding ? `[${embedding.join(',')}]` : null,
    minScore: options.minScore ?? DOCUMENTS_SEMANTIC_SIMILARITY_FLOOR,
    shortlist: options.shortlist ?? KNOWLEDGE_SEMANTIC_SHORTLIST,
  }

  const [passages, wholeRows] = await Promise.all([passageQuery(arms), wholeRowQuery(arms, topK)])
  // Equal scores go to the newest document.
  return [...passages, ...wholeRows]
    .sort((a, b) => b.score - a.score || b.updatedAt.getTime() - a.updatedAt.getTime())
    .slice(0, topK)
}

/**
 * The knowledge-documents `KnowledgeSource`: wraps
 * `retrieveAssistantDocuments`, mapping its rows onto `RetrievedItem`.
 * Dynamically imported by `resolveKnowledgeSources` only when the resolved
 * agent's `documents` knowledge toggle is on.
 */
export const documentsKnowledgeSource: KnowledgeSource = {
  sourceType: 'document',
  async retrieve(query, ceiling, opts) {
    const rows = await retrieveAssistantDocuments(query, ceiling, { topK: opts.topK })
    return rows.map((d): RetrievedItem => ({
      id: d.id,
      sourceType: 'document' as const,
      title: d.title,
      excerpt: d.excerpt,
      score: d.score,
      updatedAt: d.updatedAt.toISOString(),
      citation: {
        type: 'document' as const,
        id: d.id,
        title: d.title,
        // No public page exists for an uploaded document: the citation
        // carries its title with an empty URL. One the Agent may not use is
        // not customer-safe: flag it for the copilot leak gate.
        url: '',
        ...(d.availableToAgent ? {} : { internal: true }),
      },
    }))
  },
}
