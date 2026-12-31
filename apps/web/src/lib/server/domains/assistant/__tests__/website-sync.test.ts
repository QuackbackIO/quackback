/**
 * Real-DB coverage for websites and their weekly sync: a sync re-reads every
 * page (through a mocked SSRF-guarded fetch), re-chunks and re-embeds only a
 * changed page, adds new pages under the cap with the website's availability,
 * keeps a failed page's last good text, removes a page gone on two syncs in
 * a row, and never touches a stored page's availability. Also: Sync now's
 * claim and the weekly sweep, website-level Used by and delete, the backfill
 * that gives older pages a website, and the list the Websites view reads.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  inArray,
  notInArray,
  assistantKnowledgeChunks,
  assistantWebSources,
  assistantWebsites,
  eq,
  sql,
} from '@/lib/server/db'
import type { AssistantWebsiteId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

const mockSafeFetch = vi.fn()
vi.mock('@/lib/server/content/ssrf-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/content/ssrf-guard')>()),
  safeFetch: (...args: unknown[]) => mockSafeFetch(...args),
}))

vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: vi.fn().mockResolvedValue(null),
}))
vi.mock('@/lib/server/domains/ai/models', () => ({
  getEmbeddingModel: () => 'test-embedding-model',
}))
const ai = vi.hoisted(() => ({ on: false }))
vi.mock('@/lib/server/domains/ai/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/ai/config')>()),
  getOpenAI: () => (ai.on ? {} : null),
}))
/** Passages of a page whose text holds this marker cannot be written. */
const POISON = 'POISON-PASSAGE'
vi.mock('../knowledge-chunks.service', async (importOriginal) => {
  const real = await importOriginal<typeof import('../knowledge-chunks.service')>()
  return {
    ...real,
    writeKnowledgeChunks: (...args: Parameters<typeof real.writeKnowledgeChunks>) => {
      if (args[2].includes(POISON)) throw new Error('passage write failed')
      return real.writeKnowledgeChunks(...args)
    },
  }
})

import {
  addWebSourceFromUrl as addWebsite,
  deleteWebsite,
  listWebsites,
  requestWebsiteSync,
  setWebsiteAvailability,
} from '../web-source.service'
import { syncWebsite } from '../website-sync'
import { WebPageAlreadyAddedError } from '../web-page-fetch'
import { WEBSITE_SYNC_QUEUE, onWebsiteSyncFailure, runWebsiteSyncJob } from '../website-sync-jobs'
import { dismissWebsiteDropNotice, listWebsiteDropNotices } from '../website-drop-notices'
import { WEBSITE_SYNC_INTERVAL_MS, hasWebsitesDue, sweepWebsitesDue } from '../website-sync-sweep'
import { FAILING_SPAN_BEFORE_REMOVAL_MS } from '../website-sync'
import { stepWebsites } from '../websites.backfill'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { runQueuedWebsiteSyncs } from './run-website-syncs'

/** Add a website and run the crawl it queued, as the job runner would. */
async function addWebSourceFromUrl(input: Parameters<typeof addWebsite>[0]) {
  const page = await addWebsite(input)
  await runQueuedWebsiteSyncs(testDb)
  return page
}

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: assistantWebsites.id }).from(assistantWebsites).limit(0)
  },
})

const BOTH = { agent: true, copilot: true }
const HOST = 'https://sync.example.com'

const page = (title: string, body: string, links: string[] = []) =>
  `<!doctype html><html><head><title>${title}</title></head><body><p>${body}</p>${links
    .map((href) => `<a href="${href}">link</a>`)
    .join('')}</body></html>`

/** The site the fetch serves: url -> html, or a status for an error page. */
let served: Record<string, string | number> = {}
/** Addresses the fetch answers with a 301 to the address given. */
let redirects: Record<string, string> = {}
function serve(pages: Record<string, string | number>) {
  served = pages
  redirects = {}
  mockSafeFetch.mockImplementation(async (url: string) => {
    if (redirects[url]) {
      return new Response(null, { status: 301, headers: { location: redirects[url] } })
    }
    const body = served[url]
    if (body === undefined || typeof body === 'number') {
      return new Response('gone', {
        status: typeof body === 'number' ? body : 404,
        headers: { 'content-type': 'text/html' },
      })
    }
    return new Response(body, { status: 200, headers: { 'content-type': 'text/html' } })
  })
}

async function pagesOf(websiteId: string) {
  return testDb
    .select()
    .from(assistantWebSources)
    .where(eq(assistantWebSources.websiteId, websiteId as AssistantWebsiteId))
}

async function pageAt(path: string) {
  const [row] = await testDb
    .select()
    .from(assistantWebSources)
    .where(eq(assistantWebSources.url, `${HOST}${path}`))
  return row
}

async function websiteOf(path: string): Promise<AssistantWebsiteId> {
  return (await pageAt(path)).websiteId!
}

async function embedJobs(webSourceId: string): Promise<string[]> {
  const rows = (await testDb.execute(sql`
    SELECT dedupe_key FROM job_queue
    WHERE queue = 'assistant-knowledge-embed' AND payload->>'webSourceId' = ${webSourceId}
    ORDER BY created_at
  `)) as unknown as Array<{ dedupe_key: string }>
  return rows.map((r) => r.dedupe_key)
}

async function chunkText(webSourceId: string): Promise<string> {
  const rows = await testDb
    .select({ content: assistantKnowledgeChunks.content })
    .from(assistantKnowledgeChunks)
    .where(eq(assistantKnowledgeChunks.webSourceId, webSourceId as never))
  return rows.map((r) => r.content).join('\n')
}

let run = 0
const nextRun = () => new Date(Date.UTC(2026, 11, 1, 0, run++)).toISOString()

/** Run a sync as the run the website stores, as a claimed job would. */
async function syncAs(id: AssistantWebsiteId, runId: string) {
  await testDb
    .update(assistantWebsites)
    .set({ syncRequestedAt: new Date(runId) })
    .where(eq(assistantWebsites.id, id))
  return syncWebsite(id, runId)
}

/** Move a page's current run of failures back in time. */
async function failingFor(path: string, ms: number) {
  await testDb
    .update(assistantWebSources)
    .set({ failedAt: new Date(Date.now() - ms) })
    .where(eq(assistantWebSources.url, `${HOST}${path}`))
}

const DAY = 24 * 60 * 60 * 1000

describe.skipIf(!fixture.available)('website sync (real DB, rolled back)', () => {
  beforeEach(async () => {
    await fixture.begin()
    vi.clearAllMocks()
    ai.on = false
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  async function addSite(availability = BOTH) {
    serve({
      [`${HOST}/`]: page('Home', 'Welcome home.', ['/a', '/b']),
      [`${HOST}/a`]: page('A', 'Alpha text.'),
      [`${HOST}/b`]: page('B', 'Beta text.'),
    })
    await addWebSourceFromUrl({ url: `${HOST}/`, crawl: true, availability })
    return websiteOf('/')
  }

  it('adding a website stores it with its pages, idle and synced', async () => {
    const id = await addSite()
    const [site] = await testDb.select().from(assistantWebsites).where(eq(assistantWebsites.id, id))
    expect(site).toMatchObject({ mode: 'site', status: 'idle', seedUrl: `${HOST}/` })
    expect(site.lastSyncedAt).toBeInstanceOf(Date)
    expect((await pagesOf(id)).map((p) => p.url).sort()).toEqual([
      `${HOST}/`,
      `${HOST}/a`,
      `${HOST}/b`,
    ])
  })

  it('an unchanged page is only stamped; a changed page is re-chunked and re-embedded', async () => {
    const id = await addSite()
    const a = await pageAt('/a')
    const b = await pageAt('/b')
    const bJobsBefore = await embedJobs(b.id)

    served[`${HOST}/a`] = page('A', 'Alpha text, now with refunds.')
    const result = await syncAs(id, nextRun())

    expect(result).toMatchObject({ added: 0, updated: 1, unchanged: 2, failed: 0, removed: 0 })
    const a2 = await pageAt('/a')
    expect(a2.content).toContain('now with refunds')
    expect(await chunkText(a.id)).toContain('now with refunds')
    expect(a2.contentHash).not.toBe(a.contentHash)
    expect(await embedJobs(a.id)).toHaveLength(2)
    // The unchanged page queued no new embedding.
    expect(await embedJobs(b.id)).toEqual(bJobsBefore)
  })

  it('text that changes back is embedded again (each rewrite has its own embed key)', async () => {
    const id = await addSite()
    const a = await pageAt('/a')
    served[`${HOST}/a`] = page('A', 'Second version.')
    await syncAs(id, nextRun())
    served[`${HOST}/a`] = page('A', 'Alpha text.')
    await syncAs(id, nextRun())
    const keys = await embedJobs(a.id)
    expect(keys).toHaveLength(3)
    expect(new Set(keys).size).toBe(3)
    expect(await chunkText(a.id)).toContain('Alpha text.')
  })

  it('adds a newly linked page with the website availability as it stands now', async () => {
    const id = await addSite()
    // The admin took the website off the Agent after it was added.
    await setWebsiteAvailability(id, { agent: false, copilot: true })
    served[`${HOST}/`] = page('Home', 'Welcome home.', ['/a', '/b', '/c'])
    served[`${HOST}/c`] = page('C', 'Gamma text.')

    const result = await syncAs(id, nextRun())

    expect(result?.added).toBe(1)
    const c = await pageAt('/c')
    expect(c).toMatchObject({ websiteId: id, availableToAgent: false, availableToCopilot: true })
  })

  it('a whole-site website added with no page cap given takes 100', async () => {
    const id = await addSite()
    const [site] = await testDb.select().from(assistantWebsites).where(eq(assistantWebsites.id, id))
    expect(site.maxPages).toBe(100)
  })

  it('never changes a stored page availability, and never adds past the cap', async () => {
    serve({
      [`${HOST}/`]: page('Home', 'Welcome home.', ['/a']),
      [`${HOST}/a`]: page('A', 'Alpha text.'),
    })
    await addWebSourceFromUrl({ url: `${HOST}/`, crawl: true, availability: BOTH, maxPages: 2 })
    const id = await websiteOf('/')
    // One page narrowed on its own.
    await testDb
      .update(assistantWebSources)
      .set({ availableToAgent: false })
      .where(eq(assistantWebSources.url, `${HOST}/a`))
    served[`${HOST}/`] = page('Home', 'Welcome home, changed.', ['/a', '/b'])
    served[`${HOST}/a`] = page('A', 'Alpha changed.')
    served[`${HOST}/b`] = page('B', 'Beta text.')

    const result = await syncAs(id, nextRun())

    expect(result?.added).toBe(0)
    expect(await pageAt('/b')).toBeUndefined()
    expect(await pageAt('/a')).toMatchObject({ availableToAgent: false, availableToCopilot: true })
  })

  it('a page that fails keeps its last good text and records why', async () => {
    const id = await addSite()
    served[`${HOST}/b`] = 500

    const result = await syncAs(id, nextRun())

    expect(result?.failed).toBe(1)
    const b = await pageAt('/b')
    expect(b).toMatchObject({ failureReason: 'http_error', missingCount: 0 })
    expect(b.failedAt).toBeInstanceOf(Date)
    expect(b.content).toContain('Beta text.')
    expect(await chunkText(b.id)).toContain('Beta text.')

    // Readable again: the failure clears.
    served[`${HOST}/b`] = page('B', 'Beta text.')
    await syncAs(id, nextRun())
    expect(await pageAt('/b')).toMatchObject({ failureReason: null, failedAt: null })
  })

  it('a page gone (404/410) on two syncs in a row is removed; one miss keeps it', async () => {
    const id = await addSite()
    served[`${HOST}/b`] = 410
    // No longer linked either; it is still re-read as the website's page.
    served[`${HOST}/`] = page('Home', 'Welcome home.', ['/a'])

    const first = nextRun()
    await syncAs(id, first)
    expect(await pageAt('/b')).toMatchObject({ failureReason: 'not_found', missingCount: 1 })

    await failingFor('/b', DAY + 60_000)
    const result = await syncAs(id, nextRun())
    expect(result?.removed).toBe(1)
    expect(await pageAt('/b')).toBeUndefined()
  })

  it('a retried run against a 404 does not count the page twice', async () => {
    const id = await addSite()
    served[`${HOST}/b`] = 404
    const runId = nextRun()
    await syncAs(id, runId)
    await failingFor('/b', DAY + 60_000)
    // The same run again (a job retry): still one miss, still stored.
    await syncAs(id, runId)
    expect(await pageAt('/b')).toMatchObject({ failureReason: 'not_found', missingCount: 1 })
  })

  it('two misses within a day keep the page (a deploy is not gone)', async () => {
    const id = await addSite()
    served[`${HOST}/b`] = 404
    await syncAs(id, nextRun())
    await syncAs(id, nextRun())
    expect(await pageAt('/b')).toMatchObject({ failureReason: 'not_found', missingCount: 2 })
    // A day after the first miss, the next one removes it.
    await failingFor('/b', DAY + 60_000)
    await syncAs(id, nextRun())
    expect(await pageAt('/b')).toBeUndefined()
  })

  it('a permanent redirect or a sign-in counts as gone; a temporary redirect does not', async () => {
    const id = await addSite()
    served[`${HOST}/a`] = 301
    served[`${HOST}/b`] = 302
    await syncAs(id, nextRun())
    expect(await pageAt('/a')).toMatchObject({ failureReason: 'moved', missingCount: 1 })
    expect(await pageAt('/b')).toMatchObject({ failureReason: 'http_error', missingCount: 0 })

    served[`${HOST}/a`] = 403
    await failingFor('/a', DAY + 60_000)
    await syncAs(id, nextRun())
    expect(await pageAt('/a')).toBeUndefined()
    expect(await pageAt('/b')).toBeDefined()
  })

  it('a sync reads through a redirect that only adds a trailing slash; one to another page is moved', async () => {
    const id = await addSite()
    redirects[`${HOST}/a`] = `${HOST}/a/`
    served[`${HOST}/a/`] = page('A', 'Alpha text, revised.')
    redirects[`${HOST}/b`] = `${HOST}/elsewhere`
    served[`${HOST}/elsewhere`] = page('Elsewhere', 'Somewhere else.')
    const result = await syncAs(id, nextRun())
    expect(await pageAt('/a')).toMatchObject({
      failureReason: null,
      content: 'A Alpha text, revised.',
    })
    expect(await pageAt('/b')).toMatchObject({ failureReason: 'moved', missingCount: 1 })
    expect(await pageAt('/elsewhere')).toBeUndefined()
    expect(result).toMatchObject({ updated: 1, failed: 1 })
    expect(mockSafeFetch).not.toHaveBeenCalledWith(`${HOST}/elsewhere`, expect.anything())
  })

  it('a page that keeps failing is removed once it has failed for four weeks', async () => {
    const id = await addSite()
    served[`${HOST}/b`] = 503
    await syncAs(id, nextRun())
    await failingFor('/b', FAILING_SPAN_BEFORE_REMOVAL_MS - DAY)
    await syncAs(id, nextRun())
    expect(await pageAt('/b')).toMatchObject({ failureReason: 'http_error' })
    await failingFor('/b', FAILING_SPAN_BEFORE_REMOVAL_MS + 60_000)
    const result = await syncAs(id, nextRun())
    expect(result?.removed).toBe(1)
    expect(await pageAt('/b')).toBeUndefined()
  })

  it('a page that cannot be stored is recorded as failed and the run goes on', async () => {
    const id = await addSite()
    served[`${HOST}/a`] = page('A', `Alpha ${POISON}`)
    served[`${HOST}/b`] = page('B', 'Beta changed.')
    const result = await syncAs(id, nextRun())
    expect(result).toMatchObject({ failed: 1, updated: 1 })
    expect(await pageAt('/a')).toMatchObject({ failureReason: 'error', content: 'A Alpha text.' })
    expect((await pageAt('/b')).content).toContain('Beta changed.')
  })

  it('adding a whole site survives one page that cannot be stored', async () => {
    serve({
      [`${HOST}/`]: page('Home', 'Welcome home.', ['/a', '/b']),
      [`${HOST}/a`]: page('A', `Alpha ${POISON}`),
      [`${HOST}/b`]: page('B', 'Beta text.'),
    })
    await addWebSourceFromUrl({ url: `${HOST}/`, crawl: true, availability: BOTH })
    expect(await pageAt('/a')).toBeUndefined()
    expect(await pageAt('/b')).toBeDefined()
  })

  it('entities no string can hold and NUL bytes are read, not fatal', async () => {
    serve({
      [`${HOST}/`]: page('Home', 'Odd &#1114112; &#x110000; &#0; &#xD800; raw\u0000nul text.'),
    })
    await addWebSourceFromUrl({ url: `${HOST}/`, availability: BOTH })
    const home = await pageAt('/')
    expect(home.content).toContain('Odd')
    expect(home.content).not.toContain('\u0000')
    expect(await chunkText(home.id)).not.toContain('\u0000')
  })

  it('a link with a query, fragment or trailing slash is the page already stored', async () => {
    serve({
      // The seed `/docs/` is read as `/docs`, the page its links name.
      [`${HOST}/docs`]: page('Docs', 'Docs home.', [
        '/docs/',
        '/docs/?ref=nav',
        '/docs#top',
        '/docs/a?x=1',
        '/docs/a/',
      ]),
      [`${HOST}/docs/a`]: page('A', 'Docs a.'),
    })
    await addWebSourceFromUrl({ url: `${HOST}/docs/`, crawl: true, availability: BOTH })
    const id = await websiteOf('/docs')
    expect((await pagesOf(id)).map((p) => p.url).sort()).toEqual([`${HOST}/docs`, `${HOST}/docs/a`])
  })

  it('a run that a newer one replaced writes nothing', async () => {
    const id = await addSite()
    await syncAs(id, nextRun())
    served[`${HOST}/a`] = page('A', 'Written by the old run.')
    // The website now belongs to a newer run; the old one goes on anyway.
    const result = await syncWebsite(id, nextRun())
    expect(result?.superseded).toBe(true)
    expect((await pageAt('/a')).content).toContain('Alpha text.')
  })

  it('the cap is counted when each new page is written', async () => {
    serve({
      [`${HOST}/`]: page('Home', 'Welcome home.', ['/a']),
      [`${HOST}/a`]: page('A', 'Alpha text.'),
    })
    await addWebSourceFromUrl({ url: `${HOST}/`, crawl: true, availability: BOTH, maxPages: 3 })
    const id = await websiteOf('/')
    served[`${HOST}/`] = page('Home', 'Welcome home.', ['/a', '/b'])
    served[`${HOST}/b`] = page('B', 'Beta text.')
    // While this run reads, another writer fills the last place.
    const realFetch = mockSafeFetch.getMockImplementation()!
    mockSafeFetch.mockImplementation(async (url: string, init: unknown) => {
      if (url === `${HOST}/b`) {
        await testDb.insert(assistantWebSources).values({
          url: `${HOST}/other`,
          title: 'other',
          content: 'other',
          websiteId: id,
          fetchedAt: new Date(),
        })
      }
      return realFetch(url, init)
    })
    const result = await syncAs(id, nextRun())
    expect(result?.added).toBe(0)
    expect(await pageAt('/b')).toBeUndefined()
    expect(await pagesOf(id)).toHaveLength(3)
  })

  it('an unchanged page with a passage still unembedded queues its embedding again', async () => {
    const id = await addSite()
    ai.on = true
    const b = await pageAt('/b')
    const a = await pageAt('/a')
    // /a's passages were embedded; /b's were not (a provider outage).
    await testDb
      .update(assistantKnowledgeChunks)
      .set({ embedding: sql`array_fill(0.1::real, ARRAY[1536])::vector` })
      .where(eq(assistantKnowledgeChunks.webSourceId, a.id))
    const aBefore = await embedJobs(a.id)
    const bBefore = await embedJobs(b.id)

    const result = await syncAs(id, nextRun())

    expect(result).toMatchObject({ updated: 0 })
    expect(await embedJobs(b.id)).toHaveLength(bBefore.length + 1)
    expect(await embedJobs(a.id)).toEqual(aBefore)
  })

  it('a different failure between two misses starts the count again', async () => {
    const id = await addSite()
    served[`${HOST}/b`] = 404
    await syncAs(id, nextRun())
    served[`${HOST}/b`] = 503
    await syncAs(id, nextRun())
    served[`${HOST}/b`] = 404
    await syncAs(id, nextRun())
    expect(await pageAt('/b')).toMatchObject({ failureReason: 'not_found', missingCount: 1 })
  })

  it('a page another website holds is left to it', async () => {
    serve({ [`${HOST}/a`]: page('A', 'Alpha text.') })
    await addWebSourceFromUrl({ url: `${HOST}/a`, availability: { agent: false, copilot: true } })
    const single = await websiteOf('/a')
    const id = await addSite()

    expect(await pageAt('/a')).toMatchObject({ websiteId: single, availableToAgent: false })
    expect((await pagesOf(id)).map((p) => p.url).sort()).toEqual([`${HOST}/`, `${HOST}/b`])
  })

  it('adding a whole site again is refused, naming the site that holds it', async () => {
    const id = await addSite()
    const before = await testDb.select({ id: assistantWebsites.id }).from(assistantWebsites)
    const refused = await addWebSourceFromUrl({
      url: `${HOST}/`,
      crawl: true,
      availability: BOTH,
    }).catch((err: unknown) => err)
    expect(refused).toBeInstanceOf(WebPageAlreadyAddedError)
    expect(refused).toMatchObject({ website: { id, mode: 'site' } })
    const after = await testDb.select({ id: assistantWebsites.id }).from(assistantWebsites)
    expect(after).toHaveLength(before.length)
  })

  describe('a whole site whose seed another website holds', () => {
    const urls = async () => (await testDb.select().from(assistantWebSources)).map((p) => p.url)

    it('is kept when the holder skips the path the new site reads', async () => {
      serve({
        [`${HOST}/`]: page('Home', 'Welcome.', ['/docs']),
        [`${HOST}/docs`]: page('Docs', 'Docs index.', ['/docs/x']),
        [`${HOST}/docs/x`]: page('X', 'Deep page.'),
      })
      await addWebSourceFromUrl({
        url: `${HOST}/`,
        crawl: true,
        availability: BOTH,
        excludePaths: ['/docs/*'],
      })
      expect(await urls()).not.toContain(`${HOST}/docs/x`)

      await addWebSourceFromUrl({ url: `${HOST}/docs`, crawl: true, availability: BOTH })

      expect(await urls()).toContain(`${HOST}/docs/x`)
    })

    it('is kept when the holder only refreshes the pages it has', async () => {
      const id = await addSite()
      await testDb
        .update(assistantWebsites)
        .set({ refreshOnly: true })
        .where(eq(assistantWebsites.id, id))
      served[`${HOST}/`] = page('Home', 'Welcome home.', ['/a', '/b', '/new'])
      served[`${HOST}/new`] = page('New', 'Fresh page.')

      await addWebSourceFromUrl({ url: `${HOST}/`, crawl: true, availability: BOTH })

      expect(await urls()).toContain(`${HOST}/new`)
    })

    it('is kept when the holder stopped at its page cap', async () => {
      serve({
        [`${HOST}/`]: page('Home', 'Welcome.', ['/a', '/b']),
        [`${HOST}/a`]: page('A', 'Alpha.'),
        [`${HOST}/b`]: page('B', 'Beta.'),
      })
      await addWebSourceFromUrl({ url: `${HOST}/`, crawl: true, availability: BOTH, maxPages: 2 })
      expect(await urls()).not.toContain(`${HOST}/b`)

      await addWebSourceFromUrl({ url: `${HOST}/`, crawl: true, availability: BOTH })

      expect(await urls()).toContain(`${HOST}/b`)
    })

    it('is kept when a single page holds the seed: its crawl may find more', async () => {
      serve({ [`${HOST}/a`]: page('A', 'Alpha text.', ['/b']), [`${HOST}/b`]: page('B', 'Beta.') })
      await addWebSourceFromUrl({ url: `${HOST}/a`, availability: BOTH })
      const before = await testDb.select({ id: assistantWebsites.id }).from(assistantWebsites)
      await addWebSourceFromUrl({ url: `${HOST}/a`, crawl: true, availability: BOTH })
      const after = await testDb.select({ id: assistantWebsites.id }).from(assistantWebsites)
      expect(after).toHaveLength(before.length + 1)
      expect(await listWebsiteDropNotices()).toEqual([])
    })

    it('is removed when its crawl finds nothing of its own, and the list says who holds it', async () => {
      serve({
        [`${HOST}/`]: page('Home', 'Welcome.', ['/docs']),
        [`${HOST}/docs`]: page('Docs', 'Docs index.'),
      })
      await addWebSourceFromUrl({
        url: `${HOST}/`,
        crawl: true,
        availability: BOTH,
        excludePaths: ['/docs/*'],
      })
      const before = await testDb.select({ id: assistantWebsites.id }).from(assistantWebsites)

      await addWebSourceFromUrl({ url: `${HOST}/docs`, crawl: true, availability: BOTH })

      const after = await testDb.select({ id: assistantWebsites.id }).from(assistantWebsites)
      expect(after).toHaveLength(before.length)
      expect(await listWebsiteDropNotices()).toEqual([
        { id: expect.any(String), site: 'sync.example.com/docs', holder: 'sync.example.com' },
      ])
    })

    it('the same website removed again replaces its notice rather than adding one', async () => {
      serve({ [`${HOST}/a`]: page('A', 'Alpha text.') })
      await addWebSourceFromUrl({ url: `${HOST}/a`, availability: BOTH })
      await addWebSourceFromUrl({ url: `${HOST}/a`, crawl: true, availability: BOTH })
      await addWebSourceFromUrl({ url: `${HOST}/a`, crawl: true, availability: BOTH })

      expect(await listWebsiteDropNotices()).toEqual([
        { id: expect.any(String), site: 'sync.example.com/a', holder: 'sync.example.com/a' },
      ])
    })

    it('a dismissed notice is gone', async () => {
      serve({ [`${HOST}/a`]: page('A', 'Alpha text.') })
      await addWebSourceFromUrl({ url: `${HOST}/a`, availability: BOTH })
      await addWebSourceFromUrl({ url: `${HOST}/a`, crawl: true, availability: BOTH })
      const [notice] = await listWebsiteDropNotices()
      expect(notice).toMatchObject({ site: 'sync.example.com/a', holder: 'sync.example.com/a' })

      await dismissWebsiteDropNotice(notice.id)

      expect(await listWebsiteDropNotices()).toEqual([])
    })
  })

  it('an unreadable seed stores nothing, website included', async () => {
    serve({})
    const before = await testDb.select({ id: assistantWebsites.id }).from(assistantWebsites)
    await expect(
      addWebSourceFromUrl({ url: `${HOST}/missing`, availability: BOTH })
    ).rejects.toThrow(/404/)
    const after = await testDb.select({ id: assistantWebsites.id }).from(assistantWebsites)
    expect(after).toHaveLength(before.length)
  })

  it('a refresh-only website re-reads its pages and follows no links', async () => {
    const id = await addSite()
    await testDb
      .update(assistantWebsites)
      .set({ refreshOnly: true })
      .where(eq(assistantWebsites.id, id))
    served[`${HOST}/`] = page('Home', 'Welcome home.', ['/a', '/b', '/new'])
    served[`${HOST}/new`] = page('New', 'Nobody asked for this page.')

    const result = await syncAs(id, nextRun())

    expect(result).toMatchObject({ added: 0, failed: 0 })
    expect(await pagesOf(id)).toHaveLength(3)
    expect(mockSafeFetch).not.toHaveBeenCalledWith(`${HOST}/new`, expect.anything())
  })

  describe('Sync now and the weekly sweep', () => {
    it('Sync now marks the website syncing and queues one run; a second ask waits for it', async () => {
      const id = await addSite()
      const refuse = vi.fn()

      expect(await requestWebsiteSync(id, refuse)).toEqual({ queued: true })
      expect(refuse).toHaveBeenCalledWith(BOTH)
      expect(await requestWebsiteSync(id)).toEqual({ queued: false })

      const jobs = (await testDb.execute(sql`
        SELECT payload FROM job_queue WHERE queue = ${WEBSITE_SYNC_QUEUE}
          AND payload->>'websiteId' = ${id} AND status = 'pending'
      `)) as unknown as Array<{ payload: { runId: string } }>
      expect(jobs).toHaveLength(1)
      const [listed] = (await listWebsites()).filter((w) => w.id === id)
      expect(listed.syncing).toBe(true)

      // The run reads the site and leaves it idle, synced.
      served[`${HOST}/a`] = page('A', 'Changed by the run.')
      await runWebsiteSyncJob({
        payload: { websiteId: id, runId: jobs[0].payload.runId },
      } as unknown as ClaimedJob)
      // The runner marks the job done.
      await testDb.execute(sql`
        UPDATE job_queue SET status = 'succeeded'
        WHERE queue = ${WEBSITE_SYNC_QUEUE} AND payload->>'websiteId' = ${id}
      `)
      expect((await pageAt('/a')).content).toContain('Changed by the run.')
      const [site] = await testDb
        .select()
        .from(assistantWebsites)
        .where(eq(assistantWebsites.id, id))
      expect(site.status).toBe('idle')
      // And it can be synced again: each run has its own key.
      expect(await requestWebsiteSync(id)).toEqual({ queued: true })
    })

    async function siteRow(id: AssistantWebsiteId) {
      const [row] = await testDb
        .select()
        .from(assistantWebsites)
        .where(eq(assistantWebsites.id, id))
      return row
    }
    const jobFor = (websiteId: string, runId: string) =>
      ({ payload: { websiteId, runId } }) as unknown as ClaimedJob

    it('a run that fails for good leaves the website idle, its last sync unchanged', async () => {
      const id = await addSite()
      const before = (await siteRow(id)).lastSyncedAt
      await requestWebsiteSync(id)
      const runId = (await siteRow(id)).syncRequestedAt!.toISOString()

      // A failure with attempts left keeps it syncing.
      await onWebsiteSyncFailure(jobFor(id, runId), new Error('boom'), false)
      expect((await siteRow(id)).status).toBe('syncing')

      await onWebsiteSyncFailure(jobFor(id, runId), new Error('boom'), true)
      const after = await siteRow(id)
      expect(after.status).toBe('idle')
      expect(after.lastSyncedAt?.getTime()).toBe(before?.getTime())
    })

    it('a run replaced by a newer request does nothing', async () => {
      const id = await addSite()
      await requestWebsiteSync(id)
      const current = (await siteRow(id)).syncRequestedAt!
      served[`${HOST}/a`] = page('A', 'Read by a stale run.')

      await runWebsiteSyncJob(jobFor(id, new Date(current.getTime() - 60_000).toISOString()))
      await onWebsiteSyncFailure(
        jobFor(id, new Date(current.getTime() - 60_000).toISOString()),
        new Error('boom'),
        true
      )

      expect((await pageAt('/a')).content).toContain('Alpha text.')
      expect((await siteRow(id)).status).toBe('syncing')
    })

    it('a refused authorize queues nothing', async () => {
      const id = await addSite()
      await expect(
        requestWebsiteSync(id, () => {
          throw new Error('refused')
        })
      ).rejects.toThrow('refused')
      const [site] = await testDb
        .select()
        .from(assistantWebsites)
        .where(eq(assistantWebsites.id, id))
      expect(site.status).toBe('idle')
    })

    it('a syncing mark with no job behind it does not block', async () => {
      const id = await addSite()
      await testDb
        .update(assistantWebsites)
        .set({ status: 'syncing', syncRequestedAt: new Date() })
        .where(eq(assistantWebsites.id, id))
      expect(await requestWebsiteSync(id)).toEqual({ queued: true })
    })

    it('a queued run blocks another however long the queue takes', async () => {
      const id = await addSite()
      expect(await requestWebsiteSync(id)).toEqual({ queued: true })
      // The queue is backed up: the request is hours old and its job still waits.
      await testDb
        .update(assistantWebsites)
        .set({ syncRequestedAt: new Date(Date.now() - 3 * 60 * 60 * 1000) })
        .where(eq(assistantWebsites.id, id))
      expect(await requestWebsiteSync(id)).toEqual({ queued: false })
      const [listed] = (await listWebsites()).filter((w) => w.id === id)
      expect(listed.syncing).toBe(true)
    })

    it('a website whose run failed for good waits a day, and the others are swept', async () => {
      const ids: AssistantWebsiteId[] = []
      for (const host of ['f1', 'f2', 'f3', 'f4']) {
        serve({ [`https://${host}.example.com/`]: page(host, `${host} text.`) })
        await addWebSourceFromUrl({ url: `https://${host}.example.com/`, availability: BOTH })
        const [row] = await testDb
          .select()
          .from(assistantWebSources)
          .where(eq(assistantWebSources.url, `https://${host}.example.com/`))
        ids.push(row.websiteId!)
      }
      // Other suites' committed websites must not be in the way.
      await testDb
        .update(assistantWebsites)
        .set({ lastSyncedAt: new Date() })
        .where(notInArray(assistantWebsites.id, ids))
      // All never synced; f1's run just failed for good (idle, asked for an hour ago).
      await testDb
        .update(assistantWebsites)
        .set({ lastSyncedAt: null, syncRequestedAt: null, status: 'idle' })
        .where(inArray(assistantWebsites.id, ids))
      await testDb
        .update(assistantWebsites)
        .set({ syncRequestedAt: new Date(Date.now() - 60 * 60 * 1000) })
        .where(eq(assistantWebsites.id, ids[0]))

      expect(await sweepWebsitesDue()).toBe(3)
      const statuses = await testDb
        .select({ id: assistantWebsites.id, status: assistantWebsites.status })
        .from(assistantWebsites)
        .where(inArray(assistantWebsites.id, ids))
      const byId = new Map(statuses.map((r) => [r.id, r.status]))
      expect(byId.get(ids[0])).toBe('idle')
      expect(ids.slice(1).map((i) => byId.get(i))).toEqual(['syncing', 'syncing', 'syncing'])
    })

    it('the sweep queues a website last synced a week ago, not one synced yesterday', async () => {
      const old = await addSite()
      serve({ 'https://fresh.example.com/': page('Fresh', 'Fresh text.') })
      await addWebSourceFromUrl({ url: 'https://fresh.example.com/', availability: BOTH })
      const [freshPage] = await testDb
        .select()
        .from(assistantWebSources)
        .where(eq(assistantWebSources.url, 'https://fresh.example.com/'))
      await testDb
        .update(assistantWebsites)
        .set({
          lastSyncedAt: new Date(Date.now() - WEBSITE_SYNC_INTERVAL_MS - 60_000),
          syncRequestedAt: new Date(Date.now() - WEBSITE_SYNC_INTERVAL_MS - 60_000),
        })
        .where(eq(assistantWebsites.id, old))
      await testDb
        .update(assistantWebsites)
        .set({ lastSyncedAt: new Date(Date.now() - 24 * 60 * 60 * 1000) })
        .where(eq(assistantWebsites.id, freshPage.websiteId!))
      // Other suites' committed websites must not be in the way.
      await testDb
        .update(assistantWebsites)
        .set({ lastSyncedAt: new Date() })
        .where(notInArray(assistantWebsites.id, [old, freshPage.websiteId!]))

      expect(await hasWebsitesDue()).toBe(true)
      expect(await sweepWebsitesDue()).toBe(1)
      const [oldSite] = await testDb
        .select()
        .from(assistantWebsites)
        .where(eq(assistantWebsites.id, old))
      const [freshSite] = await testDb
        .select()
        .from(assistantWebsites)
        .where(eq(assistantWebsites.id, freshPage.websiteId!))
      expect(oldSite.status).toBe('syncing')
      expect(freshSite.status).toBe('idle')
      expect(await hasWebsitesDue()).toBe(false)
    })
  })

  describe('website-level changes', () => {
    it('switching one side keeps the other side of each page as it was', async () => {
      const id = await addSite()
      await testDb
        .update(assistantWebSources)
        .set({ availableToAgent: false })
        .where(eq(assistantWebSources.url, `${HOST}/a`))
      const seen = vi.fn()

      await setWebsiteAvailability(id, { agent: true, copilot: false }, seen)

      expect(seen).toHaveBeenCalledWith(BOTH)
      expect(await pageAt('/a')).toMatchObject({
        availableToAgent: false,
        availableToCopilot: false,
      })
      expect(await pageAt('/b')).toMatchObject({
        availableToAgent: true,
        availableToCopilot: false,
      })
    })

    it('authorize sees every assistant any page is on, even when the website is narrower', async () => {
      const id = await addSite({ agent: false, copilot: true })
      await testDb
        .update(assistantWebSources)
        .set({ availableToAgent: true })
        .where(eq(assistantWebSources.url, `${HOST}/a`))
      const seen = vi.fn(() => {
        throw new Error('refused')
      })
      await expect(deleteWebsite(id, seen)).rejects.toThrow('refused')
      expect(seen).toHaveBeenCalledWith(BOTH)
      expect(await pagesOf(id)).toHaveLength(3)
    })

    it('delete removes the website, its pages and their passages', async () => {
      const id = await addSite()
      const a = await pageAt('/a')
      await deleteWebsite(id)
      expect(await pagesOf(id)).toHaveLength(0)
      expect(await chunkText(a.id)).toBe('')
    })

    it('the list shows page counts, failed pages and a host of older pages', async () => {
      const id = await addSite()
      served[`${HOST}/b`] = 500
      await syncAs(id, nextRun())
      await testDb.insert(assistantWebSources).values({
        url: 'https://legacy-list.example.com/x',
        title: 'x',
        content: 'x',
        fetchedAt: new Date(),
      })

      const items = await listWebsites()
      const site = items.find((w) => w.id === id)
      expect(site).toMatchObject({ label: 'sync.example.com', pageCount: 3, syncing: false })
      expect(site?.failedPages).toEqual([
        expect.objectContaining({ url: `${HOST}/b`, reason: 'http_error' }),
      ])
      expect(items.find((w) => w.key === 'host:legacy-list.example.com')).toMatchObject({
        id: null,
        label: 'legacy-list.example.com/x',
        pageCount: 1,
      })
    })
    it('the list gives the page cap of a whole-site website whose crawl stopped at it, and only then', async () => {
      serve({
        [`${HOST}/`]: page('Home', 'Welcome home.', ['/a', '/b']),
        [`${HOST}/a`]: page('A', 'Alpha text.'),
        [`${HOST}/b`]: page('B', 'Beta text.'),
      })
      await addWebSourceFromUrl({ url: `${HOST}/`, crawl: true, availability: BOTH, maxPages: 2 })
      const full = await websiteOf('/')
      // Exactly as many pages as the cap, and no link left unread: not cut off.
      serve({
        'https://roomy.example.com/': page('Roomy', 'Room to grow.', ['/a']),
        'https://roomy.example.com/a': page('A', 'Alpha text.'),
      })
      await addWebSourceFromUrl({
        url: 'https://roomy.example.com/',
        crawl: true,
        availability: BOTH,
        maxPages: 2,
      })

      let items = await listWebsites()
      expect(items.find((w) => w.id === full)).toMatchObject({ pageCount: 2, pageLimit: 2 })
      expect(items.find((w) => w.label === 'roomy.example.com')).toMatchObject({
        pageCount: 2,
        pageLimit: null,
      })

      // A refresh-only website made from older pages adds none: its count is not a cap.
      await testDb
        .update(assistantWebsites)
        .set({ refreshOnly: true })
        .where(eq(assistantWebsites.id, full))
      items = await listWebsites()
      expect(items.find((w) => w.id === full)?.pageLimit).toBeNull()
    })
  })

  describe('backfill to websites', () => {
    const LEGACY = 'https://legacy.example.com'

    async function insertLegacy(path: string, agent: boolean, fetchedAt: Date) {
      const [row] = await testDb
        .insert(assistantWebSources)
        .values({
          url: `${LEGACY}${path}`,
          title: path,
          content: `legacy ${path}`,
          availableToAgent: agent,
          fetchedAt,
        })
        .returning({ id: assistantWebSources.id })
      const [raw] = (await testDb.execute(
        sql`SELECT id::text AS id FROM assistant_web_sources WHERE url = ${`${LEGACY}${path}`}`
      )) as unknown as Array<{ id: string }>
      return { id: row.id, uuid: raw.id }
    }

    it('groups a host split across batches into one refresh-only website, availability only narrowing', async () => {
      const first = await insertLegacy('/one', true, new Date('2026-10-01'))
      const second = await insertLegacy('/two', false, new Date('2026-10-05'))
      const step = (fromId: string | null, toId: string) =>
        testDb.transaction((tx) => stepWebsites(tx, { fromId, toId }))

      // Batch one reaches only the first page.
      await step(null, first.uuid)
      const [afterOne] = await testDb
        .select()
        .from(assistantWebsites)
        .where(eq(assistantWebsites.backfillKey, 'legacy.example.com'))
      expect(afterOne).toMatchObject({
        mode: 'page',
        refreshOnly: true,
        availableToAgent: true,
        seedUrl: `${LEGACY}/one`,
      })

      // Batch two folds the second page into the same website.
      await step(first.uuid, second.uuid)
      const sites = await testDb
        .select()
        .from(assistantWebsites)
        .where(eq(assistantWebsites.backfillKey, 'legacy.example.com'))
      expect(sites).toHaveLength(1)
      expect(sites[0]).toMatchObject({
        mode: 'site',
        availableToAgent: false,
        availableToCopilot: true,
      })
      expect(sites[0].lastSyncedAt?.toISOString()).toBe(new Date('2026-10-05').toISOString())
      const pages = await pagesOf(sites[0].id)
      expect(pages).toHaveLength(2)
      // Each page keeps its own availability.
      expect(pages.find((p) => new URL(p.url).pathname === '/one')?.availableToAgent).toBe(true)
      expect(pages.find((p) => new URL(p.url).pathname === '/two')?.availableToAgent).toBe(false)

      // A second walk changes nothing.
      await step(null, second.uuid)
      expect(
        await testDb
          .select()
          .from(assistantWebsites)
          .where(eq(assistantWebsites.backfillKey, 'legacy.example.com'))
      ).toHaveLength(1)
    })

    it('a backfilled website lists under its host', async () => {
      const one = await insertLegacy('/one', true, new Date('2026-10-01'))
      const two = await insertLegacy('/two', true, new Date('2026-10-02'))
      await testDb.transaction((tx) => stepWebsites(tx, { fromId: null, toId: two.uuid }))
      void one
      const items = await listWebsites()
      // A label is a host with an optional path: compare its parsed host exactly.
      const legacy = items.filter(
        (w) => new URL(`https://${w.label}`).hostname === 'legacy.example.com'
      )
      expect(legacy).toHaveLength(1)
      expect(legacy[0]).toMatchObject({ label: 'legacy.example.com', pageCount: 2 })
      expect(legacy[0].id).not.toBeNull()
    })
  })
})
