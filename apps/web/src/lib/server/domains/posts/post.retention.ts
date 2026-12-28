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

/**
 * Delete every post past its restore window, in batches, until none remain.
 * Batched because each post takes its whole thread with it, and one unbounded
 * delete would hold locks on tables the portal reads. A row somebody is
 * writing to is skipped and left for the next run.
 *
 * Deleting a post releases the posts merged into it, but that was not always
 * so. A post that others still point to is kept: removing it would leave them
 * merged into nothing, with no way to get them back.
 */
export async function purgeDeletedPosts(opts?: { batchSize?: number }): Promise<{
  deleted: number
}> {
  const batchSize = opts?.batchSize ?? 200
  const cutoff = postRestoreCutoff().toISOString()

  let deleted = 0
  for (;;) {
    const result = await db.execute(sql`
      DELETE FROM posts
      WHERE id IN (
        SELECT p.id FROM posts p
        WHERE p.deleted_at < ${cutoff}::timestamptz
          AND NOT EXISTS (SELECT 1 FROM posts merged WHERE merged.canonical_post_id = p.id)
        LIMIT ${batchSize}
        FOR UPDATE OF p SKIP LOCKED
      )
      RETURNING id
    `)
    const batch = getExecuteRows(result).length
    deleted += batch
    if (batch < batchSize) break
  }

  if (deleted > 0) log.info({ deleted }, 'deleted posts removed for good')
  return { deleted }
}

export async function runPostRetention(): Promise<void> {
  await purgeDeletedPosts()
}
