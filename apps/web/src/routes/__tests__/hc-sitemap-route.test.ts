// @vitest-environment node
/**
 * The help center sitemap lists absolute URLs. Behind the TLS proxy the app
 * sees the request as http, so the origin comes from where the help center is
 * linked: its own host once it has one, else the configured base URL. Never
 * from the request's own scheme. Sending the primary domain's sitemap to the
 * help center's host is the section host middleware's job.
 */
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { MAX_URLS_PER_SITEMAP } from '@/lib/server/sitemap'
import { allOnPrimary, type SectionOrigins } from '@/lib/shared/section-links'

const state = vi.hoisted(() => ({
  origins: null as SectionOrigins | null,
  articles: [] as unknown[],
  visibility: 'public' as 'public' | 'private',
  noSettings: false,
  additional: [] as string[],
  open: undefined as string[] | undefined,
}))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: (path: string) => (opts: unknown) => ({ path, options: opts }),
}))

vi.mock('@/lib/server/config', () => ({
  config: { baseUrl: 'https://feedback.example.com' },
}))

vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  isFeatureEnabled: async () => true,
  getPortalConfig: async () => {
    if (state.noSettings) {
      const { NotFoundError } = await import('@/lib/shared/errors')
      throw new NotFoundError('SETTINGS_NOT_FOUND', 'Settings not found')
    }
    return { access: { visibility: state.visibility } }
  },
  getHelpCenterConfig: async () => ({
    locales: { default: 'en', additional: state.additional, open: state.open },
    seo: { indexable: true },
    domain: { domain: null, verifiedAt: null },
  }),
}))

vi.mock('@/lib/server/domains/settings/section-links', () => ({
  getSectionOrigins: async () => state.origins,
}))

vi.mock('@/lib/server/domains/help-center/help-center.service', () => ({
  listPublicCategories: async () => [{ id: 'cat_1', urlId: 1, slug: 'basics' }],
  listPublicArticles: async () => ({ items: state.articles }),
}))

vi.mock('@/lib/server/domains/help-center/help-center-locale.query', () => ({
  listPublicCategoriesWithVersionIn: async () => [],
  articlesWithVersionIn: async (articles: { locale: string }[], locale: string) =>
    articles.filter((a) => a.locale === locale),
}))

import { Route } from '../hc/sitemap[.]xml'

type Handlers = { GET: (args: { request: Request }) => Promise<Response> }
const { GET } = (Route as unknown as { options: { server: { handlers: Handlers } } }).options.server
  .handlers

async function sitemapLocs(requestUrl: string): Promise<string[]> {
  const response = await GET({ request: new Request(requestUrl) })
  expect(response.status).toBe(200)
  return [...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])
}

describe('help center sitemap origin', () => {
  beforeEach(() => {
    state.articles = []
    state.additional = []
    state.open = undefined
  })

  it('leaves out a language whose pages are not open yet', async () => {
    state.origins = allOnPrimary('https://feedback.example.com')
    state.additional = ['de', 'fr']
    state.open = ['de']
    const article = { slug: 'reset', updatedAt: new Date(), category: { slug: 'basics' } }
    state.articles = [
      { ...article, id: 'a1', urlId: 7, locale: 'de' },
      { ...article, id: 'a2', urlId: 8, locale: 'fr' },
    ]
    const locs = await sitemapLocs('https://feedback.example.com/hc/sitemap.xml')
    expect(locs.some((loc) => loc.includes('/hc/de/'))).toBe(true)
    expect(locs.some((loc) => loc.includes('/hc/fr'))).toBe(false)
  })

  it("lists an article on its own language's page even when its collection's page is canonical in another language", async () => {
    state.origins = allOnPrimary('https://feedback.example.com')
    state.additional = ['de']
    state.articles = [
      {
        id: 'a1',
        urlId: 7,
        slug: 'reset',
        locale: 'en',
        updatedAt: new Date('2026-01-01'),
        category: { slug: 'basics' },
      },
    ]
    expect(await sitemapLocs('http://feedback.example.com/hc/sitemap.xml')).toContain(
      'https://feedback.example.com/hc/en/articles/7-reset'
    )
  })

  it('lists https URLs when the request reaches the app over http behind a proxy', async () => {
    state.origins = allOnPrimary('https://feedback.example.com')
    expect(await sitemapLocs('http://feedback.example.com/hc/sitemap.xml')).toEqual([
      'https://feedback.example.com/hc',
      'https://feedback.example.com/hc/en/collections/1-basics',
    ])
  })

  it("lists the help center's own host, its home as /, once it has one", async () => {
    state.origins = {
      ...allOnPrimary('https://feedback.example.com'),
      help: 'https://help.acme.com',
    }
    expect(await sitemapLocs('https://help.acme.com/hc/sitemap.xml')).toEqual([
      'https://help.acme.com/',
      'https://help.acme.com/hc/en/collections/1-basics',
    ])
  })

  it('points a sitemap index at the help center sitemap, not the main one', async () => {
    state.origins = allOnPrimary('https://feedback.example.com')
    state.articles = Array.from({ length: MAX_URLS_PER_SITEMAP }, (_, i) => ({
      id: `a${i}`,
      urlId: i + 1,
      slug: `a-${i}`,
      updatedAt: new Date('2026-01-01'),
      category: { slug: 'basics' },
    }))
    expect(await sitemapLocs('http://feedback.example.com/hc/sitemap.xml')).toEqual([
      'https://feedback.example.com/hc/sitemap.xml?page=1',
      'https://feedback.example.com/hc/sitemap.xml?page=2',
    ])
  })

  it('advertises nothing on a private portal', async () => {
    state.origins = allOnPrimary('https://feedback.example.com')
    state.visibility = 'private'
    const response = await GET({
      request: new Request('https://feedback.example.com/hc/sitemap.xml'),
    })
    state.visibility = 'public'
    expect(response.status).toBe(404)
  })

  it('answers 404, not an error, on a fresh install with no settings row', async () => {
    state.origins = allOnPrimary('https://feedback.example.com')
    state.noSettings = true
    const response = await GET({
      request: new Request('https://feedback.example.com/hc/sitemap.xml'),
    })
    state.noSettings = false
    expect(response.status).toBe(404)
  })
})
