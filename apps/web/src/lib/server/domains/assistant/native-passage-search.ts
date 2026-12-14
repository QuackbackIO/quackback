import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { keywordMatch, keywordScore, type KeywordSearch } from './keyword-search'
import type { NativeKind } from './native-passages'

// The outer article, feedback or changelog query still enforces every
// visibility condition. Subqueries supply candidate IDs and one excerpt
// from the same statement snapshot. Pending markers never match.
export function nativePassageSearch(
  kind: NativeKind,
  id: SQLWrapper,
  search: KeywordSearch | null,
  vector?: string,
  floor = 0.35
) {
  const column = sql.identifier(kind + '_id')
  const words = sql`to_tsvector('simple', c.content)`
  const text = sql`c.content`
  const lexical = keywordScore(search, words, text)
  const distance = sql`c.embedding <=> ${vector}::vector`
  const semantic = vector ? sql`coalesce(1 - (${distance}),0)` : sql`0::float8`
  const eligible = sql`c.${column} IS NOT NULL AND c.ordinal >= 0`
  const near = vector
    ? sql`UNION ALL SELECT parent FROM (
   SELECT c.${column} AS parent, ${distance} AS distance
   FROM assistant_native_passages c WHERE ${eligible} AND c.embedding IS NOT NULL
   ORDER BY ${distance} LIMIT 100
 ) nearest WHERE 1-distance > ${floor}::float8`
    : sql``
  const hit = sql`${id} IN (
   SELECT c.${column} FROM assistant_native_passages c
   WHERE ${eligible} AND ${keywordMatch(search, words, text)} AND ${lexical} > 0
   ${near}
 )`
  const score = vector ? sql`0.4 * ${lexical} + 0.6 * ${semantic}` : lexical
  const own = sql`FROM assistant_native_passages c WHERE c.${column}=${id} AND c.ordinal>=0`
  return {
    hit,
    rank: (base: SQL) => sql<number>`greatest(${base}, (SELECT max(${score}) ${own}))`,
    excerpt: (fallback: SQL) => sql<string>`coalesce((SELECT
   CASE WHEN c.heading IS NULL OR starts_with(c.content,c.heading) THEN c.content
   ELSE left(c.heading,300) || chr(10) || chr(10) || c.content END
   ${own} ORDER BY ${score} DESC, c.ordinal LIMIT 1),${fallback})`,
  }
}
