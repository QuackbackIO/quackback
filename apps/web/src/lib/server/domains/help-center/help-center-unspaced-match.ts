/**
 * Keyword matching for questions in scripts written without spaces.
 *
 * Chinese, Japanese and Thai run words together, and the text-search configs
 * of help center articles read a whole run as one token, so a word inside a
 * sentence is never a full-text match. A question's words in those scripts
 * (`keywordSearchTerms` in lib/shared/keyword-terms) are matched as
 * substrings of the article's title and body instead, with or without a
 * query embedding. No index serves a substring test, so a keyword-only
 * search tests the two kinds of word in separate SELECTs of article ids,
 * UNIONed (`keywordHitConditions`): under one `OR` the full-text test could
 * not be answered from the GIN index. (Only a search with one text-search
 * config for every row, an additional language's, can use that index; a
 * main-language search picks each row's own config.) A hybrid search ORs a substring hit
 * into its match as it does a semantic one: that query already scores every
 * visible article for its cosine similarity, and help center articles are
 * few per workspace, so the substring test adds one pass over articles the
 * query reads anyway. A question with no such words searches with the full-text
 * test alone, its SQL unchanged.
 */
import type { SQL } from 'drizzle-orm'
import { sql, type helpCenterArticleTranslations, type helpCenterArticles } from '@/lib/server/db'
import { keywordSearchTerms, likeText } from '@/lib/shared/keyword-terms'

/**
 * The share of a question's unspaced-script words an article must contain to
 * count as a substring hit: for a question of up to three such words, one.
 */
const UNSPACED_MIN_COVERAGE = 1 / 3

/** How far above the keyword floor a substring hit with every word scores. */
const UNSPACED_SCORE_SPAN = 0.05

/**
 * The keyword score of an article from the question's words in unspaced
 * scripts (see `keywordSearchTerms`), each matched as a substring of
 * `title` and `content`: just above `floor` (the keyword rank floor), more
 * of the words scoring higher, so a substring hit is kept by the floor and an
 * article with the words in full-text form usually ranks above it. 0 below
 * {@link UNSPACED_MIN_COVERAGE}. Null when the question has no such words,
 * so its search stays the full-text test alone.
 */
export function unspacedWordScore(
  query: string,
  title: SQL,
  content: SQL,
  floor: number
): SQL<number> | null {
  const patterns = keywordSearchTerms(query)
    .filter((term) => term.kind === 'substring')
    .map((term) => `%${likeText(term.text)}%`)
  if (patterns.length === 0) return null
  const text = sql`(coalesce(${title}, '') || ' ' || coalesce(${content}, ''))`
  const tests = patterns.map(
    (pattern) => sql`(CASE WHEN ${text} LIKE ${pattern} THEN 1 ELSE 0 END)`
  )
  const matched = sql`(${sql.join(tests, sql` + `)})`
  const needed = Math.ceil(patterns.length * UNSPACED_MIN_COVERAGE - 1e-9)
  return sql<number>`(CASE WHEN ${matched} >= ${needed}::int
    THEN ${floor}::float8 + ${UNSPACED_SCORE_SPAN}::float8 * ${matched} / ${patterns.length}::float8
    ELSE 0::float8 END)`
}

/** A full-text keyword score, raised to the unspaced-word score when that is higher. */
export function withUnspacedScore(rank: SQL, unspaced: SQL | null): SQL<number> {
  return unspaced ? sql<number>`GREATEST(${rank}, ${unspaced})` : sql<number>`${rank}`
}

/** An `OR` clause admitting a substring hit above `floor`, or nothing. */
export function orUnspacedHit(unspaced: SQL | null, floor: number): SQL {
  return unspaced ? sql` OR ${unspaced} > ${floor}` : sql``
}

/** A table of article text with a generated `search_vector`. */
type ArticleTextTable = typeof helpCenterArticles | typeof helpCenterArticleTranslations

/**
 * The WHERE conditions of a keyword-only search of `table`: a full-text match
 * above `floor`, or with unspaced-script words, either that or a substring
 * hit (`unspaced`, built over `table`'s columns). The two are separate
 * SELECTs of ids, UNIONed, so the full-text one is answered from the
 * `search_vector` GIN index.
 */
export function keywordHitConditions(
  table: ArticleTextTable,
  tsQuery: SQL,
  unspaced: SQL | null,
  floor: number
): SQL[] {
  const fullText = [
    sql`${table.searchVector} @@ ${tsQuery}`,
    sql`ts_rank(${table.searchVector}, ${tsQuery}) > ${floor}`,
  ]
  if (!unspaced) return fullText
  return [
    sql`${table.id} IN (
      SELECT ${table.id} FROM ${table} WHERE ${fullText[0]} AND ${fullText[1]}
      UNION
      SELECT ${table.id} FROM ${table} WHERE ${unspaced} > ${floor}
    )`,
  ]
}
