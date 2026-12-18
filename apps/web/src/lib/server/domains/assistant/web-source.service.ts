/**
 * Web sources — public pages an admin adds by URL for Quackback AI to ground
 * answers on, alongside the knowledge base and snippets (see
 * `./web-sources-retrieval` for the retrieval half). An admin adds a website
 * (`assistant_websites`): a seed address, read alone or with its same-origin
 * links followed up to the page cap within the include/exclude path filters.
 * Its pages are rows of `assistant_web_sources`, each with its extracted
 * title and readable text and the original URL for citations. Pages are read
 * through the SSRF-guarded fetch (`./web-page-fetch`), at add time and again
 * every week (`./website-sync`). Each page says whether the Agent, Copilot or
 * both may use it; a website's new pages get the website's availability.
 */
import { getTableColumns } from 'drizzle-orm'
import {
  db,
  eq,
  desc,
  isNull,
  isNotNull,
  sql,
  assistantWebSources,
  assistantWebsites,
  type AssistantWebSource,
  type AssistantWebsite,
  type AssistantWebsiteMode,
  type Transaction,
  type WebPageFailureReason,
} from '@/lib/server/db'
import type { AssistantWebSourceId, AssistantWebsiteId, PrincipalId } from '@quackback/ids'
import { ValidationError, NotFoundError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import { CRAWL_DEFAULT_MAX_PAGES, syncWebsite } from './website-sync'
import {
  claimWebsiteSync,
  finishWebsiteSync,
  syncInProgress,
  websitesWithActiveSync,
} from './website-sync-jobs'
import { WebsiteReadError, canonicalPageUrl, readPage, seedQueryParams } from './web-page-fetch'
import {
  hostAndPath,
  hostOf,
  pageHolder,
  webPageAlreadyAdded,
  websiteLabel,
} from './web-page-holder'

export { extractPage, extractPageBlocks, extractLinks, matchesPathFilters } from './web-page-fetch'

/** Checks the caller may change a page available to `current`; throws to refuse. */
export type WebSourceAuthorizer = (current: AssistantAvailability) => void

function availabilityOf(row: {
  availableToAgent: boolean
  availableToCopilot: boolean
}): AssistantAvailability {
  return { agent: row.availableToAgent, copilot: row.availableToCopilot }
}

/**
 * Run `work` on a page with its row locked, after `authorize` has seen the
 * page's current availability, so a concurrent change cannot slip between
 * the check and the write.
 */
async function withLockedWebSource<T>(
  id: AssistantWebSourceId,
  authorize: WebSourceAuthorizer | undefined,
  work: (tx: Transaction) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        availableToAgent: assistantWebSources.availableToAgent,
        availableToCopilot: assistantWebSources.availableToCopilot,
      })
      .from(assistantWebSources)
      .where(eq(assistantWebSources.id, id))
      .for('update')
    if (!current) throw new NotFoundError('NOT_FOUND', 'Web source not found')
    authorize?.(availabilityOf(current))
    return work(tx)
  })
}

const log = logger.child({ component: 'assistant-web-sources' })

/** Hard ceiling for pages ingested by one crawl-enabled source. */
const CRAWL_MAX_PAGES_CEILING = 100

export interface AddWebSourceInput {
  url: string
  /**
   * Which assistants may use the website's pages, now and as a sync finds
   * more. A page another website already holds keeps its own.
   */
  availability: AssistantAvailability
  createdById?: PrincipalId
  /** Crawl same-origin pages linked from the seed URL instead of the seed alone. */
  crawl?: boolean
  /**
   * Admin path globs (`*` wildcard) applied to discovered links — never to the
   * seed URL itself. A non-empty include list admits only matching paths; an
   * exclude match always wins.
   */
  includePaths?: string[]
  excludePaths?: string[]
  /** Pages ingested per source, capped at the ceiling regardless of input. */
  maxPages?: number
}

const sameGlobs = (a: string[], b: string[] = []) =>
  a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n')

/**
 * Whether a whole site added at `seedUrl` would read what `holder` already
 * reads: the same seed and filters, a website that follows links and has not
 * stopped at its page cap.
 */
function crawlsSameSite(
  holder: AssistantWebsite,
  seedUrl: string,
  input: Pick<AddWebSourceInput, 'includePaths' | 'excludePaths'>
): boolean {
  return (
    holder.mode === 'site' &&
    holder.seedUrl === seedUrl &&
    !holder.refreshOnly &&
    !holder.pageLimitReached &&
    sameGlobs(holder.includePaths, input.includePaths) &&
    sameGlobs(holder.excludePaths, input.excludePaths)
  )
}

/**
 * Add a website: read its address now and queue the rest. The address is read first, following up to
 * `MAX_REDIRECTS` redirects (each hop through the SSRF guard), and the
 * address it lands on is the website's seed: the crawl's host and path
 * filters apply where the content lives, and the list shows that address.
 * Throws `WebsiteReadError`, with the reason, when the address cannot be
 * read (the SSRF guard refuses a hop, an error status, not an HTML page with
 * extractable text); nothing is stored then.
 *
 * The seed page is stored before this returns. With `crawl` enabled the
 * rest of the site is read by a queued sync run (`assistant-website-sync`),
 * which follows the seed's same-origin links breadth-first up to the page
 * cap within the path filters; the website shows as syncing until it is done.
 * A crawl can take minutes, longer than a request may. An address another
 * website already holds stays with it, and a website that would hold no
 * page of its own is not kept (a crawl's run removes it if it finds none).
 * A single page is refused with `WebPageAlreadyAddedError`, naming its
 * holder, and so is a whole site that its holder already reads in full (same
 * seed and filters, not stopped at its page cap). Returns the seed's page.
 */
export async function addWebSourceFromUrl(input: AddWebSourceInput): Promise<AssistantWebSource> {
  let requested: string
  let requestedParams: string[]
  try {
    // The seed is one page like any link to it: its own page-selecting query
    // is kept; its fragment and trailing slash are not.
    requestedParams = seedQueryParams(input.url)
    requested = canonicalPageUrl(input.url, requestedParams)
  } catch {
    throw new ValidationError('VALIDATION_ERROR', 'URL is not valid')
  }
  const read = await readPage(requested, { redirects: 'any', keepParams: requestedParams })
  if (!read.ok) {
    log.info({ url: requested, reason: read.reason, err: read.error }, 'website not added')
    throw new WebsiteReadError(read.reason, read.error)
  }
  const seedUrl = canonicalPageUrl(read.page.fetchedUrl, seedQueryParams(read.page.fetchedUrl))
  const seed = { ...read.page, url: seedUrl }

  const requestedAt = new Date()
  const [site] = await db
    .insert(assistantWebsites)
    .values({
      seedUrl,
      mode: input.crawl ? 'site' : 'page',
      includePaths: input.crawl ? (input.includePaths ?? []) : [],
      excludePaths: input.crawl ? (input.excludePaths ?? []) : [],
      maxPages: input.crawl
        ? Math.min(input.maxPages ?? CRAWL_DEFAULT_MAX_PAGES, CRAWL_MAX_PAGES_CEILING)
        : 1,
      availableToAgent: input.availability.agent,
      availableToCopilot: input.availability.copilot,
      status: 'syncing',
      syncRequestedAt: requestedAt,
      createdById: input.createdById ?? null,
    })
    .returning({ id: assistantWebsites.id })

  const drop = () => db.delete(assistantWebsites).where(eq(assistantWebsites.id, site.id))
  let result: Awaited<ReturnType<typeof syncWebsite>>
  try {
    // The seed alone, inline; a whole site's crawl is queued below.
    result = await syncWebsite(site.id, requestedAt.toISOString(), { seed, followLinks: false })
  } catch (err) {
    await drop()
    throw err
  }
  if (result?.seedFailure) {
    await drop()
    throw result.seedFailure.error
  }
  const added = result?.added ?? 0
  if (result && !result.superseded) {
    if (input.crawl) {
      // The same site again, with nothing the holder's crawl would miss: its
      // crawl would find only pages the holder has.
      const holder = added === 0 ? (await pageHolder(seedUrl))?.site : null
      if (holder && crawlsSameSite(holder, seedUrl, input)) {
        await drop()
        throw await webPageAlreadyAdded(seedUrl)
      }
      await db.transaction((tx) => claimWebsiteSync(tx, site.id))
    } else if (added > 0) await finishWebsiteSync(site.id, requestedAt, true)
    else {
      // The insert found the page already held: it stays with its holder.
      await drop()
      throw await webPageAlreadyAdded(seedUrl)
    }
  }

  const [seedPage] = await db
    .select()
    .from(assistantWebSources)
    .where(eq(assistantWebSources.url, seedUrl))
  if (!seedPage) throw new NotFoundError('NOT_FOUND', 'Web source not found')
  log.info({ website_id: site.id, url: seedUrl, pages: added }, 'website added')
  return seedPage
}

/** A web source as the admin list shows it: everything but the stored page text. */
export type WebSourceListItem = Omit<AssistantWebSource, 'content'>

/**
 * All web sources, enabled or not, newest first. The page text stays out:
 * the list never shows it, and a crawl of long pages would make it large.
 */
export async function listWebSources(): Promise<WebSourceListItem[]> {
  const { content: _content, ...columns } = getTableColumns(assistantWebSources)
  return db.select(columns).from(assistantWebSources).orderBy(desc(assistantWebSources.createdAt))
}

export async function setWebSourceEnabled(
  id: AssistantWebSourceId,
  enabled: boolean,
  authorize?: WebSourceAuthorizer
): Promise<AssistantWebSource> {
  const row = await withLockedWebSource(id, authorize, async (tx) => {
    const [updated] = await tx
      .update(assistantWebSources)
      .set({ enabled, updatedAt: new Date() })
      .where(eq(assistantWebSources.id, id))
      .returning()
    return updated
  })
  log.info({ id, enabled }, 'web source toggled')
  return row
}

/** Set which assistants may use a page. */
export async function setWebSourceAvailability(
  id: AssistantWebSourceId,
  availability: AssistantAvailability,
  authorize?: WebSourceAuthorizer
): Promise<AssistantWebSource> {
  const row = await withLockedWebSource(id, authorize, async (tx) => {
    const [updated] = await tx
      .update(assistantWebSources)
      .set({
        availableToAgent: availability.agent,
        availableToCopilot: availability.copilot,
        updatedAt: new Date(),
      })
      .where(eq(assistantWebSources.id, id))
      .returning()
    return updated
  })
  log.info({ id, ...availability }, 'web source availability set')
  return row
}

/** Delete a page. A page that is already gone is not an error. */
export async function deleteWebSource(
  id: AssistantWebSourceId,
  authorize?: WebSourceAuthorizer
): Promise<void> {
  try {
    await withLockedWebSource(id, authorize, (tx) =>
      tx.delete(assistantWebSources).where(eq(assistantWebSources.id, id))
    )
  } catch (err) {
    if (err instanceof NotFoundError) return
    throw err
  }
  log.info({ id }, 'web source deleted')
}

// ---------------------------------------------------------------- websites

/** A page that failed its last read, as a website's row menu lists it. */
export interface FailedWebPage {
  id: AssistantWebSourceId
  url: string
  reason: WebPageFailureReason
  failedAt: Date | null
}

/** One website as the Websites list shows it. */
export interface WebsiteListItem {
  /**
   * Null for the pages of a host stored before websites existed, until the
   * startup backfill gives them a website: shown, but not yet changeable.
   */
  id: AssistantWebsiteId | null
  key: string
  /** The host, with the seed's path unless it is a whole host of older pages. */
  label: string
  mode: AssistantWebsiteMode
  pageCount: number
  /**
   * The page cap, when a whole-site website's last crawl stopped at it with
   * links left unread. Null otherwise, and for a refresh-only website, which
   * never adds pages.
   */
  pageLimit: number | null
  failedPages: FailedWebPage[]
  lastSyncedAt: Date | null
  syncing: boolean
  /** Every assistant the website or any of its pages is on: what a change to it touches. */
  availability: AssistantAvailability
  createdAt: Date
}

/** All websites, newest first, with their page counts and failed pages. */
export async function listWebsites(): Promise<WebsiteListItem[]> {
  const w = assistantWebsites
  const p = assistantWebSources
  const [sites, counts, failed, loose, active] = await Promise.all([
    db.select().from(w),
    db
      .select({
        websiteId: p.websiteId,
        pages: sql<number>`count(*)::int`,
        agent: sql<boolean>`bool_or(${p.availableToAgent})`,
        copilot: sql<boolean>`bool_or(${p.availableToCopilot})`,
      })
      .from(p)
      .where(isNotNull(p.websiteId))
      .groupBy(p.websiteId),
    db
      .select({
        id: p.id,
        websiteId: p.websiteId,
        url: p.url,
        reason: p.failureReason,
        failedAt: p.failedAt,
      })
      .from(p)
      .where(isNotNull(p.failureReason))
      .orderBy(p.url),
    db
      .select({
        id: p.id,
        url: p.url,
        fetchedAt: p.fetchedAt,
        createdAt: p.createdAt,
        agent: p.availableToAgent,
        copilot: p.availableToCopilot,
      })
      .from(p)
      .where(isNull(p.websiteId)),
    websitesWithActiveSync(),
  ])
  const countOf = new Map(counts.map((c) => [c.websiteId, c]))
  const items: WebsiteListItem[] = sites.map((site) => {
    const c = countOf.get(site.id)
    const pageCount = c?.pages ?? 0
    return {
      id: site.id,
      key: site.id,
      label: websiteLabel(site),
      mode: site.mode,
      pageCount,
      pageLimit:
        site.mode === 'site' && !site.refreshOnly && site.pageLimitReached ? site.maxPages : null,
      failedPages: failed
        .filter((page) => page.websiteId === site.id)
        .map((page) => ({
          id: page.id,
          url: page.url,
          reason: page.reason!,
          failedAt: page.failedAt,
        })),
      lastSyncedAt: site.lastSyncedAt,
      syncing: syncInProgress(site, active),
      availability: {
        agent: site.availableToAgent || Boolean(c?.agent),
        copilot: site.availableToCopilot || Boolean(c?.copilot),
      },
      createdAt: site.createdAt,
    }
  })

  // Pages from before websites, by host, until the backfill reaches them.
  const byHost = new Map<string, typeof loose>()
  for (const page of loose) {
    const host = hostOf(page.url)
    byHost.set(host, [...(byHost.get(host) ?? []), page])
  }
  for (const [host, pages] of byHost) {
    const single = pages.length === 1
    items.push({
      id: null,
      key: `host:${host}`,
      label: single ? hostAndPath(pages[0].url) : host,
      mode: single ? 'page' : 'site',
      pageCount: pages.length,
      pageLimit: null,
      failedPages: [],
      lastSyncedAt: new Date(Math.max(...pages.map((page) => page.fetchedAt.getTime()))),
      syncing: false,
      availability: {
        agent: pages.some((page) => page.agent),
        copilot: pages.some((page) => page.copilot),
      },
      createdAt: new Date(Math.min(...pages.map((page) => page.createdAt.getTime()))),
    })
  }
  return items.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
}

/**
 * Run `work` on a website with its row locked, after `authorize` has seen
 * every assistant the website or any of its pages is on.
 */
async function withLockedWebsite<T>(
  id: AssistantWebsiteId,
  authorize: WebSourceAuthorizer | undefined,
  work: (tx: Transaction, current: AssistantAvailability) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) => {
    const [site] = await tx
      .select({
        availableToAgent: assistantWebsites.availableToAgent,
        availableToCopilot: assistantWebsites.availableToCopilot,
      })
      .from(assistantWebsites)
      .where(eq(assistantWebsites.id, id))
      .for('update')
    if (!site) throw new NotFoundError('NOT_FOUND', 'Website not found')
    const [pages] = await tx
      .select({
        agent: sql<boolean>`coalesce(bool_or(${assistantWebSources.availableToAgent}), false)`,
        copilot: sql<boolean>`coalesce(bool_or(${assistantWebSources.availableToCopilot}), false)`,
      })
      .from(assistantWebSources)
      .where(eq(assistantWebSources.websiteId, id))
    const current = {
      agent: site.availableToAgent || Boolean(pages?.agent),
      copilot: site.availableToCopilot || Boolean(pages?.copilot),
    }
    authorize?.(current)
    return work(tx, current)
  })
}

/**
 * Set who uses a website. Each side that differs from what the website shows
 * now is set on the website and on every page; a side left alone stays as
 * each page has it, so a Copilot-only page never lands on the Agent because a
 * sibling is on it.
 */
export async function setWebsiteAvailability(
  id: AssistantWebsiteId,
  availability: AssistantAvailability,
  authorize?: WebSourceAuthorizer
): Promise<void> {
  await withLockedWebsite(id, authorize, async (tx, current) => {
    const sides: { availableToAgent?: boolean; availableToCopilot?: boolean } = {}
    if (availability.agent !== current.agent) sides.availableToAgent = availability.agent
    if (availability.copilot !== current.copilot) sides.availableToCopilot = availability.copilot
    if (Object.keys(sides).length === 0) return
    const now = new Date()
    await tx
      .update(assistantWebsites)
      .set({ ...sides, updatedAt: now })
      .where(eq(assistantWebsites.id, id))
    await tx
      .update(assistantWebSources)
      .set({ ...sides, updatedAt: now })
      .where(eq(assistantWebSources.websiteId, id))
  })
  log.info({ website_id: id, ...availability }, 'website availability set')
}

/** Delete a website and its pages. A website already gone is not an error. */
export async function deleteWebsite(
  id: AssistantWebsiteId,
  authorize?: WebSourceAuthorizer
): Promise<void> {
  try {
    await withLockedWebsite(id, authorize, (tx) =>
      tx.delete(assistantWebsites).where(eq(assistantWebsites.id, id))
    )
  } catch (err) {
    if (err instanceof NotFoundError) return
    throw err
  }
  log.info({ website_id: id }, 'website deleted')
}

/** Sync now: queue a sync of the website unless one is in progress. */
export async function requestWebsiteSync(
  id: AssistantWebsiteId,
  authorize?: WebSourceAuthorizer
): Promise<{ queued: boolean }> {
  const at = await withLockedWebsite(id, authorize, (tx) => claimWebsiteSync(tx, id))
  log.info({ website_id: id, queued: at !== null }, 'website sync asked for')
  return { queued: at !== null }
}
