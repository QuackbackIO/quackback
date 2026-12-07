/**
 * The "language X named in language Y" catalogue keys, generated from the
 * Unicode CLDR data so every language gets a name for every other one. The
 * names are written into the catalogues once and then kept: a name already
 * in a catalogue is never replaced, so a reviewed name stays, and the server
 * and the browser read the same frozen text instead of each runtime's own
 * `Intl.DisplayNames` data.
 */
import { LANGUAGE_LIST, LANGUAGE_NAME_KEY_PREFIXES, type Language } from '@/lib/shared/languages'
import type { Catalogue } from './catalogue'

/** A language's CLDR name in another language, or undefined when CLDR has none. */
export type DisplayName = (displayTag: string, languageTag: string) => string | undefined

/** CLDR's name, from the runtime's ICU data (which is CLDR's). */
export const cldrDisplayName: DisplayName = (displayTag, languageTag) => {
  const names = new Intl.DisplayNames([displayTag], {
    type: 'language',
    languageDisplay: 'standard',
    fallback: 'none',
  })
  return names.of(languageTag) ?? undefined
}

/**
 * How a catalogue writes a language name, where it differs from CLDR's
 * standalone form. Every name starts with a capital, as in a menu; Thai
 * names a language with "ภาษา" before it.
 */
const NAME_STYLE: Readonly<Record<string, (name: string) => string>> = {
  th: (name) => (name.startsWith('ภาษา') ? name : `ภาษา${name}`),
}

function styled(display: Language, name: string): string {
  const capital = name.charAt(0).toLocaleUpperCase(display.cldr) + name.slice(1)
  return NAME_STYLE[display.code]?.(capital) ?? capital
}

export interface LanguageNameResult {
  /** Per catalogue code, the keys to add or (in English) to correct. */
  changes: Record<string, Catalogue>
  /** Generated names that read the same as the English name; each needs a look. */
  sameAsEnglish: { code: string; key: string; value: string }[]
  /** Names CLDR could not give; each must be written by hand. */
  missing: { code: string; key: string }[]
}

/**
 * The name keys each catalogue lacks. English always takes the table's
 * English name; another catalogue keeps every name it has and gets CLDR's
 * for the rest.
 */
export function languageNameChanges(
  catalogues: Readonly<Record<string, Catalogue>>,
  displayName: DisplayName = cldrDisplayName,
  languages: readonly Language[] = LANGUAGE_LIST
): LanguageNameResult {
  const result: LanguageNameResult = { changes: {}, sameAsEnglish: [], missing: [] }
  for (const display of languages) {
    const catalogue = catalogues[display.code] ?? {}
    const changes: Catalogue = {}
    for (const named of languages) {
      for (const prefix of LANGUAGE_NAME_KEY_PREFIXES) {
        const key = `${prefix}${named.code}`
        if (display.code === 'en') {
          if (catalogue[key] !== named.english) changes[key] = named.english
          continue
        }
        if (catalogue[key]?.trim()) continue
        const cldr = displayName(display.cldr, named.cldr)
        if (!cldr || cldr === named.cldr || cldr === named.code) {
          result.missing.push({ code: display.code, key })
          continue
        }
        const value = styled(display, cldr)
        changes[key] = value
        if (value === named.english) result.sameAsEnglish.push({ code: display.code, key, value })
      }
    }
    if (Object.keys(changes).length > 0) result.changes[display.code] = changes
  }
  return result
}
