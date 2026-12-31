/**
 * What happens to a deleted post: it can be restored for 30 days, then the
 * daily `post-retention` job removes it for good. The delete dialog tells
 * people exactly that, so the restore check, the inbox's list of deleted posts
 * and the job all take the window from here.
 *
 * Postgres removes what hangs off the post with it: comments, votes, earlier
 * versions, translations, links. Its uploaded files lose their owner, and
 * `file-retention`, which runs after this job, removes them from storage.
 */
import { db, sql } from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'post-retention' })

/** How long a deleted post can be restored. */
export const POST_RESTORE_DAYS = 30

/** A post deleted before this can no longer be restored. */
export function postRestoreCutoff(): Date {
  return new Date(Date.now() - POST_RESTORE_DAYS * 86_400_000)
}

/** How long a batch waits for a row somebody else is writing to. */
const LOCK_WAIT_MS = 5_000

/**
 * Delete every post past its restore window, in batches, until none remain.
 * Batched because each post takes its whole thread with it, and one unbounded
 * delete would hold locks on tables the portal reads. A post somebody is
 * writing to is skipped, and a batch stuck behind a vote or comment gives up
 * after a few seconds; either way the next run takes them.
 *
 * Two kinds of deleted post are kept:
 * - A post turned down in review. That sets `deleted_at` too, but nobody was
 *   told it would be deleted for good, and it needs no permission to delete.
 *   It is the only pending post with no record of who deleted it.
 * - A post that others are still merged into. Deleting a post releases them,
 *   but that was not always so, and removing it would leave them merged into
 *   nothing. If those posts expire too, a later batch takes the post.
 */
export async function purgeDeletedPosts(opts?: {
  batchSize?: number
  lockWaitMs?: number
}): Promise<{ deleted: number }> {
  const batchSize = opts?.batchSize ?? 200
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError('batchSize must be a whole number above 0')
  }
  const lockWait = `${opts?.lockWaitMs ?? LOCK_WAIT_MS}ms`
  const cutoff = postRestoreCutoff().toISOString()

  let deleted = 0
  for (;;) {
    const batch = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('lock_timeout', ${lockWait}, true)`)
      const result = await tx.execute(sql`
        WITH expired AS MATERIALIZED (
          SELECT p.id FROM posts p
          WHERE p.deleted_at < ${cutoff}::timestamptz
            AND NOT (p.moderation_state = 'pending' AND p.deleted_by_principal_id IS NULL)
            AND NOT EXISTS (SELECT 1 FROM posts merged WHERE merged.canonical_post_id = p.id)
          ORDER BY p.deleted_at, p.id
          LIMIT ${batchSize}
          FOR UPDATE OF p SKIP LOCKED
        )
        DELETE FROM posts USING expired WHERE posts.id = expired.id
        RETURNING posts.id
      `)
      return getExecuteRows(result).length
    })
    // Not "a short batch is the last one": this batch may have freed a post
    // that its own posts were merged into.
    if (batch === 0) break
    deleted += batch
  }

  if (deleted > 0) log.info({ deleted }, 'deleted posts removed for good')
  return { deleted }
}

export async function runPostRetention(): Promise<void> {
  await purgeDeletedPosts()
}
