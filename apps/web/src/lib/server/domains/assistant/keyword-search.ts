/**
 * The keyword arm of the assistant's knowledge search: Postgres full-text
 * matching on a question's words, one at a time.
 *
 * A customer's question is a sentence, and a passage that answers it rarely
 * contains the sentence verbatim. So the question is split into its words,
 * and a row matches when it contains ANY of them (an OR of per-word
 * tsqueries; `websearch_to_tsquery` would AND them). The score then rewards
 * rows that contain more of the words: that ordering is what lets a search
 * with no embedding model rank its hits at all.
 *
 * LANGUAGE. Every tsvector here is built with the `'simple'` text-search
 * configuration: lowercased words, no stemming, no stopwords, so a workspace
 * in any language is matched the same way. A word of four or more characters
 * is matched as a prefix ("export" finds "exports" and "exporting"), which
 * stands in for stemming. Very common words are dropped from the question
 * (`STOPWORDS`, a short list for a few languages) so "how" or "the" cannot
 * make every row a hit.
 *
 * INDEXES. Each caller matches with `to_tsvector('simple', <its column>)`
 * written exactly as its GIN expression index is (see `packages/db`), so the
 * match can be answered from the index. `'simple'` must stay a literal in
 * that SQL: as a bound parameter the planner cannot match the index.
 *
 * SAFETY. The question never reaches SQL as text: each word is a bound
 * parameter, and a word is only letters and digits (everything else splits
 * words), so `%`, `_`, `&`, `|`, `!`, `:` and quotes are never operators or
 * wildcards. Each word becomes a tsquery through `plainto_tsquery`, or for a
 * prefix through `to_tsquery` over `quote_literal(word)`, which Postgres
 * quotes itself.
 */
import { sql, type SQL } from 'drizzle-orm'

/** The most words of a question searched; a longer question keeps its first ones. */
export const KEYWORD_MAX_TERMS = 12

/** Words this long or longer match as a prefix. */
const PREFIX_MIN_LENGTH = 4

/**
 * The share of the question's words a row must contain to count as a hit.
 * One incidental word of a long question is not a match; for a question of
 * up to three words, one word is.
 */
export const KEYWORD_MIN_COVERAGE = 1 / 3

/**
 * The keyword score, 0..1: mostly the share of the question's words the row
 * contains, plus `ts_rank_cd` (cover density, normalized to 0..1) to order
 * rows that contain the same share by how often and how close together the
 * words appear.
 */
export const KEYWORD_COVERAGE_WEIGHT = 0.8
export const KEYWORD_DENSITY_WEIGHT = 0.2

/**
 * Words too common to tell rows apart, in a few widely used languages. The
 * `'simple'` configuration has no stopwords of its own. A question made only
 * of these words still searches on them.
 */
const STOPWORDS = new Set(
  [
    // English
    'about after all also and any are because been but can cannot could did does doing don for from get had has have her here his how into its just like more most not now off one only other our out over please should some such than that the their them then there these they this those too very was way were what when where which while who why will with would you your',
    // German
    'aber auch auf aus bei das dass dem den der die ein eine einen einer für ich ist kann mit nicht oder sich sie sind und von wie wir zum zur',
    // French
    'avec ces comment dans des est les leur mais mon nous par pas peut pour que qui sur une vous',
    // Spanish and Portuguese
    'como con del el esta este las los mas muy não para pero por qué sus uma una uno',
    // Italian and Dutch
    'che della gli het non een van voor zijn',
  ]
    .join(' ')
    .split(' ')
)

/** A word worth searching on: three or more characters, or two outside ASCII (CJK, Korean). */
function meaningful(word: string): boolean {
  const length = [...word].length
  const ascii = [...word].every((ch) => ch.charCodeAt(0) < 128)
  return length >= 3 || (!ascii && length >= 2)
}

/**
 * The question's words to search on: split on anything that is not a letter
 * or digit, lowercased, deduplicated, short and common words dropped (unless
 * nothing else is left), and capped at `KEYWORD_MAX_TERMS`.
 */
export function keywordTerms(query: string): string[] {
  const words = [
    ...new Set(
      query
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length > 0)
    ),
  ]
  const kept = words.filter((w) => meaningful(w) && !STOPWORDS.has(w))
  return (kept.length > 0 ? kept : words).slice(0, KEYWORD_MAX_TERMS)
}

/** One word's tsquery, the word a bound parameter. */
function termTsQuery(term: string): SQL {
  return [...term].length >= PREFIX_MIN_LENGTH
    ? sql`to_tsquery('simple', quote_literal(${term}) || ':*')`
    : sql`plainto_tsquery('simple', ${term})`
}

/** A question's keyword search: its words, each word's tsquery, and their OR. */
export interface KeywordSearch {
  terms: string[]
  /** One tsquery per word, in `terms` order. */
  termQueries: SQL[]
  /** The OR of every word's tsquery: a row containing any word matches it. */
  anyTerm: SQL
}

/** The keyword search for a question, or null when it has no words at all. */
export function keywordSearch(query: string): KeywordSearch | null {
  const terms = keywordTerms(query)
  if (terms.length === 0) return null
  const termQueries = terms.map(termTsQuery)
  return { terms, termQueries, anyTerm: sql`(${sql.join(termQueries, sql` || `)})` }
}

/**
 * Whether `tsvector` contains any of the question's words. Write `tsvector`
 * exactly as the column's GIN index expression so the index answers it.
 * Always false for a question with no words.
 */
export function keywordMatch(search: KeywordSearch | null, tsvector: SQL): SQL {
  if (!search) return sql`false`
  return sql`(${tsvector} @@ ${search.anyTerm})`
}

/**
 * The keyword score of `tsvector`, 0..1, and 0 for a row with less than
 * `KEYWORD_MIN_COVERAGE` of the question's words (so `> 0` is the hit test).
 *
 * `tsvector` is computed once per row: the `OFFSET 0` fences the subquery so
 * the planner does not copy the expression into each word's test, which would
 * parse the row's text once per word.
 */
export function keywordScore(search: KeywordSearch | null, tsvector: SQL): SQL<number> {
  if (!search) return sql<number>`0::float8`
  const n = search.terms.length
  const matched = sql`(SELECT count(*) FROM unnest(ARRAY[${sql.join(search.termQueries, sql`, `)}]) AS term(q) WHERE kw.tsv @@ term.q)::float8`
  return sql<number>`(
    SELECT CASE WHEN ${matched} / ${n}::float8 >= ${KEYWORD_MIN_COVERAGE}::float8 - 1e-9
      THEN ${KEYWORD_COVERAGE_WEIGHT}::float8 * ${matched} / ${n}::float8
         + ${KEYWORD_DENSITY_WEIGHT}::float8 * ts_rank_cd(kw.tsv, ${search.anyTerm}, 32)
      ELSE 0::float8 END
    FROM (SELECT ${tsvector} AS tsv OFFSET 0) AS kw
  )`
}
