/**
 * Text filters for help center article lists, per language.
 *
 * A language that puts spaces between words is matched through the article's
 * generated search vector, with its own stemming (see LOCALE_TO_REGCONFIG).
 * One that does not (the language table's `search: 'substring'`) has no word
 * breaks for the index to split on, so its articles are matched by substring:
 * a query term found anywhere in the title or body. The admin article list and
 * workspace search filter this way; ranked help center search matches
 * unspaced scripts through help-center-unspaced-match.
 */
import type { SQL } from 'drizzle-orm'
import { sql } from '@/lib/server/db'
import { LANGUAGE_LIST } from '@/lib/shared/languages'

/** Languages matched by substring (the language table's `search`). */
export const SUBSTRING_SEARCH_LOCALES: readonly string[] = LANGUAGE_LIST.filter(
  (language) => language.search === 'substring'
).map((language) => language.code)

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

/** SQL true when `locale` (a column or value) is a substring-search language. */
function isSubstringLocale(locale: SQL | unknown): SQL {
  if (SUBSTRING_SEARCH_LOCALES.length === 0) return sql`false`
  const list = sql.join(
    SUBSTRING_SEARCH_LOCALES.map((code) => sql`${code}`),
    sql`, `
  )
  return sql`${locale} IN (${list})`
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
  /** The row's search vector matched against the query (help-center-search-vector.ts). */
  vectorMatch: SQL
  patterns: readonly string[]
}): SQL {
  const { locale, title, content, vectorMatch, patterns } = columns
  const bySubstring = isSubstringLocale(locale)
  const substring =
    patterns.length === 0
      ? sql`false`
      : sql`(${anyPattern(title, patterns)} OR ${anyPattern(content, patterns)})`
  return sql`((NOT ${bySubstring} AND ${vectorMatch}) OR (${bySubstring} AND ${substring}))`
}
