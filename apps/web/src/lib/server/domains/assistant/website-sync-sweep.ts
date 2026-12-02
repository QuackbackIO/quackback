/**
 * The `assistant-website-sync-sweep` job: runs hourly and asks for the
 * websites last synced a week ago or more, a few per pass (each run is an
 * `assistant-website-sync` job, `./website-sync-jobs.ts`). Each website keeps
 * the weekday and hour it was added (or last synced), so a workspace's
 * websites spread over the week instead of all landing on one slot.
 *
 * A website the sweep (or Sync now) asked for in the last day is not asked
 * for again, synced or not: one whose run failed for good waits a day rather
 * than taking a place in every pass ahead of the websites behind it. Inert
 * while nothing is due.
 */
import { db, and, asc, isNull, lt, or, sql, assistantWebsites } from '@/lib/server/db'
import type { JobHandler } from '@/lib/server/jobs/definitions'
import { migrationAppliedIn } from '@/lib/server/fleet/schema-floor'
import { logger } from '@/lib/server/logger'
import {
  WEBSITES_REQUIRE_MIGRATION,
  claimWebsiteSync,
  syncInProgress,
  websitesWithActiveSync,
} from './website-sync-jobs'

const log = logger.child({ component: 'assistant-website-sync' })

/** How often a website is read again. */
export const WEBSITE_SYNC_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000
/** How long the sweep leaves a website it asked for (a failed run's back-off). */
export const SWEEP_RETRY_AFTER_MS = 24 * 60 * 60 * 1000
/** Websites one sweep pass asks for, per workspace; the next pass takes the rest. */
export const SWEEP_BATCH = 3

function due(now: Date) {
  return and(
    or(
      isNull(assistantWebsites.lastSyncedAt),
      lt(assistantWebsites.lastSyncedAt, new Date(now.getTime() - WEBSITE_SYNC_INTERVAL_MS))
    ),
    or(
      isNull(assistantWebsites.syncRequestedAt),
      lt(assistantWebsites.syncRequestedAt, new Date(now.getTime() - SWEEP_RETRY_AFTER_MS))
    )
  )!
}

/** The websites due and not in a sync, oldest sync first. */
async function dueWebsites(now: Date, limit: number) {
  const candidates = await db
    .select({
      id: assistantWebsites.id,
      status: assistantWebsites.status,
      syncRequestedAt: assistantWebsites.syncRequestedAt,
    })
    .from(assistantWebsites)
    .where(due(now))
    .orderBy(sql`${assistantWebsites.lastSyncedAt} ASC NULLS FIRST`, asc(assistantWebsites.id))
    .limit(limit * 4)
  if (candidates.length === 0) return []
  const active = await websitesWithActiveSync()
  return candidates.filter((site) => !syncInProgress(site, active, now)).slice(0, limit)
}

/** Whether any website is due; false before this workspace has websites at all. */
export async function hasWebsitesDue(now = new Date()): Promise<boolean> {
  if (!(await migrationAppliedIn(db, WEBSITES_REQUIRE_MIGRATION))) return false
  return (await dueWebsites(now, 1)).length > 0
}

/** Ask for the websites due, oldest sync first, a few at a time. Returns how many were queued. */
export async function sweepWebsitesDue(now = new Date()): Promise<number> {
  let queued = 0
  for (const { id } of await dueWebsites(now, SWEEP_BATCH)) {
    const at = await db.transaction((tx) => claimWebsiteSync(tx, id, now))
    if (at) queued += 1
  }
  if (queued > 0) log.info({ queued }, 'weekly website syncs queued')
  return queued
}

export const runWebsiteSyncSweep: JobHandler = async () => {
  await sweepWebsitesDue()
}
