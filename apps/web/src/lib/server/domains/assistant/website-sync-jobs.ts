/**
 * Scheduling website syncs (`./website-sync.ts`).
 *
 * - `assistant-website-sync` runs one sync of one website. Sync now and the
 *   weekly sweep both queue it, each under a key unique to the run it asks
 *   for (the instant it was asked), so a website can be synced again and
 *   again. Asking marks the website `syncing`; the run, or its final failure,
 *   puts it back to idle. A request older than `STALE_SYNC_MS` no longer
 *   blocks a new one, so a run lost to a crash cannot hold a website forever.
 * - The weekly sweep that asks for websites due is `./website-sync-sweep.ts`.
 */
import { db, and, eq, isNull, lt, or, assistantWebsites, type Transaction } from '@/lib/server/db'
import { isValidTypeId, type AssistantWebsiteId } from '@quackback/ids'
import { enqueueJob } from '@/lib/server/jobs/job-queue'
import type { JobHandler } from '@/lib/server/jobs/definitions'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { logger } from '@/lib/server/logger'
import { finishWebsiteSync, syncWebsite } from './website-sync'

const log = logger.child({ component: 'assistant-website-sync' })

export const WEBSITE_SYNC_QUEUE = 'assistant-website-sync'
export const WEBSITE_SYNC_MAX_ATTEMPTS = 2
export const WEBSITES_REQUIRE_MIGRATION = '0335_assistant_websites'

/** A sync asked for this long ago and not finished no longer blocks the next. */
export const STALE_SYNC_MS = 2 * 60 * 60 * 1000

/** A website that is not in a sync, or whose sync request went stale. */
export function notSyncing(now: Date) {
  return or(
    eq(assistantWebsites.status, 'idle'),
    isNull(assistantWebsites.syncRequestedAt),
    lt(assistantWebsites.syncRequestedAt, new Date(now.getTime() - STALE_SYNC_MS))
  )!
}

/**
 * Mark a website as syncing and queue its run, in `tx`, unless a sync is
 * already in progress. Returns the run's instant, or null when one is.
 */
export async function claimWebsiteSync(
  tx: Transaction,
  websiteId: AssistantWebsiteId,
  now = new Date()
): Promise<Date | null> {
  const [claimed] = await tx
    .update(assistantWebsites)
    .set({ status: 'syncing', syncRequestedAt: now })
    .where(and(eq(assistantWebsites.id, websiteId), notSyncing(now)))
    .returning({ id: assistantWebsites.id })
  if (!claimed) return null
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

/** The `assistant-website-sync` job: one run of one website. */
export const runWebsiteSyncJob: JobHandler = async (job) => {
  const parsed = parsePayload(job)
  if (!parsed) {
    log.warn({ payload: job.payload }, 'website sync job has no valid website')
    return
  }
  const { websiteId, requestedAt } = parsed
  // A newer request replaced this run (this one went stale): leave it to that one.
  const [site] = await db
    .select({ syncRequestedAt: assistantWebsites.syncRequestedAt })
    .from(assistantWebsites)
    .where(eq(assistantWebsites.id, websiteId))
  if (!site || site.syncRequestedAt?.getTime() !== requestedAt.getTime()) return
  await syncWebsite(websiteId, requestedAt.toISOString())
  await finishWebsiteSync(websiteId, requestedAt, true)
}

/** A run that failed for good leaves the website idle, its last sync time unchanged. */
export async function onWebsiteSyncFailure(
  job: ClaimedJob,
  _error: unknown,
  permanent: boolean
): Promise<void> {
  if (!permanent) return
  const parsed = parsePayload(job)
  if (parsed) await finishWebsiteSync(parsed.websiteId, parsed.requestedAt, false)
}
