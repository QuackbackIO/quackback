/**
 * The `assistant-website-sync-sweep` job: runs hourly and asks for the
 * websites last synced a week ago or more, a few per pass (each run is an
 * `assistant-website-sync` job, `./website-sync-jobs.ts`). Each website keeps
 * the weekday and hour it was added (or last synced), so a workspace's
 * websites spread over the week instead of all landing on one slot. Inert
 * while nothing is due.
 */
import { db, and, asc, isNull, lt, or, sql, assistantWebsites } from '@/lib/server/db'
import type { JobHandler } from '@/lib/server/jobs/definitions'
import { migrationAppliedIn } from '@/lib/server/fleet/schema-floor'
import { logger } from '@/lib/server/logger'
import { WEBSITES_REQUIRE_MIGRATION, claimWebsiteSync, notSyncing } from './website-sync-jobs'

const log = logger.child({ component: 'assistant-website-sync' })

/** How often a website is read again. */
export const WEBSITE_SYNC_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000
/** Websites one sweep pass asks for, per workspace; the next pass takes the rest. */
export const SWEEP_BATCH = 3

function due(now: Date) {
  return and(
    notSyncing(now),
    or(
      isNull(assistantWebsites.lastSyncedAt),
      lt(assistantWebsites.lastSyncedAt, new Date(now.getTime() - WEBSITE_SYNC_INTERVAL_MS))
    )
  )!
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
