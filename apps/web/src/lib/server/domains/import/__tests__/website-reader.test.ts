// @vitest-environment node
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { ResponseTooLargeError } from '@/lib/server/content/ssrf-guard'
import { sitePageLimit, type WebsiteRequest } from '../../api/website-contract'
import { readWebsite } from '../website/reader'
import {
  maxDurationMs,
  maxPageBytes,
  maxSiteBytes,
  readerToken,
  type Crawl,
  type PageRead,
  type PageResponse,
} from '../website/scope'

// Simulate the two sides of the reader protocol in process. No real workers or requests.
const fixture = vi.hoisted(() => ({ start: vi.fn(), fetch: vi.fn() }))
vi.mock('../website/worker?server-worker', () => ({ default: 'website-worker' }))
vi.mock('node:worker_threads', async (original) => ({
  ...(await original<typeof import('node:worker_threads')>()),
  Worker: class extends EventEmitter {
    terminate = vi.fn()
    postMessage = (result: PageResponse) => this.emit('reply', result)
    constructor(_url: string, options: unknown) {
      super()
      fixture.start(this, options)
    }
  },
}))
vi.mock('@/lib/server/content/ssrf-guard', async (original) => ({
  ...(await original<typeof import('@/lib/server/content/ssrf-guard')>()),
  safeFetch: fixture.fetch,
}))

const root = 'https://docs.example.org/docs/'
const input: WebsiteRequest = {
  root,
  version: 1,
  adapter: 'docusaurus',
  account: '1'.repeat(64),
  mappingDigest: '2'.repeat(64),
  categoryId: createId('kb_category'),
  authorId: createId('principal'),
  workspaceId: createId('workspace'),
}
const crawl: Crawl = {
  discovery: {
    root,
    adapter: 'docusaurus',
    complete: false,
    reason: 'no_articles',
    sitemap: 'missing',
    urlsInSitemap: 0,
    urlsInNavigation: 0,
    duplicates: 0,
    outsideScope: 0,
    pages: [],
  },
  articles: [],
}

function start() {
  const result = readWebsite(input, 'en')
  const [worker, options] = fixture.start.mock.calls[0]! as [
    EventEmitter & { terminate: ReturnType<typeof vi.fn> },
    unknown,
  ]
  function read(path: string, resource: PageRead['resource'] = 'article') {
    return new Promise<PageResponse>((resolve) => {
      worker.once('reply', resolve)
      worker.emit('message', { type: 'read', request: { resource, path } })
    })
  }
  function done(value = crawl) {
    worker.emit('message', { type: 'done', result: value })
    return result
  }
  return { worker, result, read, done, options }
}

describe('website reader', () => {
  beforeEach(() => {
    fixture.start.mockClear()
    fixture.fetch.mockReset()
  })
  afterEach(() => vi.useRealTimers())

  it('passes only the selected source, locale and limits to the worker', async () => {
    const { worker, options, read, done } = start()
    expect(options).toEqual({
      workerData: { root, adapter: 'docusaurus', locale: 'en', deadline: expect.any(Number) },
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 },
    })
    fixture.fetch.mockResolvedValueOnce(
      new Response('Hello', { headers: { 'content-type': 'text/html; charset=utf-8' } })
    )
    expect(await read('/docs/intro')).toEqual({ status: 200, body: 'Hello' })
    expect(fixture.fetch).toHaveBeenCalledWith(root + 'intro', {
      method: 'GET',
      headers: {
        accept: 'text/html',
        'user-agent': readerToken + '/1.0',
        'accept-encoding': 'identity',
      },
      timeoutMs: 4000,
      maxResponseBytes: maxPageBytes,
      onOverflow: 'error',
    })
    expect(await done()).toEqual(crawl)
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('fetches a selected page at most once per run', async () => {
    const { worker, result, read } = start()
    fixture.fetch.mockResolvedValueOnce(
      new Response('Guide', { headers: { 'content-type': 'text/html' } })
    )
    expect(await read('/docs/intro')).toEqual({ status: 200, body: 'Guide' })
    worker.emit('message', { type: 'read', request: { resource: 'article', path: '/docs/intro' } })
    await expect(result).rejects.toMatchObject({ code: 'IMPORT_WEBSITE_READER' })
    expect(fixture.fetch).toHaveBeenCalledOnce()
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('enforces the selection before fetching a page', async () => {
    const { worker, result } = start()
    worker.emit('message', { type: 'read', request: { resource: 'article', path: '/news/' } })
    await expect(result).rejects.toMatchObject({ code: 'IMPORT_WEBSITE_READER' })
    expect(fixture.fetch).not.toHaveBeenCalled()
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('counts incomplete transfers against the same byte limit as completed responses', async () => {
    const { read, done } = start()
    const pages = maxSiteBytes / maxPageBytes
    fixture.fetch.mockRejectedValue(new ResponseTooLargeError(maxPageBytes))
    for (let n = 0; n < pages; n++) {
      const response = await read('/docs/' + n)
      expect(response.blocked).toBe(n === pages - 1 ? 'byte_limit' : 'too_large')
    }
    expect((await read('/docs/end')).blocked).toBe('byte_limit')
    expect(fixture.fetch).toHaveBeenCalledTimes(pages)
    await done()
  })

  it('reduces the final transfer limit by the bytes already consumed', async () => {
    const { read, done } = start()
    const page = new ArrayBuffer(maxPageBytes)
    fixture.fetch.mockImplementation(async () => ({
      headers: new Headers(),
      status: 404,
      arrayBuffer: async () => page,
    }))
    const count = maxSiteBytes / maxPageBytes
    for (let i = 0; i < count - 1; i++) expect((await read('/docs/' + i)).status).toBe(404)
    fixture.fetch.mockResolvedValueOnce(new Response('é', { status: 404 }))
    await read('/docs/missing')
    expect(await read('/docs/last')).toEqual({ status: 0, blocked: 'byte_limit' })
    expect(fixture.fetch).toHaveBeenLastCalledWith(
      root + 'last',
      expect.objectContaining({ maxResponseBytes: maxPageBytes - 2 })
    )
    await done()
  })

  it('accounts for robots and sitemap independently of the page count', async () => {
    const { worker, read, result } = start()
    fixture.fetch.mockImplementation(async () => new Response(null, { status: 404 }))
    await read('/robots.txt', 'robots')
    await read('/sitemap.xml', 'sitemap')
    for (let i = 0; i < sitePageLimit; i++) await read('/docs/' + i)
    worker.emit('message', { type: 'read', request: { resource: 'article', path: '/docs/extra' } })
    await expect(result).rejects.toMatchObject({ code: 'IMPORT_WEBSITE_READER' })
    expect(fixture.fetch).toHaveBeenCalledTimes(sitePageLimit + 2)
  })

  it('returns no articles on deadline and stops the worker', async () => {
    vi.useFakeTimers()
    const { worker, result } = start()
    await vi.advanceTimersByTimeAsync(maxDurationMs)
    expect(await result).toMatchObject({
      articles: [],
      discovery: { complete: false, reason: 'deadline', pages: [] },
    })
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(fixture.fetch).not.toHaveBeenCalled()
  })

  it('rejects an inventory for a different collection', async () => {
    const { done } = start()
    await expect(
      done({ ...crawl, discovery: { ...crawl.discovery, root: root + 'other/' } })
    ).rejects.toMatchObject({ code: 'IMPORT_WEBSITE_READER' })
  })
})
