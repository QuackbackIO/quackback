/**
 * Queueing the post language jobs (`post-language.jobs.ts`), which name a
 * post's language on the worker so readers of that language need no model
 * call. Kept apart from the jobs so the places that write posts can queue
 * them without loading the language detector.
 */
import type { PostId } from '@quackback/ids'
import { enqueueJob, type JobSqlExecutor } from '@/lib/server/jobs/job-queue'
import { getLanguageConfig } from '@/lib/server/domains/settings/settings.service'
import { logger } from '@/lib/server/logger'
import { translationsCanBeMade } from './post-translation.limits'

const log = logger.child({ component: 'post-language' })

export const POST_LANGUAGE_BACKFILL_QUEUE = 'post-language-backfill'
export const POST_LANGUAGE_NAME_QUEUE = 'post-language-name'
export const POST_LANGUAGE_ATTEMPTS = 3

/** Queues the walk over every unnamed post, inside the transaction that turns the setting on. */
export async function enqueuePostLanguageBackfill(executor?: JobSqlExecutor): Promise<void> {
  await enqueueJob({
    queue: POST_LANGUAGE_BACKFILL_QUEUE,
    maxAttempts: POST_LANGUAGE_ATTEMPTS,
    executor,
  })
}

/**
 * Whether post languages are worth naming now: the setting is on and the
 * workspace can make translations at all.
 */
export async function postLanguagesWanted(
  freshness: 'cached' | 'fresh' = 'cached'
): Promise<boolean> {
  if (!(await getLanguageConfig(freshness)).translatePosts) return false
  return translationsCanBeMade()
}

/**
 * After a post is written with new words: queue naming its language, when
 * post translation is on. Called after the write commits; a failure is
 * logged and never fails the write, since the reader's request still falls
 * back to the model.
 */
export async function queuePostLanguageNaming(postId: PostId): Promise<void> {
  try {
    if (!(await postLanguagesWanted())) return
    await enqueueJob({
      queue: POST_LANGUAGE_NAME_QUEUE,
      payload: { postId },
      maxAttempts: POST_LANGUAGE_ATTEMPTS,
    })
  } catch (err) {
    log.error({ err, post_id: postId }, 'queue post language naming failed')
  }
}

/**
 * After posts are written in bulk (an import): queue one walk over every
 * unnamed post, when post translation is on.
 */
export async function queuePostLanguageBackfill(): Promise<void> {
  try {
    if (!(await postLanguagesWanted())) return
    await enqueuePostLanguageBackfill()
  } catch (err) {
    log.error({ err }, 'queue post language backfill failed')
  }
}
