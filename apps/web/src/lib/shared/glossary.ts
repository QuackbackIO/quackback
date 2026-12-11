/** The glossary, between how it is stored and how people edit it. */
import { SUPPORTED_LOCALES, type SupportedLocale } from '@/lib/shared/i18n'
import type { GlossaryTerm } from '@/lib/shared/language-settings-view'

interface StoredGlossary {
  /** Never translated. */
  protectedTerms: string[]
  /** Translated one way, by language. */
  fixedTranslations?: Record<string, { term: string; translation: string }[]>
}

/** One entry per term. A term with a fixed translation is not also protected. */
export function glossaryTerms(stored: StoredGlossary): GlossaryTerm[] {
  const terms = new Map<string, GlossaryTerm>()
  const entryFor = (term: string) => {
    const key = term.toLowerCase()
    const entry = terms.get(key) ?? { term, translations: {} }
    terms.set(key, entry)
    return entry
  }
  for (const term of stored.protectedTerms) entryFor(term)
  for (const [language, entries] of Object.entries(stored.fixedTranslations ?? {})) {
    if (!(SUPPORTED_LOCALES as readonly string[]).includes(language)) continue
    for (const { term, translation } of entries) {
      entryFor(term).translations[language as SupportedLocale] = translation
    }
  }
  return [...terms.values()]
}

export function storedGlossary(terms: readonly GlossaryTerm[]): Required<StoredGlossary> {
  const protectedTerms: string[] = []
  const fixedTranslations: Required<StoredGlossary>['fixedTranslations'] = {}
  for (const { term, translations } of terms) {
    const entries = Object.entries(translations)
    if (entries.length === 0) protectedTerms.push(term)
    for (const [language, translation] of entries) {
      ;(fixedTranslations[language] ??= []).push({ term, translation })
    }
  }
  return { protectedTerms, fixedTranslations }
}
