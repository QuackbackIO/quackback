import { normalizeLocale } from './i18n'
import { LOCALE_ENGLISH_NAMES } from './languages'

/** A language's English name; English for one the product does not have. */
export function englishLanguageName(locale: string | null | undefined): string {
  return LOCALE_ENGLISH_NAMES[(locale ? normalizeLocale(locale) : null) ?? 'en']
}
