/**
 * Past-conversation-summaries grounding source for Quackback AI (P2-A.4).
 *
 * A fourth `KnowledgeSource` (see `./retrieval-sources`) alongside the
 * knowledge base, feedback posts, and admin-curated snippets: retrieval over
 * `conversation_summaries` rows (see `./conversation-summary.service`),
 * generated once per conversation when it closes. Ranking is semantic
 * (pgvector cosine over `conversationSummaries.embedding`) blended with word
 * search over the summary text (`./keyword-search`) when a query embedding is
 * available, word search alone otherwise; mirrors `snippets-retrieval.ts`'s
 * two-path shape.
 *
 * THE SAFETY-CRITICAL DIFFERENCE from every other source: this one is scoped
 * per CUSTOMER, not per audience ceiling. `ContentAudience` governs how
 * privileged a piece of CONTENT is (public/team/internal); it says nothing
 * about WHOSE history a viewer may read. A conversation's own summary is
 * never more than as private as that customer's other conversations, so the
 * ceiling plays no role here — the mandatory predicate is
 * `visitorPrincipalId = <the current conversation's customer>`, always, on
 * every surface. Without it, one customer's support history would leak into
 * another customer's answer, which is a severe breach — worse than getting
 * the audience ceiling wrong, since the mistake crosses workspaces' own
 * customers rather than merely over-sharing content tier.
 *
 * `retrieveConversationSummaries` enforces this by refusing to run at all
 * without a `customerPrincipalId`: a caller with no real customer to scope to
 * (the admin sandbox, or a context nobody threaded a conversation into) gets
 * `[]`, never an unscoped query. Never relax this into "no filter" as a
 * fallback — a missing scope must read as "nothing", not "everything".
 * registered per the agent's config-v3 knowledge toggles (resolveAssistantKnowledgeSnapshot)
 * `resolveKnowledgeSources`), default off.
 *
 * Customer scope is necessary but not sufficient on a teammate surface: the
 * same customer can have conversations owned by teams the asking teammate
 * cannot open. So every query also joins the parent conversation through
 * `conversationFilter(viewer)`, the same visibility the inbox applies. The
 * viewer is the asking teammate, never Quackback AI's own service actor (which
 * `conversationFilter` treats as workspace-wide), so a missing or
 * unscoped-service viewer returns nothing, like the closed-tickets source.
 */
import { db, conversationSummaries, conversations, and, desc, eq, ne, sql } from '@/lib/server/db'
import type { SQL } from 'drizzle-orm'
import type { PrincipalId, ConversationId } from '@quackback/ids'
import { generateEmbedding } from '@/lib/server/domains/embeddings/embedding.service'
import { conversationFilter } from '@/lib/server/policy/conversations'
import { isUnscopedService, type Actor } from '@/lib/server/policy/types'
import type { ContentAudience } from './audience'
import { keywordMatch, keywordScore, keywordSearch, type KeywordSearch } from './keyword-search'
import {
  KNOWLEDGE_SNIPPET_CHARS,
  type KnowledgeSource,
  type RetrievedItem,
} from './retrieval-sources'

/** Cosine-similarity floor for the semantic path. Rows below it are absent. */
export const CONVERSATION_SUMMARIES_SEMANTIC_SIMILARITY_FLOOR = 0.35

/** Blend weights for the hybrid score, as for documents. Both arms are 0..1. */
export const CONVERSATION_SUMMARIES_KEYWORD_WEIGHT = 0.4
export const CONVERSATION_SUMMARIES_SEMANTIC_WEIGHT = 0.6

/** Default number of past summaries retrieved per query. */
export const CONVERSATION_SUMMARIES_TOP_K = 5

/** Recency window: a summary older than this is never retrieved, however well it matches. */
export const CONVERSATION_SUMMARIES_RECENCY_WINDOW_SQL = sql`now() - interval '180 days'`

/** Generic title: a past conversation has no natural headline the way a KB
 *  article or a post does, and the excerpt (the summary text itself) carries
 *  the actual content the model reasons over. */
const PAST_CONVERSATION_TITLE = 'Past conversation'

export interface RetrievedConversationSummary {
  conversationId: string
  summary: string
  score: number
  /** When the summary row was created (≈ when that conversation closed), for
   *  the copilot citation freshness line (see RetrievedItem.updatedAt in
   *  retrieval-sources.ts) — a summary has no meaningful edit history of its
   *  own, so creation IS its natural timestamp. */
  createdAt: Date
}

export interface RetrieveConversationSummariesOptions {
  topK?: number
  minScore?: number
  /** The current conversation's customer. Absent means no results — see the module doc. */
  customerPrincipalId?: PrincipalId
  /** The current conversation, excluded so a turn never grounds on its own in-progress summary. */
  conversationId?: ConversationId | null
  /** The teammate the copilot answers. Bounds retrieval to the conversations
   *  they can see; absent means nothing is returned. */
  viewer?: Actor
}

/**
 * THE mandatory scope predicate for a conversation-summaries query, shared by
 * both retrieval paths below so neither can drift from the other: only rows
 * belonging to `customerPrincipalId` whose parent conversation `viewer` can
 * see, within the recency window, excluding `excludeConversationId` (the
 * turn's own in-progress conversation) when given. Every summary query in
 * this module builds its `WHERE` from this one function, over a join to
 * `conversations` — there is no other route to this table.
 */
function conversationSummariesScopeConditions(
  customerPrincipalId: PrincipalId,
  excludeConversationId: ConversationId | null,
  viewer: Actor
) {
  const conditions = [
    conversationFilter(viewer),
    eq(conversationSummaries.visitorPrincipalId, customerPrincipalId),
    sql`${conversationSummaries.createdAt} >= ${CONVERSATION_SUMMARIES_RECENCY_WINDOW_SQL}`,
  ]
  if (excludeConversationId) {
    conditions.push(ne(conversationSummaries.conversationId, excludeConversationId))
  }
  return conditions
}

/** The summary's words, written exactly as `conversation_summaries_summary_fts_idx`. */
const summaryWords = () => sql`to_tsvector('simple', ${conversationSummaries.summary})`

/** A summary matches the keyword arm: any word (from the index), then a score above 0. */
function keywordHit(search: KeywordSearch | null, keyword: SQL): SQL {
  return sql`(${keywordMatch(search, summaryWords(), sql`${conversationSummaries.summary}`)} AND ${keyword} > 0)`
}

interface SummaryRow {
  conversationId: string
  summary: string
  score: number
  createdAt: Date
}

/** Hybrid path: a keyword hit or a semantic hit above the floor, ranked by the blend. */
async function hybridQuery(
  search: KeywordSearch | null,
  embedding: number[],
  customerPrincipalId: PrincipalId,
  excludeConversationId: ConversationId | null,
  topK: number,
  minScore: number,
  viewer: Actor
): Promise<SummaryRow[]> {
  const vectorStr = `[${embedding.join(',')}]`
  const semantic = sql<number>`COALESCE(1 - (${conversationSummaries.embedding} <=> ${vectorStr}::vector), 0)`
  const keyword = keywordScore(search, summaryWords(), sql`${conversationSummaries.summary}`)
  const score = sql<number>`(${CONVERSATION_SUMMARIES_KEYWORD_WEIGHT}::float8 * ${keyword} + ${CONVERSATION_SUMMARIES_SEMANTIC_WEIGHT}::float8 * ${semantic})`

  return (
    db
      .select({
        conversationId: conversationSummaries.conversationId,
        summary: conversationSummaries.summary,
        score: score.as('score'),
        createdAt: conversationSummaries.createdAt,
      })
      .from(conversationSummaries)
      .innerJoin(conversations, eq(conversations.id, conversationSummaries.conversationId))
      .where(
        and(
          ...conversationSummariesScopeConditions(
            customerPrincipalId,
            excludeConversationId,
            viewer
          ),
          sql`(
            ${keywordHit(search, keyword)}
            OR (
              ${conversationSummaries.embedding} IS NOT NULL
              AND 1 - (${conversationSummaries.embedding} <=> ${vectorStr}::vector) > ${minScore}
            )
          )`
        )
      )
      // Ordered by the score alias, not an index-ordered `<=>`, so the scope
      // filter applies before LIMIT.
      .orderBy(sql`score DESC`)
      .limit(topK)
  )
}

/** Keyword-only fallback when embedding generation is unavailable: ranked by
 *  the keyword score (the share of the question's words the summary
 *  contains), the newest first among equals. */
async function keywordQuery(
  search: KeywordSearch | null,
  customerPrincipalId: PrincipalId,
  excludeConversationId: ConversationId | null,
  topK: number,
  viewer: Actor
): Promise<SummaryRow[]> {
  const keyword = keywordScore(search, summaryWords(), sql`${conversationSummaries.summary}`)

  return db
    .select({
      conversationId: conversationSummaries.conversationId,
      summary: conversationSummaries.summary,
      score: keyword.as('score'),
      createdAt: conversationSummaries.createdAt,
    })
    .from(conversationSummaries)
    .innerJoin(conversations, eq(conversations.id, conversationSummaries.conversationId))
    .where(
      and(
        ...conversationSummariesScopeConditions(customerPrincipalId, excludeConversationId, viewer),
        keywordHit(search, keyword)
      )
    )
    .orderBy(sql`score DESC`, desc(conversationSummaries.createdAt))
    .limit(topK)
}

/**
 * Retrieve the top-k most relevant past-conversation summaries for the SAME
 * customer as the current conversation. Past support history is team-only,
 * even when it belongs to the same customer, so a public turn returns nothing.
 * Also returns `[]` without querying when `customerPrincipalId` is absent, or
 * when there is no viewer or the viewer is an unscoped service principal
 * (Quackback AI's own actor must never stand in for the teammate).
 */
export async function retrieveConversationSummaries(
  query: string,
  ceiling: ContentAudience,
  options: RetrieveConversationSummariesOptions = {}
): Promise<RetrievedConversationSummary[]> {
  const { customerPrincipalId, viewer } = options
  if (ceiling === 'public' || !customerPrincipalId) return []
  if (!viewer || isUnscopedService(viewer)) return []

  const topK = options.topK ?? CONVERSATION_SUMMARIES_TOP_K
  const minScore = options.minScore ?? CONVERSATION_SUMMARIES_SEMANTIC_SIMILARITY_FLOOR
  const excludeConversationId = options.conversationId ?? null

  const embedding = await generateEmbedding(query, {
    pipelineStep: 'assistant_summaries_query',
  })

  // Substring words are read off each summary's text, unindexed: only when
  // there is no embedding to find summaries by meaning instead.
  const search = keywordSearch(query, { substrings: !embedding })
  const rows = embedding
    ? await hybridQuery(
        search,
        embedding,
        customerPrincipalId,
        excludeConversationId,
        topK,
        minScore,
        viewer
      )
    : await keywordQuery(search, customerPrincipalId, excludeConversationId, topK, viewer)

  return rows.map((r) => ({
    conversationId: r.conversationId,
    summary: r.summary,
    score: Number(r.score),
    createdAt: r.createdAt,
  }))
}

/**
 * The conversation-summaries `KnowledgeSource`: wraps
 * `retrieveConversationSummaries`, mapping its customer-scoped rows onto
 * `RetrievedItem`. Dynamically imported by `resolveKnowledgeSources` only
 * when `assistantKnowledge` is on. The item id (and the
 * citation's `id`) is the PAST CONVERSATION's id, not the summary row's own
 * id — that is what "links to the past conversation" means, and it is what
 * the model cites back.
 */
export const conversationSummariesKnowledgeSource: KnowledgeSource = {
  sourceType: 'summary',
  async retrieve(query, ceiling, opts) {
    const rows = await retrieveConversationSummaries(query, ceiling, {
      topK: opts.topK,
      customerPrincipalId: opts.customerPrincipalId,
      conversationId: opts.conversationId,
      viewer: opts.viewer,
    })
    return rows.map((r): RetrievedItem => ({
      id: r.conversationId,
      sourceType: 'summary' as const,
      title: PAST_CONVERSATION_TITLE,
      excerpt: r.summary.slice(0, KNOWLEDGE_SNIPPET_CHARS),
      score: r.score,
      updatedAt: r.createdAt.toISOString(),
      citation: {
        type: 'summary' as const,
        id: r.conversationId,
        title: PAST_CONVERSATION_TITLE,
        // No cross-surface-safe URL: unlike a KB article or a post, a past
        // conversation isn't necessarily viewable from wherever this
        // citation renders (e.g. the widget), so this stays title-referential
        // only, like a snippet's.
        url: '',
        // Another conversation's content is never customer-facing material.
        internal: true,
      },
    }))
  },
}
