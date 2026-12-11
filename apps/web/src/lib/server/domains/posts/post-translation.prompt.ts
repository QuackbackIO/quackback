/**
 * The pure half of feedback post translation: the prompts the model gets, the
 * answers it must give, and the checks an answer passes before a reader sees
 * it. Post text is written by visitors and the result is shown to other
 * visitors unreviewed, so it is wrapped as untrusted, and a body may not lose
 * code or links nor gain a link, image or web address.
 */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { TiptapContent } from '@/lib/server/db'
import { wrapUntrustedText } from '@/lib/server/domains/assistant/injection-guard'
import {
  prepareTranslationText,
  restoreTranslationText,
  type PreparedTranslationText,
} from '@/lib/server/translation/translation-text'
import { addedTargets, checkTranslation } from '@/lib/server/translation/translation-checks'
import {
  EMPTY_GLOSSARY,
  glossaryHashPart,
  glossaryPromptLines,
  type TranslationGlossary,
} from '@/lib/server/translation/glossary'
import { sameLanguage } from '@/lib/shared/content-language'

/** The longest translated title kept. Post titles are 200 characters; a translation may run longer. */
export const MAX_TRANSLATED_TITLE = 400

/** Stable for a post's words; changes when its title, its body or the glossary changes. */
export function postSourceHash(
  post: { title: string; content: string },
  glossary: TranslationGlossary = EMPTY_GLOSSARY
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        v: 1,
        title: post.title,
        content: post.content,
        glossary: glossaryHashPart(glossary),
      })
    )
    .digest('hex')
}

/**
 * A language tag the model named, as stored on `posts.content_language`: a
 * lowercased BCP-47 tag of a two or three letter language and optional
 * subtags, or 'und'. Anything else is null.
 */
export function normalizeContentLanguage(tag: string | null | undefined): string | null {
  if (!tag) return null
  const value = tag.trim().toLowerCase().replace(/_/g, '-')
  if (value.length > 35) return null
  return /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(value) ? value : null
}

function cleanTitle(title: string): string | null {
  const value = title.replace(/\s+/g, ' ').trim()
  if (!value || value.length > MAX_TRANSLATED_TITLE) return null
  return value
}

export function buildTitlesPrompt(input: {
  titles: Array<{ id: string; title: string }>
  targetLocale: string
  glossary?: TranslationGlossary
}): { system: string; user: string } {
  const system = `You translate the titles of feedback posts on a product's public feedback board.
Translate each title into the locale "${input.targetLocale}". Keep product names, code and
version numbers as written, and keep the tone of the original. When a title is already
written in that language, set "sameLanguage" to true and return the title unchanged.
Answer every id you were given, once.${glossaryPromptLines(input.glossary ?? EMPTY_GLOSSARY)}

Return strict JSON only:
{"titles": [{"id": "string", "sameLanguage": false, "title": "string"}]}

Example output:
{"titles": [{"id": "post_01", "sameLanguage": false, "title": "Mode sombre pour le tableau de bord"}]}`
  const user = wrapUntrustedText('Feedback post titles to translate', JSON.stringify(input.titles))
  return { system, user }
}

export const TitlesAnswerSchema = z.object({
  titles: z.array(z.object({ id: z.string(), sameLanguage: z.boolean(), title: z.string() })),
})
export type TitlesAnswer = z.infer<typeof TitlesAnswerSchema>

/** A title answer the cache may keep, by post id. Unknown or empty answers are dropped. */
export function acceptTitles(
  ids: readonly string[],
  answer: TitlesAnswer
): Map<string, { sameLanguage: boolean; title: string }> {
  const wanted = new Set(ids)
  const accepted = new Map<string, { sameLanguage: boolean; title: string }>()
  for (const item of answer.titles) {
    if (!wanted.has(item.id) || accepted.has(item.id)) continue
    const title = cleanTitle(item.title)
    if (!title) continue
    accepted.set(item.id, { sameLanguage: item.sameLanguage, title })
  }
  return accepted
}

export interface PreparedPostBody {
  source: TiptapContent
  prepared: PreparedTranslationText
}

export function preparePostBody(body: TiptapContent): PreparedPostBody {
  return { source: body, prepared: prepareTranslationText(body) }
}

export function buildBodyPrompt(input: {
  title: string
  markdown: string
  targetLocale: string
  glossary?: TranslationGlossary
}): {
  system: string
  user: string
} {
  const system = `You translate a feedback post on a product's public feedback board for a reader.
Translate its title and body into the locale "${input.targetLocale}". The body is Markdown:
preserve all formatting. Keep every token written like ⟦C0⟧, ⟦I0⟧, ⟦U0⟧, ⟦P0⟧ or ⟦N0⟧ exactly
as it is, once, in the matching place. Keep product names, code and version numbers as written.
Name the language the post is written in as a short BCP-47 tag ("de", "pt-BR"), or "und" if
you cannot tell. When the post is already written in the target language, set
"sameLanguage" to true and return the title and body unchanged.${glossaryPromptLines(input.glossary ?? EMPTY_GLOSSARY)}

Return strict JSON only:
{"sourceLanguage": "string", "sameLanguage": false, "title": "string", "body": "string"}

Example output:
{"sourceLanguage": "de", "sameLanguage": false, "title": "Mode sombre", "body": "Ce serait bien d'avoir un mode sombre."}`
  const user = wrapUntrustedText(
    'Feedback post to translate',
    JSON.stringify({ title: input.title, body: input.markdown })
  )
  return { system, user }
}

export const BodyAnswerSchema = z.object({
  sourceLanguage: z.string(),
  sameLanguage: z.boolean(),
  title: z.string(),
  body: z.string(),
})
export type BodyAnswer = z.infer<typeof BodyAnswerSchema>

export type AcceptedBody =
  | { kind: 'same_language'; sourceLanguage: string | null }
  | {
      kind: 'translated'
      sourceLanguage: string | null
      title: string
      content: string
      contentJson: TiptapContent
    }
  | { kind: 'rejected'; sourceLanguage: string | null }
  /** Called the post the reader's language while naming another: neither half is trusted. */
  | { kind: 'contradictory' }

/**
 * The answer as the cache keeps it. A translation is rejected when its title
 * is empty or too long, or its body loses code, links or tokens, or gains a
 * link, image or web address the post did not have. "Already in the reader's
 * language" stands only when the language the model named is the reader's
 * (same primary subtag); otherwise the answer is contradictory.
 */
export function acceptBody(
  post: { title: string; body: PreparedPostBody },
  answer: BodyAnswer,
  targetLocale: string
): AcceptedBody {
  const sourceLanguage = normalizeContentLanguage(answer.sourceLanguage)
  if (answer.sameLanguage) {
    return sameLanguage(sourceLanguage, targetLocale)
      ? { kind: 'same_language', sourceLanguage }
      : { kind: 'contradictory' }
  }
  const title = cleanTitle(answer.title)
  if (!title) return { kind: 'rejected', sourceLanguage }
  const restored = restoreTranslationText(answer.body, post.body.prepared)
  const check = checkTranslation({
    source: { title: post.title, body: post.body.source },
    result: { title, body: restored.contentJson },
  })
  if (!check.ok) return { kind: 'rejected', sourceLanguage }
  if (addedTargets(post.body.source, restored.contentJson).length > 0) {
    return { kind: 'rejected', sourceLanguage }
  }
  return {
    kind: 'translated',
    sourceLanguage,
    title,
    content: restored.markdown,
    contentJson: restored.contentJson,
  }
}
