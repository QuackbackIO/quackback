/**
 * Changelog grounding source for Quackback AI.
 *
 * A `KnowledgeSource` (see `./retrieval-sources`) over `changelog_entries`:
 * retrieval with the same audience-scoped hybrid shape as `posts-retrieval.ts`
 * — semantic (pgvector cosine over `changelogEntries.embedding`) blended with
 * a keyword arm when a query embedding is available, keyword-only otherwise.
 * Entries are embedded on publish/edit by `changelog-embedding.service.ts`.
 * The keyword arm is word search (`./keyword-search`): an entry containing
 * any of the question's words in its title or content, scored by how many it
 * contains, over the `'simple'` GIN expression index (0336).
 *
 * THE VISIBILITY CEILING: a `public` ceiling (the Agent) sees PUBLISHED
 * entries only — the customer-facing changelog — cited with a public
 * `/changelog/<id>` URL and never flagged internal. A `team`/`internal`
 * ceiling (the copilot) ALSO sees drafts and scheduled entries, flagged
 * `internal: true` (the copilot leak gate) and linked to the admin editor.
 * Registered per the agent's config-v3 knowledge toggles (see
 * `resolveKnowledgeSources`); per-agent toggles arrive in Phase 3.
 */
import { nativePassageSearch } from './native-passage-search'
import { db, changelogEntries, and, isNull, sql } from '@/lib/server/db'
import type { SQL } from 'drizzle-orm'
import { isChangelogOpenToAnonymous } from '@/lib/server/domains/changelog/changelog.audience'
import { categoryGateCondition } from '@/lib/server/domains/changelog/changelog-category.service'
import { ANONYMOUS_ACTOR } from '@/lib/server/policy/types'
import { generateEmbedding } from '@/lib/server/domains/embeddings/embedding.service'
import type { ContentAudience } from './audience'
import { keywordMatch, keywordScore, keywordSearch, type KeywordSearch } from './keyword-search'
import {
  KNOWLEDGE_PASSAGE_CHARS,
  type KnowledgeSource,
  type RetrievedItem,
} from './retrieval-sources'

/** Blend weights for the hybrid score. Mirrors the posts retrieval tuning
 *  (posts-retrieval.ts) but kept as its own constants — the two corpora may
 *  need to diverge as usage data comes in. */
export const CHANGELOG_KEYWORD_WEIGHT = 0.4
export const CHANGELOG_SEMANTIC_WEIGHT = 0.6

/** Cosine-similarity floor for the semantic arm. Rows below it are absent. */
export const CHANGELOG_SEMANTIC_SIMILARITY_FLOOR = 0.35

/** Default number of changelog entries retrieved per query. */
export const CHANGELOG_TOP_K = 5

/** Per-entry content budget for the retrieval context (trimmed in SQL). */
export const CHANGELOG_CONTEXT_CHARS = 4000

/** Public changelog path for a published entry. */
function publicChangelogUrl(entryId: string): string {
  return `/changelog/${entryId}`
}

/** Admin changelog editor deep link for a draft/scheduled entry (team only). */
function adminChangelogUrl(entryId: string): string {
  return `/admin/changelog?entry=${entryId}`
}

/**
 * THE visibility predicate for changelog entries retrieved as grounding,
 * parameterized by the turn's retrieval ceiling. Every changelog query in this
 * module builds its predicate from this single owner.
 *
 * Always excludes soft-deleted entries. Beyond that the ceiling decides: a
 * `public` ceiling (the Agent) only sees PUBLISHED entries (`published_at` set
 * and not in the future) whose labels let an anonymous visitor in — the same
 * slice the public changelog site serves an anonymous visitor — so a draft,
 * a scheduled entry or a segment-gated one can never reach a customer-facing
 * turn. A `team`/`internal` ceiling (the copilot) sees every non-deleted
 * entry, relying on the per-row `isPublished` flag for the copilot leak gate.
 * Whether the changelog is open to an anonymous visitor at all is asked once
 * per retrieval (`retrieveChangelogEntries`).
 */
export function changelogVisibilityConditions(ceiling: ContentAudience) {
  const base = [isNull(changelogEntries.deletedAt)]
  if (ceiling === 'public') {
    return [
      ...base,
      sql`${changelogEntries.publishedAt} IS NOT NULL`,
      sql`${changelogEntries.publishedAt} <= now()`,
      categoryGateCondition(ANONYMOUS_ACTOR, changelogEntries.id),
    ]
  }
  return base
}

/**
 * The entry's words, written exactly as `changelog_entries_simple_fts_idx`
 * (0336) so the index answers the match. The content is capped there so a
 * huge entry cannot pass the tsvector size limit.
 */
const entryWords = () => sql`to_tsvector('simple', ${entryText()})`

/** The entry's text, capped as in `entryWords`, for substring words. */
const entryText = () =>
  sql`${changelogEntries.title} || ' ' || left(${changelogEntries.content}, 100000)`

/** An entry matches the keyword arm: any word (from the index), then a score above 0. */
function keywordHit(search: KeywordSearch | null, keyword: SQL): SQL {
  return sql`(${keywordMatch(search, entryWords(), entryText())} AND ${keyword} > 0)`
}

/** Select the entry content pre-trimmed to the context budget. */
const trimmedContent = () =>
  sql<string>`left(${changelogEntries.content}, ${CHANGELOG_CONTEXT_CHARS})`

/** Whether the entry is publicly live right now (published, not future-dated),
 *  computed per row so a `team` query can tell a published entry from a
 *  draft/scheduled one for the leak gate + URL choice. */
const isPublished = () =>
  sql<boolean>`(${changelogEntries.publishedAt} IS NOT NULL AND ${changelogEntries.publishedAt} <= now())`

export interface RetrievedChangelogEntry {
  id: string
  title: string
  content: string
  score: number
  /** Whether the entry is publicly live: drives the citation URL (public vs
   *  admin) and the copilot leak gate on a `team` ceiling. */
  isPublished: boolean
  /** The row's last-update timestamp, for the copilot citation freshness line. */
  updatedAt: Date
}

export interface RetrieveChangelogOptions {
  topK?: number
  minScore?: number
}

interface ChangelogRow {
  id: string
  title: string
  content: string
  score: number
  isPublished: boolean
  updatedAt: Date
}

/**
 * Hybrid retrieval: an entry matches on a keyword hit OR a semantic hit above
 * the floor, ranked by the weighted blend. Both arms are 0..1: the keyword
 * arm is the share of the question's words the entry contains.
 */
async function hybridQuery(
  search: KeywordSearch | null,
  embedding: number[],
  ceiling: ContentAudience,
  topK: number,
  minScore: number
): Promise<ChangelogRow[]> {
  const vectorStr = `[${embedding.join(',')}]`
  const semantic = sql<number>`COALESCE(1 - (${changelogEntries.embedding} <=> ${vectorStr}::vector), 0)`
  const keyword = keywordScore(search, entryWords(), entryText())
  // The weights ride as query parameters, cast so postgres reads them as floats.
  const combined = sql<number>`(${CHANGELOG_KEYWORD_WEIGHT}::float8 * ${keyword} + ${CHANGELOG_SEMANTIC_WEIGHT}::float8 * ${semantic})`

  const passages = nativePassageSearch(
    'changelog',
    changelogEntries.id,
    search,
    vectorStr,
    minScore
  )
  return db
    .select({
      id: changelogEntries.id,
      title: changelogEntries.title,
      content: passages.excerpt(trimmedContent()),
      score: passages.rank(combined).as('score'),
      isPublished: isPublished().as('is_published'),
      updatedAt: changelogEntries.updatedAt,
    })
    .from(changelogEntries)
    .where(
      and(
        ...changelogVisibilityConditions(ceiling),
        sql`(
          ${keywordHit(search, keyword)}
          OR (
            ${changelogEntries.embedding} IS NOT NULL
            AND 1 - (${changelogEntries.embedding} <=> ${vectorStr}::vector) > ${minScore}
          ) OR ${passages.hit}
        )`
      )
    )
    .orderBy(sql`score DESC`)
    .limit(topK)
}

/** Keyword-only fallback when embedding generation is unavailable: ranked by
 *  the keyword score, the newest entry first among equals. */
async function keywordQuery(
  search: KeywordSearch | null,
  ceiling: ContentAudience,
  topK: number
): Promise<ChangelogRow[]> {
  const keyword = keywordScore(search, entryWords(), entryText())

  const passages = nativePassageSearch('changelog', changelogEntries.id, search)
  return db
    .select({
      id: changelogEntries.id,
      title: changelogEntries.title,
      content: passages.excerpt(trimmedContent()),
      score: passages.rank(keyword).as('score'),
      isPublished: isPublished().as('is_published'),
      updatedAt: changelogEntries.updatedAt,
    })
    .from(changelogEntries)
    .where(
      and(
        ...changelogVisibilityConditions(ceiling),
        sql`(${keywordHit(search, keyword)} OR ${passages.hit})`
      )
    )
    .orderBy(sql`score DESC`, sql`${changelogEntries.publishedAt} DESC NULLS LAST`)
    .limit(topK)
}

/**
 * Retrieve the top-k most relevant changelog entries for a query, scoped to
 * the turn's retrieval ceiling. Hybrid when a query embedding is available,
 * keyword (the question's words) otherwise. Always returns an array; empty means nothing
 * relevant (or visible) was found.
 */
export async function retrieveChangelogEntries(
  query: string,
  ceiling: ContentAudience,
  options: RetrieveChangelogOptions = {}
): Promise<RetrievedChangelogEntry[]> {
  const topK = options.topK ?? CHANGELOG_TOP_K
  const minScore = options.minScore ?? CHANGELOG_SEMANTIC_SIMILARITY_FLOOR

  // A customer-facing turn reads the changelog as an anonymous visitor would:
  // nothing while the product is off, the portal is private or the changelog
  // is for signed-in people.
  if (ceiling === 'public' && !(await isChangelogOpenToAnonymous())) return []

  const embedding = await generateEmbedding(query, {
    pipelineStep: 'assistant_changelog_query',
  })

  const search = keywordSearch(query)
  const rows = embedding
    ? await hybridQuery(search, embedding, ceiling, topK, minScore)
    : await keywordQuery(search, ceiling, topK)

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    content: r.content ?? '',
    score: Number(r.score),
    isPublished: r.isPublished,
    updatedAt: r.updatedAt,
  }))
}

/**
 * The changelog `KnowledgeSource`: wraps `retrieveChangelogEntries`, mapping
 * its audience-scoped rows onto `RetrievedItem`. Dynamically imported by
 * `resolveKnowledgeSources` only when `assistantKnowledge` is on.
 */
export const changelogKnowledgeSource: KnowledgeSource = {
  sourceType: 'changelog',
  async retrieve(query, ceiling, opts) {
    const rows = await retrieveChangelogEntries(query, ceiling, { topK: opts.topK })
    return rows.map((e): RetrievedItem => ({
      id: e.id,
      sourceType: 'changelog' as const,
      title: e.title,
      excerpt: e.content.slice(0, KNOWLEDGE_PASSAGE_CHARS),
      score: e.score,
      updatedAt: e.updatedAt.toISOString(),
      citation: {
        type: 'changelog' as const,
        id: e.id,
        title: e.title,
        // Published entries link to the public changelog and stay
        // customer-visible; drafts/scheduled entries (only reachable at a
        // team ceiling) link to the admin editor and trip the leak gate.
        url: e.isPublished ? publicChangelogUrl(e.id) : adminChangelogUrl(e.id),
        ...(e.isPublished ? {} : { internal: true }),
      },
    }))
  },
}
