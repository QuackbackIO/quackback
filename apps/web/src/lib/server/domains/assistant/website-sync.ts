/**
 * Reading a website's pages again: the sync behind adding a website, Sync now
 * and the weekly re-read (`./website-sync-jobs.ts`).
 *
 * One run, for one website:
 * - **Every page it has is read again.** A page whose title and text hash the
 *   same is only stamped (and its embedding queued again if a passage is still
 *   missing one); a changed page gets its new text, its passages cut again and
 *   their embedding queued under a revision unique to this run (a dedupe key
 *   is spent for good once used, and text can change back).
 * - **A page that fails keeps its last good text**, which retrieval keeps
 *   using, and records why and since when. A page that is gone (404/410, a
 *   permanent redirect to another page, now behind a sign-in) on two syncs at least a day
 *   apart is removed; one that keeps failing any other way is removed after
 *   four weeks. A run stamps each page it counts, so a retried run does not
 *   count a page twice. One page that cannot be read or stored never stops
 *   the run: it is recorded as failed and the run moves on.
 * - **New pages** are found by following same-origin links from the seed
 *   (whole-site websites only), within the path filters, while the website
 *   has fewer pages than its cap, counted when each page is written. A read
 *   follows a redirect only to the same page (a trailing slash added or
 *   dropped); a link that redirects anywhere else is not stored. A new
 *   page takes the website's availability as it stands when the page is
 *   written. A page another website already holds is left to that website. A
 *   stored page's availability is never changed by a sync.
 * - **One run at a time.** A run's id is the instant it was asked for, which
 *   the website stores (`sync_requested_at`). Every write checks it under the
 *   website's row lock, so a run that a newer one replaced stops at its next
 *   page instead of writing beside it.
 * - A website made from pages stored before websites existed
 *   (`refresh_only`) only re-reads its pages: its path filters are unknown,
 *   so it never follows links to pages nobody asked for.
 */
import {
  db,
  and,
  eq,
  isNull,
  sql,
  assistantKnowledgeChunks,
  assistantWebSources,
  assistantWebsites,
  type AssistantWebsite,
  type Transaction,
  type WebPageFailureReason,
} from '@/lib/server/db'
import type { AssistantWebSourceId, AssistantWebsiteId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { getEmbeddingModel } from '@/lib/server/domains/ai/models'
import { getOpenAI } from '@/lib/server/domains/ai/config'
import { enqueueKnowledgeEmbed, writeKnowledgeChunks } from './knowledge-chunks.service'
import {
  GONE_FAILURES,
  canonicalPageUrl,
  extractLinks,
  matchesPathFilters,
  pageContentHash,
  readPage,
  seedQueryParams,
  type FetchedPage,
  type PageFetchResult,
} from './web-page-fetch'

const log = logger.child({ component: 'assistant-website-sync' })

/**
 * The page cap a whole-site website is added with when none is given. An add
 * always writes its cap: the column's own default is the old 25, and websites
 * still at it are raised by `./websites-crawl-cap.backfill.ts`.
 */
export const CRAWL_DEFAULT_MAX_PAGES = 100

/** Syncs in a row a page must be gone on before it is removed. */
export const MISSING_SYNCS_BEFORE_REMOVAL = 2
/** How far apart the first and last of those must be: a deploy's brief 404 is not gone. */
export const MISSING_SPAN_BEFORE_REMOVAL_MS = 24 * 60 * 60 * 1000
/** How long a page may keep failing any other way before its stale text goes. */
export const FAILING_SPAN_BEFORE_REMOVAL_MS = 28 * 24 * 60 * 60 * 1000

export interface WebsiteSyncResult {
  added: number
  updated: number
  unchanged: number
  failed: number
  removed: number
  /** Set when the seed address could not be read and is not a stored page. */
  seedFailure: Extract<PageFetchResult, { ok: false }> | null
  /** A newer run replaced this one, which stopped writing. */
  superseded: boolean
  /** The crawl skipped a link it had not read because the website was full. */
  pageLimitReached: boolean
}

interface StoredPage {
  id: AssistantWebSourceId
  url: string
}

/** Thrown inside a page write when a newer run owns the website. */
class SyncSupersededError extends Error {
  constructor() {
    super('a newer sync of this website replaced this run')
    this.name = 'SyncSupersededError'
  }
}

/**
 * Lock the website row (`share` for a page update, `update` for a new page,
 * so cap counts serialize) and check this run still owns it. Returns the row.
 */
async function lockOwnRun(
  tx: Transaction,
  websiteId: AssistantWebsiteId,
  runId: string,
  mode: 'share' | 'update'
) {
  const [site] = await tx
    .select({
      syncRequestedAt: assistantWebsites.syncRequestedAt,
      availableToAgent: assistantWebsites.availableToAgent,
      availableToCopilot: assistantWebsites.availableToCopilot,
      createdById: assistantWebsites.createdById,
      maxPages: assistantWebsites.maxPages,
    })
    .from(assistantWebsites)
    .where(eq(assistantWebsites.id, websiteId))
    .for(mode)
  if (!site || site.syncRequestedAt?.toISOString() !== runId) throw new SyncSupersededError()
  return site
}

/** The revision an embed job of a page's passages is queued under: its text and the run. */
function embedRevision(hash: string, runId: string): string {
  return `${hash.slice(0, 16)}:${runId}`
}

function embeddingsConfigured(): boolean {
  return Boolean(getOpenAI() && getEmbeddingModel())
}

/** Apply a successful read to a stored page. Returns true when its text changed. */
async function applyRead(
  tx: Transaction,
  page: StoredPage,
  fetched: FetchedPage,
  runId: string
): Promise<boolean | null> {
  const w = assistantWebSources
  const now = new Date()
  const hash = pageContentHash(fetched)
  const [current] = await tx
    .select({ contentHash: w.contentHash, title: w.title, content: w.content })
    .from(w)
    .where(eq(w.id, page.id))
    .for('update')
  if (!current) return null // deleted meanwhile
  const parent = { kind: 'webpage', id: page.id } as const
  // A page stored before hashes existed is unchanged when its text is the same.
  const same =
    current.contentHash === hash ||
    (current.contentHash === null &&
      current.content === fetched.content &&
      (current.title === fetched.title || !fetched.title))
  const base = {
    contentHash: hash,
    fetchedAt: now,
    failureReason: null,
    failedAt: null,
    missingCount: 0,
    lastSyncRun: runId,
  }
  if (same) {
    await tx.update(w).set(base).where(eq(w.id, page.id))
    // Passages a provider outage left unembedded get another try.
    if (embeddingsConfigured()) {
      const [missing] = await tx
        .select({ id: assistantKnowledgeChunks.id })
        .from(assistantKnowledgeChunks)
        .where(
          and(
            eq(assistantKnowledgeChunks.webSourceId, page.id),
            isNull(assistantKnowledgeChunks.embedding)
          )
        )
        .limit(1)
      if (missing) await enqueueKnowledgeEmbed(tx, parent, embedRevision(hash, runId))
    }
    return false
  }
  await tx
    .update(w)
    .set({
      ...base,
      title: fetched.title || current.title,
      content: fetched.content,
      updatedAt: now,
    })
    .where(eq(w.id, page.id))
  await writeKnowledgeChunks(tx, parent, fetched.blocks)
  await enqueueKnowledgeEmbed(tx, parent, embedRevision(hash, runId))
  return true
}

/**
 * Apply a failed read to a stored page: record it (its last good text stays)
 * or remove it once it has been gone long enough.
 */
async function applyFailure(
  tx: Transaction,
  page: StoredPage,
  reason: WebPageFailureReason,
  runId: string
): Promise<'failed' | 'removed' | 'gone'> {
  const w = assistantWebSources
  const now = new Date()
  const [current] = await tx
    .select({
      missingCount: w.missingCount,
      lastSyncRun: w.lastSyncRun,
      failureReason: w.failureReason,
      failedAt: w.failedAt,
    })
    .from(w)
    .where(eq(w.id, page.id))
    .for('update')
  if (!current) return 'gone'
  // A retried run already counted this page.
  if (current.lastSyncRun === runId) return 'failed'

  const gone = GONE_FAILURES.has(reason)
  const wasGone = current.failureReason !== null && GONE_FAILURES.has(current.failureReason)
  const wasFailing = current.failureReason !== null && !wasGone
  // A run of failures of one kind keeps the time it began.
  const sameRun = gone ? wasGone : wasFailing
  const since = sameRun && current.failedAt ? current.failedAt : now
  const missingCount = gone ? (wasGone ? current.missingCount + 1 : 1) : 0
  const span = now.getTime() - since.getTime()

  const remove = gone
    ? missingCount >= MISSING_SYNCS_BEFORE_REMOVAL && span >= MISSING_SPAN_BEFORE_REMOVAL_MS
    : span >= FAILING_SPAN_BEFORE_REMOVAL_MS
  if (remove) {
    await tx.delete(w).where(eq(w.id, page.id))
    return 'removed'
  }
  await tx
    .update(w)
    .set({ failureReason: reason, failedAt: since, missingCount, lastSyncRun: runId })
    .where(eq(w.id, page.id))
  return 'failed'
}

/**
 * Read one stored page again and apply the outcome. Returns the page when it
 * was read (for link discovery), else null. A write that throws
 * (anything but a newer run taking over) is recorded as the page failing.
 */
async function refreshPage(
  websiteId: AssistantWebsiteId,
  page: StoredPage,
  runId: string,
  result: WebsiteSyncResult,
  keepParams: readonly string[]
): Promise<FetchedPage | null> {
  const read = await readPage(page.url, { keepParams })
  if (read.ok) {
    try {
      const changed = await db.transaction(async (tx) => {
        await lockOwnRun(tx, websiteId, runId, 'share')
        return applyRead(tx, page, read.page, runId)
      })
      if (changed === true) result.updated += 1
      else if (changed === false) result.unchanged += 1
      return read.page
    } catch (err) {
      if (err instanceof SyncSupersededError) throw err
      log.warn({ err, id: page.id, url: page.url }, 'website page could not be stored')
      await recordFailure(websiteId, page, 'error', runId, result)
      return null
    }
  }
  await recordFailure(websiteId, page, read.reason, runId, result)
  return null
}

async function recordFailure(
  websiteId: AssistantWebsiteId,
  page: StoredPage,
  reason: WebPageFailureReason,
  runId: string,
  result: WebsiteSyncResult
): Promise<void> {
  const outcome = await db.transaction(async (tx) => {
    await lockOwnRun(tx, websiteId, runId, 'share')
    return applyFailure(tx, page, reason, runId)
  })
  if (outcome === 'removed') {
    result.removed += 1
    log.info({ id: page.id, url: page.url, reason }, 'website page removed')
  } else if (outcome === 'failed') {
    result.failed += 1
    log.warn({ id: page.id, url: page.url, reason }, 'website page could not be read')
  }
}

/**
 * Store a page this website found. The website's availability and page count
 * are read under its row lock in the same transaction, so a change an admin
 * made during the run is what the page gets, and two writers cannot both take
 * the last place under the cap. Returns false when another website (or a
 * concurrent run) already holds the address, or the website is full.
 */
async function storeNewPage(
  websiteId: AssistantWebsiteId,
  fetched: FetchedPage,
  fallbackTitle: string,
  runId: string
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const site = await lockOwnRun(tx, websiteId, runId, 'update')
    const [{ pages }] = await tx
      .select({ pages: sql<number>`count(*)::int` })
      .from(assistantWebSources)
      .where(eq(assistantWebSources.websiteId, websiteId))
    if (pages >= site.maxPages) return false
    const hash = pageContentHash(fetched)
    const [row] = await tx
      .insert(assistantWebSources)
      .values({
        url: fetched.url,
        title: fetched.title || fallbackTitle,
        content: fetched.content,
        websiteId,
        contentHash: hash,
        lastSyncRun: runId,
        availableToAgent: site.availableToAgent,
        availableToCopilot: site.availableToCopilot,
        fetchedAt: new Date(),
        createdById: site.createdById,
      })
      .onConflictDoNothing({ target: assistantWebSources.url })
      .returning({ id: assistantWebSources.id })
    if (!row) return false
    const parent = { kind: 'webpage', id: row.id } as const
    await writeKnowledgeChunks(tx, parent, fetched.blocks)
    await enqueueKnowledgeEmbed(tx, parent, embedRevision(hash, runId))
    return true
  })
}

/**
 * Read a website again. `runId` names this run: the instant it was asked
 * for, as the website stores it (`sync_requested_at`). A retry of the same
 * run passes the same one. `seed` is the seed page already read, when adding
 * the website read it to find where its address leads, so it is not read
 * twice. `followLinks: false` stores the seed alone (adding a website, whose
 * crawl is queued). Returns null when the website is gone.
 */
export async function syncWebsite(
  websiteId: AssistantWebsiteId,
  runId: string,
  { seed: seedPage, followLinks = true }: { seed?: FetchedPage; followLinks?: boolean } = {}
): Promise<WebsiteSyncResult | null> {
  const [site] = await db
    .select()
    .from(assistantWebsites)
    .where(eq(assistantWebsites.id, websiteId))
  if (!site) return null
  const result: WebsiteSyncResult = {
    added: 0,
    updated: 0,
    unchanged: 0,
    failed: 0,
    removed: 0,
    seedFailure: null,
    superseded: false,
    pageLimitReached: false,
  }
  try {
    await runSync(site, runId, result, seedPage, followLinks)
  } catch (err) {
    if (!(err instanceof SyncSupersededError)) throw err
    result.superseded = true
    log.info({ website_id: site.id }, 'website sync replaced by a newer run')
  }
  log.info(
    {
      website_id: site.id,
      added: result.added,
      updated: result.updated,
      unchanged: result.unchanged,
      failed: result.failed,
      removed: result.removed,
    },
    'website synced'
  )
  return result
}

async function runSync(
  site: AssistantWebsite,
  runId: string,
  result: WebsiteSyncResult,
  seedPage: FetchedPage | undefined,
  followLinks: boolean
): Promise<void> {
  const stored = await db
    .select({ id: assistantWebSources.id, url: assistantWebSources.url })
    .from(assistantWebSources)
    .where(eq(assistantWebSources.websiteId, site.id))
  // The seed says which query parameters select a page; a seed without a
  // query keeps none.
  let keepParams: string[] = []
  try {
    keepParams = seedQueryParams(site.seedUrl)
  } catch {
    keepParams = []
  }
  const byUrl = new Map<string, StoredPage>()
  for (const page of stored) {
    try {
      byUrl.set(canonicalPageUrl(page.url, keepParams), page)
    } catch {
      byUrl.set(page.url, page)
    }
  }
  const visited = new Set<AssistantWebSourceId>()

  let seedUrl: string | null = null
  let seed: URL | null = null
  try {
    seedUrl = canonicalPageUrl(site.seedUrl, keepParams)
    seed = new URL(seedUrl)
  } catch {
    seedUrl = null
  }
  const follow = followLinks && site.mode === 'site' && !site.refreshOnly && seed !== null
  // Bounds the reads spent on addresses that turn out unreadable.
  let newReadsLeft = site.maxPages * 2
  let full = stored.length >= site.maxPages

  const queue = site.refreshOnly || !seedUrl ? [] : [seedUrl]
  const queued = new Set(queue)
  while (queue.length > 0) {
    const url = queue.shift()!
    const existing = byUrl.get(url)
    let read: FetchedPage | null = null
    if (existing) {
      if (visited.has(existing.id)) continue
      visited.add(existing.id)
      read = await refreshPage(site.id, existing, runId, result, keepParams)
    } else {
      if (full) result.pageLimitReached = true
      if (full || newReadsLeft <= 0) continue
      newReadsLeft -= 1
      const fetched =
        url === seedUrl && seedPage?.url === url
          ? { ok: true as const, page: seedPage }
          : await readPage(url, { keepParams })
      if (!fetched.ok) {
        if (url === seedUrl) result.seedFailure = fetched
        continue
      }
      try {
        if (await storeNewPage(site.id, fetched.page, seed?.hostname ?? url, runId)) {
          result.added += 1
        }
        // The write's own count is the cap's check; this only saves reads.
        if (stored.length + result.added >= site.maxPages) full = true
      } catch (err) {
        if (err instanceof SyncSupersededError) throw err
        log.warn({ err, url }, 'website page could not be stored')
        if (url === seedUrl) {
          result.seedFailure = {
            ok: false,
            reason: 'error',
            error: err instanceof Error ? err : new Error(String(err)),
          }
        }
        continue
      }
      read = fetched.page
    }
    if (!follow || !read || !seed) continue
    // Relative links resolve against where the page was read from (`/docs/`, not `/docs`).
    for (const link of extractLinks(read.html, read.fetchedUrl, keepParams)) {
      if (queued.has(link)) continue
      queued.add(link)
      const linkUrl = new URL(link)
      if (linkUrl.origin !== seed.origin) continue
      if (!matchesPathFilters(linkUrl.pathname, site.includePaths, site.excludePaths)) continue
      queue.push(link)
    }
  }

  // The pages the links no longer reach are still the website's: read them too.
  for (const page of stored) {
    if (!visited.has(page.id)) await refreshPage(site.id, page, runId, result, keepParams)
  }
}
