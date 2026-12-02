/**
 * Scheduling website syncs (`./website-sync.ts`).
 *
 * - `assistant-website-sync` runs one sync of one website. Sync now and the
 *   weekly sweep both queue it, each under a key unique to the run it asks
 *   for (the instant it was asked), so a website can be synced again and
 *   again. Asking marks the website `syncing`; the run, or its final failure,
 *   puts it back to idle. A request older than `STALE_SYNC_MS` no longer
 *   blocks a new one, so a run lost to a crash cannot hold a website forever.
 * - `assistant-website-sync-sweep` runs hourly and asks for the websites
 *   last synced a week ago or more, a few per pass. Each website keeps the
 *   weekday and hour it was added (or last synced), so a workspace's
 *   websites spread over the week instead of all landing on one slot. Inert
 *   while nothing is due.
 */
import {
  db,
  and,
  asc,
  eq,
  isNull,
  lt,
  or,
  sql,
  assistantWebsites,
  type Transaction,
} from '@/lib/server/db'
import { isValidTypeId, type AssistantWebsiteId } from '@quackback/ids'
import { enqueueJob } from '@/lib/server/jobs/job-queue'
import type { JobHandler } from '@/lib/server/jobs/definitions'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { migrationAppliedIn } from '@/lib/server/fleet/schema-floor'
import { logger } from '@/lib/server/logger'
import { finishWebsiteSync, syncWebsite } from './website-sync'

const log = logger.child({ component: 'assistant-website-sync' })

export const WEBSITE_SYNC_QUEUE = 'assistant-website-sync'
export const WEBSITE_SYNC_MAX_ATTEMPTS = 2
export const WEBSITES_REQUIRE_MIGRATION = '0335_assistant_websites'

/** How often a website is read again. */
export const WEBSITE_SYNC_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000
/** A sync asked for this long ago and not finished no longer blocks the next. */
export const STALE_SYNC_MS = 2 * 60 * 60 * 1000
/** Websites one sweep pass asks for, per workspace; the next pass takes the rest. */
export const SWEEP_BATCH = 3

/** A website that is not in a sync, or whose sync request went stale. */
function notSyncing(now: Date) {
  return or(
    eq(assistantWebsites.status, 'idle'),
    isNull(assistantWebsites.syncRequestedAt),
    lt(assistantWebsites.syncRequestedAt, new Date(now.getTime() - STALE_SYNC_MS))
  )!
}

function due(now: Date) {
  return and(
    notSyncing(now),
    or(
      isNull(assistantWebsites.lastSyncedAt),
      lt(assistantWebsites.lastSyncedAt, new Date(now.getTime() - WEBSITE_SYNC_INTERVAL_MS))
    )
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

/** Whether any website is due; false before this workspace has websites at all. */
export async function hasWebsitesDue(now = new Date()): Promise<boolean> {
  if (!(await migrationAppliedIn(db, WEBSITES_REQUIRE_MIGRATION))) return false
  const [row] = await db
    .select({ id: assistantWebsites.id })
    .from(assistantWebsites)
    .where(due(now))
    .limit(1)
  return Boolean(row)
}

/** Ask for the websites due, oldest sync first, a few at a time. Returns how many were queued. */
export async function sweepWebsitesDue(now = new Date()): Promise<number> {
  const candidates = await db
    .select({ id: assistantWebsites.id })
    .from(assistantWebsites)
    .where(due(now))
    .orderBy(sql`${assistantWebsites.lastSyncedAt} ASC NULLS FIRST`, asc(assistantWebsites.id))
    .limit(SWEEP_BATCH)
  let queued = 0
  for (const { id } of candidates) {
    const at = await db.transaction((tx) => claimWebsiteSync(tx, id, now))
    if (at) queued += 1
  }
  if (queued > 0) log.info({ queued }, 'weekly website syncs queued')
  return queued
}

export const runWebsiteSyncSweep: JobHandler = async () => {
  await sweepWebsitesDue()
}
