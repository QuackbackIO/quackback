import { isIP } from 'node:net'
import type { Discovery, SitePage, WebsiteRequest } from '../../api/website-contract'

// Cross the worker boundary with plain data only. The worker can name an
// in-scope path, never an origin, credentials, headers or a request method.
export type SiteOptions = Pick<WebsiteRequest, 'root' | 'adapter'> & {
  deadline: number
  locale: string
}
export type PageRead = { path: string; resource: 'robots' | 'sitemap' | 'article' }
export type PageResponse = {
  status: number
  body?: string
  location?: string
  blocked?: SitePage['status'] | 'byte_limit'
}
export type Read = (request: PageRead) => Promise<PageResponse>
export type WebArticle = {
  path: string
  title: string
  content: string
  links: Array<{ url: string; target: string }>
}
export type Crawl = { discovery: Discovery; articles: WebArticle[] }
export type Message =
  { type: 'read'; request: PageRead } | { type: 'done'; result: Crawl } | { type: 'failed' }
export const readerToken = 'QuackbackDocsReader'
export const maxSiteBytes = 8 * 1024 * 1024
export const maxPageBytes = 1024 * 1024
export const maxDurationMs = 20000

// Pilot supports simple public documentation paths only. No decoding,
// percent-encoded separators, credentials, special ports or query strings.
export function plainPath(path: string) {
  return (
    path.length <= 512 &&
    /^\/[a-zA-Z0-9\/_.~-]*$/.test(path) &&
    !path.includes('//') &&
    !path.split('/').some((part) => part.startsWith('.') || /^qb_[a-z0-9_-]{8,}/i.test(part))
  )
}
export function siteRoot(value: string) {
  if (!/^https:\/\/[a-zA-Z0-9.-]+(?:\/[a-zA-Z0-9\/_.~-]*)?$/.test(value)) return null
  let url
  try {
    url = new URL(value)
  } catch {
    return null
  }
  const host = url.hostname
  if (
    !host.includes('.') ||
    host.length > 253 ||
    isIP(host) ||
    !host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part)) ||
    /\.(?:localhost|local|internal|home|lan|onion|test|invalid)$/.test(host) ||
    !plainPath(url.pathname) ||
    ![url.href, url.origin].includes(value)
  )
    return null
  return url
}

export function inScope(root: URL, path: string) {
  const prefix = root.pathname.replace(/\/$/, '')
  return plainPath(path) && (path === prefix || path.startsWith(prefix + '/'))
}

export function mayRead(root: URL, request: PageRead) {
  switch (request.resource) {
    case 'robots':
      return request.path === '/robots.txt'
    case 'sitemap':
      return request.path === '/sitemap.xml'
    case 'article':
      return inScope(root, request.path) && !['/robots.txt', '/sitemap.xml'].includes(request.path)
    default:
      return false
  }
}
