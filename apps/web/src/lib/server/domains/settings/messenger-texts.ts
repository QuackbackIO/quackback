/**
 * The messenger's texts when the default language changes. The base texts are
 * in the default language, and every other language's are in `translations`.
 */
import type { WidgetContentTranslation, WidgetTranslations } from '@/lib/shared/widget/translations'
import type { WidgetConfig } from './settings.types'

const FIELDS = ['welcomeMessage', 'offlineMessage'] as const

function withText(
  translations: WidgetTranslations,
  language: string,
  field: keyof WidgetContentTranslation,
  text: string | undefined
): WidgetTranslations {
  const { [language]: current, ...others } = translations
  const { [field]: _replaced, ...rest } = current ?? {}
  const texts = text ? { ...rest, [field]: text } : rest
  return Object.keys(texts).length > 0 ? { ...others, [language]: texts } : others
}

/**
 * The widget config with `to` as the default language. Each text with a
 * version in `to` swaps with it. One without stays as it is, and is kept as
 * the version in `from` too.
 */
export function messengerTextsForDefaultLanguage(
  config: WidgetConfig,
  from: string,
  to: string
): WidgetConfig {
  if (from === to || !config.messenger) return config
  const messenger = { ...config.messenger }
  let translations = config.translations ?? {}
  for (const field of FIELDS) {
    const base = messenger[field]
    const own = translations[to]?.[field]
    messenger[field] = own ?? base
    translations = withText(translations, to, field, undefined)
    // A base text equal to its version in `to` was never written in `from`.
    if (base && base !== own) translations = withText(translations, from, field, base)
  }
  return { ...config, messenger, translations }
}
