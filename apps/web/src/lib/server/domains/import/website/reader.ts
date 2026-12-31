import { Worker } from 'node:worker_threads'
import { safeFetch, ResponseTooLargeError } from '@/lib/server/content/ssrf-guard'
import { ValidationError } from '@/lib/shared/errors'
import {
  sitePageLimit,
  websiteDiscoverySchema,
  type WebsiteRequest,
} from '../../api/website-contract'
import workerUrl from './worker?server-worker'
import {
  maxSiteBytes,
  maxDurationMs,
  maxPageBytes,
  mayRead,
  readerToken,
  siteRoot,
  type SiteOptions,
  type Message,
  type PageResponse,
  type PageRead,
  type Crawl,
} from './scope'

export const invalidWebsite = () =>
  new ValidationError(
    'IMPORT_WEBSITE',
    'Provide a public HTTPS documentation root with a simple path.'
  )
const failed = () =>
  new ValidationError('IMPORT_WEBSITE_READER', 'The site could not be read. Try a local export.')
const accept = {
  article: 'text/html',
  robots: 'text/plain',
  sitemap: 'application/xml, text/xml',
}

// Only this function can contact the site. The egress guard resolves and
// pins a public address, rejects private networks and does not redirect.
// The page worker sees no original request or API key.
function reader(root: URL, deadline: number) {
  const seen = new Set<string>()
  let remaining = maxSiteBytes
  return async (request: PageRead): Promise<PageResponse> => {
    const { resource, path } = request
    if (!mayRead(root, request) || seen.has(path) || seen.size >= sitePageLimit + 2) throw failed()
    seen.add(path)
    if (remaining <= 0) return { status: 0, blocked: 'byte_limit' }
    const timeoutMs = Math.min(4000, deadline - Date.now())
    if (timeoutMs <= 0) return { status: 0, blocked: 'unreachable' }
    try {
      const response = await safeFetch(root.origin + path, {
        method: 'GET',
        headers: {
          accept: accept[resource],
          'user-agent': readerToken + '/1.0',
          'accept-encoding': 'identity',
        },
        timeoutMs,
        maxResponseBytes: Math.min(maxPageBytes, remaining),
        onOverflow: 'error',
      })
      const bytes = await response.arrayBuffer()
      remaining -= bytes.byteLength
      if (remaining < 0) return { status: 0, blocked: 'byte_limit' }
      if (response.status !== 200) {
        const location = response.headers.get('location')
        return {
          status: response.status,
          ...(location && location.length <= 2048 ? { location } : {}),
        }
      }
      const mime = (response.headers.get('content-type') ?? '').toLowerCase().split(';')[0]!.trim()
      if (!accept[resource].split(', ').includes(mime)) return { status: 0, blocked: 'unsupported' }
      return { status: 200, body: new TextDecoder('utf8', { fatal: true }).decode(bytes) }
    } catch (e) {
      if (e instanceof ResponseTooLargeError) {
        // An interrupted transfer still consumes its full per-request budget.
        remaining = Math.max(0, remaining - maxPageBytes)
        return { status: 0, blocked: remaining ? 'too_large' : 'byte_limit' }
      }
      return { status: 0, blocked: 'unreachable' }
    }
  }
}

export function readWebsite(request: WebsiteRequest, locale: string): Promise<Crawl> {
  const root = siteRoot(request.root)
  if (!root) throw invalidWebsite()
  const { adapter } = request
  const options: SiteOptions = {
    root: root.href,
    adapter,
    locale,
    deadline: Date.now() + maxDurationMs,
  }
  const read = reader(root, options.deadline)
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl, {
      workerData: options,
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 },
    })
    let done = false,
      busy = false
    function finish(result?: Crawl) {
      if (done) return
      done = true
      clearTimeout(timer)
      void worker.terminate()
      const checked = result && websiteDiscoverySchema.safeParse(result.discovery)
      if (
        !result ||
        !checked?.success ||
        result.articles.length > sitePageLimit ||
        checked.data.root !== root!.href ||
        checked.data.adapter !== adapter
      )
        return reject(failed())
      resolve({ discovery: checked.data, articles: result.articles })
    }
    const timer = setTimeout(
      () =>
        finish({
          articles: [],
          discovery: {
            root: root.href,
            adapter,
            complete: false,
            reason: 'deadline',
            sitemap: 'unread',
            urlsInSitemap: 0,
            urlsInNavigation: 0,
            duplicates: 0,
            outsideScope: 0,
            pages: [],
          },
        }),
      maxDurationMs
    )
    worker.once('exit', () => finish())
    worker.once('error', () => finish())
    worker.on('message', (message: Message) => {
      if (done) return
      if (busy || message.type === 'failed') return finish()
      if (message.type === 'done') return finish(message.result)
      busy = true
      void read(message.request)
        .then((response) => {
          busy = false
          if (!done) worker.postMessage(response)
        })
        .catch(() => finish())
    })
  })
}
