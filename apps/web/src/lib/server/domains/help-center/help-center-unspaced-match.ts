/**
 * Keyword matching for questions in scripts written without spaces.
 *
 * Chinese, Japanese and Thai run words together, and the text-search configs
 * of help center articles read a whole run as one token, so a word inside a
 * sentence is never a full-text match. A run over 2047 characters is not
 * indexed at all, so for such text the substring test is the only keyword
 * match. A question's words in those scripts (`keywordSearchTerms` in
 * lib/shared/keyword-terms) are matched as substrings of the article's title
 * and body instead, with or without a query embedding.
 *
 * Korean separates words with spaces but writes particles and endings onto
 * the word before them (비밀번호를, "the password" as an object), so the
 * written word is one token and a question's bare word (비밀번호) is not a
 * full-text match. A question's Korean words are matched as substrings too,
 * alongside the full-text test, which still ranks an exact word.
 *
 * COST. No index serves a substring test: each search reads the title and
 * body of every candidate article and tests each word against them, once
 * per article for the match (the joined text and the word count are each
 * computed once per evaluation) and again for each hit's score. That is a full read of the help center's text, which
 * the search did not do before. Measured on 2,000 articles of 6,000 Chinese
 * characters each: about 190 ms for a three-word question and 850 ms for
 * twelve (the most searched), against about 10 ms for an English question;
 * three plain `LIKE`s over the same bodies take as long. Help center articles
 * are few per workspace, so this is accepted rather than adding an index.
 *
 * INDEX. A keyword-only search tests the two kinds of word in separate
 * SELECTs of article ids, UNIONed (`keywordHitConditions`): under one `OR`
 * the full-text test could not be answered from the GIN index. (Only a
 * search with one text-search config for every row, an additional
 * language's, can use that index; a main-language search picks each row's
 * own config.) A hybrid search ORs a substring hit into its match as it does
 * a semantic one: its cosine test already scans every visible article, so
 * no index serves that match either way.
 *
 * A question with no such words searches with the full-text test alone, its
 * SQL the same as a search with no substring arm.
 */
import type { SQL } from 'drizzle-orm'
import { helpCenterArticles, sql, type helpCenterArticleTranslations } from '@/lib/server/db'
import { keywordSearchTerms, likeText } from '@/lib/shared/keyword-terms'
import { searchVectorMatches, searchVectorOf } from './help-center-search-vector'

/** Korean script: its words carry particles, so they also match as substrings. */
const HANGUL = /\p{Script=Hangul}/u

/**
 * The share of a question's unspaced-script words an article must contain to
 * count as a substring hit: one of one or two words, two of three or four.
 */
const UNSPACED_MIN_COVERAGE = 1 / 2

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
    .filter((term) => term.kind === 'substring' || HANGUL.test(term.text))
    .map((term) => `%${likeText(term.text)}%`)
  if (patterns.length === 0) return null
  const tests = patterns.map(
    (pattern) => sql`(CASE WHEN kw_text.txt LIKE ${pattern} THEN 1 ELSE 0 END)`
  )
  const needed = Math.ceil(patterns.length * UNSPACED_MIN_COVERAGE - 1e-9)
  // The text is joined, and each word tested, once per evaluation: the
  // OFFSET 0 fences keep the planner from copying the expressions into
  // every place they are used.
  return sql<number>`(
    SELECT CASE WHEN kw_count.n >= ${needed}::int
      THEN ${floor}::float8 + ${UNSPACED_SCORE_SPAN}::float8 * kw_count.n / ${patterns.length}::float8
      ELSE 0::float8 END
    FROM (
      SELECT (${sql.join(tests, sql` + `)}) AS n
      FROM (SELECT coalesce(${title}, '') || ' ' || coalesce(${content}, '') AS txt OFFSET 0) AS kw_text
      OFFSET 0
    ) AS kw_count
  )`
}

/** {@link unspacedWordScore} over a main-language article's title and body. */
export function articleUnspacedScore(query: string, floor: number): SQL<number> | null {
  return unspacedWordScore(
    query,
    sql`${helpCenterArticles.title}`,
    sql`${helpCenterArticles.content}`,
    floor
  )
}

/** A full-text keyword score, raised to the unspaced-word score when that is higher. */
export function withUnspacedScore(rank: SQL, unspaced: SQL | null): SQL<number> {
  return unspaced ? sql<number>`GREATEST(${rank}, ${unspaced})` : sql<number>`${rank}`
}

/**
 * An ORDER BY on the score column `alias`, descending. With a substring arm
 * the article id breaks ties, since substring hits often score the same and
 * a paginated list must keep its order between pages.
 */
export function byScore(alias: string, id: SQL, unspaced: SQL | null): SQL {
  return unspaced ? sql`${sql.raw(alias)} DESC, ${id}` : sql`${sql.raw(alias)} DESC`
}

/** An `OR` clause admitting a substring hit above `floor`, or nothing. */
export function orUnspacedHit(unspaced: SQL | null, floor: number): SQL {
  return unspaced ? sql` OR ${unspaced} > ${floor}` : sql``
}

/** A table of article text with a search vector. */
type ArticleTextTable = typeof helpCenterArticles | typeof helpCenterArticleTranslations

/**
 * The WHERE conditions of a keyword-only search of `table`: a full-text match
 * above `floor`, or with unspaced-script words, either that or a substring
 * hit (`unspaced`, built over `table`'s columns). The two are separate
 * SELECTs of ids, UNIONed, so the full-text one can be answered from the
 * `search_vector_v2` GIN index; `scope` (over `table`'s columns, such as its
 * locale) narrows both.
 */
export function keywordHitConditions(
  table: ArticleTextTable,
  tsQuery: SQL,
  unspaced: SQL | null,
  floor: number,
  scope?: SQL
): SQL[] {
  const fullText = [
    searchVectorMatches(table, tsQuery),
    sql`ts_rank(${searchVectorOf(table)}, ${tsQuery}) > ${floor}`,
  ]
  if (!unspaced) return fullText
  const inScope = scope ? sql`${scope} AND ` : sql``
  return [
    sql`${table.id} IN (
      SELECT ${table.id} FROM ${table} WHERE ${inScope}${fullText[0]} AND ${fullText[1]}
      UNION
      SELECT ${table.id} FROM ${table} WHERE ${inScope}${unspaced} > ${floor}
    )`,
  ]
}
