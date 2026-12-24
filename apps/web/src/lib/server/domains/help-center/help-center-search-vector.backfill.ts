/**
 * The startup backfills that fill `search_vector_v2` on the help center
 * articles and translations stored before the column existed (0360).
 *
 * Computing a vector reads the row's whole text, so filling every row inside
 * the migration transaction held the locks of the whole lineage for minutes
 * on a large help center. Here each batch is a short transaction of its own.
 * A trigger fills every row written since 0361, also by a server on the
 * release before during a rollout, so no follow-up walk is needed. A row the
 * walk already filled is skipped, so a second run changes nothing.
 *
 * Readers find a row the walk has not reached by the vector its text would
 * have (`help-center-search-vector.ts`). For most rows that is the first
 * search column, read from its index; for a translation in a language that
 * column indexed with other rules (Polish, Japanese, Thai and more) a search
 * computes the vector from the whole text on every query. So a first walk
 * fills only those translations, before the walks over every row.
 */
import { sql } from 'drizzle-orm'
import { createId, type KbArticleId, type KbCategoryId, type PrincipalId } from '@quackback/ids'
import {
  helpCenterArticleTranslations,
  helpCenterArticles,
  helpCenterCategories,
  principal,
  type Transaction,
} from '@/lib/server/db'
import { LEGACY_SAME_CONFIG } from './help-center-search-vector'
import type {
  BackfillDb,
  BackfillRange,
  BackfillWalk,
  BatchedBackfill,
} from '@/lib/server/backfills/batched'

const REQUIRES = '0361_kb_search_vector_v2_trigger'

type VectorTable = 'kb_articles' | 'kb_article_translations'

/**
 * Fills the unfilled rows of a batch. With `computedOnly`, only the rows a
 * search would compute the vector of: those in a language the first search
 * column indexed with other rules.
 */
function fill(table: VectorTable, computedOnly: boolean) {
  const languages = LEGACY_SAME_CONFIG[table].map((locale) => sql`${locale}`)
  const which = computedOnly ? sql`AND locale NOT IN (${sql.join(languages, sql`, `)})` : sql``
  return async (tx: Transaction, { fromId, toId }: BackfillRange): Promise<void> => {
    await tx.execute(sql`
      UPDATE ${sql.identifier(table)}
      SET search_vector_v2 = kb_search_vector_v2(locale, title, content)
      WHERE id <= ${toId}::uuid AND (${fromId}::uuid IS NULL OR id > ${fromId}::uuid)
        AND search_vector_v2 IS NULL ${which}
    `)
  }
}

/**
 * Seeds an article and a translation in Polish whose vectors are unset, as
 * on a row stored before the column existed. The rows are committed to a
 * shared database, so each check removes them.
 */
async function seedUnfilled(db: BackfillDb) {
  const author = createId('principal') as PrincipalId
  const category = createId('kb_category') as KbCategoryId
  const article = createId('kb_article') as KbArticleId
  await db.insert(principal).values({ id: author, createdAt: new Date() })
  await db
    .insert(helpCenterCategories)
    .values({ id: category, name: 'Backfill', slug: category, isPublic: false })
  await db.insert(helpCenterArticles).values({
    id: article,
    categoryId: category,
    slug: article,
    title: 'Twoje faktury',
    content: 'Pobierz faktury z ustawień.',
    principalId: author,
    locale: 'pl',
  })
  await db
    .insert(helpCenterArticleTranslations)
    .values({ articleId: article, locale: 'pl', title: 'Faktury', content: 'Pobierz faktury.' })
  const ids = (await db.execute(sql`
    SELECT a.id::text AS article, t.id::text AS translation, a.category_id::text AS category,
      a.principal_id::text AS author
    FROM kb_articles a JOIN kb_article_translations t ON t.article_id = a.id
    WHERE a.slug = ${article}
  `)) as unknown as Array<{
    article: string
    translation: string
    category: string
    author: string
  }>
  const row = ids[0]
  await db.execute(
    sql`UPDATE kb_articles SET search_vector_v2 = NULL WHERE id = ${row.article}::uuid`
  )
  await db.execute(
    sql`UPDATE kb_article_translations SET search_vector_v2 = NULL WHERE id = ${row.translation}::uuid`
  )
  return row
}

/** True when the walk gave the seeded row of `table` the vector of its own language. */
function filledIn(table: VectorTable): BackfillWalk['fixture'] {
  return async (db) => {
    const row = await seedUnfilled(db)
    const id = table === 'kb_articles' ? row.article : row.translation
    return async (check) => {
      const result = (await check.execute(sql`
        SELECT search_vector_v2 IS NOT NULL
          AND search_vector_v2 = kb_search_vector_v2(locale, title, content)
          AND search_vector_v2::text LIKE '%''faktury''%' AS filled
        FROM ${sql.identifier(table)} WHERE id = ${id}::uuid
      `)) as unknown as Array<{ filled: boolean }>
      await check.execute(sql`DELETE FROM kb_articles WHERE id = ${row.article}::uuid`)
      await check.execute(sql`DELETE FROM kb_categories WHERE id = ${row.category}::uuid`)
      await check.execute(sql`DELETE FROM principal WHERE id = ${row.author}::uuid`)
      return result[0]?.filled === true
    }
  }
}

function backfill(
  name: string,
  table: VectorTable,
  batchSize: number,
  computedOnly = false
): BatchedBackfill {
  return {
    name,
    requiresMigration: REQUIRES,
    table,
    // A row's text can run to tens of kilobytes.
    batchSize,
    pauseMs: 50,
    step: fill(table, computedOnly),
    fixture: filledIn(table),
  }
}

/**
 * The translations a search would compute the vector of. Every article stored
 * before the column is English, which the first search column already indexes
 * alike, so articles need no such walk.
 */
export const helpCenterComputedTranslationSearchVectorBackfill = backfill(
  'kb-article-translations-search-vector-v2-computed',
  'kb_article_translations',
  200,
  true
)

export const helpCenterArticleSearchVectorBackfill = backfill(
  'kb-articles-search-vector-v2',
  'kb_articles',
  100
)

export const helpCenterTranslationSearchVectorBackfill = backfill(
  'kb-article-translations-search-vector-v2',
  'kb_article_translations',
  200
)
