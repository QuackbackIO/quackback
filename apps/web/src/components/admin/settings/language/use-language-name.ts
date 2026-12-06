import { useIntl } from 'react-intl'
import { LOCALE_NATIVE_NAMES, languageNameDescriptor } from '@/lib/shared/languages'
import type { SupportedLocale } from '@/lib/shared/i18n'

/**
 * Language names for the language settings: `name` in the page's language,
 * and `option`, the same followed by the language's own name ("German
 * (Deutsch)"), so a person can find a language they cannot read.
 */
export function useLanguageNames(): {
  name: (locale: string) => string
  option: (locale: string) => string
} {
  const intl = useIntl()
  const name = (locale: string) => {
    const descriptor = languageNameDescriptor('admin.settings.language.name.', locale)
    return descriptor ? intl.formatMessage(descriptor) : locale
  }
  const option = (locale: string) => {
    const nativeName = LOCALE_NATIVE_NAMES[locale as SupportedLocale]
    const own = name(locale)
    if (!nativeName || nativeName === own) return own
    return intl.formatMessage(
      { id: 'admin.settings.language.option', defaultMessage: '{name} ({nativeName})' },
      { name: own, nativeName }
    )
  }
  return { name, option }
}
