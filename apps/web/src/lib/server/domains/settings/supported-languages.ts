/**
 * The supported languages: the one list everything that translates uses, and
 * the glossary every translation follows. Changing them is in
 * supported-languages.write.ts.
 */
import { sameLanguage } from '@/lib/shared/content-language'
import type { SupportedLocale } from '@/lib/shared/i18n'
import { glossaryTerms } from '@/lib/shared/glossary'
import type { GlossaryTerm } from '@/lib/shared/language-settings-view'
import { readSettingsRow, type SettingsFreshness } from './settings.helpers'
import { supportedLanguagesOf, type SupportedLanguages } from './settings.languages'
import { getHelpCenterConfig } from './settings.service'
import type { GlossaryTranslation } from './settings.types'

export type { SupportedLanguages } from './settings.languages'

export async function getSupportedLanguages(
  freshness: SettingsFreshness = 'cached'
): Promise<SupportedLanguages> {
  return supportedLanguagesOf(await readSettingsRow(freshness))
}

/**
 * The languages translated into now: the supported ones less those the plan
 * holds back (past its limit, after the grace).
 */
export async function getTranslatedLanguages(): Promise<SupportedLanguages> {
  const languages = await getSupportedLanguages()
  const { heldHelpCenterLocales } =
    await import('@/lib/server/domains/plan-limits/plan-limits.locales')
  const held = await heldHelpCenterLocales(languages.extra)
  if (held.length === 0) return languages
  return { ...languages, extra: languages.extra.filter((language) => !held.includes(language)) }
}

async function getGlossary(): Promise<GlossaryTerm[]> {
  return glossaryTerms((await getHelpCenterConfig()).autoTranslate)
}

/** Whether two languages are written the same way: not so for zh-cn and zh-tw. */
function sameScript(a: string, b: string): boolean {
  return new Intl.Locale(a).maximize().script === new Intl.Locale(b).maximize().script
}

/** What a translation into one language must follow. */
export interface TranslationGlossary {
  /** Kept exactly as written. */
  protectedTerms: string[]
  /** Translated exactly one way. */
  fixedTranslations: GlossaryTranslation[]
}

/**
 * The glossary for a translation into `locale`. A fixed translation in another
 * variant of the same language, in the same script, applies when there is none
 * in `locale` itself.
 */
export async function getTranslationGlossary(locale: string): Promise<TranslationGlossary> {
  const glossary: TranslationGlossary = { protectedTerms: [], fixedTranslations: [] }
  for (const { term, translations } of await getGlossary()) {
    const languages = Object.keys(translations) as SupportedLocale[]
    const match =
      languages.find((language) => language === locale) ??
      languages.find((language) => sameLanguage(language, locale) && sameScript(language, locale))
    if (languages.length === 0) glossary.protectedTerms.push(term)
    else if (match) glossary.fixedTranslations.push({ term, translation: translations[match]! })
  }
  return glossary
}
