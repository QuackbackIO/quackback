/**
 * "Translate with AI" for a changelog entry: an AI draft of one language the
 * entry has no version in yet. The draft waits for a person to review and
 * publish it; AI never publishes, and never replaces a person's version.
 *
 * The same text handling as the help center's AI translation: code, link and
 * image targets, placeholders and rich nodes are swapped for tokens before
 * the model sees the body (lib/server/translation/translation-text.ts), and
 * the result is checked (lib/server/translation/translation-checks.ts) with
 * the outcome stored beside the draft.
 */
import { z } from 'zod'
import type { ChangelogId } from '@quackback/ids'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import type { TiptapContent, TranslationCheckResult } from '@/lib/server/db'
import { markdownToTiptapJson, projectContentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import {
  AiAllowanceExhaustedError,
  callTranslationModel,
  translationModelFor,
} from '@/lib/server/domains/ai/translate-call'
import { isFeatureLive } from '@/lib/server/domains/plan-limits/plan-limits.service'
import {
  prepareTranslationText,
  restoreTranslationText,
} from '@/lib/server/translation/translation-text'
import { checkTranslation } from '@/lib/server/translation/translation-checks'
import {
  EMPTY_GLOSSARY,
  glossaryFor,
  glossaryPromptLines,
  type TranslationGlossary,
} from '@/lib/server/translation/glossary'
import { getSupportedLanguages } from '@/lib/server/domains/settings/supported-languages'
import { assertHelpCenterLocaleEditable } from '@/lib/server/domains/plan-limits/plan-limits.locales'
import { safeAiError } from '@/lib/server/domains/ai/safe-error'
import { logger } from '@/lib/server/logger'
import {
  changelogLanguagesFor,
  getChangelogSource,
  getChangelogTranslation,
  insertChangelogTranslationDraft,
  isOutdatedAiDraft,
  replaceAiDraft,
} from './changelog-translations.service'

const log = logger.child({ component: 'changelog-translate' })

/** The ai_usage_log pipeline step. */
export const CHANGELOG_TRANSLATE_PIPELINE_STEP = 'changelog_translate'

const ChangelogTranslationSchema = z.object({
  title: z.string(),
  content: z.string(),
})

/**
 * The chat messages for one entry and language. Pure, so the prompt's shape
 * (token rule, JSON contract) is testable without a model.
 */
export function buildChangelogTranslationPrompt(input: {
  title: string
  content: string
  locale: string
  glossary?: TranslationGlossary
}): { system: string; user: string } {
  const system = `You are a professional translator localizing product changelog entries.
Translate the given title and Markdown content into the locale "${input.locale}".
Preserve all Markdown formatting (headings, lists, links, code blocks) exactly -- translate
only the human-readable text, never code, URLs, or Markdown syntax. Translate link text and
image alt text. Keep every token written like ⟦C0⟧, ⟦I0⟧, ⟦U0⟧, ⟦P0⟧ or ⟦N0⟧ exactly as it
is, once, in the matching place. Keep product and feature names as written.${glossaryPromptLines(input.glossary ?? EMPTY_GLOSSARY)}

Return strict JSON only:
{
  "title": "string",
  "content": "string"
}

Example output:
{
  "title": "Mode sombre",
  "content": "Le **mode sombre** est disponible. Ouvrez *Paramètres* ⟦I0⟧."
}`
  const user = JSON.stringify({ title: input.title, content: input.content })
  return { system, user }
}

/** True when an AI draft can be made now: the plan has AI translation and a model is set up. */
export async function changelogTranslationAiAvailable(): Promise<boolean> {
  if (!translationModelFor('helpCenterTranslate')) return false
  return isFeatureLive('aiArticleTranslation')
}

/** What one "Translate with AI" did. */
export type ChangelogTranslateOutcome =
  | { kind: 'draft'; check: TranslationCheckResult }
  | { kind: 'paused'; resumeAt: Date }
  | { kind: 'exists' }

/**
 * Draft `locale` for an entry with AI. Refuses a language the entry does not
 * offer, and leaves one it has a version in; a version a person saves while
 * the call runs is kept and the draft dropped. With `refreshAiDraft`, an AI
 * draft nobody has changed is made again from the entry's newer text.
 */
export async function translateChangelogEntry(
  id: ChangelogId,
  locale: string,
  { refreshAiDraft = false } = {}
): Promise<ChangelogTranslateOutcome> {
  if (!(await changelogTranslationAiAvailable())) {
    throw new ValidationError(
      'AI_TRANSLATION_UNAVAILABLE',
      'AI translation is not available: it needs an AI model and the AI translation plan feature'
    )
  }
  await assertHelpCenterLocaleEditable(locale)
  const [source, languages, existing] = await Promise.all([
    getChangelogSource(id),
    getSupportedLanguages(),
    getChangelogTranslation(id, locale),
  ])
  if (!source) {
    throw new NotFoundError('CHANGELOG_NOT_FOUND', `Changelog entry with ID ${id} not found`)
  }
  if (!changelogLanguagesFor(languages, source.locale).includes(locale)) {
    throw new ValidationError(
      'CHANGELOG_LANGUAGE_NOT_OFFERED',
      `This entry does not offer ${locale}. Add it to the supported languages first.`
    )
  }
  const replaces =
    refreshAiDraft && existing && isOutdatedAiDraft(existing, source.revision) ? existing : null
  if (existing && !replaces) return { kind: 'exists' }

  const sourceBody: TiptapContent = source.contentJson ?? markdownToTiptapJson(source.text.content)
  const prepared = prepareTranslationText(sourceBody)
  const glossary = await glossaryFor(locale)
  const { system, user } = buildChangelogTranslationPrompt({
    title: source.text.title,
    content: prepared.markdown,
    locale,
    glossary,
  })

  let answer: z.infer<typeof ChangelogTranslationSchema> | null
  try {
    answer = await callTranslationModel({
      feature: 'helpCenterTranslate',
      pipelineStep: CHANGELOG_TRANSLATE_PIPELINE_STEP,
      label: 'changelog translation',
      allowance: 'stop',
      system,
      user,
      metadata: { changelogId: id, locale },
      outputSchema: ChangelogTranslationSchema,
    })
  } catch (err) {
    if (err instanceof AiAllowanceExhaustedError) {
      log.info({ changelog_id: id, locale }, 'changelog translation paused: AI allowance used up')
      return { kind: 'paused', resumeAt: err.resumeAt }
    }
    log.error(
      { ai_error: safeAiError(err), changelog_id: id, locale },
      'changelog translation failed'
    )
    throw new ValidationError('AI_TRANSLATION_FAILED', 'The AI translation failed. Try again.')
  }
  if (!answer || !answer.title.trim() || !answer.content.trim()) {
    log.error({ changelog_id: id, locale }, 'changelog translation: incomplete AI response')
    throw new ValidationError('AI_TRANSLATION_FAILED', 'The AI translation failed. Try again.')
  }

  const restored = restoreTranslationText(answer.content, prepared)
  const check = checkTranslation({
    source: { title: source.text.title, body: sourceBody },
    result: { title: answer.title, body: restored.contentJson },
    protectedTerms: glossary.protectedTerms,
  })
  const made = {
    locale,
    title: answer.title.trim().slice(0, 200),
    content: projectContentJsonToMarkdown(
      restored.contentJson,
      restored.markdown.replace(/⟦\s*N\s*\d+\s*⟧/g, '')
    ),
    contentJson: restored.contentJson,
    sourceRevision: source.revision,
    sourceText: source.text,
    checkResult: check,
  }
  const written = replaces
    ? await replaceAiDraft(replaces, made)
    : await insertChangelogTranslationDraft(id, made)
  if (!written) {
    log.info({ changelog_id: id, locale }, 'changelog translation dropped: a version exists')
    return { kind: 'exists' }
  }
  log.info({ changelog_id: id, locale, ok: check.ok }, 'changelog translation drafted')
  return { kind: 'draft', check }
}
