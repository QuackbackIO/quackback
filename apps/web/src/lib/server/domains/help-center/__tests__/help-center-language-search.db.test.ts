/**
 * Help center keyword search in languages that English word rules got
 * wrong, against the real database (rolled back). Thai and Chinese put no
 * spaces between words, so a word is found inside the text (substring);
 * Polish, Ukrainian and Thai are indexed with their words as written
 * ('simple'), not stemmed and stopword-filtered as English.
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
  principal,
  settings,
  sql,
} from '@/lib/server/db'
import { DEFAULT_HELP_CENTER_CONFIG } from '@/lib/server/domains/settings/settings.types'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
// Keyword search only: no embedding model in the test.
vi.mock('../help-center-embedding.service', () => ({
  generateKbQueryEmbedding: async () => null,
  generateArticleEmbedding: async () => true,
}))

const { hybridSearchForLocale, searchArticleIdsRanked } =
  await import('../help-center-search.service')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.execute(sql`SELECT search_vector_v2 FROM kb_articles LIMIT 0`)
  },
})

let author: PrincipalId
let category: KbCategoryId

async function useLanguages(main: string, additional: string[] = []) {
  const values = {
    languageConfig: JSON.stringify({ mainLanguage: main }),
    helpCenterConfig: JSON.stringify({
      ...DEFAULT_HELP_CENTER_CONFIG,
      locales: { default: main, additional, chrome: {} },
    }),
  }
  const [row] = await testDb.select({ id: settings.id }).from(settings).limit(1)
  if (row) await testDb.update(settings).set(values)
  else
    await testDb
      .insert(settings)
      .values({ name: 'Acme', slug: `acme-${createId('user')}`, createdAt: new Date(), ...values })
}

async function article(title: string, content: string, locale: string): Promise<KbArticleId> {
  const id = createId('kb_article') as KbArticleId
  await testDb.insert(helpCenterArticles).values({
    id,
    categoryId: category,
    slug: id,
    title,
    content,
    principalId: author,
    locale,
    publishedAt: new Date(Date.now() - 60_000),
  })
  return id
}

async function vectorOf(id: KbArticleId): Promise<string> {
  const rows = (await testDb.execute(
    sql`SELECT search_vector_v2::text AS v FROM kb_articles WHERE id = ${toUuid(id)}`
  )) as unknown as { v: string }[]
  return rows[0].v
}

describe.skipIf(!fixture.available)('help center search by language', () => {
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
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('finds a Thai article by a word inside its run of text, in the help center and the ranked list', async () => {
    await useLanguages('th')
    const id = await article('วิธีรีเซ็ตรหัสผ่านของคุณ', 'เปิดการตั้งค่าแล้วเลือกรีเซ็ตรหัสผ่าน', 'th')
    await article('การชำระเงิน', 'ดูใบแจ้งหนี้ของคุณ', 'th')

    const found = await hybridSearchForLocale('รหัสผ่าน', 'th', 10)
    expect(found.map((r) => r.id)).toEqual([id])
    expect(await searchArticleIdsRanked('รหัสผ่าน', { audience: 'public' })).toEqual([id])
    // Words the article does not have find nothing.
    expect(await hybridSearchForLocale('บัญชีผู้ใช้', 'th', 10)).toEqual([])
  })

  it('finds a Chinese translation by a word inside it, in an extra language', async () => {
    await useLanguages('en', ['zh-cn'])
    const id = await article('Reset your password', 'Open settings to reset it.', 'en')
    await testDb.insert(helpCenterArticleTranslations).values({
      articleId: id,
      locale: 'zh-cn',
      title: '如何重置密码',
      content: '打开设置并选择重置密码。',
      status: 'published',
    })

    const found = await hybridSearchForLocale('密码', 'zh-cn', 10)
    expect(found.map((r) => [r.id, r.title])).toEqual([[id, '如何重置密码']])
  })

  it('ranks a title hit above a body hit', async () => {
    await useLanguages('th')
    const inBody = await article('การตั้งค่า', 'คุณสามารถรีเซ็ตรหัสผ่านได้', 'th')
    const inTitle = await article('รีเซ็ตรหัสผ่าน', 'เปิดการตั้งค่า', 'th')
    const found = await hybridSearchForLocale('รหัสผ่าน', 'th', 10)
    expect(found.map((r) => r.id)).toEqual([inTitle, inBody])
  })

  it('takes LIKE wildcards in a query as plain characters', async () => {
    await useLanguages('th')
    await article('รีเซ็ตรหัสผ่าน', 'เปิดการตั้งค่า', 'th')
    expect(await hybridSearchForLocale('%', 'th', 10)).toEqual([])
    expect(await hybridSearchForLocale('_', 'th', 10)).toEqual([])
  })

  it('indexes Polish, Ukrainian and Thai words as written, not with English rules', async () => {
    const polish = await article('Ustawienia konta', 'To jest pomoc do konta.', 'pl')
    const ukrainian = await article('Налаштування', 'Це довідка.', 'uk')
    // English rules would drop "to" and "do" as stopwords and stem "Ustawienia".
    expect(await vectorOf(polish)).toContain("'to'")
    expect(await vectorOf(polish)).toContain("'do'")
    expect(await vectorOf(polish)).toContain("'ustawienia'")
    expect(await vectorOf(ukrainian)).toContain("'налаштування'")
    const [row] = await testDb
      .select({ locale: helpCenterArticles.locale })
      .from(helpCenterArticles)
      .where(eq(helpCenterArticles.id, polish))
    expect(row.locale).toBe('pl')
  })
})
