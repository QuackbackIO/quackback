/**
 * The languages settings area: read from the settings row, and written inside
 * the settings registry's transaction as the Languages page writes it.
 */
import type { Transaction } from '@/lib/server/db'
import { glossaryTerms } from '@/lib/shared/glossary'
import { languagesPatchSchema, type LanguagesPatch } from '@/lib/shared/languages-settings'
import type { SettingsRecord } from './settings.helpers'
import {
  automaticTranslationsOf,
  parseHelpCenterConfig,
  supportedLanguagesOf,
} from './settings.languages'
import { writeLanguages } from './supported-languages.write'

export function languagesAreaValues(row: SettingsRecord): Record<string, unknown> {
  const { locales, autoTranslate } = parseHelpCenterConfig(row)
  const { defaultLanguage, extra } = supportedLanguagesOf(row)
  const automatic = automaticTranslationsOf(row)
  return {
    defaultLanguage,
    extraLanguages: extra,
    pageLabels: extra.map((language) => ({
      language,
      homepageTitle: locales.chrome[language]?.homepageTitle ?? '',
      homepageDescription: locales.chrome[language]?.homepageDescription ?? '',
      searchPlaceholder: locales.chrome[language]?.searchPlaceholder ?? '',
    })),
    translateArticles: automatic.articles,
    translateChangelog: automatic.changelog,
    translatePosts: automatic.posts,
    translateConversations: automatic.conversations,
    glossary: glossaryTerms(autoTranslate),
  }
}

/** Write a languages patch inside the registry's transaction. */
export function writeLanguagesArea(tx: Transaction, input: LanguagesPatch): Promise<void> {
  return writeLanguages(tx, languagesPatchSchema.parse(input))
}
