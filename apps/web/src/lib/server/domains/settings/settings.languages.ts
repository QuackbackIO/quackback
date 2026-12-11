/**
 * The workspace's languages as the settings row stores them: the default
 * language and the automatic translation switches in `language_config`, and
 * the other supported languages in the help center config's `locales`.
 */
import { normalizeLocale, type SupportedLocale } from '@/lib/shared/i18n'
import type { AutomaticTranslationKind } from '@/lib/shared/language-settings-view'
import { parseJsonConfig, parseJsonOrNull, type SettingsRecord } from './settings.helpers'
import {
  DEFAULT_HELP_CENTER_CONFIG,
  DEFAULT_LANGUAGE_CONFIG,
  type HelpCenterConfig,
  type LanguageConfig,
} from './settings.types'

type LanguageColumns = Pick<SettingsRecord, 'languageConfig' | 'helpCenterConfig'>

/** The languages the workspace offers its customers. */
export interface SupportedLanguages {
  defaultLanguage: string
  /** The other languages, in the order they were added. */
  extra: string[]
}

/**
 * The language settings from the stored value. Without one, the default
 * language is the help center's, so a workspace that never set it keeps what
 * it has.
 */
export function parseLanguageConfig(
  raw: string | null,
  helpCenterDefault?: string | null
): LanguageConfig {
  const stored = parseJsonOrNull<Partial<LanguageConfig>>(raw) ?? {}
  return {
    mainLanguage:
      normalizeLocale(stored.mainLanguage ?? '') ??
      normalizeLocale(helpCenterDefault ?? '') ??
      DEFAULT_LANGUAGE_CONFIG.mainLanguage,
    translatePosts: stored.translatePosts === true,
    translateChangelog: stored.translateChangelog === true,
    translateConversations: stored.translateConversations === true,
  }
}

/** The changelog's own language list, which earlier builds stored. */
function storedChangelogLanguages(raw: string | null): SupportedLocale[] {
  const list = parseJsonOrNull<{ changelogLanguages?: unknown }>(raw)?.changelogLanguages
  if (!Array.isArray(list)) return []
  const languages = list.map((tag) => (typeof tag === 'string' ? normalizeLocale(tag) : null))
  return [...new Set(languages.filter((tag): tag is SupportedLocale => tag !== null))]
}

/**
 * The help center config, whose `locales.additional` is every supported
 * language but the default. A changelog language an earlier build stored
 * joins the end of the list; its help center pages stay closed to visitors.
 */
export function parseHelpCenterConfig(row: LanguageColumns): HelpCenterConfig {
  const config = parseJsonConfig(row.helpCenterConfig, DEFAULT_HELP_CENTER_CONFIG)
  const { locales } = config
  const { mainLanguage } = parseLanguageConfig(row.languageConfig, locales.default)
  const joining = storedChangelogLanguages(row.languageConfig).filter(
    (language) => language !== mainLanguage && !locales.additional.includes(language)
  )
  if (joining.length === 0) return config
  return {
    ...config,
    locales: {
      ...locales,
      additional: [...locales.additional, ...joining],
      open: locales.open ?? locales.additional,
    },
  }
}

export function supportedLanguagesOf(row: LanguageColumns): SupportedLanguages {
  const { locales } = parseHelpCenterConfig(row)
  return {
    defaultLanguage: parseLanguageConfig(row.languageConfig, locales.default).mainLanguage,
    extra: [...locales.additional],
  }
}

/**
 * The columns a help center write stores. `next` already lists the changelog
 * languages an earlier build stored, so their own list goes: a language
 * removed from `next` must not come back.
 */
export function helpCenterColumns(
  row: LanguageColumns,
  next: HelpCenterConfig
): { helpCenterConfig: string; languageConfig?: string } {
  const helpCenterConfig = JSON.stringify(next)
  if (storedChangelogLanguages(row.languageConfig).length === 0) return { helpCenterConfig }
  const language = parseLanguageConfig(row.languageConfig, next.locales.default)
  return { helpCenterConfig, languageConfig: JSON.stringify(language) }
}

/** Which automatic translations are on. */
export function automaticTranslationsOf(
  row: LanguageColumns
): Record<AutomaticTranslationKind, boolean> {
  const helpCenter = parseHelpCenterConfig(row)
  const language = parseLanguageConfig(row.languageConfig, helpCenter.locales.default)
  return {
    articles: helpCenter.autoTranslate.enabled,
    changelog: language.translateChangelog,
    posts: language.translatePosts,
    conversations: language.translateConversations,
  }
}
