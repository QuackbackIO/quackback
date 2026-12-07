/**
 * The keyword-search vector of a help center article or translation.
 *
 * `search_vector_v2` is a plain column: a trigger fills it on every write
 * (0361), and the search-vector backfill fills the rows stored before it
 * existed, after the server listens. Until the backfill reaches a row, its
 * vector is NULL, so every reader goes through here and reads the vector the
 * row's text would have (`kb_search_vector_v2`, the trigger's own function).
 *
 * {@link searchVectorMatches} keeps both of its arms answerable from an index:
 * the GIN index for filled rows and the pending index (the rows still NULL,
 * empty once the backfill is done) for the rest. A COALESCE in a match would
 * scan the table on every search.
 */
import { sql, type SQL } from 'drizzle-orm'
import type { helpCenterArticleTranslations, helpCenterArticles } from '@/lib/server/db'

/** A table of help center text with a search vector, possibly under an alias. */
export type SearchVectorTable = typeof helpCenterArticles | typeof helpCenterArticleTranslations

function computed(table: SearchVectorTable): SQL {
  return sql`kb_search_vector_v2(${table.locale}, ${table.title}, ${table.content})`
}

/** The row's vector, for ranking a row that already matched. */
export function searchVectorOf(table: SearchVectorTable): SQL {
  return sql`coalesce(${table.searchVector}, ${computed(table)})`
}

/** True when the row's vector matches `tsQuery`. */
export function searchVectorMatches(table: SearchVectorTable, tsQuery: SQL): SQL {
  return sql`(${table.searchVector} @@ ${tsQuery} OR (${table.searchVector} IS NULL AND ${computed(table)} @@ ${tsQuery}))`
}
