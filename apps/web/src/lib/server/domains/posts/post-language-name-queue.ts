/**
 * The `post-language-name` job: name one feedback post's language after it is
 * created or its words are edited, on this server and with no model call
 * (`post-language.jobs.ts` holds the detection and the guarded write).
 *
 * Every collaborator is imported statically so `primeJobHandlers()` loads it
 * outside any workspace scope; the detector itself is loaded on first use.
 */
import type { PostId } from '@quackback/ids'
import { db, and, eq, isNull, posts } from '@/lib/server/db'
import type { JobHandler } from '@/lib/server/jobs/definitions'
import { namePostLanguages, unnamedPostColumns } from './post-language.jobs'
import { postLanguagesWanted } from './post-language.queue'

export const runPostLanguageName: JobHandler = async (job) => {
  const postId = job.payload.postId as PostId | undefined
  if (!postId || !(await postLanguagesWanted('fresh'))) return
  const batch = await db
    .select(unnamedPostColumns)
    .from(posts)
    .where(and(eq(posts.id, postId), isNull(posts.contentLanguage), isNull(posts.deletedAt)))
  await namePostLanguages(batch)
}
