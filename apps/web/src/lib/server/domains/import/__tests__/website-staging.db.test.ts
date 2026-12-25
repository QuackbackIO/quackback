import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ImportRunId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  settings,
  principal,
  user,
  helpCenterCategories,
  helpCenterArticles,
} from '@/lib/server/db'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { kvGet } from '@/lib/server/kv/pg-kv'
import { personalContext } from '../../api/__tests__/personal-context'
import { digest, MAX_PLAN_BYTES } from '../../api/review-contract'
import { reviewErrorResponse } from '../../api/review-response'
import { applyImport, verifyImport } from '../review-service'
import { stageWebsite } from '../website/stage'
import { readWebsite } from '../website/reader'
import {
  websiteDiscoverySchema,
  websiteResponseSchema,
  type WebsiteRequest,
} from '../../api/website-contract'
import type { Crawl } from '../website/scope'

vi.mock('../website/reader', () => ({
  readWebsite: vi.fn(),
  invalidWebsite: () => new Error('Invalid site'),
}))

const controls = vi.hoisted(() => ({ articles: true }))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/secret-key', () => ({ activeSecretKey: () => 'a'.repeat(64) }))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getMainLanguage: async () => 'en',
  isFeatureEnabled: async () => controls.articles,
}))

const fixture = await createDbTestFixture()
const auth = personalContext(
  ['write:settings', 'read:article', 'write:article'],
  PERMISSIONS.SETTINGS_MANAGE,
  PERMISSIONS.HELP_CENTER_MANAGE
)
const workspaceId = createId('workspace')
const categoryId = createId('kb_category')
const actor = auth.principalId
const authorId = auth.scopePrincipalId!

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  controls.articles = true
  const userId = createId('user')
  await testDb.insert(user).values({ id: userId, name: 'Editor', email: userId + '@example.org' })
  await testDb.insert(principal).values([
    { id: actor, role: 'admin', type: 'service', createdAt: new Date() },
    { id: authorId, userId, role: 'admin', type: 'user', createdAt: new Date() },
  ])
  await testDb.insert(settings).values({
    id: workspaceId,
    name: 'Test workspace',
    slug: 'cli-' + workspaceId,
    createdAt: new Date(),
  })
  await testDb
    .insert(helpCenterCategories)
    .values({ id: categoryId, name: 'Documentation', slug: categoryId })
})
afterEach(() => fixture.rollback())
afterAll(() => fixture.close())

describe('reviewing a website', () => {
  const root = 'https://docs.example.org/guides/'
  const website: WebsiteRequest = {
    version: 1,
    workspaceId,
    account: digest('website'),
    mappingDigest: digest('mapping'),
    adapter: 'docusaurus',
    root,
    categoryId,
    authorId,
  }
  const reservation = 'reviewed-site:' + workspaceId
  const read = vi.mocked(readWebsite)
  beforeEach(() => {
    read.mockReset()
  })
  const crawl = (): Crawl => ({
    // The worker result passes through this schema before staging.
    discovery: websiteDiscoverySchema.parse({
      adapter: website.adapter,
      root,
      complete: true,
      reason: null,
      sitemap: 'read',
      urlsInSitemap: 2,
      urlsInNavigation: 1,
      outsideScope: 0,
      duplicates: 0,
      pages: [
        { path: '/guides/', status: 'draft' },
        { path: '/guides/theme', status: 'draft' },
      ],
    }),
    articles: [
      {
        path: '/guides/',
        title: 'Overview',
        content: 'See [Theme](theme).',
        links: [{ url: 'theme', target: '/guides/theme' }],
      },
      { path: '/guides/theme', title: 'Theme', content: 'A paragraph about themes.', links: [] },
    ],
  })
  it('checks settings and article permissions before reserving a reader', async () => {
    for (const permission of [PERMISSIONS.SETTINGS_MANAGE, PERMISSIONS.HELP_CENTER_MANAGE]) {
      const restricted = {
        ...auth,
        permissions: new Set([...auth.permissions].filter((p) => p !== permission)),
      }
      await expect(stageWebsite(restricted, website)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    }
    const limited = {
      ...auth,
      apiKey: {
        ...auth.apiKey,
        scopes: auth.apiKey.scopes!.filter((s) => s !== 'read:article' && s !== 'write:article'),
      },
    }
    await expect(stageWebsite(limited, website)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('read:article'),
    })
    const readOnly = {
      ...auth,
      apiKey: { ...auth.apiKey, scopes: auth.apiKey.scopes!.filter((s) => s !== 'write:article') },
    }
    await expect(stageWebsite(readOnly, website)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('write:article'),
    })
    const noSettings = {
      ...auth,
      apiKey: { ...auth.apiKey, scopes: auth.apiKey.scopes!.filter((s) => s !== 'write:settings') },
    }
    await expect(stageWebsite(noSettings, website)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('write:settings'),
    })
    expect(read).not.toHaveBeenCalled()
    expect(await kvGet(reservation)).toBeNull()
  })
  it('checks the workspace, author, category and plan before using the reader budget', async () => {
    await expect(
      stageWebsite(auth, { ...website, workspaceId: createId('workspace') })
    ).rejects.toMatchObject({ code: 'STALE_IMPORT' })
    await expect(stageWebsite(auth, { ...website, authorId: actor })).rejects.toMatchObject({
      code: 'IMPORT_AUTHOR',
    })
    await expect(
      stageWebsite(auth, { ...website, categoryId: createId('kb_category') })
    ).rejects.toMatchObject({ code: 'IMPORT_CATEGORY_NOT_FOUND' })
    controls.articles = false
    await expect(stageWebsite(auth, website)).rejects.toMatchObject({ code: 'IMPORT_NOT_FOUND' })
    expect(read).not.toHaveBeenCalled()
    expect(await kvGet(reservation)).toBeNull()
  })
  it('charges incomplete previews to the same workspace budget across API keys and sources', async () => {
    const partial = crawl()
    partial.discovery.complete = false
    partial.discovery.reason = 'deadline'
    partial.discovery.pages[1]!.status = 'unread'
    partial.articles.pop()
    read.mockResolvedValueOnce(partial)
    const result = await stageWebsite(auth, website)
    expect(result).toEqual({ discovery: partial.discovery, review: null })
    const alternate = { ...auth, apiKey: { ...auth.apiKey, id: createId('api_key') } }
    await expect(
      stageWebsite(alternate, {
        ...website,
        account: digest('other'),
        root: 'https://example.org/',
      })
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfter: 60 })
    expect(read).toHaveBeenCalledExactlyOnceWith(website, 'en')
    expect(await kvGet(reservation)).toBe(true)
  })
  it('rechecks the destination if it changes while reading pages', async () => {
    read.mockImplementationOnce(async () => {
      controls.articles = false
      return crawl()
    })
    await expect(stageWebsite(auth, website)).rejects.toMatchObject({ code: 'IMPORT_NOT_FOUND' })
    expect(read).toHaveBeenCalledTimes(1)
    expect(
      await testDb
        .select()
        .from(helpCenterArticles)
        .where(eq(helpCenterArticles.categoryId, categoryId))
    ).toEqual([])
  })

  it('uses the stored help center default and rechecks the language after the crawl', async () => {
    await testDb
      .update(settings)
      .set({
        languageConfig: null,
        helpCenterConfig: JSON.stringify({ locales: { default: 'de', additional: [] } }),
      })
      .where(eq(settings.id, workspaceId))
    read.mockImplementationOnce(async () => {
      await testDb
        .update(settings)
        .set({ languageConfig: JSON.stringify({ mainLanguage: 'fr' }) })
        .where(eq(settings.id, workspaceId))
      return crawl()
    })
    await expect(stageWebsite(auth, website)).rejects.toMatchObject({ code: 'IMPORT_LOCALE' })
    expect(read).toHaveBeenCalledWith(website, 'de')
  })

  it('refuses to apply a website review that names the previous language', async () => {
    read.mockResolvedValueOnce(crawl())
    const { review } = await stageWebsite(auth, website)
    const { planId, snapshot, destination } = review!
    expect(destination.locale).toBe('en')
    await testDb
      .update(settings)
      .set({ languageConfig: JSON.stringify({ mainLanguage: 'fr' }) })
      .where(eq(settings.id, workspaceId))
    await expect(applyImport(auth, { planId, snapshot })).rejects.toMatchObject({
      code: 'IMPORT_LOCALE',
    })
    expect(
      await testDb
        .select()
        .from(helpCenterArticles)
        .where(eq(helpCenterArticles.categoryId, categoryId))
    ).toEqual([])
  })

  it('binds the inventory to the preview and rewrites only the approved draft links', async () => {
    const sample = crawl()
    read.mockResolvedValueOnce(sample)
    const response = await stageWebsite(auth, website)
    const result = websiteResponseSchema.parse(response)
    expect(response.review?.sourceDigest).toBe(digest(response.discovery))
    const id = (path: string) => digest(new URL(path, root).href)
    const records = sample.articles.map(({ path, title, content, links }) => ({
      id: id(path),
      title,
      content,
      locale: 'en',
      links: links.map((link) => ({ url: link.url, target: id(link.target) })),
    }))
    expect(result.discovery.contentDigest).toBe(digest(records))
    expect(result.discovery.pages.map((page) => page.sourceKey)).toEqual(
      records.map((record) => digest([workspaceId, website.account, 'article', record.id]))
    )
    expect(result.review).toMatchObject({
      sourceDigest: digest(result.discovery),
      destination: { id: categoryId, visibility: 'draft', authorId, locale: 'en' },
      totals: { rows: 2, create: 2 },
    })
    const readDrafts = () =>
      testDb.select().from(helpCenterArticles).where(eq(helpCenterArticles.categoryId, categoryId))
    expect(await readDrafts()).toEqual([])
    const { planId, snapshot } = result.review!
    const { runId } = await applyImport(auth, { planId, snapshot })
    const report = await verifyImport(auth, runId as ImportRunId)
    expect(report).toMatchObject({ matched: 2, complete: true })
    expect(JSON.stringify(report)).not.toContain('docs.example.org')
    const drafts = await readDrafts()
    expect(drafts.map((p) => p.publishedAt)).toEqual([null, null])
    const theme = drafts.find((p) => p.title === 'Theme')!
    expect(drafts.find((p) => p.title === 'Overview')!.content).toContain(
      '/hc/en/articles/' + theme.urlId + '-' + theme.slug
    )
    expect(read).toHaveBeenCalledTimes(1)
  })
  it('refuses an invalid site root before using the workspace budget', async () => {
    await expect(stageWebsite(auth, { ...website, root: 'not a URL' })).rejects.toThrow(
      'Invalid site'
    )
    expect(await kvGet(reservation)).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })
  it.each([
    ['IMPORT_TOO_LARGE', 413],
    ['INVALID_IMPORT', 400],
  ] as const)('maps %s without retaining a failed draft', async (code, status) => {
    const sample = crawl()
    if (status === 413) sample.articles[0].content = 'x'.repeat(MAX_PLAN_BYTES)
    else sample.articles[0].title = ''
    read.mockResolvedValueOnce(sample)
    const result = await stageWebsite(auth, website).catch(reviewErrorResponse)
    expect(result).toBeInstanceOf(Response)
    if (!(result instanceof Response)) throw new Error('Expected a rejected preview')
    expect(result.status).toBe(status)
    expect(await result.json()).toMatchObject({ error: { code } })
    expect(
      await testDb
        .select()
        .from(helpCenterArticles)
        .where(eq(helpCenterArticles.categoryId, categoryId))
    ).toHaveLength(0)
  })
  it('retains updateDrafts when the operator opts in to synchronizing existing drafts', async () => {
    read.mockResolvedValueOnce(crawl())
    const { review } = await stageWebsite(auth, { ...website, updateDrafts: true })
    expect(review?.totals).toMatchObject({ create: 2, update: 0 })
    expect(review?.updates).toEqual([])
  })
})
