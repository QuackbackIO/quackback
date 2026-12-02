/**
 * Reading a website's pages again: the sync behind adding a website, Sync now
 * and the weekly re-read (`./website-sync-jobs.ts`).
 *
 * One run, for one website:
 * - **Every page it has is read again.** A page whose title and text hash the
 *   same is only stamped; a changed page gets its new text, its passages cut
 *   again and their embedding queued under a revision unique to this run (a
 *   dedupe key is spent for good once used, and text can change back).
 * - **A page that fails keeps its last good text**, which retrieval keeps
 *   using, and records why and when. A page that answers 404 or 410 on two
 *   syncs in a row is removed. A run stamps each page it counts, so a retried
 *   run does not count a page twice.
 * - **New pages** are found by following same-origin links from the seed
 *   (whole-site websites only), within the path filters, while the website
 *   has fewer pages than its cap. A new page takes the website's availability
 *   as it stands when the page is written. A page another website already
 *   holds is left to that website. A stored page's availability is never
 *   changed by a sync.
 * - A website made from pages stored before websites existed
 *   (`refresh_only`) only re-reads its pages: its path filters are unknown,
 *   so it never follows links to pages nobody asked for.
 */
import {
  db,
  and,
  eq,
  assistantWebSources,
  assistantWebsites,
  type AssistantWebsite,
} from '@/lib/server/db'
import type { AssistantWebSourceId, AssistantWebsiteId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { enqueueKnowledgeEmbed, writeKnowledgeChunks } from './knowledge-chunks.service'
import {
  extractLinks,
  matchesPathFilters,
  pageContentHash,
  readPage,
  type FetchedPage,
  type PageFetchResult,
} from './web-page-fetch'

const log = logger.child({ component: 'assistant-website-sync' })

/** Syncs in a row a page must answer 404/410 before it is removed. */
export const MISSING_SYNCS_BEFORE_REMOVAL = 2

export interface WebsiteSyncResult {
  added: number
  updated: number
  unchanged: number
  failed: number
  removed: number
  /** Set when the seed address could not be read and is not a stored page. */
  seedFailure: Extract<PageFetchResult, { ok: false }> | null
}

interface StoredPage {
  id: AssistantWebSourceId
  url: string
  contentHash: string | null
}

/** The revision an embed job of a page's passages is queued under: its text and the run. */
function embedRevision(hash: string, runId: string): string {
  return `${hash.slice(0, 16)}:${runId}`
}

/**
 * Read one stored page again and apply the outcome. Returns the page's HTML
 * when it was read (for link discovery), else null.
 */
async function refreshPage(
  page: StoredPage,
  runId: string,
  result: WebsiteSyncResult
): Promise<string | null> {
  const read = await readPage(page.url)
  const w = assistantWebSources
  const now = new Date()

  if (read.ok) {
    const fetched = read.page
    const hash = pageContentHash(fetched)
    const changed = await db.transaction(async (tx) => {
      const [current] = await tx
        .select({ contentHash: w.contentHash, title: w.title, content: w.content })
        .from(w)
        .where(eq(w.id, page.id))
        .for('update')
      if (!current) return null // deleted meanwhile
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
      const parent = { kind: 'webpage', id: page.id } as const
      await writeKnowledgeChunks(tx, parent, fetched.blocks)
      await enqueueKnowledgeEmbed(tx, parent, embedRevision(hash, runId))
      return true
    })
    if (changed === true) result.updated += 1
    else if (changed === false) result.unchanged += 1
    return fetched.html
  }

  const outcome = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ missingCount: w.missingCount, lastSyncRun: w.lastSyncRun })
      .from(w)
      .where(eq(w.id, page.id))
      .for('update')
    if (!current) return 'gone' as const
    // A retried run already counted this page.
    if (current.lastSyncRun === runId) return 'failed' as const
    const missingCount = read.reason === 'not_found' ? current.missingCount + 1 : 0
    if (missingCount >= MISSING_SYNCS_BEFORE_REMOVAL) {
      await tx.delete(w).where(eq(w.id, page.id))
      return 'removed' as const
    }
    await tx
      .update(w)
      .set({
        failureReason: read.reason,
        failedAt: now,
        missingCount,
        lastSyncRun: runId,
      })
      .where(eq(w.id, page.id))
    return 'failed' as const
  })
  if (outcome === 'removed') {
    result.removed += 1
    log.info({ id: page.id, url: page.url }, 'website page removed after answering not found twice')
  } else if (outcome === 'failed') {
    result.failed += 1
    log.warn({ id: page.id, url: page.url, reason: read.reason }, 'website page could not be read')
  }
  return null
}

/**
 * Store a page this website found. The website's availability is read under
 * its row lock in the same transaction, so a change an admin made during the
 * run is what the page gets. Returns false when another website (or a
 * concurrent run) already holds the address, or the website is gone.
 */
async function storeNewPage(
  websiteId: AssistantWebsiteId,
  fetched: FetchedPage,
  fallbackTitle: string,
  runId: string
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [site] = await tx
      .select({
        availableToAgent: assistantWebsites.availableToAgent,
        availableToCopilot: assistantWebsites.availableToCopilot,
        createdById: assistantWebsites.createdById,
      })
      .from(assistantWebsites)
      .where(eq(assistantWebsites.id, websiteId))
      .for('share')
    if (!site) return false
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
 * Read a website again. `runId` names this run (the instant it was asked
 * for): a retry of the same run passes the same one. Returns null when the
 * website is gone.
 */
export async function syncWebsite(
  websiteId: AssistantWebsiteId,
  runId: string
): Promise<WebsiteSyncResult | null> {
  const [site] = await db
    .select()
    .from(assistantWebsites)
    .where(eq(assistantWebsites.id, websiteId))
  if (!site) return null
  return runSync(site, runId)
}

async function runSync(site: AssistantWebsite, runId: string): Promise<WebsiteSyncResult> {
  const result: WebsiteSyncResult = {
    added: 0,
    updated: 0,
    unchanged: 0,
    failed: 0,
    removed: 0,
    seedFailure: null,
  }
  const stored = await db
    .select({
      id: assistantWebSources.id,
      url: assistantWebSources.url,
      contentHash: assistantWebSources.contentHash,
    })
    .from(assistantWebSources)
    .where(eq(assistantWebSources.websiteId, site.id))
  const byUrl = new Map(stored.map((page) => [page.url, page]))
  const visited = new Set<string>()

  let seed: URL | null = null
  try {
    seed = new URL(site.seedUrl)
  } catch {
    seed = null
  }
  const follow = site.mode === 'site' && !site.refreshOnly && seed !== null
  let pageCount = stored.length
  // Bounds the reads spent on addresses that turn out unreadable.
  let newReadsLeft = site.maxPages * 2

  const queue = site.refreshOnly ? [] : [site.seedUrl]
  const queued = new Set(queue)
  while (queue.length > 0) {
    const url = queue.shift()!
    const existing = byUrl.get(url)
    let html: string | null = null
    if (existing) {
      visited.add(url)
      html = await refreshPage(existing, runId, result)
    } else {
      if (pageCount >= site.maxPages || newReadsLeft <= 0) continue
      newReadsLeft -= 1
      const read = await readPage(url)
      if (!read.ok) {
        if (url === site.seedUrl) result.seedFailure = read
        continue
      }
      if (await storeNewPage(site.id, read.page, seed?.hostname ?? url, runId)) {
        pageCount += 1
        result.added += 1
      }
      html = read.page.html
    }
    if (!follow || !html || !seed) continue
    for (const link of extractLinks(html, url)) {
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
    if (!visited.has(page.url)) await refreshPage(page, runId, result)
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

/** A run of a website is over: it is idle again, synced now. Only the run that is current finishes it. */
export async function finishWebsiteSync(
  websiteId: AssistantWebsiteId,
  requestedAt: Date,
  synced: boolean
): Promise<void> {
  const now = new Date()
  await db
    .update(assistantWebsites)
    .set({
      status: 'idle',
      ...(synced ? { lastSyncedAt: now } : {}),
      updatedAt: now,
    })
    .where(
      and(eq(assistantWebsites.id, websiteId), eq(assistantWebsites.syncRequestedAt, requestedAt))
    )
}
