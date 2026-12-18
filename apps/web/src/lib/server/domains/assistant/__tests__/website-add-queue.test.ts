/**
 * Real-DB coverage for adding a website without crawling it in the request:
 * the address is read and its page stored inline, the rest of a whole site
 * is crawled by a queued `assistant-website-sync` run, and the list shows the
 * website syncing until that run is done.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { assistantWebSources, assistantWebsites, eq, like, sql } from '@/lib/server/db'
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
vi.mock('@/lib/server/domains/ai/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/ai/config')>()),
  getOpenAI: () => null,
}))

import { addWebSourceFromUrl, listWebsites } from '../web-source.service'
import { WEBSITE_SYNC_QUEUE } from '../website-sync-jobs'
import { WebsiteReadError } from '../web-page-fetch'
import { runQueuedWebsiteSyncs } from './run-website-syncs'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: assistantWebsites.id }).from(assistantWebsites).limit(0)
  },
})

const HOST = 'https://queued.example.com'
const BOTH = { agent: true, copilot: true }

const page = (title: string, links: string[] = []) =>
  `<!doctype html><html><head><title>${title}</title></head><body><p>${title} text.</p>${links
    .map((href) => `<a href="${href}">link</a>`)
    .join('')}</body></html>`

function serve(pages: Record<string, string>) {
  mockSafeFetch.mockImplementation(async (url: string) => {
    const body = pages[url]
    return body === undefined
      ? new Response('gone', { status: 404, headers: { 'content-type': 'text/html' } })
      : new Response(body, { status: 200, headers: { 'content-type': 'text/html' } })
  })
}

const SITE = {
  [`${HOST}/`]: page('Home', ['/a', '/b']),
  [`${HOST}/a`]: page('A'),
  [`${HOST}/b`]: page('B'),
}

async function pageUrls(): Promise<string[]> {
  const rows = await testDb
    .select({ url: assistantWebSources.url })
    .from(assistantWebSources)
    .where(like(assistantWebSources.url, `${HOST}/%`))
  return rows.map((r) => r.url).sort()
}

async function queuedRuns(websiteId: AssistantWebsiteId): Promise<number> {
  const [row] = (await testDb.execute(sql`
    SELECT count(*)::int AS n FROM job_queue
    WHERE queue = ${WEBSITE_SYNC_QUEUE} AND status = 'pending'
      AND payload->>'websiteId' = ${websiteId}
  `)) as unknown as Array<{ n: number }>
  return row.n
}

describe.skipIf(!fixture.available)(
  'adding a website queues its crawl (real DB, rolled back)',
  () => {
    beforeEach(async () => {
      await fixture.begin()
      vi.clearAllMocks()
    })
    afterEach(fixture.rollback)
    afterAll(fixture.close)

    it('returns once the address is read and stored, before any link is followed', async () => {
      serve(SITE)
      const seed = await addWebSourceFromUrl({ url: `${HOST}/`, crawl: true, availability: BOTH })

      expect(seed.url).toBe(`${HOST}/`)
      expect(mockSafeFetch).toHaveBeenCalledTimes(1)
      expect(await pageUrls()).toEqual([`${HOST}/`])
      const id = seed.websiteId!
      expect(await queuedRuns(id)).toBe(1)
      const [listed] = (await listWebsites()).filter((w) => w.id === id)
      expect(listed).toMatchObject({ syncing: true, pageCount: 1, lastSyncedAt: null })
    })

    it('the queued run crawls the site, stores its pages and leaves it synced', async () => {
      serve(SITE)
      const seed = await addWebSourceFromUrl({ url: `${HOST}/`, crawl: true, availability: BOTH })
      const id = seed.websiteId!

      expect(await runQueuedWebsiteSyncs(testDb)).toBeGreaterThanOrEqual(1)

      expect(await pageUrls()).toEqual([`${HOST}/`, `${HOST}/a`, `${HOST}/b`])
      const [site] = await testDb
        .select()
        .from(assistantWebsites)
        .where(eq(assistantWebsites.id, id))
      expect(site.status).toBe('idle')
      expect(site.lastSyncedAt).toBeInstanceOf(Date)
      const [listed] = (await listWebsites()).filter((w) => w.id === id)
      expect(listed).toMatchObject({ syncing: false, pageCount: 3 })
    })

    it('a start address that cannot be read is refused with its reason, and nothing is queued', async () => {
      serve({})
      const err = await addWebSourceFromUrl({
        url: `${HOST}/`,
        crawl: true,
        availability: BOTH,
      }).catch((e: unknown) => e)

      expect(err).toBeInstanceOf(WebsiteReadError)
      expect((err as WebsiteReadError).reason).toBe('not_found')
      expect(await pageUrls()).toEqual([])
      const sites = await testDb
        .select()
        .from(assistantWebsites)
        .where(eq(assistantWebsites.seedUrl, `${HOST}/`))
      expect(sites).toHaveLength(0)
    })

    it('one page is read inline and queues nothing', async () => {
      serve(SITE)
      const seed = await addWebSourceFromUrl({ url: `${HOST}/a`, availability: BOTH })
      const id = seed.websiteId!
      expect(await queuedRuns(id)).toBe(0)
      const [site] = await testDb
        .select()
        .from(assistantWebsites)
        .where(eq(assistantWebsites.id, id))
      expect(site).toMatchObject({ mode: 'page', status: 'idle' })
      expect(site.lastSyncedAt).toBeInstanceOf(Date)
    })

    it('a whole site whose address another website holds, and whose crawl finds nothing new, is not kept', async () => {
      serve({ [`${HOST}/`]: page('Home') })
      const first = await addWebSourceFromUrl({ url: `${HOST}/`, availability: BOTH })
      const second = await addWebSourceFromUrl({ url: `${HOST}/`, crawl: true, availability: BOTH })
      // The address stays with the website that has it.
      expect(second.websiteId).toBe(first.websiteId)
      await runQueuedWebsiteSyncs(testDb)

      const sites = await testDb
        .select({ id: assistantWebsites.id })
        .from(assistantWebsites)
        .where(eq(assistantWebsites.seedUrl, `${HOST}/`))
      expect(sites.map((s) => s.id)).toEqual([first.websiteId])
    })
  }
)
