/**
 * Feedback posts translated for readers of other languages, on demand and
 * kept.
 *
 * Nothing is translated when a post is written. The first reader in a
 * language who needs a post asks from their browser: a board list or roadmap
 * asks for titles (up to {@link MAX_TITLES_PER_CALL} per model call), the post
 * page for the title and body. The answer is kept in `post_translations`, one
 * row per post and language, so the next reader in that language costs a
 * read. A row whose `source_hash` no longer matches the post is stale and is
 * made again when next needed.
 *
 * Only posts the reader may see are read or sent to the model: the same
 * board, moderation, merge and delete rules as the public feed. A post's
 * language (`posts.content_language`) is set only by the post page's call,
 * which reads the whole post; a title alone is too short to name it for good.
 *
 * New translations stop, while kept ones still show, when any of these says
 * no: the setting, an AI model on the post translation dial, the AI
 * translation plan feature, the AI allowance, the per-workspace daily limit,
 * or the per-client rate limit.
 */
import type { PostId } from '@quackback/ids'
import {
  db,
  and,
  eq,
  inArray,
  isNull,
  sql,
  posts,
  boards,
  postTranslations,
  type TiptapContent,
} from '@/lib/server/db'
import { postViewFilter, type Actor } from '@/lib/server/policy'
import { contentJsonForClient } from '@/lib/server/content/storage-read-urls'
import { readsAsPageLanguage } from '@/lib/shared/content-language'
import {
  AiAllowanceExhaustedError,
  callTranslationModel,
  translationModelFor,
} from '@/lib/server/domains/ai/translate-call'
import { getLanguageConfig } from '@/lib/server/domains/settings/settings.service'
import { markdownToTiptapJson } from '@/lib/server/markdown-tiptap'
import { workspaceScopedKey } from '@/lib/server/workspaces/workspace-keyed'
import { logger } from '@/lib/server/logger'
import { newTranslationsAllowed } from './post-translation.limits'
import {
  BodyAnswerSchema,
  TitlesAnswerSchema,
  acceptBody,
  acceptTitles,
  buildBodyPrompt,
  buildTitlesPrompt,
  postSourceHash,
  preparePostBody,
} from './post-translation.prompt'

const log = logger.child({ component: 'post-translation' })

export const POST_TRANSLATION_PIPELINE_STEP = 'post_translation'
export const MAX_TITLES_PER_CALL = 30
/** The most posts one request may ask about: a page of a board list, with room. */
export const MAX_POSTS_PER_REQUEST = 50
/** Bodies longer than this (as Markdown) are not translated. */
export const MAX_BODY_CHARS = 8_000
/** The longest a reader waits for a translation before seeing the original. */
const CALL_DEADLINE_MS = 30_000

/**
 * Why no translation was made: `limit` (allowance, daily or client limit;
 * the reader may ask again later), `failed` (the call or its checks failed),
 * `too_long` (the body is over {@link MAX_BODY_CHARS}).
 */
export type PostTranslationUnavailable = 'limit' | 'failed' | 'too_long'

export type PostTranslationResult =
  | {
      postId: PostId
      status: 'translated'
      title: string
      /** The translated body; null on a title-only result. */
      contentJson: TiptapContent | null
      /** The language the post is written in, when known. */
      sourceLanguage: string | null
    }
  | { postId: PostId; status: 'same_language' }
  | { postId: PostId; status: 'unavailable'; reason: PostTranslationUnavailable }

export interface PostTranslationRequest {
  postIds: readonly PostId[]
  /** The reader's page language, resolved on the server. */
  locale: string
  actor: Actor
  /** The client's address, for the per-client limit; null skips it. */
  clientIp: string | null
}

interface VisiblePost {
  id: PostId
  title: string
  content: string
  contentJson: TiptapContent | null
  contentLanguage: string | null
}

/**
 * The posts among `ids` the actor may read in the public feed: published,
 * not deleted, not merged into another post, on a board that is not deleted
 * and that the actor's audience reaches.
 */
export async function loadTranslatablePosts(
  ids: readonly PostId[],
  actor: Actor
): Promise<VisiblePost[]> {
  if (ids.length === 0) return []
  return db
    .select({
      id: posts.id,
      title: posts.title,
      content: posts.content,
      contentJson: posts.contentJson,
      contentLanguage: posts.contentLanguage,
    })
    .from(posts)
    .innerJoin(boards, eq(posts.boardId, boards.id))
    .where(
      and(
        inArray(posts.id, [...ids]),
        postViewFilter(actor),
        eq(posts.moderationState, 'published'),
        isNull(posts.deletedAt),
        isNull(posts.canonicalPostId),
        isNull(boards.deletedAt)
      )
    )
}

async function readCache(postIds: readonly PostId[], locale: string) {
  if (postIds.length === 0) return new Map<PostId, typeof postTranslations.$inferSelect>()
  const rows = await db
    .select()
    .from(postTranslations)
    .where(and(inArray(postTranslations.postId, [...postIds]), eq(postTranslations.locale, locale)))
  return new Map(rows.map((row) => [row.postId, row]))
}

/** Whether the post's own language is known to be the reader's. */
function writtenInReaderLanguage(post: VisiblePost, locale: string): boolean {
  return post.contentLanguage !== null && readsAsPageLanguage(post.contentLanguage, locale)
}

/** One model call per post and language per process at a time; others wait for it. */
const inFlight = new Map<string, Promise<unknown>>()

async function once<T>(key: string, work: () => Promise<T>): Promise<T> {
  const scoped = workspaceScopedKey(`post-translation:${key}`)
  const running = inFlight.get(scoped) as Promise<T> | undefined
  if (running) return running
  const promise = work().finally(() => inFlight.delete(scoped))
  inFlight.set(scoped, promise)
  return promise
}

/** The setting, read once per request. */
async function translationOn(): Promise<boolean> {
  return (await getLanguageConfig()).translatePosts
}

/**
 * Titles for a list of posts in the reader's language. Posts the reader may
 * not see are left out; a post already in the reader's language comes back
 * as `same_language`.
 */
export async function translatePostTitles(
  request: PostTranslationRequest
): Promise<PostTranslationResult[]> {
  const ids = [...new Set(request.postIds)].slice(0, MAX_POSTS_PER_REQUEST)
  if (ids.length === 0 || !(await translationOn())) return []
  const locale = request.locale
  const visible = await loadTranslatablePosts(ids, request.actor)
  const results = new Map<PostId, PostTranslationResult>()
  const cache = await readCache(
    visible.map((p) => p.id),
    locale
  )

  const needed: VisiblePost[] = []
  for (const post of visible) {
    if (writtenInReaderLanguage(post, locale)) {
      results.set(post.id, { postId: post.id, status: 'same_language' })
      continue
    }
    const row = cache.get(post.id)
    if (row && row.sourceHash === postSourceHash(post)) {
      results.set(
        post.id,
        row.sameLanguage
          ? { postId: post.id, status: 'same_language' }
          : {
              postId: post.id,
              status: 'translated',
              title: row.title,
              contentJson: null,
              sourceLanguage: post.contentLanguage,
            }
      )
      continue
    }
    needed.push(post)
  }

  if (needed.length > 0) {
    const gate = await newTranslationsAllowed(needed.length, request.clientIp)
    if (gate === 'limit') {
      for (const post of needed) {
        results.set(post.id, { postId: post.id, status: 'unavailable', reason: 'limit' })
      }
    } else if (gate === 'open') {
      for (let i = 0; i < needed.length; i += MAX_TITLES_PER_CALL) {
        const chunk = needed.slice(i, i + MAX_TITLES_PER_CALL)
        const key = `titles:${locale}:${chunk.map((p) => p.id).join(',')}`
        const made = await once(key, () => translateTitleChunk(chunk, locale))
        for (const result of made) results.set(result.postId, result)
      }
    }
  }

  // In the order asked.
  return ids.flatMap((id) => {
    const result = results.get(id)
    return result ? [result] : []
  })
}

async function translateTitleChunk(
  chunk: readonly VisiblePost[],
  locale: string
): Promise<PostTranslationResult[]> {
  const { system, user } = buildTitlesPrompt({
    titles: chunk.map((p) => ({ id: p.id, title: p.title })),
    targetLocale: locale,
  })
  let answer
  try {
    answer = await callTranslationModel({
      feature: 'postTranslation',
      pipelineStep: POST_TRANSLATION_PIPELINE_STEP,
      label: 'post translation',
      allowance: 'stop',
      system,
      user,
      metadata: { kind: 'titles', count: chunk.length, targetLocale: locale },
      outputSchema: TitlesAnswerSchema,
      signal: AbortSignal.timeout(CALL_DEADLINE_MS),
    })
  } catch (err) {
    const reason = err instanceof AiAllowanceExhaustedError ? 'limit' : 'failed'
    if (reason === 'failed') log.warn({ err, locale }, 'post title translation failed')
    return chunk.map((p) => ({ postId: p.id, status: 'unavailable' as const, reason }))
  }
  if (!answer) return []

  const accepted = acceptTitles(
    chunk.map((p) => p.id),
    answer
  )
  const model = translationModelFor('postTranslation')
  const results: PostTranslationResult[] = []
  for (const post of chunk) {
    const title = accepted.get(post.id)
    if (!title) {
      results.push({ postId: post.id, status: 'unavailable', reason: 'failed' })
      continue
    }
    await db
      .insert(postTranslations)
      .values({
        postId: post.id,
        locale,
        title: title.title,
        sameLanguage: title.sameLanguage,
        sourceHash: postSourceHash(post),
        model,
      })
      .onConflictDoUpdate({
        target: [postTranslations.postId, postTranslations.locale],
        set: {
          title: title.title,
          content: null,
          contentJson: null,
          sameLanguage: title.sameLanguage,
          sourceHash: postSourceHash(post),
          model,
          updatedAt: new Date(),
        },
        // A fresh row made for the post page holds the body too: keep it.
        setWhere: sql`${postTranslations.sourceHash} <> excluded.source_hash OR ${postTranslations.content} IS NULL`,
      })
    results.push(
      title.sameLanguage
        ? { postId: post.id, status: 'same_language' }
        : {
            postId: post.id,
            status: 'translated',
            title: title.title,
            contentJson: null,
            sourceLanguage: post.contentLanguage,
          }
    )
  }
  return results
}

/**
 * The title and body of one post in the reader's language, or null when the
 * reader may not see it (or the setting is off).
 */
export async function translatePostBody(
  request: Omit<PostTranslationRequest, 'postIds'> & { postId: PostId }
): Promise<PostTranslationResult | null> {
  if (!(await translationOn())) return null
  const locale = request.locale
  const [post] = await loadTranslatablePosts([request.postId], request.actor)
  if (!post) return null
  if (writtenInReaderLanguage(post, locale)) return { postId: post.id, status: 'same_language' }

  const hash = postSourceHash(post)
  const row = (await readCache([post.id], locale)).get(post.id)
  // Only a row the post page made has read the body (`content` is set); a
  // list's verdict from the title alone never stands in for it.
  if (row && row.sourceHash === hash && row.content !== null) {
    return row.sameLanguage
      ? { postId: post.id, status: 'same_language' }
      : {
          postId: post.id,
          status: 'translated',
          title: row.title,
          contentJson: contentJsonForClient(row.contentJson),
          sourceLanguage: post.contentLanguage,
        }
  }
  if (post.content.length > MAX_BODY_CHARS) {
    return { postId: post.id, status: 'unavailable', reason: 'too_long' }
  }
  const gate = await newTranslationsAllowed(1, request.clientIp)
  if (gate === 'off') return null
  if (gate === 'limit') return { postId: post.id, status: 'unavailable', reason: 'limit' }
  return once(`body:${locale}:${post.id}`, () => translateBody(post, locale))
}

async function translateBody(post: VisiblePost, locale: string): Promise<PostTranslationResult> {
  const body = preparePostBody(post.contentJson ?? markdownToTiptapJson(post.content))
  const { system, user } = buildBodyPrompt({
    title: post.title,
    markdown: body.prepared.markdown,
    targetLocale: locale,
  })
  let answer
  try {
    answer = await callTranslationModel({
      feature: 'postTranslation',
      pipelineStep: POST_TRANSLATION_PIPELINE_STEP,
      label: 'post translation',
      allowance: 'stop',
      system,
      user,
      metadata: { kind: 'body', postId: post.id, targetLocale: locale },
      outputSchema: BodyAnswerSchema,
      signal: AbortSignal.timeout(CALL_DEADLINE_MS),
    })
  } catch (err) {
    if (err instanceof AiAllowanceExhaustedError) {
      return { postId: post.id, status: 'unavailable', reason: 'limit' }
    }
    log.warn({ err, post_id: post.id, locale }, 'post translation failed')
    return { postId: post.id, status: 'unavailable', reason: 'failed' }
  }
  if (!answer) return { postId: post.id, status: 'unavailable', reason: 'failed' }

  const accepted = acceptBody({ title: post.title, body }, answer)
  const sourceLanguage = accepted.sourceLanguage ?? 'und'
  // The post's language, unless it was edited while the call ran.
  await db
    .update(posts)
    .set({ contentLanguage: sourceLanguage })
    .where(and(eq(posts.id, post.id), eq(posts.title, post.title), eq(posts.content, post.content)))

  const sameLanguage =
    accepted.kind === 'same_language' || readsAsPageLanguage(sourceLanguage, locale)
  if (!sameLanguage && accepted.kind !== 'translated') {
    log.warn(
      { post_id: post.id, locale },
      'post translation failed its checks; showing the original'
    )
    return { postId: post.id, status: 'unavailable', reason: 'failed' }
  }
  const values =
    accepted.kind === 'translated' && !sameLanguage
      ? {
          title: accepted.title,
          content: accepted.content,
          contentJson: accepted.contentJson,
          sameLanguage: false,
        }
      : // An empty body marks a row the post page checked and found in the reader's language.
        { title: post.title, content: '', contentJson: null, sameLanguage: true }
  const row = {
    ...values,
    sourceHash: postSourceHash(post),
    model: translationModelFor('postTranslation'),
  }
  await db
    .insert(postTranslations)
    .values({ postId: post.id, locale, ...row })
    .onConflictDoUpdate({
      target: [postTranslations.postId, postTranslations.locale],
      set: { ...row, updatedAt: new Date() },
    })
  return values.sameLanguage
    ? { postId: post.id, status: 'same_language' }
    : {
        postId: post.id,
        status: 'translated',
        title: values.title,
        contentJson: contentJsonForClient(values.contentJson),
        sourceLanguage,
      }
}
