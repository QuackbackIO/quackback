import { createHash } from 'node:crypto'
import { robotsAllows } from '../../brand-import/robots'
import { sitePageLimit, type Discovery, type SitePage } from '../../api/website-contract'
import { pageFromHtml, sitemapLocations } from './parse'
import {
  inScope,
  readerToken,
  siteRoot,
  type Crawl,
  type Read,
  type SiteOptions,
  type WebArticle,
} from './scope'

// Runs in the bounded parser worker. The parent independently checks each
// path and all network budgets before making one public GET without cookies.
export async function crawlWebsite(opts: SiteOptions, read: Read): Promise<Crawl> {
  const root = siteRoot(opts.root)
  if (!root) throw Error('root')
  const d: Discovery = {
    root: root.href,
    adapter: opts.adapter,
    complete: false,
    reason: null,
    sitemap: 'unread',
    urlsInSitemap: 0,
    urlsInNavigation: 0,
    outsideScope: 0,
    duplicates: 0,
    pages: [],
  }
  const incomplete = (reason: Discovery['reason']) => ({
    discovery: { ...d, reason },
    articles: [],
  })
  const robots = await read({ path: '/robots.txt', resource: 'robots' })
  if (robots.status !== 404 && (robots.status !== 200 || robots.body === undefined))
    return incomplete('robots')
  const allowed = (path: string) => robotsAllows(robots.body ?? '', path, readerToken)
  if (!allowed(root.pathname) || !allowed('/sitemap.xml')) return incomplete('robots')
  const map = await read({ path: '/sitemap.xml', resource: 'sitemap' })
  let locations: string[] = []
  if (map.status === 200 && map.body !== undefined) {
    try {
      locations = sitemapLocations(map.body)
      d.sitemap = 'read'
    } catch {
      d.sitemap = 'unsupported'
      return incomplete('sitemap')
    }
  } else if (map.status === 404) d.sitemap = 'missing'
  else return incomplete('sitemap')

  const queue = new Map<string, SitePage>()
  const fromNavigation = new Set<string>(),
    fromSitemap = new Set<string>(),
    outside = new Set<string>()
  const articles: WebArticle[] = []
  const signatures = new Set<string>()
  function add(path: string) {
    if (queue.has(path)) {
      d.duplicates++
      return
    }
    if (queue.size >= sitePageLimit) {
      d.reason = 'page_limit'
      return
    }
    const item: SitePage = { path, status: 'unread' }
    queue.set(path, item)
    d.pages.push(item)
  }
  function discover(value: string, base: URL, kind: 'sitemap' | 'navigation') {
    if (!value || value.startsWith('#') || /^(?:mailto:|tel:)/i.test(value)) return
    let url
    try {
      url = kind === 'sitemap' ? new URL(value) : new URL(value, base)
    } catch {
      d.reason ??= 'invalid_url'
      return
    }
    if (url.origin !== root!.origin) {
      outside.add(url.origin)
      return
    }
    if (url.username || url.password || url.search || !inScope(root!, url.pathname)) {
      const prefix = root!.pathname.replace(/\/$/, '')
      if (url.pathname === prefix || url.pathname.startsWith(prefix + '/'))
        d.reason ??= 'invalid_url'
      else outside.add(url.pathname)
      return
    }
    if (kind === 'navigation') fromNavigation.add(url.pathname)
    else fromSitemap.add(url.pathname)
    add(url.pathname)
  }
  add(root.pathname)
  for (const location of locations) discover(location, root, 'sitemap')
  d.urlsInSitemap = fromSitemap.size
  // Queue iteration also visits newly discovered navigation and body links.
  for (const page of queue.values()) {
    if (d.reason || Date.now() >= opts.deadline) {
      d.reason ??= 'deadline'
      break
    }
    // A version in the selected root is explicit. Never combine a default
    // edition with a nested Docusaurus version or a second version tree.
    const suffix = page.path.slice(root.pathname.replace(/\/$/, '').length)
    if (
      suffix
        .split('/')
        .some(
          (segment) =>
            /^(?:v\d+(?:\.\d+){0,3}|\d+\.\d+(?:\.\d+)?|version-\d+(?:\.\d+){0,3})$/i.test(
              segment
            ) ||
            (opts.adapter === 'docusaurus' && segment === 'next')
        )
    ) {
      page.status = 'version_or_language'
      continue
    }
    if (!allowed(page.path)) {
      page.status = 'blocked'
      continue
    }
    const response = await read({ resource: 'article', path: page.path })
    if (response.blocked === 'byte_limit') {
      d.reason = 'byte_limit'
      break
    }
    if (response.blocked) {
      page.status = response.blocked
      continue
    }
    const current = new URL(page.path, root)
    if ([301, 302, 303, 307, 308].includes(response.status) && response.location) {
      let url
      try {
        url = new URL(response.location, current)
      } catch {
        page.status = 'invalid_link'
        continue
      }
      if (
        url.username ||
        url.password ||
        url.origin !== root.origin ||
        url.search ||
        url.hash ||
        !inScope(root, url.pathname)
      ) {
        page.status = 'outside_scope'
        continue
      }
      page.status = 'redirect'
      page.redirectTo = url.pathname
      add(url.pathname)
      continue
    }
    if (response.status !== 200 || !response.body) {
      page.status = [401, 403].includes(response.status) ? 'login' : 'unreachable'
      continue
    }
    const result = pageFromHtml(response.body, page.path, opts)
    page.status = result.status
    for (const href of result.navigation) discover(href, current, 'navigation')
    if (!result.article) continue
    const article = result.article
    const signature = createHash('sha256')
      .update(JSON.stringify([article.title, article.content, article.links]))
      .digest('hex')
    if (signatures.has(signature)) {
      page.status = 'duplicate'
      continue
    }
    signatures.add(signature)
    articles.push(article)
    for (const link of article.links) add(link.target)
  }
  d.urlsInNavigation = fromNavigation.size
  d.outsideScope = outside.size
  if (d.reason) return incomplete(d.reason)
  if (d.pages.some((p) => !['draft', 'navigation', 'redirect'].includes(p.status)))
    return incomplete('incomplete_pages')
  if (!articles.length) return incomplete('no_articles')
  function target(path: string) {
    let item = queue.get(path)
    const visited = new Set<string>()
    while (item?.redirectTo && !visited.has(item.path)) {
      visited.add(item.path)
      item = queue.get(item.redirectTo)
    }
    return item?.status === 'draft' ? item.path : null
  }
  for (const page of d.pages)
    if (page.redirectTo && !target(page.path)) return incomplete('unresolved_links')
  for (const article of articles) {
    for (const link of article.links) {
      const canonical = target(link.target)
      if (!canonical) return incomplete('unresolved_links')
      link.target = canonical
    }
  }
  return { discovery: { ...d, complete: true }, articles }
}
