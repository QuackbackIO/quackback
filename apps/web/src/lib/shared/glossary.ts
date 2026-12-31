/** The glossary, between how it is stored and how people edit it. */
import { SUPPORTED_LOCALES, type SupportedLocale } from '@/lib/shared/i18n'
import type { GlossaryTerm } from '@/lib/shared/language-settings-view'

interface StoredGlossary {
  /** Never translated. */
  protectedTerms: string[]
  /** Translated one way, by language. */
  fixedTranslations?: Record<string, { term: string; translation: string }[]>
}

/**
 * One entry per term, without blank words, so what is read can be saved again.
 * A term with a fixed translation is not also protected.
 */
export function glossaryTerms(stored: StoredGlossary): GlossaryTerm[] {
  const terms = new Map<string, GlossaryTerm>()
  const entryFor = (term: string) => {
    const key = term.toLowerCase()
    const entry = terms.get(key) ?? { term, translations: {} }
    terms.set(key, entry)
    return entry
  }
  for (const term of stored.protectedTerms) if (term.trim()) entryFor(term.trim())
  for (const [language, entries] of Object.entries(stored.fixedTranslations ?? {})) {
    if (!(SUPPORTED_LOCALES as readonly string[]).includes(language)) continue
    for (const { term, translation } of entries) {
      if (!term.trim() || !translation.trim()) continue
      entryFor(term.trim()).translations[language as SupportedLocale] = translation.trim()
    }
  }
  return [...terms.values()]
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Whether another term than the one named `replaces` has `term`'s name. */
export function isTermTaken(
  terms: readonly GlossaryTerm[],
  term: GlossaryTerm,
  replaces?: string
): boolean {
  if (replaces !== undefined && same(replaces, term.term)) return false
  return terms.some((t) => same(t.term, term.term))
}

/**
 * The glossary with `term` in it: in place of the term named `replaces`, or of
 * its own name, else at the end.
 */
export function withGlossaryTerm(
  terms: readonly GlossaryTerm[],
  term: GlossaryTerm,
  replaces?: string
): GlossaryTerm[] {
  const places = [replaces ?? term.term, term.term]
  const at = terms.findIndex((t) => places.some((name) => same(t.term, name)))
  const rest = terms.filter((t) => !places.some((name) => same(t.term, name)))
  return at < 0 ? [...rest, term] : rest.toSpliced(at, 0, term)
}

export function withoutGlossaryTerm(terms: readonly GlossaryTerm[], term: string): GlossaryTerm[] {
  return terms.filter((t) => !same(t.term, term))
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
