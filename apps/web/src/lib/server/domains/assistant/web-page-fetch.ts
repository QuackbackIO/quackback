/**
 * Reading one public web page for Quackback AI's web knowledge: the fetch
 * through the SSRF guard (a URL resolving to a private/loopback address never
 * reaches the network), the text extraction, link discovery and the admin's
 * path filters. Adding a website and the weekly sync (`./website-sync.ts`)
 * both read pages through here.
 */
import { createHash } from 'node:crypto'
import type { AssistantWebsiteMode, WebPageFailureReason } from '@/lib/server/db'
import type { AssistantWebsiteId } from '@quackback/ids'
import { ValidationError } from '@/lib/shared/errors'
import { safeFetch, SsrfError } from '@/lib/server/content/ssrf-guard'

/** Hard cap on the fetched page body — a page is grounding context, not a dump. */
const FETCH_MAX_RESPONSE_BYTES = 1024 * 1024
/**
 * Cap on the stored extracted text. Retrieval reads passages, not the whole
 * row, so a long page is kept whole; the fetch cap above bounds it anyway.
 */
const CONTENT_MAX_LENGTH = 200_000
const TITLE_MAX_LENGTH = 200

/**
 * A numeric entity's character, or U+FFFD for one no string can hold (past
 * U+10FFFF, a lone surrogate) or Postgres text cannot store (NUL).
 */
function codePoint(n: number): string {
  if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) {
    return '\uFFFD'
  }
  return String.fromCodePoint(n)
}

/** Decode the handful of named/numeric entities readable page text contains. */
function decodeEntities(text: string): string {
  return (
    text
      .replace(/&#(\d+);/g, (_, n) => codePoint(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => codePoint(parseInt(n, 16)))
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      // Last, so `&amp;lt;` decodes to the literal `&lt;` instead of `<`.
      .replace(/&amp;/g, '&')
  )
}

/**
 * Reduce an HTML page to its readable text: drop script/style/noscript
 * subtrees, take the `<title>` for the title, strip every remaining tag, and
 * collapse whitespace. Deliberately a plain-text extraction, not a reader
 * mode — the model gets the page's words, not its chrome.
 */
export function extractPage(html: string): { title: string; content: string } {
  const withoutSubtrees = html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(withoutSubtrees)
  const title = decodeEntities(titleMatch?.[1] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, TITLE_MAX_LENGTH)
  const content = decodeEntities(withoutSubtrees.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CONTENT_MAX_LENGTH)
  return { title, content }
}

const BLOCK_TAGS =
  /<\/?(p|div|li|ul|ol|tr|table|section|article|header|footer|main|nav|aside|blockquote|pre|dd|dt|figcaption)\b[^>]*>/gi

/**
 * The page's readable text with its block structure kept, for splitting into
 * passages: one line per block, and each `<h1>`-`<h6>` as a markdown heading
 * line so the passages under it carry it. `extractPage` flattens all of this
 * to one line, which is what the stored row keeps.
 */
export function extractPageBlocks(html: string): string {
  const body = html.replace(/<(script|style|noscript|head)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
  const marked = body
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, inner: string) => {
      const text = inner
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
      return text ? `\n\n${'#'.repeat(Number(level))} ${text}\n\n` : '\n'
    })
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(BLOCK_TAGS, '\n')
  return decodeEntities(marked.replace(/<[^>]+>/g, ' '))
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, CONTENT_MAX_LENGTH)
}

/**
 * Query parameters that never change which page a site serves: campaign
 * tracking, click ids and navigation breadcrumbs. Everything else (`?id=`,
 * `?article=`, `?title=`, `?p=`) can select the page and stays in its identity.
 */
const NOISE_PARAMS = new Set([
  'gclid',
  'fbclid',
  'msclkid',
  'dclid',
  'yclid',
  'mc_cid',
  'mc_eid',
  'ref',
  'ref_src',
  '_ga',
  '_gl',
])

function isNoiseParam(name: string): boolean {
  const lower = name.toLowerCase()
  return lower.startsWith('utm_') || NOISE_PARAMS.has(lower)
}

/** The decoded name of a raw `name=value` query segment; an undecodable name is returned as written. */
function segmentName(segment: string): string {
  const eq = segment.indexOf('=')
  const rawName = eq === -1 ? segment : segment.slice(0, eq)
  try {
    return decodeURIComponent(rawName.replace(/\+/g, ' '))
  } catch {
    return rawName
  }
}

/**
 * The query parameters a website's seed address uses to select a page. A
 * seed `/kb?article=123` says `article` picks the page; a seed without a
 * query says no parameter does. Tracking parameters never count.
 */
export function seedQueryParams(seedUrl: string | URL): string[] {
  const names = new URL(seedUrl.toString()).search
    .slice(1)
    .split('&')
    .filter((segment) => segment !== '')
    .map(segmentName)
    .filter((name) => !isNoiseParam(name))
  return [...new Set(names)]
}

/**
 * A page's identity: the address without its fragment, with only the query
 * parameters in `keepParams` (the ones the website's seed uses to select a
 * page, never tracking parameters) sorted, and without a trailing slash
 * except on the root. With no `keepParams`, `/docs`, `/docs/` and
 * `/docs?lang=en` are one page; with `['article']`, `/kb?article=1` and
 * `/kb?article=2` are two while `/kb?article=1&action=edit` is the first.
 * The seed and every discovered link go through this.
 */
export function canonicalPageUrl(input: string | URL, keepParams: readonly string[] = []): string {
  const url = new URL(input.toString())
  url.hash = ''
  const keep = new Set(keepParams.filter((name) => !isNoiseParam(name)))
  // The raw segments are sorted and rejoined untouched: re-encoding could
  // address a different page on a server that reads the bytes literally.
  const kept =
    keep.size === 0
      ? []
      : url.search
          .slice(1)
          .split('&')
          .filter((segment) => segment !== '' && keep.has(segmentName(segment)))
          .sort()
  url.search = kept.join('&')
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  return url.toString()
}

/** http(s)-only link targets found in a page, as canonical page addresses. */
export function extractLinks(
  html: string,
  baseUrl: string,
  keepParams: readonly string[] = []
): string[] {
  const links = new Set<string>()
  const hrefRe = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi
  let match: RegExpExecArray | null
  while ((match = hrefRe.exec(html)) !== null) {
    const href = match[1] ?? match[2] ?? match[3] ?? ''
    try {
      const resolved = new URL(href, baseUrl)
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue
      links.add(canonicalPageUrl(resolved, keepParams))
    } catch {
      // A malformed href is not a crawl target.
    }
  }
  return [...links]
}

/**
 * A path as the filters compare it: percent-encoding decoded, repeated
 * slashes collapsed, lower case. `/Docs//Setup` and `/docs/%53etup` are the
 * same path to an admin who wrote `/docs/*`.
 */
function normalizePath(path: string): string {
  let decoded = path
  try {
    decoded = decodeURIComponent(path)
  } catch {
    // A malformed escape is compared as written.
  }
  return decoded.replace(/\/{2,}/g, '/').toLowerCase()
}

/** Include-then-exclude glob matching against a URL path; `*` spans any run. */
export function matchesPathFilters(
  path: string,
  includePaths: readonly string[],
  excludePaths: readonly string[]
): boolean {
  const toRe = (glob: string) =>
    new RegExp(
      `^${normalizePath(glob).replace(/[.*+?^${}()|[\]\\]/g, (c) => (c === '*' ? '.*' : `\\${c}`))}$`
    )
  const normalized = normalizePath(path)
  if (excludePaths.some((g) => toRe(g).test(normalized))) return false
  if (includePaths.length > 0 && !includePaths.some((g) => toRe(g).test(normalized))) return false
  return true
}

export interface FetchedPage {
  /** The address asked for: the page's identity. */
  url: string
  /** The address the page was read from, after any redirects: its links resolve against it. */
  fetchedUrl: string
  title: string
  /** The flattened text the page row stores. */
  content: string
  /** The block-structured text its passages are cut from. */
  blocks: string
  html: string
}

/** A page read, or why it could not be read. `error` is what an add surfaces. */
export type PageFetchResult =
  { ok: true; page: FetchedPage } | { ok: false; reason: WebPageFailureReason; error: Error }

function failure(reason: WebPageFailureReason, error: Error): PageFetchResult {
  return { ok: false, reason, error }
}

/** Why a website could not be added: its address could not be read, and why. */
export class WebsiteReadError extends Error {
  constructor(
    readonly reason: WebPageFailureReason,
    cause: Error
  ) {
    super(cause.message, { cause })
    this.name = 'WebsiteReadError'
  }
}

/** The website that holds a page, as an add that is refused names it. */
export interface WebPageHolder {
  id: AssistantWebsiteId
  seedUrl: string
  mode: AssistantWebsiteMode
  /** The website as the admin list names it. */
  label: string
}

/**
 * Adding a single page another website (or an earlier single-page add)
 * already holds: the page stays with its holder, availability included.
 * `url` is the address the read landed on; `website` is null for a page no
 * website holds.
 */
export class WebPageAlreadyAddedError extends Error {
  constructor(
    readonly url: string,
    readonly website: WebPageHolder | null
  ) {
    super(`${url} is already added`)
    this.name = 'WebPageAlreadyAddedError'
  }
}

/** The most redirects one read follows. */
export const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/**
 * Which redirects a read follows. The fetch itself follows none, so each hop
 * is a fresh `safeFetch` and passes the SSRF guard on its own.
 * - `same-page` (the default): only one that lands on the same page, by
 *   `canonicalPageUrl` under the website's `keepParams` (a trailing slash
 *   added or dropped, or a query parameter that does not select a page). A
 *   redirect anywhere else is the page having moved.
 * - `any`: any http(s) redirect. Adding a website reads the address an admin
 *   pasted this way, so http to https, apex to www and a moved docs path all
 *   land where the content lives.
 */
export type RedirectPolicy = 'same-page' | 'any'

/**
 * The failure an HTTP status means. A permanent redirect a read did not
 * follow, a page now behind a sign-in and a missing page all count as the
 * page being gone; anything else may pass.
 */
function failureForStatus(status: number): WebPageFailureReason {
  if (status === 404 || status === 410) return 'not_found'
  if (status === 301 || status === 308) return 'moved'
  if (status === 401 || status === 403) return 'forbidden'
  return 'http_error'
}

/** The failures that mean a page is gone, not unwell: counted toward its removal. */
export const GONE_FAILURES: ReadonlySet<WebPageFailureReason> = new Set([
  'not_found',
  'moved',
  'forbidden',
])

/**
 * Fetch an address through the SSRF guard, following the redirects `policy`
 * allows, up to `MAX_REDIRECTS`. Returns the last response and its address,
 * or why it failed.
 */
async function fetchFollowing(
  url: string,
  policy: RedirectPolicy,
  keepParams: readonly string[]
): Promise<{ ok: true; res: Response; url: string } | Extract<PageFetchResult, { ok: false }>> {
  const samePage = (next: URL) => {
    try {
      return canonicalPageUrl(next, keepParams) === canonicalPageUrl(url, keepParams)
    } catch {
      return false
    }
  }
  let current = url
  for (let hop = 0; ; hop++) {
    let res: Response
    try {
      res = await safeFetch(current, {
        method: 'GET',
        headers: { accept: 'text/html,application/xhtml+xml' },
        timeoutMs: 10000,
        maxResponseBytes: FETCH_MAX_RESPONSE_BYTES,
      })
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      if (err instanceof SsrfError && err.reason !== 'dns-error') {
        return { ok: false, reason: 'blocked', error }
      }
      return { ok: false, reason: 'unreachable', error }
    }
    const location = REDIRECT_STATUSES.has(res.status) ? res.headers.get('location') : null
    let next: URL | null = null
    try {
      next = location ? new URL(location, current) : null
    } catch {
      next = null
    }
    // Not a redirect, or one this read does not follow: the status decides.
    if (!next) return { ok: true, res, url: current }
    if (policy === 'same-page' && !samePage(next)) return { ok: true, res, url: current }
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      return { ok: false, reason: 'blocked', error: new SsrfError('scheme-rejected') }
    }
    if (hop >= MAX_REDIRECTS) {
      return {
        ok: false,
        reason: 'http_error',
        error: new ValidationError('VALIDATION_ERROR', `More than ${MAX_REDIRECTS} redirects`),
      }
    }
    current = next.toString()
  }
}

/**
 * Fetch one page through the SSRF guard, following the redirects `redirects`
 * allows. Never throws: a failure says why.
 */
export async function readPage(
  url: string,
  {
    redirects = 'same-page',
    keepParams = [],
  }: { redirects?: RedirectPolicy; keepParams?: readonly string[] } = {}
): Promise<PageFetchResult> {
  const fetched = await fetchFollowing(url, redirects, keepParams)
  if (!fetched.ok) return fetched
  const { res, url: fetchedUrl } = fetched
  if (res.status < 200 || res.status >= 300) {
    const error = new ValidationError('VALIDATION_ERROR', `URL returned status ${res.status}`)
    return failure(failureForStatus(res.status), error)
  }
  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('text/html')) {
    return failure(
      'not_html',
      new ValidationError('VALIDATION_ERROR', 'URL did not return an HTML page')
    )
  }
  let html: string
  try {
    html = await res.text()
  } catch (err) {
    return failure('unreachable', err instanceof Error ? err : new Error(String(err)))
  }
  try {
    // Postgres text cannot hold NUL, raw or decoded.
    const clean = html.replace(/\0/g, '')
    const { title, content } = extractPage(clean)
    if (!content) {
      return failure(
        'no_text',
        new ValidationError('VALIDATION_ERROR', 'No readable text found on the page')
      )
    }
    return {
      ok: true,
      page: {
        url,
        fetchedUrl,
        title,
        content,
        blocks: extractPageBlocks(clean) || content,
        html: clean,
      },
    }
  } catch (err) {
    return failure('error', err instanceof Error ? err : new Error(String(err)))
  }
}

/**
 * What a page's passages and their embeddings derive from: its title (part of
 * every passage's embedding input) and its block text. A sync re-chunks and
 * re-embeds a page only when this changes.
 */
export function pageContentHash(page: Pick<FetchedPage, 'title' | 'blocks'>): string {
  return createHash('sha256').update(page.title).update('\n\0\n').update(page.blocks).digest('hex')
}
