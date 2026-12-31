/**
 * A language whose help center pages are still closed to visitors reads in
 * the default language on every public read, portal and widget, and no page
 * is canonical in it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-start', () => ({
  createServerOnlyFn: <T>(fn: T) => fn,
  createServerFn: () => {
    const chain = {
      validator: () => chain,
      handler: (fn: unknown) => fn,
    }
    return chain
  },
}))
vi.mock('../portal-access', () => ({
  resolvePortalAccessForRequest: async () => ({ granted: true, reason: 'public' }),
}))
vi.mock('../auth-helpers', () => ({
  requireAuth: vi.fn(),
  getOptionalAuth: vi.fn().mockResolvedValue(null),
  policyActorFromAuth: vi.fn(async () => ({ principalType: 'anonymous', segmentIds: new Set() })),
  hasAuthCredentials: () => false,
}))
vi.mock('../widget-auth', () => ({ getOptionalWidgetAuth: vi.fn().mockResolvedValue(null) }))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getHelpCenterConfig: async () => ({
    locales: { default: 'en', additional: ['fr', 'de'], open: ['de'], chrome: {} },
  }),
}))

const reads = vi.hoisted(() => ({
  listPublicCategoriesWithFallback: vi.fn(async (_locale: string) => [] as unknown[]),
  getPublicCategoryByUrlIdForLocale: vi.fn(),
  listPublicArticlesForCategoriesWithFallback: vi.fn(async () => new Map()),
}))
vi.mock('@/lib/server/domains/help-center/help-center-locale.query', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/help-center/help-center-locale.query')
  >()),
  ...reads,
}))
const search = vi.hoisted(() => vi.fn(async (_q: string, _locale: string) => [] as unknown[]))
vi.mock('@/lib/server/domains/help-center/help-center-search.service', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/help-center/help-center-search.service')
  >()),
  hybridSearchForLocale: search,
}))

const portal = await import('../help-center')
const widget = await import('../widget/help')

type Fn = (args: { data: Record<string, unknown> }) => Promise<unknown>
const call = (fn: unknown, data: Record<string, unknown>) => (fn as Fn)({ data })

beforeEach(() => vi.clearAllMocks())

describe('help center reads in a language closed to visitors', () => {
  it.each([
    ['fr', 'en'],
    ['de', 'de'],
  ])('asked for %s, read %s', async (locale, read) => {
    await call(portal.listPublicCategoriesFn, { locale })
    await call(widget.widgetListPublicCategoriesFn, { locale })
    expect(reads.listPublicCategoriesWithFallback.mock.calls.map(([l]) => l)).toEqual([read, read])
  })

  it.each([
    ['fr', 'en'],
    ['de', 'de'],
  ])('a search in %s looks in %s', async (locale, read) => {
    await call(portal.searchPublicArticlesFn, { query: 'hello', locale })
    expect(search).toHaveBeenCalledWith('hello', read, 10, expect.anything())
  })

  it.each([
    ['fr', 'en'],
    ['de', 'de'],
  ])('a collection written in %s is canonical in %s', async (locale, canonical) => {
    const now = new Date()
    reads.getPublicCategoryByUrlIdForLocale.mockResolvedValue({
      id: 'kb_category_1',
      urlId: 7,
      slug: 'guides',
      locale,
      createdAt: now,
      updatedAt: now,
    })
    expect(await call(portal.getPublicCollectionPageFn, { idSlug: '7-guides' })).toMatchObject({
      canonicalLocale: canonical,
    })
  })
})
