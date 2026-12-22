import { setTimeout as delay } from 'node:timers/promises'
import { safeFetch } from '../../src/lib/server/content/ssrf-guard'
import { robotsAllows } from '../../src/lib/server/domains/brand-import/robots'
import {
  mayRead,
  maxPageBytes,
  readerToken,
  siteRoot,
} from '../../src/lib/server/domains/import/website/scope'
import { sitemapLocations } from '../../src/lib/server/domains/import/website/parse'
import { Review } from './article'
import type { ReadProgress } from './progress'

type Read = (url: string, accept: string) => Promise<Response>
export interface Page {
  path: string
  html?: string
  issue?: string
}
export interface Snapshot {
  root: URL
  listed: number
  excluded: number
  pages: Page[]
}

// Only a single public sitemap and the in-scope documents it enumerates.
// No navigation crawling, cookies, forwarded headers, redirects, or media.
async function read(url: string, accept: string) {
  return safeFetch(url, {
    method: 'GET',
    headers: { accept, 'user-agent': readerToken + '/1.0', 'accept-encoding': 'identity' },
    timeoutMs: 8000,
    maxResponseBytes: maxPageBytes,
    onOverflow: 'error',
  })
}
export async function collect(
  value: string,
  transport: Read = read,
  wait: (ms: number) => Promise<void> = delay,
  report?: (progress: ReadProgress) => void
): Promise<Snapshot> {
  const root = siteRoot(value)
  if (!root) throw new Review('invalid_root')
  const { origin } = root
  const started = Date.now()
  let last = 0,
    bytes = 0,
    interval = 1000
  async function get(path: string, accept: string) {
    const next = Math.max(Date.now(), last + interval)
    if (next - started >= 20 * 60 * 1000) throw new Review('deadline')
    await wait(Math.max(0, next - Date.now()))
    last = Date.now()
    if (last - started >= 20 * 60 * 1000) throw new Review('deadline')
    const response = await transport(origin + path, accept)
    const status = response.status
    if (status === 429 || status === 401 || status === 403 || status >= 500)
      throw new Review('site_unavailable')
    const raw = await response.arrayBuffer()
    bytes += raw.byteLength
    if (bytes > 128 * 1024 * 1024 || raw.byteLength > maxPageBytes) throw new Review('byte_limit')
    const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
    if (status === 200 && (!mime || !accept.split(', ').includes(mime)))
      throw new Review('content_type')
    return { status, body: new TextDecoder('utf-8', { fatal: true }).decode(raw) }
  }
  report?.({ stage: 'robots' })
  const robots = await get('/robots.txt', 'text/plain')
  if (![200, 404].includes(robots.status)) throw new Review('robots')
  const rules = robots.status === 200 ? robots.body : ''
  const allow = (path: string) => robotsAllows(rules, path, readerToken)
  if (!allow(root.pathname) || !allow('/sitemap.xml')) throw new Review('robots')
  for (const m of rules.matchAll(/^\s*crawl-delay\s*:\s*([\d.]+)/gim)) {
    interval = Math.max(interval, Math.ceil(1000 * Number(m[1])))
    if (!Number.isFinite(interval) || interval > 60000) throw new Review('robots')
  }
  report?.({ stage: 'sitemap' })
  const sitemap = await get('/sitemap.xml', 'application/xml, text/xml')
  if (sitemap.status !== 200) throw new Review('sitemap')
  const urls = sitemapLocations(sitemap.body)
  const paths = new Set<string>()
  let excluded = 0
  for (const uri of urls) {
    const url = new URL(uri)
    if (
      url.origin !== root.origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !mayRead(root, { path: url.pathname, resource: 'article' })
    ) {
      excluded++
      continue
    }
    paths.add(url.pathname)
  }
  if (!paths.size || paths.size > 500) throw new Review('scope')
  const pages: Page[] = []
  for (const path of paths) {
    report?.({ stage: 'reading', processed: pages.length, total: paths.size })
    if (!allow(path)) {
      pages.push({ path, issue: 'robots' })
      continue
    }
    const suffix = path.slice(root.pathname.replace(/\/$/, '').length)
    if (/(?:^|\/)(?:next|(?:version-|v)\d+(\.\d+)*|\d+\.\d+(?:\.\d+)*)(?:\/|$)/i.test(suffix)) {
      pages.push({ path, issue: 'version' })
      continue
    }
    const response = await get(path, 'text/html')
    if (response.status !== 200) {
      pages.push({ path, issue: 'http' })
      continue
    }
    pages.push({ path, html: response.body })
  }
  report?.({ stage: 'reading', processed: pages.length, total: paths.size })
  return { root, listed: urls.length, excluded, pages }
}
