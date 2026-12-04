/**
 * Keyword matching for help center search, per language.
 *
 * A language that puts spaces between words is matched through the article's
 * generated search vector, with its own stemming (see LOCALE_TO_REGCONFIG).
 * One that does not (Chinese, Thai, and later Japanese) has no word breaks for
 * the index to split on, so its articles are matched by substring: a query
 * term found anywhere in the title or body. A help center is small enough
 * that the substring scan needs no index.
 */
import type { SQL } from 'drizzle-orm'
import { sql } from '@/lib/server/db'
import { LANGUAGE_LIST } from '@/lib/shared/languages'

/** Languages matched by substring (the language table's `search`). */
export const SUBSTRING_SEARCH_LOCALES: readonly string[] = LANGUAGE_LIST.filter(
  (language) => language.search === 'substring'
).map((language) => language.code)

export function usesSubstringSearch(locale: string): boolean {
  return SUBSTRING_SEARCH_LOCALES.includes(locale)
}

/** Title and body weights of a substring match; together they make 1, like a strong ts_rank. */
const TITLE_HIT = 0.6
const BODY_HIT = 0.4

/**
 * The query's terms as ILIKE patterns (`%term%`), with LIKE's own wildcards
 * and escape character taken literally. Words in `skip` (the corpus
 * stopwords) are left out.
 */
export function substringPatterns(query: string, skip: ReadonlySet<string> = new Set()): string[] {
  return query
    .trim()
    .split(/\s+/)
    .filter((term) => term && !skip.has(term.toLowerCase()))
    .map((term) => `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)
}

function anyPattern(column: SQL | unknown, patterns: readonly string[]): SQL {
  const list = sql.join(
    patterns.map((pattern) => sql`${pattern}`),
    sql`, `
  )
  return sql`${column} ILIKE ANY (ARRAY[${list}]::text[])`
}

/**
 * A substring match's score: 0.6 when a term is in the title, plus 0.4 when
 * one is in the body; 0 for no terms.
 */
export function substringScore(
  title: SQL | unknown,
  content: SQL | unknown,
  patterns: readonly string[]
): SQL<number> {
  if (patterns.length === 0) return sql<number>`0.0`
  // Inlined constants: a bound number would be typed from the ELSE branch's integer 0.
  return sql<number>`((CASE WHEN ${anyPattern(title, patterns)} THEN ${sql.raw(String(TITLE_HIT))} ELSE 0.0 END) + (CASE WHEN ${anyPattern(content, patterns)} THEN ${sql.raw(String(BODY_HIT))} ELSE 0.0 END))`
}

/** SQL true when `locale` (a column or value) is a substring-search language. */
export function isSubstringLocale(locale: SQL | unknown): SQL {
  if (SUBSTRING_SEARCH_LOCALES.length === 0) return sql`false`
  const list = sql.join(
    SUBSTRING_SEARCH_LOCALES.map((code) => sql`${code}`),
    sql`, `
  )
  return sql`${locale} IN (${list})`
}

export interface KeywordMatch {
  /** The keyword score, 0 when the row does not match. */
  score: SQL<number>
  /** True when the row matches above `floor`. */
  match: SQL
}

/**
 * The keyword score and match for rows whose language is the column
 * `locale`: by substring for a substring-search language, by the search
 * vector otherwise.
 */
export function keywordMatchByRowLocale(columns: {
  locale: SQL | unknown
  title: SQL | unknown
  content: SQL | unknown
  searchVector: SQL | unknown
  tsQuery: SQL
  patterns: readonly string[]
  floor: number
}): KeywordMatch {
  const { locale, title, content, searchVector, tsQuery, patterns, floor } = columns
  const bySubstring = isSubstringLocale(locale)
  const substring = substringScore(title, content, patterns)
  const rank = sql<number>`COALESCE(ts_rank(${searchVector}, ${tsQuery}), 0)`
  return {
    score: sql<number>`(CASE WHEN ${bySubstring} THEN ${substring} ELSE ${rank} END)`,
    match: sql`((NOT ${bySubstring} AND ${searchVector} @@ ${tsQuery} AND ts_rank(${searchVector}, ${tsQuery}) > ${floor}) OR (${bySubstring} AND ${substring} > ${floor}))`,
  }
}

/** The keyword score and match for rows all in `locale`. */
export function keywordMatchForLocale(
  locale: string,
  columns: {
    title: SQL | unknown
    content: SQL | unknown
    searchVector: SQL | unknown
    tsQuery: SQL
    patterns: readonly string[]
    floor: number
  }
): KeywordMatch {
  const { title, content, searchVector, tsQuery, patterns, floor } = columns
  if (usesSubstringSearch(locale)) {
    const score = substringScore(title, content, patterns)
    return { score, match: sql`${score} > ${floor}` }
  }
  return {
    score: sql<number>`ts_rank(${searchVector}, ${tsQuery})`,
    match: sql`(${searchVector} @@ ${tsQuery} AND ts_rank(${searchVector}, ${tsQuery}) > ${floor})`,
  }
}

/**
 * A plain text filter (no score, no floor) for rows whose language is the
 * column `locale`: the search vector for a language with word breaks, a
 * substring of the title or body for one without.
 */
export function textFilterByRowLocale(columns: {
  locale: SQL | unknown
  title: SQL | unknown
  content: SQL | unknown
  searchVector: SQL | unknown
  tsQuery: SQL
  patterns: readonly string[]
}): SQL {
  const { locale, title, content, searchVector, tsQuery, patterns } = columns
  const bySubstring = isSubstringLocale(locale)
  const substring =
    patterns.length === 0
      ? sql`false`
      : sql`(${anyPattern(title, patterns)} OR ${anyPattern(content, patterns)})`
  return sql`((NOT ${bySubstring} AND ${searchVector} @@ ${tsQuery}) OR (${bySubstring} AND ${substring}))`
}
