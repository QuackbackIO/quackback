/**
 * Help center keyword search over rows the search-vector backfill has not
 * reached yet, against the real database (rolled back).
 *
 * search_vector_v2 is a plain column: a trigger fills it on every write and a
 * startup backfill fills the rows stored before it existed, after the server
 * listens. Until the backfill reaches a row its vector is NULL, and every
 * search must still find it, by the vector its text would have.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createId,
  toUuid,
  type KbArticleId,
  type KbCategoryId,
  type PrincipalId,
} from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  helpCenterArticleTranslations,
  helpCenterArticles,
  helpCenterCategories,
  LOCALE_TO_REGCONFIG,
  localeRegconfigCaseSql,
  principal,
  sql,
} from '@/lib/server/db'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import { LEGACY_SAME_CONFIG } from '../help-center-search-vector'
import type { Actor } from '@/lib/server/policy/types'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
const languages = vi.hoisted(() => ({ main: 'pl', additional: [] as string[] }))
vi.mock('@/lib/server/domains/settings/settings.service', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getHelpCenterConfig: async () => ({
    locales: { default: languages.main, additional: languages.additional, chrome: {} },
  }),
}))
// Keyword search only: no embedding model in the test.
vi.mock('../help-center-embedding.service', () => ({
  generateKbQueryEmbedding: async () => null,
  generateArticleEmbedding: async () => true,
}))

const { hybridSearchForLocale, searchArticleIdsRanked } =
  await import('../help-center-search.service')
const { listArticles } = await import('../help-center.article.query')
const { searchWorkspace } = await import('@/lib/server/domains/assistant/ask-search')
const { retrieveKbArticles } = await import('@/lib/server/domains/assistant/retrieval')
const { getRelatedArticles } = await import('../help-center-related.service')
const { BATCHED_BACKFILLS } = await import('@/lib/server/backfills/registry')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.execute(sql`SELECT search_vector_v2 FROM kb_articles LIMIT 0`)
  },
})

let author: PrincipalId
let category: KbCategoryId

async function article(
  title: string,
  content: string,
  locale: string,
  publishedAt = new Date(Date.now() - 60_000)
): Promise<KbArticleId> {
  const id = createId('kb_article') as KbArticleId
  await testDb.insert(helpCenterArticles).values({
    id,
    categoryId: category,
    slug: id,
    title,
    content,
    principalId: author,
    locale,
    publishedAt,
  })
  return id
}

/** The state of a row stored before the column existed, which the backfill has not reached. */
async function unbackfill(table: 'kb_articles' | 'kb_article_translations') {
  await testDb.execute(sql`UPDATE ${sql.identifier(table)} SET search_vector_v2 = NULL`)
}

async function nullVectors(table: 'kb_articles' | 'kb_article_translations'): Promise<number> {
  const rows = (await testDb.execute(
    sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE search_vector_v2 IS NULL AND deleted_at IS NULL`
  )) as unknown as { n: number }[]
  return rows[0].n
}

describe.skipIf(!fixture.available)('help center search before the vector backfill', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb.update(helpCenterArticles).set({ deletedAt: new Date() })
    author = createId('principal') as PrincipalId
    await testDb.insert(principal).values({ id: author, createdAt: new Date() })
    category = createId('kb_category') as KbCategoryId
    await testDb.insert(helpCenterCategories).values({
      id: category,
      name: 'Start',
      slug: category,
      isPublic: true,
    })
    languages.main = 'pl'
    languages.additional = []
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('finds a main-language article with no vector yet, by its own language rules, in every search', async () => {
    // English rules would stem "faktury" to "fakturi"; the Polish index keeps it as written.
    const id = await article('Twoje faktury', 'Pobierz faktury z ustawień konta.', 'pl')
    const other = await article('Faktury roczne', 'Zmień dane konta.', 'pl')
    // Newest, so it would be the related article if the title's words found nothing.
    await article('Hasło', 'Zresetuj hasło.', 'pl', new Date())
    await unbackfill('kb_articles')
    expect(await nullVectors('kb_articles')).toBe(3)

    expect((await hybridSearchForLocale('faktury', 'pl', 10)).map((r) => r.id).sort()).toEqual(
      [id, other].sort()
    )
    expect((await searchArticleIdsRanked('faktury', { audience: 'public' })).sort()).toEqual(
      [id, other].sort()
    )
    const keyword = { searchMode: 'keyword' as const }
    expect(
      (await listArticles({ search: 'faktury' }, keyword)).items.map((item) => item.id).sort()
    ).toEqual([id, other].sort())
    expect((await retrieveKbArticles('faktury')).map((r) => r.id).sort()).toEqual(
      [id, other].sort()
    )
    // The source has no embedding, so related articles match its title's words.
    expect((await getRelatedArticles(id, 1)).map((r) => r.id)).toEqual([other])

    const admin: Actor = {
      principalId: author,
      principalType: 'user',
      role: 'admin',
      permissions: new Set(ALL_PERMISSIONS),
      segmentIds: new Set(),
    }
    const { results } = await searchWorkspace(
      'faktury',
      admin,
      { helpCenter: true },
      { kind: 'article' }
    )
    expect(results.map((result) => result.id)).toEqual(expect.arrayContaining([id, other]))
  })

  it('finds a translation with no vector yet, in its own language', async () => {
    languages.main = 'en'
    languages.additional = ['pl']
    const id = await article('Your invoices', 'Download invoices from settings.', 'en')
    await testDb.insert(helpCenterArticleTranslations).values({
      articleId: id,
      locale: 'pl',
      title: 'Twoje faktury',
      content: 'Pobierz faktury z ustawień.',
      status: 'published',
    })
    await unbackfill('kb_article_translations')

    const found = await hybridSearchForLocale('faktury', 'pl', 10)
    expect(found.map((r) => [r.id, r.title])).toEqual([[id, 'Twoje faktury']])
  })

  it('finds an English article and a German translation with no vector yet, read from the first search column', async () => {
    languages.main = 'en'
    languages.additional = ['de']
    const id = await article('Exporting your invoices', 'Download invoices as CSV.', 'en')
    await article('Passwords', 'Reset your password.', 'en')
    await testDb.insert(helpCenterArticleTranslations).values({
      articleId: id,
      locale: 'de',
      title: 'Rechnungen exportieren',
      content: 'Laden Sie Ihre Rechnungen herunter.',
      status: 'published',
    })
    await unbackfill('kb_articles')
    await unbackfill('kb_article_translations')

    expect((await hybridSearchForLocale('invoice', 'en', 10)).map((r) => r.id)).toEqual([id])
    expect((await hybridSearchForLocale('Rechnung', 'de', 10)).map((r) => r.id)).toEqual([id])
  })

  it('reads the first search column only for the languages it built with the same rules', async () => {
    // Some configs read Latin words with English rules, so the body has a word
    // in Greek and one in Hindi too: only a config that is the same throughout
    // indexes all three alike.
    const content = 'Configuring billing λογαριασμούς खातों'
    const id = await article('Running the accounts', content, 'en')
    const locales = [...Object.keys(LOCALE_TO_REGCONFIG), 'pl', 'zh-cn', 'zh-tw', 'th', 'xx']
    for (const locale of locales) {
      await testDb.insert(helpCenterArticleTranslations).values({
        articleId: id,
        locale,
        title: 'Running the accounts',
        content,
      })
    }
    const same = async (table: 'kb_articles' | 'kb_article_translations') =>
      (
        (await testDb.execute(sql`
          SELECT locale FROM ${sql.identifier(table)}
          WHERE search_vector = kb_search_vector_v2(locale, title, content)
            AND ${table === 'kb_articles' ? sql`id = ${toUuid(id)}` : sql`article_id = ${toUuid(id)}`}
          ORDER BY locale
        `)) as unknown as { locale: string }[]
      ).map((r) => r.locale)
    expect(await same('kb_articles')).toEqual([...LEGACY_SAME_CONFIG.kb_articles].sort())
    expect(await same('kb_article_translations')).toEqual(
      [...LEGACY_SAME_CONFIG.kb_article_translations].sort()
    )
  })

  it('fills the vector of a new or edited row as it is written', async () => {
    const id = await article('Twoje faktury', 'Pobierz faktury.', 'pl')
    await unbackfill('kb_articles')
    await testDb
      .update(helpCenterArticles)
      .set({ title: 'Twoje rachunki' })
      .where(eq(helpCenterArticles.id, id))
    const rows = (await testDb.execute(
      sql`SELECT search_vector_v2::text AS v FROM kb_articles WHERE id = ${toUuid(id)}`
    )) as unknown as { v: string | null }[]
    expect(rows[0].v).toContain("'rachunki'")
    expect(await nullVectors('kb_articles')).toBe(0)
  })

  it('fills first the translations whose vector a search would compute', async () => {
    languages.main = 'en'
    languages.additional = ['pl', 'de']
    const id = await article('Your invoices', 'Download invoices.', 'en')
    for (const [locale, title] of [
      ['pl', 'Twoje faktury'],
      ['de', 'Ihre Rechnungen'],
    ]) {
      await testDb
        .insert(helpCenterArticleTranslations)
        .values({ articleId: id, locale, title, content: title })
    }
    await unbackfill('kb_articles')
    await unbackfill('kb_article_translations')

    // The first walk the server runs fills only the rows read by computing.
    const first = BATCHED_BACKFILLS[0]
    expect(first.table).toBe('kb_article_translations')
    await testDb.transaction(async (tx) => {
      await first.step(tx, { fromId: null, toId: 'ffffffff-ffff-ffff-ffff-ffffffffffff' })
    })
    const rows = (await testDb.execute(sql`
      SELECT locale, search_vector_v2 IS NOT NULL AS filled FROM kb_article_translations
      WHERE article_id = ${toUuid(id)} ORDER BY locale
    `)) as unknown as { locale: string; filled: boolean }[]
    expect(rows).toEqual([
      { locale: 'de', filled: false },
      { locale: 'pl', filled: true },
    ])
    expect(await nullVectors('kb_articles')).toBe(1)
  })

  it("computes each language's vector the way the schema's language map says", async () => {
    const title = 'Running the accounts'
    const content = 'Configuring billing settings'
    for (const locale of [...Object.keys(LOCALE_TO_REGCONFIG), 'pl', 'xx']) {
      const regconfig = sql.raw(localeRegconfigCaseSql(`'${locale}'::text`))
      const rows = (await testDb.execute(sql`
        SELECT kb_search_vector_v2(${locale}, ${title}, ${content})
          = setweight(to_tsvector(${regconfig}, ${title}), 'A')
            || setweight(to_tsvector(${regconfig}, ${content}), 'B') AS same
      `)) as unknown as { same: boolean }[]
      expect({ locale, same: rows[0].same }).toEqual({ locale, same: true })
    }
  })
})
