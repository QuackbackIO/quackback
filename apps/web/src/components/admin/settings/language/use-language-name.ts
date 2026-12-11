import { useIntl } from 'react-intl'
import { languageNameDescriptor } from '@/lib/shared/languages'

/** Language names for the language settings, in the page's language. */
export function useLanguageNames(): {
  name: (locale: string) => string
} {
  const intl = useIntl()
  const name = (locale: string) => {
    const descriptor = languageNameDescriptor('admin.settings.language.name.', locale)
    return descriptor ? intl.formatMessage(descriptor) : locale
  }
  return { name }
}
