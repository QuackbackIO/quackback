/**
 * The admin list's languages against the real database (rolled back): each
 * article's state per language, and the "To review" and "Missing a
 * language" filters, which run inside the relational query builder.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type KbArticleId, type KbCategoryId, type PrincipalId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  sql,
  helpCenterArticleTranslations,
  helpCenterArticles,
  helpCenterCategories,
  principal,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getHelpCenterConfig: async () => ({
    locales: { default: 'en', additional: ['de', 'fr'], chrome: {} },
  }),
}))

const { listArticles } = await import('../help-center.article.query')
const { countTranslationsToReview, listArticleLanguageSummaries } =
  await import('../help-center-translation-list')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ r: helpCenterArticles.textRevision }).from(helpCenterArticles).limit(0)
  },
})

let author: PrincipalId
let categoryId: KbCategoryId

async function seedArticle(title: string, textRevision = 1): Promise<KbArticleId> {
  const id = createId('kb_article') as KbArticleId
  await testDb.insert(helpCenterArticles).values({
    id,
    categoryId,
    slug: id,
    title,
    content: `${title} body`,
    principalId: author,
    textRevision,
  })
  return id
}

async function translate(
  articleId: KbArticleId,
  locale: string,
  opts: { status?: 'draft' | 'published'; sourceRevision?: number; pending?: boolean } = {}
) {
  await testDb.insert(helpCenterArticleTranslations).values({
    articleId,
    locale,
    title: `${locale} title`,
    content: 'x',
    status: opts.status ?? 'published',
    sourceRevision: opts.sourceRevision ?? 1,
    pendingTitle: opts.pending ? 'update' : null,
    pendingSourceRevision: opts.pending ? 2 : null,
  })
}

describe.skipIf(!fixture.available)('the article list in several languages', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb.update(helpCenterArticles).set({ deletedAt: new Date() })
    author = createId('principal') as PrincipalId
    await testDb.insert(principal).values({ id: author, createdAt: new Date() })
    categoryId = createId('kb_category') as KbCategoryId
    await testDb
      .insert(helpCenterCategories)
      .values({ id: categoryId, name: 'C', slug: categoryId })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('keeps articles one microsecond apart on consecutive pages in both directions', async () => {
    const older = await seedArticle('Older')
    const newer = await seedArticle('Newer')
    await testDb
      .update(helpCenterArticles)
      .set({ createdAt: sql`timestamptz '2026-01-01 00:00:00.000001+00'` })
      .where(eq(helpCenterArticles.id, older))
    await testDb
      .update(helpCenterArticles)
      .set({ createdAt: sql`timestamptz '2026-01-01 00:00:00.000002+00'` })
      .where(eq(helpCenterArticles.id, newer))
    for (const sort of ['newest', 'oldest'] as const) {
      const first = await listArticles({ categoryId, sort, limit: 1 })
      expect(first.nextCursor).toBe(sort === 'newest' ? newer : older)
      const next = await listArticles({ categoryId, sort, limit: 1, cursor: first.nextCursor! })
      expect(next.items.map((item) => item.id)).toEqual([sort === 'newest' ? older : newer])
      expect(next.nextCursor).toBeNull()
    }
  })

  it('gives each article the state of each other language', async () => {
    const complete = await seedArticle('Complete')
    await translate(complete, 'de')
    await translate(complete, 'fr', { status: 'draft' })
    const behind = await seedArticle('Behind', 2)
    await translate(behind, 'de')
    await translate(behind, 'fr', { sourceRevision: 2, pending: true })

    const summaries = await listArticleLanguageSummaries(
      [
        { id: complete, locale: 'en', textRevision: 1 },
        { id: behind, locale: 'en', textRevision: 2 },
      ],
      ['en', 'de', 'fr']
    )
    expect(summaries.get(complete)).toEqual([
      { locale: 'de', state: 'published' },
      { locale: 'fr', state: 'draft' },
    ])
    expect(summaries.get(behind)).toEqual([
      { locale: 'de', state: 'needs_update' },
      { locale: 'fr', state: 'needs_update' },
    ])
  })

  it('filters to articles with a language to review, or a language missing', async () => {
    const complete = await seedArticle('Complete')
    await translate(complete, 'de')
    await translate(complete, 'fr')
    const behind = await seedArticle('Behind', 2)
    await translate(behind, 'de')
    await translate(behind, 'fr', { sourceRevision: 2 })
    const waiting = await seedArticle('Waiting')
    await translate(waiting, 'de', { pending: true })
    await translate(waiting, 'fr')
    const missing = await seedArticle('Missing')
    await translate(missing, 'de')

    const draft = await seedArticle('Draft')
    await translate(draft, 'de', { status: 'draft' })
    await translate(draft, 'fr')

    const toReview = async (language?: string) =>
      (await listArticles({ languages: 'to_review', language })).items.map((a) => a.id).sort()
    expect(await toReview()).toEqual([behind, waiting, draft].sort())
    expect(await toReview('fr')).toEqual([])
    expect(await toReview('de')).toHaveLength((await countTranslationsToReview()).get('de')!)

    const missingOne = await listArticles({ languages: 'missing' })
    expect(missingOne.items.map((a) => a.id)).toEqual([missing])
  })
})
