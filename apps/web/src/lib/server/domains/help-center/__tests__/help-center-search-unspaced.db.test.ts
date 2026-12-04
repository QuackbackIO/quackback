/**
 * Help center search and Ask AI retrieval for questions in languages written
 * without spaces (Chinese, Japanese, Thai), against the real database. The
 * text-search configs read an unspaced run as one token, so a word inside a
 * sentence is found as a substring of the article's title and body.
 *
 * Every query the services build is recorded, so an English question's SQL
 * is pinned to a snapshot: questions with no unspaced words search exactly
 * as they always have.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type KbArticleId, type KbCategoryId, type PrincipalId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  helpCenterArticleTranslations,
  helpCenterArticles,
  helpCenterCategories,
  principal,
} from '@/lib/server/db'

interface RecordedQuery {
  toSQL(): { sql: string; params: unknown[] }
}

const state = vi.hoisted(() => ({
  queries: [] as RecordedQuery[],
  embedding: null as number[] | null,
}))

vi.mock('@/lib/server/db', async (original) => {
  const { testDb: tx } = await import('@/lib/server/__tests__/db-test-fixture')
  // The fixture's transaction, with each SELECT the code under test builds
  // kept so its SQL can be read back.
  const recordingDb = new Proxy(
    {},
    {
      get(_, prop) {
        if (prop !== 'select') return Reflect.get(tx, prop)
        return (...args: unknown[]) => {
          const builder = (
            tx.select as (...a: unknown[]) => { from: (...a: unknown[]) => unknown }
          )(...args)
          const from = builder.from.bind(builder)
          builder.from = (...a: unknown[]) => {
            const query = from(...a) as RecordedQuery
            state.queries.push(query)
            return query
          }
          return builder
        }
      },
    }
  )
  return {
    ...(await original<typeof import('@/lib/server/db')>()),
    db: recordingDb,
  }
})
vi.mock('@/lib/server/domains/settings/settings.service', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getHelpCenterConfig: async () => ({ locales: { default: 'en', additional: [], chrome: {} } }),
}))
vi.mock('../help-center-embedding.service', () => ({
  generateKbQueryEmbedding: vi.fn(async () => state.embedding),
}))
vi.mock('../help-center.search-analytics', () => ({ logSearchQuery: vi.fn() }))

const { hybridSearch, hybridSearchForLocale, searchArticleIdsRanked } =
  await import('../help-center-search.service')
const { retrieveKbArticles } = await import('@/lib/server/domains/assistant/retrieval')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ locale: helpCenterArticles.locale }).from(helpCenterArticles).limit(0)
  },
})

/** A query embedding unrelated to every article (none has an embedding). */
const UNRELATED_EMBEDDING = Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0))

let author: PrincipalId
let category: KbCategoryId

async function article(title: string, content: string, locale = 'en'): Promise<KbArticleId> {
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

/** Every main-language search: the search box and ranked list, and Ask AI, with and without an embedding. */
async function everySearch(question: string): Promise<Record<string, string[]>> {
  const found: Record<string, string[]> = {}
  for (const [mode, embedding] of [
    ['keyword', null],
    ['hybrid', UNRELATED_EMBEDDING],
  ] as const) {
    state.embedding = embedding
    found[`search box, ${mode}`] = (await hybridSearch(question)).map((r) => r.id)
    found[`ranked list, ${mode}`] = await searchArticleIdsRanked(question, { audience: 'public' })
    found[`Ask AI, ${mode}`] = (await retrieveKbArticles(question)).map((r) => r.id)
  }
  state.embedding = null
  return found
}

function everywhere(ids: string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const mode of ['keyword', 'hybrid']) {
    for (const surface of ['search box', 'ranked list', 'Ask AI']) {
      out[`${surface}, ${mode}`] = ids
    }
  }
  return out
}

/** A recorded query's SQL and parameters, the run's timestamps masked. */
function rendered(query: RecordedQuery) {
  const { sql, params } = query.toSQL()
  return {
    sql,
    params: params.map((p) =>
      typeof p === 'string' && /^\d{4}-\d\d-\d\dT/.test(p)
        ? '<now>'
        : p instanceof Date
          ? '<now>'
          : p
    ),
  }
}

describe.skipIf(!fixture.available)(
  'help center search in languages written without spaces',
  () => {
    beforeEach(async () => {
      await fixture.begin()
      await testDb.update(helpCenterArticles).set({ deletedAt: new Date() })
      author = createId('principal') as PrincipalId
      await testDb.insert(principal).values({ id: author, createdAt: new Date() })
      category = createId('kb_category') as KbCategoryId
      await testDb
        .insert(helpCenterCategories)
        .values({ id: category, name: 'Help', slug: category, isPublic: true })
      state.queries.length = 0
      state.embedding = null
    })
    afterEach(fixture.rollback)
    afterAll(fixture.close)

    // Each body holds the question's words mid-sentence, run together with the
    // rest of the text as these languages are written.
    const cases = [
      {
        language: 'Simplified Chinese',
        locale: 'zh-cn',
        question: '如何申请退款？',
        body: '如果您需要退款请在设置页面提交退款申请我们会在三天内处理。',
      },
      {
        language: 'Traditional Chinese',
        locale: 'zh-tw',
        question: '如何申請退款？',
        body: '如果您需要退款請在設定頁面提交退款申請我們會在三天內處理。',
      },
      {
        language: 'Japanese',
        locale: 'ja',
        question: 'パスワードをリセットする方法',
        body: 'アカウントのパスワードは設定画面からリセットできます。',
      },
      {
        language: 'Thai',
        locale: 'th',
        question: 'รีเซ็ตรหัสผ่านบัญชี',
        body: 'คุณสามารถรีเซ็ตรหัสผ่านได้จากหน้าการตั้งค่าบัญชี',
      },
    ]

    for (const { language, locale, question, body } of cases) {
      it(`finds a ${language} article by words in the middle of its body`, async () => {
        const id = await article('FAQ', body, locale)
        await article('Shipping', 'Orders ship within two days.')

        expect(await everySearch(question)).toEqual(everywhere([id]))
      })
    }

    it('finds an article by an unspaced word in its title', async () => {
      const id = await article('退款政策说明', 'Chapter one covers the basics.', 'zh-cn')
      expect(await everySearch('退款')).toEqual(everywhere([id]))
    })

    it('scores a substring hit above the keyword floor, more of the words first', async () => {
      const one = await article('Rules', 'パスワードは八文字以上です。', 'ja')
      const three = await article(
        'Reset',
        'アカウントのパスワードは設定画面からリセットできます。',
        'ja'
      )

      const rows = await hybridSearch('アカウントのパスワードをリセット')

      expect(rows.map((r) => r.id)).toEqual([three, one])
      expect(rows[1].score).toBeGreaterThan(0.3)
      expect(rows[0].score).toBeGreaterThan(rows[1].score)
    })

    it('finds a translated article by a question in its language', async () => {
      const id = await article('Refunds', 'Ask for a refund from the settings page.')
      await testDb.insert(helpCenterArticleTranslations).values({
        articleId: id,
        locale: 'ja',
        title: '返金について',
        content: 'アカウントのパスワードは設定画面からリセットできます。',
        status: 'published',
      })

      const found = await hybridSearchForLocale('パスワードをリセットする方法', 'ja')

      expect(found.map((r) => [r.id, r.title])).toEqual([[id, '返金について']])
    })

    it('finds an article whose own text is in an additional language', async () => {
      const id = await article('FAQ', 'คุณสามารถรีเซ็ตรหัสผ่านได้จากหน้าการตั้งค่าบัญชี', 'th')
      const found = await hybridSearchForLocale('รีเซ็ตรหัสผ่านบัญชี', 'th')
      expect(found.map((r) => r.id)).toEqual([id])
    })

    it('finds nothing for a question of particles only', async () => {
      await article('Other', 'それをする時です。', 'ja')
      expect(await everySearch('これはそれです')).toEqual(everywhere([]))
      expect(await everySearch('パスワードをリセットする')).toEqual(everywhere([]))
    })

    it('finds both articles for a mixed question, its full-text words tested on their own', async () => {
      const latin = await article('Export to CSV', 'Export every record as a CSV file.')
      const chinese = await article('帮助', '您可以在设置页面导出文件。', 'zh-cn')
      const question = 'export CSV 如何导出文件'

      const both = [latin, chinese].sort()
      expect((await hybridSearch(question)).map((r) => r.id).sort()).toEqual(both)
      expect((await searchArticleIdsRanked(question, { audience: 'public' })).sort()).toEqual(both)
      expect((await retrieveKbArticles(question)).map((r) => r.id).sort()).toEqual(both)
      await hybridSearchForLocale(question, 'fr')

      // Every keyword-only search tests the full-text words in a SELECT of
      // their own, never under an OR with a substring test, so where one
      // text-search config serves every row (an additional language) the
      // search_vector GIN index can answer it.
      expect(state.queries).toHaveLength(5)
      for (const query of state.queries) {
        const { sql } = query.toSQL()
        const fullText = sql.match(
          /select "kb_article(?:s|_translations)"\."id" from "kb_article(?:s|_translations)" where ([^]*?)\s+union\s/i
        )
        expect(fullText?.[1]).toMatch(/"search_vector" @@ /)
        expect(fullText?.[1]).not.toContain(' LIKE ')
      }
    })

    it('builds the same SQL as before for an English question', async () => {
      await article('Export to CSV', 'Export every record as a CSV file.')
      const question = 'how do I export to CSV'

      await everySearch(question)
      await hybridSearchForLocale(question, 'fr')

      expect(state.queries.map(rendered)).toMatchSnapshot()
      for (const query of state.queries) expect(query.toSQL().sql).not.toContain(' LIKE ')
    })
  }
)
