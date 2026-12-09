/**
 * The `post-language-backfill` job: when feedback post translation is turned
 * on, name the language of every post that has none, on this server, so
 * readers of a post's own language never wait for (or pay for) a model call
 * to learn it. No model is called.
 *
 * It walks the posts by id in short batches, so a post the detector is not
 * sure about stays unnamed without being read again. Running it twice changes
 * nothing the first run named. It stops early when the setting is turned off.
 *
 * Every collaborator is imported statically so `primeJobHandlers()` loads it
 * outside any workspace scope.
 */
import type { PostId } from '@quackback/ids'
import { db, and, asc, gt, isNull, posts } from '@/lib/server/db'
import { enqueueJob, type JobSqlExecutor } from '@/lib/server/jobs/job-queue'
import type { JobHandler } from '@/lib/server/jobs/definitions'
import { getLanguageConfig } from '@/lib/server/domains/settings/settings.service'
import { logger } from '@/lib/server/logger'
import { nameLanguageLocally } from './post-language.detect'

const log = logger.child({ component: 'post-language-backfill' })

export const POST_LANGUAGE_BACKFILL_QUEUE = 'post-language-backfill'
export const POST_LANGUAGE_BACKFILL_ATTEMPTS = 3
/** Posts read per batch. */
export const POST_LANGUAGE_BATCH = 200

/** Queues the walk, inside the transaction that turns the setting on. */
export async function enqueuePostLanguageBackfill(executor?: JobSqlExecutor): Promise<void> {
  await enqueueJob({
    queue: POST_LANGUAGE_BACKFILL_QUEUE,
    maxAttempts: POST_LANGUAGE_BACKFILL_ATTEMPTS,
    executor,
  })
}

export const runPostLanguageBackfill: JobHandler = async () => {
  let after: PostId | null = null
  let read = 0
  let named = 0
  for (;;) {
    if (!(await getLanguageConfig()).translatePosts) break
    const batch = await db
      .select({
        id: posts.id,
        title: posts.title,
        content: posts.content,
        contentLanguage: posts.contentLanguage,
      })
      .from(posts)
      .where(
        and(
          isNull(posts.contentLanguage),
          isNull(posts.deletedAt),
          after === null ? undefined : gt(posts.id, after)
        )
      )
      .orderBy(asc(posts.id))
      .limit(POST_LANGUAGE_BATCH)
    for (const post of batch) {
      const result = await nameLanguageLocally(post)
      if (result.contentLanguage !== null) named++
    }
    read += batch.length
    if (batch.length < POST_LANGUAGE_BATCH) break
    after = batch[batch.length - 1]!.id
  }
  log.info({ read, named }, 'post languages named')
}
