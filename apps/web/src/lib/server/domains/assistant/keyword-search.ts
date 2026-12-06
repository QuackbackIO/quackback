/**
 * The keyword arm of the assistant's knowledge search: matching on a
 * question's words, one at a time.
 *
 * A customer's question is a sentence, and a passage that answers it rarely
 * contains the sentence verbatim. So the question is split into its words,
 * and a row matches when it contains ANY of them (an OR of per-word tests;
 * `websearch_to_tsquery` would AND them). The score then rewards rows that
 * contain more of the words: that ordering is what lets a search with no
 * embedding model rank its hits at all.
 *
 * LANGUAGE. The words come from `keywordSearchTerms` (lib/shared/
 * keyword-terms). A word of a language written with spaces is matched by
 * Postgres full text, with the `'simple'` configuration: lowercased words,
 * no stemming, no stopwords, so a workspace in any of these languages is
 * matched the same way. A word of four or more characters is matched as a
 * prefix ("export" finds "exports" and "exporting"), which stands in for
 * stemming. Chinese, Japanese and Thai run words together, and `'simple'`
 * reads a whole run as one token, so their words are matched as substrings
 * of the text (`LIKE '%word%'`) instead. No index serves a substring match,
 * so the large tables (document and web passages, conversation summaries)
 * search substrings only with no query embedding (`keywordSearch` with
 * `substrings: false` otherwise); a large workspace in these languages
 * searches best with an embedding model.
 *
 * INDEXES. Each caller matches with `to_tsvector('simple', <its column>)`
 * written exactly as its GIN expression index is (see `packages/db`), so the
 * match can be answered from the index. `'simple'` must stay a literal in
 * that SQL: as a bound parameter the planner cannot match the index. A
 * search with no substring words emits only the full-text test.
 *
 * SAFETY. The question never reaches SQL as text: each word is a bound
 * parameter, and a word is only letters, combining marks and digits
 * (everything else splits words), so `%`, `_`, `&`, `|`, `!`, `:` and quotes
 * are never operators or wildcards. Each full-text word becomes a tsquery
 * through `plainto_tsquery`, or for a prefix through `to_tsquery` over
 * `quote_literal(word)`, which Postgres quotes itself; a substring word's
 * `LIKE` pattern has its wildcards escaped as well.
 */
import { sql, type SQL } from 'drizzle-orm'
import { KEYWORD_MAX_TERMS, keywordSearchTerms } from '@/lib/shared/keyword-terms'
import { likeText } from './search-match'

export { KEYWORD_MAX_TERMS }

/**
 * How many passages the keyword arm of document and web search scores: those
 * with the most of the question's words, counted from the index. Scoring
 * reads each passage's text once, so a common word found in thousands of
 * passages would otherwise cost seconds. Like the semantic shortlist, wide
 * enough that one long manual cannot take every place.
 */
export const KEYWORD_PASSAGE_SHORTLIST = 200

/** Words this long or longer match as a prefix. */
const PREFIX_MIN_LENGTH = 4

/**
 * The share of the question's words a row must contain to count as a hit.
 * One incidental word of a long question is not a match; for a question of
 * up to three words, one word is.
 */
export const KEYWORD_MIN_COVERAGE = 1 / 3

/** The question's words to search on, as text (see `keywordSearchTerms`). */
export function keywordTerms(query: string): string[] {
  return keywordSearchTerms(query).map((term) => term.text)
}

/** One word's tsquery, the word a bound parameter. */
function termTsQuery(term: string): SQL {
  return [...term].length >= PREFIX_MIN_LENGTH
    ? sql`to_tsquery('simple', quote_literal(${term}) || ':*')`
    : sql`plainto_tsquery('simple', ${term})`
}

/** How one word is tested: its tsquery, or its `LIKE` pattern on the text. */
export type KeywordWordTest = { kind: 'word'; query: SQL } | { kind: 'substring'; pattern: string }

/** A question's keyword search: its words and how each is tested. */
export interface KeywordSearch {
  terms: string[]
  /** One test per word, in `terms` order. */
  tests: KeywordWordTest[]
  /** The OR of the full-text words' tsqueries; null when there are none. */
  anyTerm: SQL | null
  /** The substring words' `LIKE` patterns. */
  patterns: string[]
}

/**
 * The keyword search for a question, or null when it has no words at all.
 * With `substrings: false` the substring words are left out, as for a large
 * table searched with a query embedding (see LANGUAGE above).
 */
export function keywordSearch(
  query: string,
  options: { substrings?: boolean } = {}
): KeywordSearch | null {
  const words = keywordSearchTerms(query, options)
  if (words.length === 0) return null
  const tests = words.map((term): KeywordWordTest =>
    term.kind === 'word'
      ? { kind: 'word', query: termTsQuery(term.text) }
      : { kind: 'substring', pattern: `%${likeText(term.text)}%` }
  )
  const queries = tests.flatMap((t) => (t.kind === 'word' ? [t.query] : []))
  return {
    terms: words.map((term) => term.text),
    tests,
    anyTerm: queries.length > 0 ? sql`(${sql.join(queries, sql` || `)})` : null,
    patterns: tests.flatMap((t) => (t.kind === 'substring' ? [t.pattern] : [])),
  }
}

/**
 * Whether a row contains any of the question's words: `tsvector` (written
 * exactly as the column's GIN index expression so the index answers it) for
 * the full-text words, `text` (the same columns as plain text) for the
 * substring words. Always false for a question with no words.
 */
export function keywordMatch(search: KeywordSearch | null, tsvector: SQL, text: SQL): SQL {
  if (!search) return sql`false`
  const parts: SQL[] = []
  if (search.anyTerm) parts.push(sql`${tsvector} @@ ${search.anyTerm}`)
  for (const pattern of search.patterns) parts.push(sql`${text} LIKE ${pattern}`)
  return sql`(${sql.join(parts, sql` OR `)})`
}

/**
 * `keywordMatch` as one test per arm: the full-text words (answered by the
 * GIN index) and the substring words (a scan). A caller that needs the index
 * writes one SELECT per arm and UNIONs them: under one `OR` the planner
 * cannot use the index and parses every row's text.
 */
export function keywordMatchArms(search: KeywordSearch | null, tsvector: SQL, text: SQL): SQL[] {
  if (!search) return []
  const arms: SQL[] = []
  if (search.anyTerm) arms.push(sql`${tsvector} @@ ${search.anyTerm}`)
  if (search.patterns.length > 0) {
    const likes = search.patterns.map((pattern) => sql`${text} LIKE ${pattern}`)
    arms.push(sql`(${sql.join(likes, sql` OR `)})`)
  }
  return arms
}

/** Whether `matched` of the question's words reach `KEYWORD_MIN_COVERAGE`. */
export function keywordCoverageMet(search: KeywordSearch | null, matched: SQL): SQL {
  if (!search) return sql`false`
  const needed = Math.ceil(search.terms.length * KEYWORD_MIN_COVERAGE - 1e-9)
  return sql`(${matched} >= ${needed}::int)`
}

/**
 * How many of the question's words a row contains, from `hasWord`: the SQL
 * test for one word. For a full-text word, pass a test the GIN index
 * answers, such as `id IN (SELECT id FROM t WHERE to_tsvector('simple', col)
 * @@ word)`: each word is then one index scan for the whole query, and no
 * row's text is parsed to count. A substring word is a `LIKE` on the row's
 * own text.
 */
export function keywordWordCount(
  search: KeywordSearch | null,
  hasWord: (word: KeywordWordTest) => SQL
): SQL<number> {
  if (!search) return sql<number>`0`
  const parts = search.tests.map((t) => sql`(CASE WHEN ${hasWord(t)} THEN 1 ELSE 0 END)`)
  return sql<number>`(${sql.join(parts, sql` + `)})`
}

/**
 * The keyword score, 0..1: `(matched + density) / (n + 1)`, where `matched`
 * is how many of the question's `n` words the row contains and `density` is
 * `ts_rank_cd` over `tsvector`, normalized to 0..1 (how often and how close
 * together the full-text words appear; 0 with none). Density is worth less
 * than one more word, so a row with more of the words always ranks above one
 * with fewer; among rows with the same words, the denser one wins. A row
 * below `KEYWORD_MIN_COVERAGE` scores 0 (so `> 0` is the hit test).
 */
export function keywordScoreFromCount(
  search: KeywordSearch | null,
  matched: SQL,
  tsvector: SQL
): SQL<number> {
  if (!search) return sql<number>`0::float8`
  const density = search.anyTerm ? sql`ts_rank_cd(${tsvector}, ${search.anyTerm}, 32)` : sql`0`
  return sql<number>`(CASE WHEN ${keywordCoverageMet(search, matched)}
    THEN (${matched} + ${density}) / ${search.terms.length + 1}::float8
    ELSE 0::float8 END)`
}

/**
 * `keywordScoreFromCount` for a small table, counting the words on the row's
 * own `tsvector` and `text`. Each is computed once per row: the `OFFSET 0`
 * fences the subquery so the planner does not copy the expression into each
 * word's test, which would parse the row's text once per word.
 */
export function keywordScore(search: KeywordSearch | null, tsvector: SQL, text: SQL): SQL<number> {
  if (!search) return sql<number>`0::float8`
  const columns: SQL[] = []
  const counts: SQL[] = []
  const queries = search.tests.flatMap((t) => (t.kind === 'word' ? [t.query] : []))
  if (queries.length > 0) {
    columns.push(sql`${tsvector} AS tsv`)
    counts.push(
      sql`(SELECT count(*) FROM unnest(ARRAY[${sql.join(queries, sql`, `)}]) AS term(q) WHERE kw.tsv @@ term.q)::int`
    )
  }
  if (search.patterns.length > 0) {
    columns.push(sql`${text} AS txt`)
    for (const pattern of search.patterns) {
      counts.push(sql`(CASE WHEN kw.txt LIKE ${pattern} THEN 1 ELSE 0 END)`)
    }
  }
  const matched = sql`(${sql.join(counts, sql` + `)})`
  return sql<number>`(
    SELECT ${keywordScoreFromCount(search, matched, sql`kw.tsv`)}
    FROM (SELECT ${sql.join(columns, sql`, `)} OFFSET 0) AS kw
  )`
}
