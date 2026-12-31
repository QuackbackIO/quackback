import { describe, expect, it } from 'vitest'
import type { Language } from '@/lib/shared/languages'
import { withKeys } from '../catalogue'
import { languageNameChanges, type DisplayName } from '../language-names'

const row = (code: string, own: string, english: string, cldr = code): Language =>
  ({ code, own, english, cldr, script: 'Latn', dir: 'ltr' }) as Language

const EN = row('en', 'English', 'English')
const DE = row('de', 'Deutsch', 'German')
const TH = { ...row('th', 'ภาษาไทย', 'Thai'), script: 'Thai' } as Language
const PT = row('pt-br', 'Português (Brasil)', 'Portuguese (Brazil)', 'pt-BR')

/** A stand-in for CLDR: lower-case names, as CLDR gives most of them. */
const FAKE_CLDR: Record<string, string> = {
  'de:en': 'englisch',
  'de:de': 'deutsch',
  'de:th': 'Thai',
  'de:pt-BR': 'portugiesisch (Brasilien)',
  'th:en': 'อังกฤษ',
  'th:de': 'เยอรมัน',
  'th:th': 'ไทย',
}
const fake: DisplayName = (display, language) => FAKE_CLDR[`${display}:${language}`]

describe('language name keys', () => {
  it('gives English the table names and fills every other catalogue from CLDR, styled', () => {
    const { changes, missing } = languageNameChanges({ en: {}, de: {}, th: {} }, fake, [EN, DE, TH])
    expect(changes.en['portal.hc.language.de']).toBe('German')
    expect(changes.en['admin.settings.language.name.th']).toBe('Thai')
    expect(changes.de['portal.hc.language.en']).toBe('Englisch')
    expect(changes.de['admin.settings.language.name.de']).toBe('Deutsch')
    expect(changes.th['portal.hc.language.de']).toBe('ภาษาเยอรมัน')
    expect(changes.th['portal.hc.language.th']).toBe('ภาษาไทย')
    expect(missing).toEqual([])
  })

  it('keeps a name a catalogue has, and corrects only English', () => {
    const { changes } = languageNameChanges(
      {
        en: { 'portal.hc.language.de': 'Germanic' },
        de: { 'portal.hc.language.en': 'Englisch (reviewed)' },
      },
      fake,
      [EN, DE]
    )
    expect(changes.en['portal.hc.language.de']).toBe('German')
    expect(changes.de['portal.hc.language.en']).toBeUndefined()
    expect(changes.de['admin.settings.language.name.en']).toBe('Englisch')
  })

  it('reports a name the same as English, and one CLDR does not have', () => {
    const { sameAsEnglish, missing } = languageNameChanges({ en: {}, de: {} }, fake, [
      EN,
      DE,
      TH,
      PT,
    ])
    expect(sameAsEnglish).toContainEqual({
      code: 'de',
      key: 'portal.hc.language.th',
      value: 'Thai',
    })
    expect(missing).toContainEqual({ code: 'th', key: 'portal.hc.language.pt-br' })
  })

  it('needs nothing for the product catalogues as they are', async () => {
    const { readCatalogue } = await import('../catalogue')
    const { SUPPORTED_LOCALES } = await import('@/lib/shared/i18n')
    const catalogues = Object.fromEntries(SUPPORTED_LOCALES.map((c) => [c, readCatalogue(c)]))
    const none: DisplayName = () => undefined
    const { changes, missing } = languageNameChanges(catalogues, none)
    expect(changes).toEqual({})
    expect(missing).toEqual([])
  })
})

describe('adding keys to a catalogue', () => {
  it('puts a new key after the last key of its group and moves nothing', () => {
    const out = withKeys(
      { 'a.x.one': '1', 'a.y.one': '2', 'a.x.two': '3', 'b.z': '4' },
      { 'a.x.three': '5', 'c.new': '6', 'a.y.one': '7' }
    )
    expect(Object.entries(out)).toEqual([
      ['a.x.one', '1'],
      ['a.y.one', '7'],
      ['a.x.two', '3'],
      ['a.x.three', '5'],
      ['b.z', '4'],
      ['c.new', '6'],
    ])
  })
})
