/**
 * Scheduling website syncs (`./website-sync.ts`).
 *
 * - `assistant-website-sync` runs one sync of one website. Sync now and the
 *   weekly sweep both queue it, each under a key unique to the run it asks
 *   for (the instant it was asked), so a website can be synced again and
 *   again. Asking marks the website `syncing`; the run, or its final failure,
 *   puts it back to idle.
 * - **A sync is in progress while its job is waiting or running**, however
 *   long the queue takes: a backlog never lets a second request replace the
 *   first, which would then do nothing and send the new one to the back of
 *   the queue. Adding a website reads its address inline, then queues the
 *   crawl like any other run.
 * - The weekly sweep that asks for websites due is `./website-sync-sweep.ts`.
 */
import {
  db,
  and,
  eq,
  isNull,
  sql,
  assistantWebSources,
  assistantWebsites,
  type Transaction,
} from '@/lib/server/db'
import { isValidTypeId, type AssistantWebsiteId } from '@quackback/ids'
import { enqueueJob } from '@/lib/server/jobs/job-queue'
import type { JobHandler } from '@/lib/server/jobs/definitions'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { logger } from '@/lib/server/logger'
import { syncWebsite } from './website-sync'
import { pageHolder, websiteLabel } from './web-page-holder'
import { recordWebsiteDrop } from './website-drop-notices'

const log = logger.child({ component: 'assistant-website-sync' })

export const WEBSITE_SYNC_QUEUE = 'assistant-website-sync'
export const WEBSITE_SYNC_MAX_ATTEMPTS = 2
export const WEBSITES_REQUIRE_MIGRATION = '0335_assistant_websites'

type Executor = typeof db | Transaction

/** The websites with a sync job waiting or running. */
export async function websitesWithActiveSync(executor: Executor = db): Promise<Set<string>> {
  const rows = (await executor.execute(sql`
    SELECT DISTINCT payload->>'websiteId' AS id FROM job_queue
    WHERE queue = ${WEBSITE_SYNC_QUEUE} AND status IN ('pending', 'running')
  `)) as unknown as Array<{ id: string | null }>
  return new Set(rows.flatMap((row) => (row.id ? [row.id] : [])))
}

/** Whether a website is in a sync: its job is waiting or running. */
export function syncInProgress(site: { id: string }, active: ReadonlySet<string>): boolean {
  return active.has(site.id)
}

/**
 * Mark a website as syncing and queue its run, in `tx`, unless a sync is
 * already in progress. The website's row lock makes two askers take turns.
 * Returns the run's instant, or null when one is in progress.
 */
export async function claimWebsiteSync(
  tx: Transaction,
  websiteId: AssistantWebsiteId,
  now = new Date()
): Promise<Date | null> {
  const [site] = await tx
    .select({ id: assistantWebsites.id })
    .from(assistantWebsites)
    .where(eq(assistantWebsites.id, websiteId))
    .for('update')
  if (!site) return null
  const [active] = (await tx.execute(sql`
    SELECT 1 AS hit FROM job_queue
    WHERE queue = ${WEBSITE_SYNC_QUEUE} AND status IN ('pending', 'running')
      AND payload->>'websiteId' = ${websiteId}
    LIMIT 1
  `)) as unknown as Array<{ hit: number }>
  if (syncInProgress(site, new Set(active ? [websiteId] : []))) return null
  await tx
    .update(assistantWebsites)
    .set({ status: 'syncing', syncRequestedAt: now })
    .where(eq(assistantWebsites.id, websiteId))
  await enqueueJob({
    queue: WEBSITE_SYNC_QUEUE,
    dedupeKey: `${websiteId}:${now.toISOString()}`,
    payload: { websiteId, runId: now.toISOString() },
    maxAttempts: WEBSITE_SYNC_MAX_ATTEMPTS,
    executor: tx,
  })
  return now
}

function parsePayload(
  job: ClaimedJob
): { websiteId: AssistantWebsiteId; requestedAt: Date } | null {
  const { websiteId, runId } = job.payload as { websiteId?: unknown; runId?: unknown }
  if (typeof websiteId !== 'string' || !isValidTypeId(websiteId, 'assistant_website')) return null
  if (typeof runId !== 'string') return null
  const requestedAt = new Date(runId)
  if (Number.isNaN(requestedAt.getTime())) return null
  return { websiteId: websiteId as AssistantWebsiteId, requestedAt }
}

/**
 * Remove a website its first run left with no page of its own: its address
 * belongs to another website and the crawl found nothing else. Only the run
 * that is current, and only before the website was ever synced. The removal
 * records a notice naming the website that holds the address, so the list
 * can say why it is gone. Returns true when it was removed.
 */
export async function dropEmptyNewWebsite(
  websiteId: AssistantWebsiteId,
  requestedAt: Date
): Promise<boolean> {
  const removed = await db.transaction(async (tx) => {
    const [site] = await tx
      .delete(assistantWebsites)
      .where(
        and(
          eq(assistantWebsites.id, websiteId),
          eq(assistantWebsites.syncRequestedAt, requestedAt),
          isNull(assistantWebsites.lastSyncedAt),
          sql`NOT EXISTS (SELECT 1 FROM ${assistantWebSources}
            WHERE ${assistantWebSources.websiteId} = ${assistantWebsites.id})`
        )
      )
      .returning({
        seedUrl: assistantWebsites.seedUrl,
        mode: assistantWebsites.mode,
        backfillKey: assistantWebsites.backfillKey,
      })
    if (!site) return false
    const holder = await pageHolder(site.seedUrl, tx)
    // Nobody holds the address any more: there is no one to name.
    if (holder) {
      await recordWebsiteDrop(
        {
          id: websiteId,
          site: websiteLabel(site),
          holder: holder.site ? websiteLabel(holder.site) : null,
        },
        tx
      )
    }
    return true
  })
  if (removed) log.info({ website_id: websiteId }, 'empty new website removed')
  return removed
}

/**
 * A run of a website is over: it is idle again, synced now. Only the run that
 * is current finishes it. `pageLimitReached` is the crawl's own finding, given
 * only by a run that followed links.
 */
export async function finishWebsiteSync(
  websiteId: AssistantWebsiteId,
  requestedAt: Date,
  synced: boolean,
  pageLimitReached?: boolean
): Promise<void> {
  const now = new Date()
  await db
    .update(assistantWebsites)
    .set({
      status: 'idle',
      ...(synced ? { lastSyncedAt: now } : {}),
      ...(pageLimitReached === undefined ? {} : { pageLimitReached }),
      updatedAt: now,
    })
    .where(
      and(eq(assistantWebsites.id, websiteId), eq(assistantWebsites.syncRequestedAt, requestedAt))
    )
}

/** The `assistant-website-sync` job: one run of one website. */
export const runWebsiteSyncJob: JobHandler = async (job) => {
  const parsed = parsePayload(job)
  if (!parsed) {
    log.warn({ payload: job.payload }, 'website sync job has no valid website')
    return
  }
  const { websiteId, requestedAt } = parsed
  // A newer request owns the website: this run writes nothing.
  const result = await syncWebsite(websiteId, requestedAt.toISOString())
  if (!result || result.superseded) return
  // A new website whose address another website holds, and whose crawl found nothing of its own.
  if (await dropEmptyNewWebsite(websiteId, requestedAt)) return
  await finishWebsiteSync(websiteId, requestedAt, true, result.pageLimitReached)
}

/**
 * A run that failed for good leaves the website idle, its last sync time
 * unchanged. The sweep waits a day before asking for it again
 * (`./website-sync-sweep.ts`), so a website that keeps failing never holds
 * up the others.
 */
export async function onWebsiteSyncFailure(
  job: ClaimedJob,
  _error: unknown,
  permanent: boolean
): Promise<void> {
  if (!permanent) return
  const parsed = parsePayload(job)
  if (parsed) await finishWebsiteSync(parsed.websiteId, parsed.requestedAt, false)
}
