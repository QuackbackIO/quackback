/**
 * The keyword-search vector of a help center article or translation.
 *
 * `search_vector_v2` is a plain column: a trigger fills it on every write
 * (0361), and the search-vector backfill fills the rows stored before it
 * existed, after the server listens. Until the backfill reaches a row, its
 * vector is NULL, so every reader goes through here.
 *
 * A row the backfill has not reached is read from the first search column,
 * `search_vector`, where that column was built with the config v2 uses for
 * the row's language (every article stored before 0361 is English, and most
 * translations are in a language both map alike); that read uses its GIN
 * index. Any other such row has its vector computed from its text
 * (`kb_search_vector_v2`, the trigger's own function), which reads its whole
 * text, so only those rows pay for it.
 *
 * Each arm of {@link searchVectorMatches} can be answered from an index: the
 * v2 GIN index, the first column's GIN index, and the pending index (the rows
 * still NULL, empty once the backfill is done). A COALESCE in a match would
 * scan the table on every search.
 *
 * A later release drops `search_vector` (with DROP COLUMN IF EXISTS: its
 * expression differs on a database that ran an earlier 0326, see the 0361
 * header); it must keep these reads working for a workspace that upgrades
 * across both releases at once.
 */
import { sql, type SQL } from 'drizzle-orm'
import type { helpCenterArticleTranslations, helpCenterArticles } from '@/lib/server/db'

/** A table of help center text with a search vector. */
export type SearchVectorTable = typeof helpCenterArticles | typeof helpCenterArticleTranslations

/**
 * The languages whose `search_vector` used the config v2 uses. kb_articles
 * indexed every row with English rules; kb_article_translations mapped these
 * (0288) and read every other language with English rules.
 */
export const LEGACY_SAME_CONFIG: Record<string, readonly string[]> = {
  kb_articles: ['en'],
  kb_article_translations: ['en', 'de', 'fr', 'es', 'ar', 'ru', 'nl', 'pt-br', 'zh-cn', 'zh-tw'],
}

/**
 * The vector reads of `table`. The first search column is not in the schema
 * (a later release drops it), so it is named through the table itself: a
 * query must not alias the table (`articleTextFilter` filters by id for that).
 */
function parts(table: SearchVectorTable) {
  const name = 'articleId' in table ? 'kb_article_translations' : 'kb_articles'
  const same = sql.raw(`(${LEGACY_SAME_CONFIG[name].map((l) => `'${l}'`).join(', ')})`)
  return {
    v2: table.searchVector,
    legacy: sql.raw(`"${name}".search_vector`),
    computed: sql`kb_search_vector_v2(${table.locale}, ${table.title}, ${table.content})`,
    sameConfig: sql`${table.locale} IN ${same}`,
  }
}

/** The row's vector, for ranking a row that already matched. */
export function searchVectorOf(table: SearchVectorTable): SQL {
  const { v2, legacy, computed, sameConfig } = parts(table)
  return sql`coalesce(${v2}, CASE WHEN ${sameConfig} THEN ${legacy} ELSE ${computed} END)`
}

/** True when the row's vector matches `tsQuery`. */
export function searchVectorMatches(table: SearchVectorTable, tsQuery: SQL): SQL {
  const { v2, legacy, computed, sameConfig } = parts(table)
  return sql`(${v2} @@ ${tsQuery}
    OR (${v2} IS NULL AND ${sameConfig} AND ${legacy} @@ ${tsQuery})
    OR (${v2} IS NULL AND NOT ${sameConfig} AND ${computed} @@ ${tsQuery}))`
}
