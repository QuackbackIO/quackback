/**
 * Help center keyword search in languages that English word rules would
 * get wrong, against the real database (rolled back). Thai and Chinese put no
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
  sql,
} from '@/lib/server/db'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import type { Actor } from '@/lib/server/policy/types'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
// The help center's languages, read by search instead of the settings row, so
// this suite never waits on another suite's settings write.
const languages = vi.hoisted(() => ({ main: 'en', additional: [] as string[] }))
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

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.execute(sql`SELECT search_vector_v2 FROM kb_articles LIMIT 0`)
  },
})

let author: PrincipalId
let category: KbCategoryId

function useLanguages(main: string, additional: string[] = []) {
  languages.main = main
  languages.additional = additional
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
    useLanguages('th')
    const id = await article('วิธีรีเซ็ตรหัสผ่านของคุณ', 'เปิดการตั้งค่าแล้วเลือกรีเซ็ตรหัสผ่าน', 'th')
    await article('การชำระเงิน', 'ดูใบแจ้งหนี้ของคุณ', 'th')

    const found = await hybridSearchForLocale('รหัสผ่าน', 'th', 10)
    expect(found.map((r) => r.id)).toEqual([id])
    expect(await searchArticleIdsRanked('รหัสผ่าน', { audience: 'public' })).toEqual([id])
    // Words the article does not have find nothing.
    expect(await hybridSearchForLocale('บัญชีผู้ใช้', 'th', 10)).toEqual([])
  })

  it('finds a Chinese translation by a word inside it, in an extra language', async () => {
    useLanguages('en', ['zh-cn'])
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

  it("finds a Thai article by a word inside it in the assistant's retrieval and in related articles", async () => {
    useLanguages('th')
    const source = await article('รหัสผ่าน', 'เปิดการตั้งค่า', 'th')
    const id = await article('วิธีรีเซ็ตรหัสผ่านของคุณ', 'เลือกรีเซ็ต', 'th')
    await article('การชำระเงิน', 'ดูใบแจ้งหนี้ของคุณ', 'th')

    const retrieved = await retrieveKbArticles('รหัสผ่าน')
    expect(retrieved.map((r) => r.id).sort()).toEqual([source, id].sort())
    // The source has no embedding, so related articles match its title's words.
    const related = await getRelatedArticles(source, 1)
    expect(related.map((r) => r.id)).toEqual([id])
  })

  // A substring hit scores by how many of the question's words it holds, not
  // where (help-center-unspaced-match), so a title and a body hit tie.
  it('finds a Thai word in the title and in the body', async () => {
    useLanguages('th')
    const inBody = await article('การตั้งค่า', 'คุณสามารถรีเซ็ตรหัสผ่านได้', 'th')
    const inTitle = await article('รีเซ็ตรหัสผ่าน', 'เปิดการตั้งค่า', 'th')
    const found = await hybridSearchForLocale('รหัสผ่าน', 'th', 10)
    expect(found.map((r) => r.id).sort()).toEqual([inTitle, inBody].sort())
  })

  it('takes LIKE wildcards in a query as plain characters', async () => {
    useLanguages('th')
    await article('รีเซ็ตรหัสผ่าน', 'เปิดการตั้งค่า', 'th')
    expect(await hybridSearchForLocale('%', 'th', 10)).toEqual([])
    expect(await hybridSearchForLocale('_', 'th', 10)).toEqual([])
  })

  it("filters the article list by each article's own language: a Polish word English would stem, a Thai word by substring", async () => {
    useLanguages('pl')
    // English stems "faktury" to "fakturi", which a Polish index never holds.
    const polish = await article('Twoje faktury', 'Pobierz faktury z ustawień.', 'pl')
    const thai = await article('รีเซ็ตรหัสผ่าน', 'เปิดการตั้งค่า', 'th')
    const keyword = { searchMode: 'keyword' as const }
    const ids = async (search: string) =>
      (await listArticles({ search }, keyword)).items.map((item) => item.id)
    expect(await ids('faktury')).toEqual([polish])
    expect(await ids('รหัสผ่าน')).toEqual([thai])
  })

  it("finds a Polish article in workspace search by a word in its body, read in the article's language", async () => {
    const polish = await article('Rozliczenia', 'Pobierz swoje faktury z ustawień konta.', 'pl')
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
    expect(results.map((result) => result.id)).toContain(polish)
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
