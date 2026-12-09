/**
 * A feedback post's language, named on this server without a model call.
 *
 * The detector (eld, its smallest database) is loaded on first use, so a
 * process that never translates posts never holds it. It names a language
 * only when the answer is clear: the detector calls its result reliable, the
 * text has enough letters to go on, and the best language scores clearly
 * above the next one. Anything less is left to the model, which reads the
 * whole post.
 *
 * Some answers are never trusted, because the detector cannot tell apart what
 * the product treats as different languages: Chinese (Simplified and
 * Traditional are translated between, and the detector names only "zh"), and
 * Malay (it has no Indonesian, so Indonesian text comes back as Malay).
 * Languages the product does not offer are not named either.
 */
import type { PostId } from '@quackback/ids'
import { db, and, eq, isNull, posts } from '@/lib/server/db'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { primaryLanguageSubtag } from '@/lib/shared/content-language'

/** Fewer letters than this (title and body together) is too little to go on. */
export const MIN_DETECTION_LETTERS = 20
/** How far the best language must score above the next one. */
export const MIN_SCORE_RATIO = 1.1
/** Only the start of a long body is read; it says as much as the rest. */
const MAX_DETECTION_CHARS = 2_000

/** The detector's codes that the product writes differently. */
const PRODUCT_CODE: Readonly<Record<string, string>> = { no: 'nb', tl: 'fil' }
const NEVER_TRUSTED = new Set(['zh', 'ms'])
const PRODUCT_LANGUAGES = new Set(
  SUPPORTED_LOCALES.map((locale) => primaryLanguageSubtag(locale) ?? locale)
)

type Detector = (typeof import('eld/extrasmall'))['eld']
let detector: Promise<Detector> | null = null

function loadDetector(): Promise<Detector> {
  detector ??= import('eld/extrasmall').then(({ eld }) => {
    // Web addresses and email addresses say nothing about the language.
    eld.enableTextCleanup(true)
    return eld
  })
  return detector
}

function letterCount(text: string): number {
  return text.match(/\p{L}/gu)?.length ?? 0
}

/**
 * The language a post is written in, as a bare product language code ("en",
 * "pt", "nb"), or null when the detector is not sure enough.
 */
export async function detectPostLanguage(post: {
  title: string
  content: string
}): Promise<string | null> {
  const text = `${post.title}\n${post.content}`.slice(0, MAX_DETECTION_CHARS)
  if (letterCount(text) < MIN_DETECTION_LETTERS) return null
  const result = (await loadDetector()).detect(text)
  if (!result.language || !result.isReliable()) return null
  const [best = 0, next = 0] = Object.values(result.getScores()).sort((a, b) => b - a)
  if (next > 0 && best / next < MIN_SCORE_RATIO) return null
  if (NEVER_TRUSTED.has(result.language)) return null
  const code = PRODUCT_CODE[result.language] ?? result.language
  return PRODUCT_LANGUAGES.has(code) ? code : null
}

/**
 * The post with its language named by the detector and kept on the post, when
 * it had none and the detector is sure. The language is kept only while the
 * post still has the words it was named from and no language yet.
 */
export async function nameLanguageLocally<
  T extends { id: PostId; title: string; content: string; contentLanguage: string | null },
>(post: T): Promise<T> {
  if (post.contentLanguage !== null) return post
  const language = await detectPostLanguage(post)
  if (!language) return post
  await db
    .update(posts)
    .set({ contentLanguage: language })
    .where(
      and(
        eq(posts.id, post.id),
        isNull(posts.contentLanguage),
        eq(posts.title, post.title),
        eq(posts.content, post.content)
      )
    )
  return { ...post, contentLanguage: language }
}
