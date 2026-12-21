import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { testDb, createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'
import { segments } from '@/lib/server/db'
import { requestAs } from './route-fixture'
import { Route } from '@/routes/api/v1/help-center/articles/index'
import { personalContext } from './personal-context'
import { orderLabels, recoverArticle, recoverCategory } from '../publishing'
import { activeSegments } from '../content-targets'

const service = vi.hoisted(() => ({
  enabled: vi.fn(),
  restoreArticle: vi.fn(),
  restoreCategory: vi.fn(),
  listChangelogCategories: vi.fn(),
  reorderChangelogCategories: vi.fn(),
  listPublicArticles: vi.fn(),
  listArticles: vi.fn(),
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/changelog/changelog-category.service', () => service)
vi.mock('@/lib/server/domains/help-center/help-center.service', () => service)
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  isFeatureEnabled: service.enabled,
}))
beforeEach(() => vi.resetAllMocks())
it('refuses a repeated label before reordering the changelog', async () => {
  const a = createId('changelog_category'),
    b = createId('changelog_category')
  await expect(orderLabels({ ids: [a, a] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  expect(service.reorderChangelogCategories).not.toHaveBeenCalled()
  await orderLabels({ ids: [b, a] })
  expect(service.reorderChangelogCategories).toHaveBeenCalledExactlyOnceWith([b, a])
})
it('restores articles and categories only in an enabled Help Center', async () => {
  const a = createId('kb_article'),
    c = createId('kb_category')
  service.enabled.mockResolvedValue(false)
  service.restoreArticle.mockResolvedValue({ id: a, publishedAt: null })
  service.restoreCategory.mockResolvedValue({ id: c, isPublic: false })
  await expect(recoverArticle(a)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(recoverCategory(c)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(service.restoreArticle).not.toHaveBeenCalled()
  expect(service.restoreCategory).not.toHaveBeenCalled()
  service.enabled.mockResolvedValue(true)
  expect(await recoverArticle(a)).toEqual({ id: a, publishedAt: null, restored: true })
  expect(await recoverCategory(c)).toEqual({ id: c, isPublic: false, restored: true })
})
it.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
])(
  'shows audience IDs only to managers (permission %s, article write scope %s)',
  async (permission, write) => {
    const manages = permission && write
    const auth = personalContext(
      [write ? 'write:article' : 'read:article'],
      ...(permission ? [P.HELP_CENTER_MANAGE] : [])
    )
    service.enabled.mockResolvedValue(true)
    const id = createId('kb_article'),
      segmentIds = [createId('segment')]
    const item = {
      id,
      segmentIds,
      title: 'Guide',
      content: 'Text',
      contentJson: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    const page = { items: [item], nextCursor: null, hasMore: false }
    service.listArticles.mockResolvedValue(page)
    service.listPublicArticles.mockResolvedValue(page)
    const response = await requestAs(Route, auth, { path: 'help-center/articles' })
    expect(response.status).toBe(200)
    expect(service.listArticles).toHaveBeenCalledTimes(manages ? 1 : 0)
    expect(service.listPublicArticles).toHaveBeenCalledTimes(manages ? 0 : 1)
    const { data } = (await response.json()) as { data: { id: string; segmentIds?: string[] }[] }
    expect(data).toHaveLength(1)
    expect(data[0]?.id).toBe(id)
    if (manages) expect(data[0]?.segmentIds).toEqual(segmentIds)
    else expect(data[0]).not.toHaveProperty('segmentIds')
  }
)
const fixture = await createDbTestFixture()
describe.skipIf(!fixture.available)('publishing audiences', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)
  it('requires each selected segment to be distinct, active and present', async () => {
    const a = createId('segment'),
      b = createId('segment'),
      gone = createId('segment')
    await testDb.insert(segments).values(
      [a, b, gone].map((id) => ({
        id,
        name: id,
        slug: id,
        deletedAt: id === gone ? new Date() : null,
      }))
    )
    expect(await activeSegments([b, a])).toEqual([b, a])
    for (const other of [a, gone, createId('segment')])
      await expect(activeSegments([a, other])).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })
})
