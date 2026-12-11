import { useIntl } from 'react-intl'
import { settingsLanguageName } from '@/lib/shared/languages'

/** Language names for the language settings, in the page's language. */
export function useLanguageNames(): {
  name: (locale: string) => string
} {
  const intl = useIntl()
  return { name: (locale) => settingsLanguageName(intl, locale) }
}
