/**
 * Real-DB coverage for the web-source service and retrieval source: adding a
 * public URL crawls it through the (mocked) SSRF-guarded fetch, extracts the
 * page's title + text, and stores the row; retrieval then grounds a query on
 * the crawled content and cites the original URL. The edge cases are the
 * fetch boundary itself: an SSRF rejection (private/loopback target) must
 * propagate and store nothing, and a non-HTML / error response must be
 * rejected rather than stored as grounding content.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'

import { createId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { ApiAuthContext } from '@/lib/server/domains/api/auth'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  assistantKnowledgeChunks,
  principal,
  assistantWebSources,
  assistantWebsites,
  eq,
  like,
} from '@/lib/server/db'
import { SsrfError } from '@/lib/server/content/ssrf-guard'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

const mockSafeFetch = vi.fn()
vi.mock('@/lib/server/content/ssrf-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/content/ssrf-guard')>()),
  safeFetch: (...args: unknown[]) => mockSafeFetch(...args),
}))

const mockGenerateEmbedding = vi.fn()
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: (...args: unknown[]) => mockGenerateEmbedding(...args),
}))

vi.mock('@/lib/server/domains/ai/models', () => ({
  getEmbeddingModel: () => 'test-embedding-model',
}))
// The queued crawl reads the seed page again: no AI provider is set up here.
vi.mock('@/lib/server/domains/ai/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/ai/config')>()),
  getOpenAI: () => null,
}))

/** A stand-in embedding model: one dimension per topic word. */
const TOPICS = ['subscription', 'invoice']
function topicVector(text: string): number[] {
  const v = new Array<number>(1536).fill(0)
  TOPICS.forEach((topic, i) => {
    if (text.toLowerCase().includes(topic)) v[i] = 1
  })
  v[1535] = 0.05
  return v
}

import {
  addWebSourceFromUrl as addWebsite,
  extractLinks,
  extractPageBlocks,
  matchesPathFilters,
  listWebSources,
  setWebSourceEnabled,
  setWebSourceAvailability,
  deleteWebSource,
  listWebsites,
} from '../web-source.service'

const BOTH = { agent: true, copilot: true }
const NEITHER_SIDE = { agent: false, copilot: false }
import { WebPageAlreadyAddedError } from '../web-page-fetch'
import { webpageKnowledgeSource } from '../web-sources-retrieval'
import { retrieveKnowledge } from '../retrieval-sources'
import { embedKnowledgeChunks } from '../knowledge-chunks.service'
import { runQueuedWebsiteSyncs } from './run-website-syncs'

/** Add a website and run the crawl it queued, as the job runner would. */
async function addWebSourceFromUrl(input: Parameters<typeof addWebsite>[0]) {
  const page = await addWebsite(input)
  await runQueuedWebsiteSyncs(testDb)
  return page
}

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: assistantWebSources.id }).from(assistantWebSources).limit(0)
  },
})

const PAGE_URL = 'https://docs.example.com/billing'

/**
 * The sources this suite added. Other suites commit rows to the shared test
 * database (the chunking backfill walks real commits), so the listing is
 * narrowed to this suite's own host.
 */
async function ownSources() {
  return (await listWebSources()).filter((r) => r.url.startsWith('https://docs.example.com/'))
}

function htmlResponse(html: string, init: ResponseInit = {}): Response {
  return new Response(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    ...init,
  })
}

const DEEP_FACT = 'To cancel a glimmerstone plan, open Billing and choose Cancel.'

/** A long page: about 8,000 characters of filler, then the fact under its own heading. */
function longPage(): string {
  const filler = (part: string, n: number) =>
    Array.from(
      { length: n },
      (_, i) =>
        `<p>${Array.from({ length: 8 }, (_, j) => `${part} ${i} line ${j} covers the dashboard layout and colors.`).join(' ')}</p>`
    ).join('\n')
  return `<!doctype html><html><head><title>Help</title></head><body>
<h1>Overview</h1>${filler('Section', 16)}
<h2>Cancelling</h2><p>${DEEP_FACT}</p>
<h2>More</h2>${filler('Appendix', 4)}</body></html>`
}

const BILLING_PAGE = `<!doctype html>
<html><head><title>Billing &amp; Invoices</title><style>body{color:red}</style></head>
<body><nav>Home | Docs</nav><script>track()</script>
<main><h1>Billing</h1>
<p>Invoices are issued on the first of each month. You can update your billing
email under Settings &gt; Workspace. Annual plans receive two months free.</p>
</main></body></html>`

describe.skipIf(!fixture.available)('web-source service + retrieval (real DB, rolled back)', () => {
  beforeEach(async () => {
    await fixture.begin()
    vi.clearAllMocks()
    mockGenerateEmbedding.mockResolvedValue(null)
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('crawls an admin-added URL and stores the extracted title + text', async () => {
    mockSafeFetch.mockResolvedValue(htmlResponse(BILLING_PAGE))

    const source = await addWebSourceFromUrl({ availability: BOTH, url: PAGE_URL })

    expect(mockSafeFetch).toHaveBeenCalledWith(PAGE_URL, expect.objectContaining({ method: 'GET' }))
    expect(source.url).toBe(PAGE_URL)
    expect(source.title).toBe('Billing & Invoices')
    expect(source.enabled).toBe(true)
    // Markup, scripts, and styles are gone; the prose survives.
    expect(source.content).toContain('Invoices are issued on the first of each month')
    expect(source.content).not.toContain('track()')
    expect(source.content).not.toContain('color:red')
    expect(source.content).not.toContain('<')

    const rows = await ownSources()
    expect(rows.map((r) => r.id)).toEqual([source.id])
  })

  it('grounds a customer question on the crawled content and cites the page URL', async () => {
    mockSafeFetch.mockResolvedValue(htmlResponse(BILLING_PAGE))
    await addWebSourceFromUrl({ availability: BOTH, url: PAGE_URL })

    const items = await retrieveKnowledge('when are invoices issued', 'public', {
      enabledSources: new Set(['webpage']),
    })

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      sourceType: 'webpage',
      title: 'Billing & Invoices',
      citation: { type: 'webpage', url: PAGE_URL },
    })
    expect(items[0].citation).not.toHaveProperty('internal')
    expect(items[0].excerpt).toContain('first of each month')
  })

  it('stores the page in passages that carry their headings', async () => {
    mockSafeFetch.mockResolvedValue(htmlResponse(longPage()))
    const source = await addWebSourceFromUrl({ availability: BOTH, url: PAGE_URL })
    expect(source.content.indexOf(DEEP_FACT)).toBeGreaterThan(5_000)

    const chunks = await testDb
      .select()
      .from(assistantKnowledgeChunks)
      .where(eq(assistantKnowledgeChunks.webSourceId, source.id))
    expect(chunks.length).toBeGreaterThan(4)
    expect(chunks.find((c) => c.content.includes(DEEP_FACT))?.heading).toBe('Cancelling')
  })

  it('keyword search returns the passage deep in a long page as the excerpt', async () => {
    mockSafeFetch.mockResolvedValue(htmlResponse(longPage()))
    const source = await addWebSourceFromUrl({ availability: BOTH, url: PAGE_URL })

    const items = await webpageKnowledgeSource.retrieve('cancel glimmerstone', 'public', {
      topK: 5,
    })

    const page = items.find((i) => i.id === source.id)
    expect(page?.citation).toEqual({
      type: 'webpage',
      id: source.id,
      title: 'Help',
      url: PAGE_URL,
    })
    expect(page?.excerpt).toContain(DEEP_FACT)
    expect(page?.excerpt).not.toContain('Section 0 line 0')
  })

  it('semantic search returns the deep passage when the words do not match', async () => {
    mockGenerateEmbedding.mockImplementation(async (text: string) => topicVector(text))
    mockSafeFetch.mockResolvedValue(
      htmlResponse(longPage().replace(DEEP_FACT, `${DEEP_FACT} Your subscription ends at once.`))
    )
    const source = await addWebSourceFromUrl({ availability: BOTH, url: PAGE_URL })
    await embedKnowledgeChunks({ kind: 'webpage', id: source.id })

    // No query word appears on the page; only the embedding connects them.
    const items = await webpageKnowledgeSource.retrieve('halting subscriptions', 'public', {
      topK: 5,
    })

    const page = items.find((i) => i.id === source.id)
    expect(page?.excerpt).toContain(DEEP_FACT)
    expect(page!.score).toBeGreaterThan(0.5)
  })

  it('still finds a page with no passages, whole-row, as before', async () => {
    const [legacy] = await testDb
      .insert(assistantWebSources)
      .values({
        url: 'https://docs.example.com/legacy',
        title: 'Legacy',
        content: 'Moonquartz exports run nightly at two in the morning.',
        fetchedAt: new Date(),
      })
      .returning()

    const items = await webpageKnowledgeSource.retrieve('moonquartz exports', 'public', {
      topK: 5,
    })

    const page = items.find((i) => i.id === legacy.id)
    expect(page?.excerpt).toContain('Moonquartz exports run nightly')
  })

  it('excludes disabled sources from retrieval', async () => {
    mockSafeFetch.mockResolvedValue(htmlResponse(BILLING_PAGE))
    const source = await addWebSourceFromUrl({ availability: BOTH, url: PAGE_URL })
    await setWebSourceEnabled(source.id, false)

    const items = await webpageKnowledgeSource.retrieve('invoices', 'public', { topK: 5 })
    expect(items).toEqual([])
  })

  it('deleteWebSource removes the row', async () => {
    mockSafeFetch.mockResolvedValue(htmlResponse(BILLING_PAGE))
    const source = await addWebSourceFromUrl({ availability: BOTH, url: PAGE_URL })
    await deleteWebSource(source.id)
    expect(await ownSources()).toEqual([])
  })

  it('edge case: an SSRF-rejected URL (private/loopback target) stores nothing', async () => {
    mockSafeFetch.mockRejectedValue(new SsrfError('ssrf-rejected'))

    await expect(
      addWebSourceFromUrl({ availability: BOTH, url: 'http://169.254.169.254/latest/meta-data' })
    ).rejects.toMatchObject({ reason: 'blocked', cause: expect.any(SsrfError) })
    expect(await ownSources()).toEqual([])
  })

  it('edge case: a non-HTML response is rejected, not stored as grounding content', async () => {
    mockSafeFetch.mockResolvedValue(
      new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    )

    await expect(
      addWebSourceFromUrl({ availability: BOTH, url: 'https://example.com/api.json' })
    ).rejects.toThrow(/HTML/i)
    expect(await ownSources()).toEqual([])
  })

  it('edge case: an error status is rejected', async () => {
    mockSafeFetch.mockResolvedValue(htmlResponse('not found', { status: 404 }))

    await expect(
      addWebSourceFromUrl({ availability: BOTH, url: 'https://example.com/missing' })
    ).rejects.toThrow(/404/)
    expect(await ownSources()).toEqual([])
  })

  it('a failed add says why: the reason rides the error', async () => {
    mockSafeFetch.mockResolvedValue(htmlResponse('not found', { status: 404 }))
    await expect(
      addWebSourceFromUrl({ availability: BOTH, url: 'https://docs.example.com/missing' })
    ).rejects.toMatchObject({ name: 'WebsiteReadError', reason: 'not_found' })

    mockSafeFetch.mockResolvedValue(htmlResponse('sign in', { status: 401 }))
    await expect(
      addWebSourceFromUrl({ availability: BOTH, url: 'https://docs.example.com/private' })
    ).rejects.toMatchObject({ reason: 'forbidden' })
  })

  describe('addresses that redirect', () => {
    /**
     * A fake web: url -> html, a status, or a redirect. An address it does not
     * know goes to the real SSRF-guarded fetch, so a private or metadata
     * address is refused by the real guard, never by this fake.
     */
    type Route = string | number | { redirect: string; status?: number }
    function fakeWeb(routes: Record<string, Route>) {
      mockSafeFetch.mockImplementation(async (url: string, init: unknown) => {
        const route = routes[url]
        if (route === undefined) {
          const real = await vi.importActual<typeof import('@/lib/server/content/ssrf-guard')>(
            '@/lib/server/content/ssrf-guard'
          )
          return real.safeFetch(url, init as Parameters<typeof real.safeFetch>[1])
        }
        if (typeof route === 'number') return htmlResponse('error', { status: route })
        if (typeof route === 'object') {
          return new Response(null, {
            status: route.status ?? 301,
            headers: { location: route.redirect },
          })
        }
        return htmlResponse(route)
      })
    }
    const fetched = () => mockSafeFetch.mock.calls.map((call) => call[0] as string)
    const linkPage = (title: string, links: string[]) =>
      `<html><head><title>${title}</title></head><body><p>${title} text.</p>${links
        .map((href) => `<a href="${href}">link</a>`)
        .join('')}</body></html>`

    async function ownWebsites() {
      return testDb
        .select()
        .from(assistantWebsites)
        .where(like(assistantWebsites.seedUrl, '%docs.example.com%'))
    }

    it('follows a redirect chain and keeps the address the content lives at', async () => {
      fakeWeb({
        // A moved docs path, then a relative hop that adds the trailing slash.
        'https://example.com/docs': { redirect: 'https://docs.example.com/hc', status: 301 },
        'https://docs.example.com/hc': { redirect: '/hc/', status: 302 },
        'https://docs.example.com/hc/': BILLING_PAGE,
      })

      const source = await addWebSourceFromUrl({
        availability: BOTH,
        url: 'https://example.com/docs',
      })

      expect(fetched()).toEqual([
        'https://example.com/docs',
        'https://docs.example.com/hc',
        'https://docs.example.com/hc/',
      ])
      expect(source.url).toBe('https://docs.example.com/hc')
      expect(source.title).toBe('Billing & Invoices')
      const sites = await ownWebsites()
      expect(sites.map((s) => s.seedUrl)).toEqual(['https://docs.example.com/hc'])
      expect((await listWebsites()).find((w) => w.id === sites[0].id)?.label).toBe(
        'docs.example.com/hc'
      )
    })

    it('crawls from where the content lives: scope and relative links follow the final address', async () => {
      fakeWeb({
        'http://example.com/docs': { redirect: 'https://docs.example.com/hc/' },
        'https://docs.example.com/hc': { redirect: '/hc/' },
        // `setup` is relative to /hc/, so it is /hc/setup, not /setup.
        'https://docs.example.com/hc/': linkPage('Help', ['setup', '/blog/news']),
        'https://docs.example.com/hc/setup': linkPage('Setup', []),
      })

      await addWebSourceFromUrl({
        availability: BOTH,
        url: 'http://example.com/docs',
        crawl: true,
        includePaths: ['/hc*'],
      })

      expect((await ownSources()).map((r) => r.url).sort()).toEqual([
        'https://docs.example.com/hc',
        'https://docs.example.com/hc/setup',
      ])
      expect(fetched()).not.toContain('https://docs.example.com/setup')
      expect(fetched()).not.toContain('https://docs.example.com/blog/news')
    })

    it('every hop passes the SSRF guard: a redirect to a private address is refused', async () => {
      fakeWeb({
        'https://docs.example.com/go': {
          redirect: 'http://169.254.169.254/latest/meta-data',
          status: 302,
        },
      })

      await expect(
        addWebSourceFromUrl({ availability: BOTH, url: 'https://docs.example.com/go' })
      ).rejects.toMatchObject({ name: 'WebsiteReadError', reason: 'blocked' })

      // The hop went to the guarded fetch, which refused it.
      expect(fetched()).toEqual([
        'https://docs.example.com/go',
        'http://169.254.169.254/latest/meta-data',
      ])
      expect(await ownSources()).toEqual([])
      expect(await ownWebsites()).toEqual([])
    })

    it('a redirect to a scheme other than http(s) is refused without a fetch', async () => {
      fakeWeb({ 'https://docs.example.com/go': { redirect: 'file:///etc/passwd' } })

      await expect(
        addWebSourceFromUrl({ availability: BOTH, url: 'https://docs.example.com/go' })
      ).rejects.toMatchObject({ reason: 'blocked' })
      expect(fetched()).toEqual(['https://docs.example.com/go'])
      expect(await ownWebsites()).toEqual([])
    })

    const chain = (hops: number) => {
      const routes: Record<string, Route> = {}
      for (let i = 0; i < hops; i++) {
        routes[`https://docs.example.com/r${i}`] = { redirect: `/r${i + 1}`, status: 302 }
      }
      routes[`https://docs.example.com/r${hops}`] = BILLING_PAGE
      return routes
    }

    it('follows five redirects', async () => {
      fakeWeb(chain(5))
      const source = await addWebSourceFromUrl({
        availability: BOTH,
        url: 'https://docs.example.com/r0',
      })
      expect(source.url).toBe('https://docs.example.com/r5')
      expect(mockSafeFetch).toHaveBeenCalledTimes(6)
    })

    it('refuses a sixth redirect and stores nothing', async () => {
      fakeWeb(chain(6))
      await expect(
        addWebSourceFromUrl({ availability: BOTH, url: 'https://docs.example.com/r0' })
      ).rejects.toMatchObject({ name: 'WebsiteReadError', reason: 'http_error' })
      expect(mockSafeFetch).toHaveBeenCalledTimes(6)
      expect(fetched()).not.toContain('https://docs.example.com/r6')
      expect(await ownWebsites()).toEqual([])
    })

    it('a redirect loop ends at the hop limit', async () => {
      fakeWeb({
        'https://docs.example.com/a': { redirect: '/b' },
        'https://docs.example.com/b': { redirect: '/a' },
      })
      await expect(
        addWebSourceFromUrl({ availability: BOTH, url: 'https://docs.example.com/a' })
      ).rejects.toMatchObject({ reason: 'http_error' })
      expect(mockSafeFetch).toHaveBeenCalledTimes(6)
    })

    it('within a crawl, a link that only gains a trailing slash is read; one that moves elsewhere is not', async () => {
      fakeWeb({
        'https://docs.example.com/hc': linkPage('Help', ['/hc/guide', '/hc/old']),
        'https://docs.example.com/hc/guide': { redirect: '/hc/guide/' },
        'https://docs.example.com/hc/guide/': linkPage('Guide', []),
        'https://docs.example.com/hc/old': { redirect: '/hc/new' },
        'https://docs.example.com/hc/new': linkPage('New', []),
      })

      await addWebSourceFromUrl({
        availability: BOTH,
        url: 'https://docs.example.com/hc',
        crawl: true,
      })

      expect((await ownSources()).map((r) => r.url).sort()).toEqual([
        'https://docs.example.com/hc',
        'https://docs.example.com/hc/guide',
      ])
      expect(fetched()).not.toContain('https://docs.example.com/hc/new')
    })
  })

  describe('crawl mode', () => {
    /** A fake site: url -> html body; links drive the crawl. */
    function fakeSite(pages: Record<string, string | Response>) {
      mockSafeFetch.mockImplementation(async (url: string) => {
        const page = pages[url]
        if (page === undefined) {
          return htmlResponse('not found', { status: 404 })
        }
        return page instanceof Response ? page : htmlResponse(page)
      })
    }

    const page = (title: string, body: string, links: string[] = []) =>
      `<!doctype html><html><head><title>${title}</title></head><body><p>${body}</p>${links
        .map((href) => `<a href="${href}">link</a>`)
        .join('')}</body></html>`

    it('ingests same-origin pages linked from the seed URL', async () => {
      fakeSite({
        'https://docs.example.com/': page('Docs home', 'Welcome to the docs.', [
          '/billing',
          '/quickstart',
          'https://other.example.com/external',
        ]),
        'https://docs.example.com/billing': page('Billing', 'Invoices are issued monthly.', [
          'https://docs.example.com/refunds#section',
        ]),
        'https://docs.example.com/quickstart': page('Quickstart', 'Install the snippet.'),
        'https://docs.example.com/refunds': page('Refunds', 'Refunds take five days.'),
      })

      const root = await addWebSourceFromUrl({
        availability: BOTH,
        url: 'https://docs.example.com/',
        crawl: true,
      })

      expect(root.url).toBe('https://docs.example.com/')
      const urls = (await ownSources()).map((r) => r.url)
      expect(urls).toHaveLength(4)
      expect(urls).toContain('https://docs.example.com/billing')
      expect(urls).toContain('https://docs.example.com/quickstart')
      // Hash-only suffix does not produce a second page for the same target.
      expect(urls.filter((u) => u.startsWith('https://docs.example.com/refunds'))).toHaveLength(1)
      // Cross-origin link was never fetched.
      expect(mockSafeFetch).not.toHaveBeenCalledWith(
        expect.stringContaining('other.example.com'),
        expect.anything()
      )
    })

    it('caps the number of ingested pages per source', async () => {
      const pages: Record<string, string> = {
        'https://docs.example.com/': page('Home', 'root', ['/p1', '/p2', '/p3']),
      }
      for (const n of [1, 2, 3]) {
        pages[`https://docs.example.com/p${n}`] = page(`P${n}`, `page ${n}`)
      }
      fakeSite(pages)

      await addWebSourceFromUrl({
        availability: BOTH,
        url: 'https://docs.example.com/',
        crawl: true,
        maxPages: 2,
      })

      expect(await ownSources()).toHaveLength(2)
      // The seed at add time, the seed again in the queued run, then one page: no read past the cap.
      expect(mockSafeFetch).toHaveBeenCalledTimes(3)
    })

    it('honors admin include/exclude path filters on discovered links', async () => {
      fakeSite({
        'https://docs.example.com/': page('Home', 'root', [
          '/docs/a',
          '/docs/internal/draft',
          '/blog/post',
        ]),
        'https://docs.example.com/docs/a': page('A', 'public doc a'),
        'https://docs.example.com/docs/internal/draft': page('Draft', 'unpublished draft'),
        'https://docs.example.com/blog/post': page('Post', 'a blog post'),
      })

      await addWebSourceFromUrl({
        availability: BOTH,
        url: 'https://docs.example.com/',
        crawl: true,
        includePaths: ['/docs/*'],
        excludePaths: ['/docs/internal/*'],
      })

      const urls = (await ownSources()).map((r) => r.url)
      expect(urls).toContain('https://docs.example.com/docs/a')
      expect(urls).not.toContain('https://docs.example.com/docs/internal/draft')
      expect(urls).not.toContain('https://docs.example.com/blog/post')
      expect(mockSafeFetch).not.toHaveBeenCalledWith(
        expect.stringContaining('/docs/internal'),
        expect.anything()
      )
    })

    it('edge case: a broken page mid-crawl is skipped and the crawl continues', async () => {
      fakeSite({
        'https://docs.example.com/': page('Home', 'root', ['/gone', '/fine']),
        'https://docs.example.com/fine': page('Fine', 'this page works'),
      })

      const root = await addWebSourceFromUrl({
        availability: BOTH,
        url: 'https://docs.example.com/',
        crawl: true,
      })

      expect(root.url).toBe('https://docs.example.com/')
      const urls = (await ownSources()).map((r) => r.url)
      expect(urls).toEqual(
        expect.arrayContaining(['https://docs.example.com/', 'https://docs.example.com/fine'])
      )
      expect(urls).toHaveLength(2)
    })

    it('edge case: adding the same site again is refused and stores nothing twice', async () => {
      fakeSite({
        'https://docs.example.com/': page('Home', 'root', ['/a']),
        'https://docs.example.com/a': page('A', 'page a', ['/']),
      })

      await addWebSourceFromUrl({
        availability: BOTH,
        url: 'https://docs.example.com/',
        crawl: true,
      })
      const again = await addWebSourceFromUrl({
        availability: BOTH,
        url: 'https://docs.example.com/',
        crawl: true,
      }).catch((err: unknown) => err)

      expect(again).toBeInstanceOf(WebPageAlreadyAddedError)
      expect(await ownSources()).toHaveLength(2)
    })

    it('every page a crawl stores gets the availability asked for; a stored page keeps its own', async () => {
      fakeSite({
        'https://docs.example.com/': page('Home', 'root', ['/a']),
        'https://docs.example.com/a': page('A', 'page a', ['/b']),
        'https://docs.example.com/b': page('B', 'page b'),
      })
      // An earlier add put /a in front of the Agent too.
      await addWebSourceFromUrl({ availability: BOTH, url: 'https://docs.example.com/a' })

      await addWebSourceFromUrl({
        availability: { agent: false, copilot: true },
        url: 'https://docs.example.com/',
        crawl: true,
      })

      const flags = new Map(
        (await ownSources()).map((r) => [r.url, [r.availableToAgent, r.availableToCopilot]])
      )
      expect(flags.get('https://docs.example.com/')).toEqual([false, true])
      expect(flags.get('https://docs.example.com/b')).toEqual([false, true])
      expect(flags.get('https://docs.example.com/a')).toEqual([true, true])
    })

    /** The page at `url`, its website and the number of websites stored. */
    async function holder(url: string) {
      const [row] = await testDb
        .select()
        .from(assistantWebSources)
        .where(eq(assistantWebSources.url, url))
      const sites = await testDb
        .select({ id: assistantWebsites.id })
        .from(assistantWebsites)
        .where(like(assistantWebsites.seedUrl, 'https://docs.example.com/%'))
      return { row, sites: sites.length }
    }

    it('a single page a crawled website already holds is refused, naming that website', async () => {
      fakeSite({
        'https://docs.example.com/': page('Home', 'root', ['/a']),
        'https://docs.example.com/a': page('A', 'page a'),
      })
      await addWebSourceFromUrl({
        availability: BOTH,
        url: 'https://docs.example.com/',
        crawl: true,
      })
      const before = await holder('https://docs.example.com/a')

      const refused = await addWebsite({
        availability: { agent: false, copilot: true },
        url: 'https://docs.example.com/a',
      }).catch((err: unknown) => err)

      expect(refused).toBeInstanceOf(WebPageAlreadyAddedError)
      expect(refused).toMatchObject({
        url: 'https://docs.example.com/a',
        website: {
          id: before.row.websiteId,
          seedUrl: 'https://docs.example.com/',
          mode: 'site',
          label: 'docs.example.com',
        },
      })
      const after = await holder('https://docs.example.com/a')
      expect(after.row).toMatchObject({
        websiteId: before.row.websiteId,
        availableToAgent: true,
        availableToCopilot: true,
      })
      expect(after.sites).toBe(before.sites)
    })

    it('the API links a new crawl to its own website when a different source holds the seed', async () => {
      const { addSite } = await import('@/lib/server/domains/api/ai-web')
      const url = 'https://docs.example.com/first'
      const principalId = createId('principal')
      await testDb
        .insert(principal)
        .values({ id: principalId, type: 'service', role: 'member', createdAt: new Date() })
      const auth = {
        principalId,
        permissions: new Set([PERMISSIONS.AI_CUSTOMER_MANAGE]),
        apiKey: { scopes: ['write:feedback'] },
      } as unknown as ApiAuthContext
      fakeSite({
        [url]: page('First', 'Existing page owned by another site', ['/second']),
        'https://docs.example.com/second': page('Second', 'Content of the new page'),
      })
      await expect(addSite(auth, { url, availability: BOTH })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
      const prior = await addSite(auth, { url })
      expect(prior.queued).toBe(false)
      expect(prior.seedPage).toMatchObject({ availability: { agent: true, copilot: false } })
      expect(prior.seedPage).not.toHaveProperty('content')
      await expect(addSite(auth, { url })).rejects.toMatchObject({ code: 'CONFLICT' })
      const created = await addSite(auth, { url, crawl: true })
      expect(created.websiteId).not.toBe(prior.websiteId)
      expect(created.queued).toBe(true)
      expect(created.seedPage).toBeNull()
      await runQueuedWebsiteSyncs(testDb)
      expect((await holder(url)).row.websiteId).toBe(prior.websiteId)
      expect((await holder('https://docs.example.com/second')).row.websiteId).toBe(
        created.websiteId
      )
    })

    it('a single page already added on its own is refused, naming it', async () => {
      fakeSite({ 'https://docs.example.com/a': page('A', 'page a') })
      await addWebSourceFromUrl({ availability: BOTH, url: 'https://docs.example.com/a' })
      const before = await holder('https://docs.example.com/a')

      const refused = await addWebsite({
        availability: NEITHER_SIDE,
        url: 'https://docs.example.com/a',
      }).catch((err: unknown) => err)

      expect(refused).toBeInstanceOf(WebPageAlreadyAddedError)
      expect(refused).toMatchObject({
        website: { id: before.row.websiteId, mode: 'page' },
      })
      const after = await holder('https://docs.example.com/a')
      expect(after.row).toMatchObject({ availableToAgent: true, availableToCopilot: true })
      expect(after.sites).toBe(before.sites)
    })

    it('an address that redirects to a page already added is refused, naming where it landed', async () => {
      fakeSite({
        'https://docs.example.com/a': page('A', 'page a'),
        'https://docs.example.com/old': new Response(null, {
          status: 301,
          headers: { location: 'https://docs.example.com/a' },
        }),
      })
      await addWebSourceFromUrl({ availability: BOTH, url: 'https://docs.example.com/a' })

      const refused = await addWebsite({
        availability: NEITHER_SIDE,
        url: 'https://docs.example.com/old',
      }).catch((err: unknown) => err)

      expect(refused).toBeInstanceOf(WebPageAlreadyAddedError)
      expect(refused).toMatchObject({ url: 'https://docs.example.com/a' })
      expect((await holder('https://docs.example.com/a')).row).toMatchObject({
        availableToAgent: true,
      })
    })
  })

  describe('availability', () => {
    beforeEach(() => {
      mockSafeFetch.mockResolvedValue(htmlResponse(BILLING_PAGE))
    })

    it('a single page stores the availability asked for, not the column default', async () => {
      const source = await addWebSourceFromUrl({
        availability: { agent: false, copilot: true },
        url: PAGE_URL,
      })
      expect(source).toMatchObject({ availableToAgent: false, availableToCopilot: true })
    })

    it('setWebSourceAvailability writes the flags after authorize sees the current ones', async () => {
      const source = await addWebSourceFromUrl({ availability: BOTH, url: PAGE_URL })
      const seen: unknown[] = []
      const row = await setWebSourceAvailability(
        source.id,
        { agent: false, copilot: true },
        (current) => {
          seen.push(current)
        }
      )
      expect(seen).toEqual([BOTH])
      expect(row).toMatchObject({ availableToAgent: false, availableToCopilot: true })
      expect((await listWebSources()).find((r) => r.id === source.id)).toMatchObject({
        availableToAgent: false,
        availableToCopilot: true,
      })
    })

    it('a refused authorize leaves the page as it was, for toggle, availability and delete', async () => {
      const source = await addWebSourceFromUrl({ availability: BOTH, url: PAGE_URL })
      const refuse = () => {
        throw new Error('refused')
      }
      await expect(setWebSourceEnabled(source.id, false, refuse)).rejects.toThrow('refused')
      await expect(setWebSourceAvailability(source.id, NEITHER_SIDE, refuse)).rejects.toThrow(
        'refused'
      )
      await expect(deleteWebSource(source.id, refuse)).rejects.toThrow('refused')
      expect((await listWebSources()).find((r) => r.id === source.id)).toMatchObject({
        enabled: true,
        availableToAgent: true,
        availableToCopilot: true,
      })
    })
  })

  describe('pure helpers', () => {
    it('extractPageBlocks keeps one line per block and headings as markdown', () => {
      const text = extractPageBlocks(
        `<html><head><title>T</title></head><body><script>x()</script><h2>Billing <b>help</b></h2><p>One &amp; two.</p><ul><li>First</li><li>Second</li></ul></body></html>`
      )
      expect(text.split(/\n+/)).toEqual(['## Billing help', 'One & two.', 'First', 'Second'])
      expect(text).toMatch(/^## Billing help\n\n/)
    })

    it('extractLinks resolves relative hrefs and drops non-http schemes', () => {
      const links = extractLinks(
        `<a href="/a">a</a><a href="b">b</a><a href="mailto:x@y.z">m</a><a href="#frag">f</a>`,
        'https://docs.example.com/dir/'
      )
      expect(links).toContain('https://docs.example.com/a')
      expect(links).toContain('https://docs.example.com/dir/b')
      expect(links).not.toContain('mailto:x@y.z')
      // Same-page fragment resolves to the page itself: hash and trailing slash stripped.
      expect(links).toContain('https://docs.example.com/dir')
    })

    it('matchesPathFilters applies include-then-exclude glob semantics', () => {
      expect(matchesPathFilters('/docs/a', ['/docs/*'], [])).toBe(true)
      expect(matchesPathFilters('/blog/a', ['/docs/*'], [])).toBe(false)
      expect(matchesPathFilters('/docs/internal/x', ['/docs/*'], ['/docs/internal/*'])).toBe(false)
      expect(matchesPathFilters('/anything', [], [])).toBe(true)
      expect(matchesPathFilters('/exact', ['/exact'], [])).toBe(true)
    })

    it('matchesPathFilters compares decoded, single-slashed, case-insensitive paths', () => {
      expect(matchesPathFilters('/Docs/Setup', ['/docs/*'], [])).toBe(true)
      expect(matchesPathFilters('/docs//internal/x', ['/docs/*'], ['/docs/internal/*'])).toBe(false)
      expect(matchesPathFilters('/docs/%69nternal/x', [], ['/docs/internal/*'])).toBe(false)
      expect(matchesPathFilters('/DOCS/a', [], ['/docs/*'])).toBe(false)
      // A malformed escape is compared as written, not thrown on.
      expect(matchesPathFilters('/docs/%zz', ['/docs/*'], [])).toBe(true)
    })
  })
})
