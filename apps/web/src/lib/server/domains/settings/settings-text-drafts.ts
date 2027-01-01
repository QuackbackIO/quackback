/**
 * AI drafts of a workspace's short settings texts (the help center's homepage,
 * the messenger's greetings) in a supported language. A draft goes back to the
 * form it was asked for; nothing is saved here.
 */
import { z } from 'zod'
import { NotFoundError } from '@/lib/shared/errors'
import { languageOf } from '@/lib/shared/languages'
import {
  hasText,
  HELP_CENTER_TEXT_LIMITS,
  MESSENGER_TEXT_LIMITS,
  type SettingsTexts,
  type TextDraft,
  type TextLanguages,
} from '@/lib/shared/settings-texts'
import {
  AiAllowanceExhaustedError,
  callTranslationModel,
  translationModelFor,
} from '@/lib/server/domains/ai/translate-call'
import type { ChatFeature } from '@/lib/server/domains/ai/models'
import { isFeatureLive } from '@/lib/server/domains/plan-limits/plan-limits.service'
import {
  assertHelpCenterLocaleEditable,
  heldHelpCenterLocales,
} from '@/lib/server/domains/plan-limits/plan-limits.locales'
import { glossaryFor, glossaryPromptLines } from '@/lib/server/translation/glossary'
import { safeAiError } from '@/lib/server/domains/ai/safe-error'
import { logger } from '@/lib/server/logger'
import { getWidgetConfig } from './settings.widget'
import { getSupportedLanguages } from './supported-languages'

const log = logger.child({ component: 'settings-text-drafts' })

/** The ai_usage_log pipeline step. */
export const SETTINGS_TEXTS_PIPELINE_STEP = 'settings_texts_translate'

/** Which texts: each is on its own settings page, under its own permission. */
export type SettingsTextArea = 'help_center' | 'messenger'

const AREAS: Record<
  SettingsTextArea,
  { feature: ChatFeature; what: string; limits: Readonly<Record<string, number>> }
> = {
  help_center: {
    feature: 'helpCenterTranslate',
    what: 'the homepage of a help center',
    limits: HELP_CENTER_TEXT_LIMITS,
  },
  messenger: {
    feature: 'inboxTranslation',
    what: 'the greetings of a customer support chat',
    limits: MESSENGER_TEXT_LIMITS,
  },
}

/** Whether a draft of these texts can be made now. */
async function canDraft(area: SettingsTextArea): Promise<boolean> {
  if (!translationModelFor(AREAS[area].feature)) return false
  return area === 'messenger' || (await isFeatureLive('aiArticleTranslation'))
}

/** The languages the messenger has texts in, which visitors see whether or not they are supported. */
async function storedMessengerLanguages(): Promise<string[]> {
  const { translations = {} } = await getWidgetConfig()
  return Object.keys(translations).filter((language) => hasText({ ...translations[language] }))
}

/** The languages these texts are written in. */
export async function getTextLanguages(area: SettingsTextArea): Promise<TextLanguages> {
  const [{ defaultLanguage, extra }, stored, canTranslate] = await Promise.all([
    getSupportedLanguages(),
    area === 'messenger' ? storedMessengerLanguages() : [],
    canDraft(area),
  ])
  const held = area === 'help_center' ? await heldHelpCenterLocales(extra) : []
  const languages = new Set([...extra, ...stored])
  languages.delete(defaultLanguage)
  return { defaultLanguage, extra: [...languages], held, canTranslate }
}

/** `{{first_name}}` and the like, filled in when the text is shown. */
const placeholdersIn = (text: string): string[] => text.match(/\{\{[^{}]*\}\}/g) ?? []

/** The chat messages for one group of texts. Pure, so its shape is testable without a model. */
export function buildSettingsTextsPrompt(input: {
  what: string
  language: string
  texts: SettingsTexts
  /** The glossary's instructions; '' when there is none. */
  glossary: string
}): { system: string; user: string } {
  const keys = Object.keys(input.texts)
  const example = JSON.stringify(Object.fromEntries(keys.map((key) => [key, 'string'])), null, 2)
  const system = `You are a professional translator localizing the short texts on ${input.what}.
Translate each value into ${languageOf(input.language)?.english ?? input.language} (locale "${input.language}"),
worded the way a native speaker would greet a customer, and about as long as the original.
Keep anything written like {{first_name}} exactly as it is.${input.glossary}

Return strict JSON only, with the same keys:
${example}`
  return { system, user: JSON.stringify(input.texts) }
}

/** Draft `texts`, written in the default language, in `language`. */
export async function draftSettingsTexts(input: {
  area: SettingsTextArea
  language: string
  texts: SettingsTexts
}): Promise<TextDraft> {
  const { area, language } = input
  const { feature, what, limits } = AREAS[area]
  const texts = Object.fromEntries(
    Object.entries(input.texts).filter(([key, text]) => key in limits && text.trim() !== '')
  )
  const keys = Object.keys(texts)

  const { extra } = await getSupportedLanguages()
  if (!extra.includes(language)) {
    throw new NotFoundError('LANGUAGE_NOT_SUPPORTED', 'That language is not in the list')
  }
  if (area === 'help_center') await assertHelpCenterLocaleEditable(language)
  if (keys.length === 0 || !(await canDraft(area))) return { kind: 'failed' }

  const { system, user } = buildSettingsTextsPrompt({
    what,
    language,
    texts,
    glossary: glossaryPromptLines(await glossaryFor(language)),
  })
  let answer: SettingsTexts | null
  try {
    answer = await callTranslationModel({
      feature,
      pipelineStep: SETTINGS_TEXTS_PIPELINE_STEP,
      label: 'settings text translation',
      allowance: 'stop',
      system,
      user,
      metadata: { area, language },
      outputSchema: z.object(Object.fromEntries(keys.map((key) => [key, z.string()]))),
    })
  } catch (err) {
    if (err instanceof AiAllowanceExhaustedError) return { kind: 'paused' }
    log.error({ ai_error: safeAiError(err), area, language }, 'settings text translation failed')
    return { kind: 'failed' }
  }

  const draft: SettingsTexts = {}
  for (const key of keys) {
    const text = answer?.[key]?.trim() ?? ''
    if (!text || placeholdersIn(texts[key]).some((placeholder) => !text.includes(placeholder))) {
      log.error({ area, language, key }, 'settings text translation: unusable AI response')
      return { kind: 'failed' }
    }
    draft[key] = text.slice(0, limits[key])
  }
  return { kind: 'draft', texts: draft }
}
