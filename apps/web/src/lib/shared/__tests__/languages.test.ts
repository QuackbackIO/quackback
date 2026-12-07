import { describe, expect, it } from 'vitest'
import en from '@/locales/en.json'
import { SUPPORTED_LOCALES, isRtlLocale, normalizeLocale } from '../i18n'
import {
  LANGUAGES,
  LANGUAGE_LIST,
  LANGUAGE_NAME_KEY_PREFIXES,
  LOCALE_ENGLISH_NAMES,
  LOCALE_NATIVE_NAMES,
  languageNameDescriptor,
  languageOf,
  pickerLanguages,
} from '../languages'

const catalogue = en as Record<string, string>

/** Every catalogue, by its code. */
const catalogues = Object.fromEntries(
  Object.entries(
    import.meta.glob<Record<string, string>>('../../../locales/*.json', {
      eager: true,
      import: 'default',
    })
  ).map(([path, messages]) => [path.slice(path.lastIndexOf('/') + 1, -'.json'.length), messages])
)

describe('the language table', () => {
  it('has one row per supported locale, under its own code', () => {
    expect(Object.keys(LANGUAGES).sort()).toEqual([...SUPPORTED_LOCALES].sort())
    for (const [code, row] of Object.entries(LANGUAGES)) expect(row.code).toBe(code)
  })

  it('gives each language the direction the page uses for it', () => {
    for (const row of LANGUAGE_LIST) {
      expect(row.dir, row.code).toBe(isRtlLocale(row.code) ? 'rtl' : 'ltr')
    }
  })

  it('names each language by a CLDR tag that leads back to its code, in its script', () => {
    for (const row of LANGUAGE_LIST) {
      expect(Intl.getCanonicalLocales(row.cldr), row.code).toEqual([row.cldr])
      expect(normalizeLocale(row.cldr), row.code).toBe(row.code)
      expect(new Intl.Locale(row.cldr).maximize().script, row.code).toBe(row.script)
    }
  })

  it('names each language in itself and in English', () => {
    for (const row of LANGUAGE_LIST) {
      expect(row.own.trim(), row.code).not.toBe('')
      expect(row.english.trim(), row.code).not.toBe('')
      expect(LOCALE_NATIVE_NAMES[row.code]).toBe(row.own)
      expect(LOCALE_ENGLISH_NAMES[row.code]).toBe(row.english)
    }
  })

  it("keeps en.json's language names equal to the table's English", () => {
    for (const prefix of LANGUAGE_NAME_KEY_PREFIXES) {
      for (const row of LANGUAGE_LIST) {
        expect(catalogue[`${prefix}${row.code}`], `${prefix}${row.code}`).toBe(row.english)
      }
      const named = Object.keys(catalogue)
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length))
      expect(named.sort(), prefix).toEqual([...SUPPORTED_LOCALES].sort())
    }
  })

  it('starts every language name with a capital in every catalogue, as in a menu', () => {
    for (const display of LANGUAGE_LIST) {
      for (const prefix of LANGUAGE_NAME_KEY_PREFIXES) {
        for (const named of LANGUAGE_LIST) {
          const key = `${prefix}${named.code}`
          const name = catalogues[display.code]?.[key] ?? ''
          const first = name.charAt(0)
          expect(first, `${display.code} ${key}`).toBe(first.toLocaleUpperCase(display.cldr))
        }
      }
    }
  })

  it("names each catalogue's own language as the table does", () => {
    for (const row of LANGUAGE_LIST) {
      for (const prefix of LANGUAGE_NAME_KEY_PREFIXES) {
        expect(catalogues[row.code]?.[`${prefix}${row.code}`], `${row.code} ${prefix}`).toBe(
          row.own
        )
      }
    }
  })

  it('describes a name message by its key and English, and nothing for an unknown code', () => {
    expect(languageNameDescriptor('portal.hc.language.', 'pt-br')).toEqual({
      id: 'portal.hc.language.pt-br',
      defaultMessage: 'Portuguese (Brazil)',
    })
    expect(languageNameDescriptor('portal.hc.language.', 'xx')).toBeUndefined()
    expect(languageOf('constructor')).toBeUndefined()
  })

  it('lists English first, then Latin-script languages, then the others', () => {
    const codes = pickerLanguages().map((l) => l.code)
    expect(codes[0]).toBe('en')
    expect(new Set(codes)).toEqual(new Set(SUPPORTED_LOCALES))
    const firstOther = codes.findIndex((c) => LANGUAGES[c].script !== 'Latn')
    expect(codes.slice(firstOther).every((c) => LANGUAGES[c].script !== 'Latn')).toBe(true)
  })
})
