/**
 * The post language jobs: name a feedback post's language on this server,
 * with no model call, so readers of the post's own language never wait for
 * (or pay for) a call to learn it.
 *
 * - `post-language-name` names one post, queued after it is created or its
 *   words are edited (`post-language.queue.ts`).
 * - `post-language-backfill` names every post that has none, queued when the
 *   setting is turned on and after an import. It walks the posts by id in
 *   short batches, so a post the detector is not sure about stays unnamed
 *   without being read again, and it stops early when the setting is turned
 *   off. Running it twice changes nothing the first run named.
 *
 * Both do nothing while the setting is off or the workspace cannot make
 * translations, so the detector is never loaded for nothing. A language is
 * kept only while the post has no language yet and still has the words it
 * was named from, so an edit made meanwhile wins.
 *
 * Every collaborator is imported statically so `primeJobHandlers()` loads it
 * outside any workspace scope; the detector itself is loaded on first use.
 */
import { toUuid, type PostId } from '@quackback/ids'
import { db, and, asc, eq, gt, isNull, posts, sql } from '@/lib/server/db'
import type { JobHandler } from '@/lib/server/jobs/definitions'
import { logger } from '@/lib/server/logger'
import { detectPostLanguage } from './post-language.detect'
import { postLanguagesWanted } from './post-language.queue'

const log = logger.child({ component: 'post-language' })

/** Posts read per batch. */
export const POST_LANGUAGE_BATCH = 200

/** A fingerprint of a post's words, to keep a language only for the words it was named from. */
const wordsFingerprint = sql<string>`md5(${posts.title} || chr(1) || ${posts.content})`

interface UnnamedPost {
  id: PostId
  title: string
  content: string
  fingerprint: string
}

const unnamedPostColumns = {
  id: posts.id,
  title: posts.title,
  content: posts.content,
  fingerprint: wordsFingerprint,
}

/**
 * Names the posts the detector is sure of, in one write. Returns how many
 * were named.
 */
export async function namePostLanguages(batch: readonly UnnamedPost[]): Promise<number> {
  const named: Array<{ id: PostId; fingerprint: string; language: string }> = []
  for (const post of batch) {
    const language = await detectPostLanguage(post)
    if (language) named.push({ id: post.id, fingerprint: post.fingerprint, language })
  }
  if (named.length === 0) return 0
  const rows = sql.join(
    named.map((n) => sql`(${toUuid(n.id)}::uuid, ${n.fingerprint}, ${n.language})`),
    sql`, `
  )
  await db.execute(sql`
    UPDATE ${posts} SET content_language = v.language
    FROM (VALUES ${rows}) AS v(id, fingerprint, language)
    WHERE ${posts.id} = v.id
      AND ${posts.contentLanguage} IS NULL
      AND ${wordsFingerprint} = v.fingerprint
  `)
  return named.length
}

export const runPostLanguageName: JobHandler = async (job) => {
  const postId = job.payload.postId as PostId | undefined
  if (!postId || !(await postLanguagesWanted('fresh'))) return
  const batch = await db
    .select(unnamedPostColumns)
    .from(posts)
    .where(and(eq(posts.id, postId), isNull(posts.contentLanguage), isNull(posts.deletedAt)))
  await namePostLanguages(batch)
}

export const runPostLanguageBackfill: JobHandler = async () => {
  let after: PostId | null = null
  let read = 0
  let named = 0
  for (;;) {
    // Read fresh: the setting may have been turned on in another process
    // moments ago, and off again since.
    if (!(await postLanguagesWanted('fresh'))) break
    const batch: UnnamedPost[] = await db
      .select(unnamedPostColumns)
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
    named += await namePostLanguages(batch)
    read += batch.length
    if (batch.length < POST_LANGUAGE_BATCH) break
    after = batch[batch.length - 1]!.id
  }
  log.info({ read, named }, 'post languages named')
}
