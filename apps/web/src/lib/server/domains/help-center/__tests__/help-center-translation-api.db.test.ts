/**
 * Articles read in one language through the REST API and MCP, against the
 * real database (rolled back): a translation in a language that was removed
 * reads like one that was never made, and a caller that does not manage the
 * help center reads only what visitors can.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type KbArticleId, type PrincipalId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  helpCenterArticleTranslations,
  helpCenterArticles,
  helpCenterCategories,
  principal,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
// The default is English; German is open to visitors, Spanish is not yet, and
// French was removed.
vi.mock('@/lib/server/domains/settings/supported-languages', () => ({
  getSupportedLanguages: async () => ({ defaultLanguage: 'en', extra: ['de', 'es'] }),
}))
vi.mock('@/lib/server/domains/settings/settings.service', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getHelpCenterConfig: async () => ({
    locales: { default: 'en', additional: ['de', 'es'], open: ['de'], chrome: {} },
  }),
}))

const { listArticleTranslationSummaries, readArticleInLanguage } =
  await import('../help-center-translation-api')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ r: helpCenterArticles.textRevision }).from(helpCenterArticles).limit(0)
  },
})

const visitor = { includeDrafts: false }
const manager = { includeDrafts: true }

describe.skipIf(!fixture.available)('an article read in one language', () => {
  const id = createId('kb_article') as KbArticleId
  const article = {
    id,
    locale: 'en',
    title: 'Refunds',
    description: null,
    content: 'How refunds work.',
    contentJson: null,
  }

  beforeEach(async () => {
    await fixture.begin()
    const author = createId('principal') as PrincipalId
    const categoryId = createId('kb_category')
    await testDb.insert(principal).values({ id: author, createdAt: new Date() })
    await testDb
      .insert(helpCenterCategories)
      .values({ id: categoryId as never, name: 'General', slug: categoryId })
    await testDb.insert(helpCenterArticles).values({
      id,
      categoryId: categoryId as never,
      slug: id,
      title: article.title,
      content: article.content,
      principalId: author,
      publishedAt: new Date(),
    })
    await testDb.insert(helpCenterArticleTranslations).values(
      ['de', 'es', 'fr'].map((locale) => ({
        articleId: id,
        locale,
        title: `Refunds (${locale})`,
        content: 'x',
        status: 'published' as const,
        sourceRevision: 1,
      }))
    )
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it.each([
    ['de', visitor, 'Refunds (de)', false],
    ['es', visitor, 'Refunds', true],
    ['fr', visitor, 'Refunds', true],
    ['es', manager, 'Refunds (es)', false],
    ['fr', manager, 'Refunds', true],
  ])('reads %s with %o', async (locale, opts, title, fallback) => {
    expect(await readArticleInLanguage(article, locale, opts)).toMatchObject({ title, fallback })
  })

  it('lists what the caller can read, and every translation to a manager', async () => {
    const listed = async (opts: { includeDrafts: boolean }) =>
      (await listArticleTranslationSummaries(id, 1, opts)).map((t) => t.locale)
    expect(await listed(visitor)).toEqual(['de'])
    expect(await listed(manager)).toEqual(['de', 'es', 'fr'])
  })
})
