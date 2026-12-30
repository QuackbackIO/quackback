import { isIP } from 'node:net'
import { resolve } from 'node:path'
import { lstat } from 'node:fs/promises'
import { object, Problem, usage, type Options, type Result } from '../result'
import { digest, writeJson, readJson } from '../files'
import { destinationId } from './mapping'
import { websiteSources } from './catalog'
import { explainArticleConflict } from './drafts'
import { target } from '../api/plans'
import { protocolError } from '../api/client'
import type { WebsiteRequest, WebsiteDiscovery } from '../api/wire.generated'
import type { Mapping } from './report'

const recovery: Record<string, string> = {
  robots: 'Respect the site’s access rules. Ask the owner for an authorized local Markdown export.',
  sitemap: 'Use a single XML sitemap or a local Markdown export. Sitemap indexes are unsupported.',
  invalid_url: 'Choose an in-scope HTTPS path without a query, fragment or encoded characters.',
  page_limit:
    'Select a narrower path with at most 25 paths, or inspect a local Markdown export. For larger Docusaurus sites see apps/web/scripts/docusaurus-export in the Quackback repository.',
  byte_limit: 'Limit pages to 1 MiB each and 8 MiB total, or select a local Markdown export.',
  deadline:
    'Try a smaller section or inspect a local Markdown export. Discovery is limited to 20 seconds.',
  incomplete_pages:
    'Check page statuses with --report. Resolve inaccessible pages, redirects or assets before planning again.',
  no_articles:
    'Choose a public section with static documentation or inspect a local Markdown export.',
  unresolved_links:
    'Check that each internal link targets a selected article or heading. Try a local Markdown export for links outside this section.',
}
const reasons = Object.keys(recovery)
const statuses = [
  'draft',
  'redirect',
  'navigation',
  'blocked',
  'unreachable',
  'unsupported',
  'asset',
  'invalid_link',
  'missing_title',
  'empty',
  'too_large',
  'outside_scope',
  'login',
  'version_or_language',
  'duplicate',
  'unread',
]
const simplePath = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length <= 512 &&
  /^\/[a-zA-Z0-9\/_.~-]*$/.test(v) &&
  !v.includes('//') &&
  !v.split('/').some((part) => part.startsWith('.') || /^qb_[a-z0-9_-]{8,}/i.test(part))

function publicRoot(source: string) {
  function reject(): never {
    usage(
      'Choose a public HTTPS documentation root without credentials, query, fragment, port or encoded path.'
    )
  }
  if (!/^https:\/\/[a-zA-Z0-9.-]+(?:\/[a-zA-Z0-9\/_.~-]*)?$/.test(source)) reject()
  let url
  try {
    url = new URL(source)
  } catch {
    return reject()
  }
  const host = url.hostname
  if (
    !host.includes('.') ||
    host.length > 253 ||
    isIP(host) ||
    !host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part)) ||
    /\.(?:localhost|local|internal|home|lan|onion|test|invalid)$/.test(host) ||
    !simplePath(url.pathname) ||
    ![url.href, url.origin].includes(source)
  )
    reject()
  return url
}

function readDiscovery(value: unknown, root: URL, adapter: string): WebsiteDiscovery {
  const counts = ['urlsInSitemap', 'urlsInNavigation', 'outsideScope', 'duplicates']
  if (
    !object(value) ||
    value.root !== root.href ||
    value.adapter !== adapter ||
    typeof value.complete !== 'boolean' ||
    (value.complete
      ? typeof value.contentDigest !== 'string' || !/^[a-f0-9]{64}$/.test(value.contentDigest)
      : value.contentDigest !== undefined) ||
    (value.complete
      ? value.reason !== null
      : typeof value.reason !== 'string' || !reasons.includes(value.reason)) ||
    typeof value.sitemap !== 'string' ||
    !['missing', 'read', 'unread', 'unsupported'].includes(value.sitemap) ||
    !Array.isArray(value.pages) ||
    value.pages.length > 25 ||
    Object.keys(value).some(
      (key) =>
        ![
          ...counts,
          'root',
          'adapter',
          'complete',
          'reason',
          'sitemap',
          'pages',
          'contentDigest',
        ].includes(key)
    )
  )
    throw protocolError()
  for (const key of counts) {
    const n = value[key]
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw protocolError()
  }
  const prefix = root.pathname.replace(/\/$/, '')
  const inScope = (p: unknown) => simplePath(p) && (p === prefix || p.startsWith(prefix + '/'))
  const paths = new Set<string>(),
    keys = new Set<string>()
  for (const page of value.pages) {
    if (
      !object(page) ||
      !inScope(page.path) ||
      typeof page.path !== 'string' ||
      paths.has(page.path) ||
      !Object.keys(page).every((key) =>
        ['path', 'status', 'sourceKey', 'redirectTo'].includes(key)
      ) ||
      typeof page.status !== 'string' ||
      !statuses.includes(page.status)
    )
      throw protocolError()
    paths.add(page.path)
    if (page.status === 'redirect' ? !inScope(page.redirectTo) : page.redirectTo !== undefined)
      throw protocolError()
    if (value.complete && !['draft', 'redirect', 'navigation'].includes(page.status))
      throw protocolError()
    if (value.complete && page.status === 'draft') {
      if (
        typeof page.sourceKey !== 'string' ||
        !/^[0-9a-f]{64}$/.test(page.sourceKey) ||
        keys.has(page.sourceKey)
      )
        throw protocolError()
      keys.add(page.sourceKey)
    } else if (page.sourceKey !== undefined) throw protocolError()
  }
  if (
    value.complete &&
    (!keys.size ||
      !paths.has(root.pathname) ||
      !['read', 'missing'].includes(value.sitemap) ||
      value.pages.some((page) => page.redirectTo && !paths.has(page.redirectTo)))
  )
    throw protocolError()
  return value as unknown as WebsiteDiscovery
}

export async function websitePlan(source: string, map: Mapping, opts: Options) {
  const root = publicRoot(source)
  const adapter = websiteSources.find((name) => name === opts.from)
  if (!adapter)
    usage(
      'Choose --from website, docusaurus or mintlify for server discovery of public documentation.'
    )
  if (map.source.endsWith(':replace-me') || map.source === 'replace-me')
    usage(
      'Replace the source value in the mapping with a unique, permanent name for this site. Reuse this name for later imports from the same site.'
    )
  if (
    opts.postsOnly ||
    Object.keys(map.columns).length ||
    map.targetBoardId ||
    map.votes ||
    map.visibility ||
    map.statuses ||
    map.boards
  )
    usage(
      'Use a permanent source, empty columns, targetCategoryId and authorId for a public documentation site.'
    )
  const categoryId = destinationId(map, 'targetCategoryId')
  const authorId = destinationId(map, 'authorId')
  if (opts.report) {
    if (resolve(opts.report) === resolve(opts.out!))
      usage('Use different paths for the inventory and plan.')
    if (
      await lstat(opts.report).catch((e) => {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') usage('Cannot inspect the report path.')
      })
    )
      throw new Problem('file_exists', 'Select a new website inventory filename.')
  }
  const { client, me, destination } = await target(opts)
  if (!me.capabilities.importWebsite)
    throw new Problem(
      'import_unavailable',
      'Server-side website discovery requires a compatible server and a credential with draft import access.'
    )
  const body: WebsiteRequest = {
    version: 1,
    ...(opts.updateDrafts ? { updateDrafts: true as const } : {}),
    workspaceId: destination.workspaceId,
    root: root.href,
    adapter,
    account: digest(map.source),
    mappingDigest: digest(JSON.stringify(map)),
    categoryId,
    authorId,
  }
  const { data } = await client
    .request('/imports/websites', { method: 'POST', body })
    .catch((error: unknown) => {
      explainArticleConflict(error, 'plan', !!opts.updateDrafts, client.profileFlag)
      throw error
    })
  if (!object(data)) throw protocolError()
  const discovery = readDiscovery(data.discovery, root, adapter)
  if (
    discovery.complete &&
    (!object(data.review) || data.review.sourceDigest !== digest(JSON.stringify(discovery)))
  )
    throw protocolError()
  const count = discovery.pages.filter((p) => p.status === 'draft').length
  const human = [
    'Discovery    ' +
      root.href +
      ' · ' +
      discovery.pages.length +
      ' paths · ' +
      count +
      ' convertible',
    'Sitemap      ' +
      discovery.sitemap +
      ' · ' +
      discovery.urlsInSitemap +
      ' listed · ' +
      discovery.urlsInNavigation +
      ' in navigation',
    'Scope        ' +
      discovery.outsideScope +
      ' outside scope · ' +
      discovery.duplicates +
      ' repeated references',
    ...discovery.pages.map(
      (p) => '  ' + p.status.padEnd(18) + ' ' + p.path + (p.redirectTo ? ' → ' + p.redirectTo : '')
    ),
  ].join('\n')
  const meta = { ...client.destination, discovery, uploaded: false, applied: false }
  if (!discovery.complete) {
    if (data.review !== null) throw protocolError()
    const result: Result = {
      data: null,
      meta: { ...meta, complete: false, planWritten: false },
      exit: 11,
      human,
      error: {
        code: 'incomplete_discovery',
        message: 'Site discovery stopped (' + discovery.reason + '). Nothing was staged.',
        hint: recovery[discovery.reason!]!,
      },
    }
    if (opts.report)
      await writeJson(opts.report, { schemaVersion: 1, data: discovery, error: result.error })
    return { result } as const
  }
  return {
    body,
    review: data.review,
    count,
    destination,
    human,
    meta,
    profileFlag: client.profileFlag,
  } as const
}

type WebsiteRecord = { sourceKey: string; targetPath?: string; match: string }
// Resolve the original sitemap paths and any redirect aliases through the
// verified records only. The resulting list is a report, never a redirect rule.
export async function websitePaths(
  file: string,
  review: { kind: string; planId: string; snapshot: string; sourceDigest: string },
  rows: WebsiteRecord[]
) {
  const value = await readJson(file)
  const mismatch = () =>
    new Problem('inventory_mismatch', 'Use the original, unchanged website inventory for this run.')
  if (
    review.kind !== 'article' ||
    !object(value) ||
    value.schemaVersion !== 1 ||
    value.error !== null ||
    !object(value.meta) ||
    value.meta.planId !== review.planId ||
    value.meta.snapshot !== review.snapshot ||
    !object(value.data) ||
    typeof value.data.root !== 'string' ||
    !websiteSources.includes(value.data.adapter as WebsiteDiscovery['adapter']) ||
    digest(JSON.stringify(value.data)) !== review.sourceDigest
  )
    throw mismatch()
  const root = publicRoot(value.data.root)
  const inventory = readDiscovery(value.data, root, String(value.data.adapter))
  if (!inventory.complete) throw mismatch()
  const byPath = new Map(inventory.pages.map((p) => [p.path, p]))
  const byKey = new Map(rows.map((row) => [row.sourceKey, row]))
  return inventory.pages
    .filter((page) => page.status !== 'navigation')
    .map((page) => {
      let end = page
      const seen = new Set<string>()
      while (end.redirectTo) {
        if (seen.has(end.path) || !byPath.has(end.redirectTo)) throw mismatch()
        seen.add(end.path)
        end = byPath.get(end.redirectTo)!
      }
      if (!end.sourceKey) throw mismatch()
      const row = byKey.get(end.sourceKey)
      return {
        sourceUrl: root.origin + page.path,
        sourceKey: end.sourceKey,
        redirect: page.status === 'redirect',
        targetPath: row?.targetPath ?? null,
        match: row?.match ?? 'missing',
      }
    })
}
