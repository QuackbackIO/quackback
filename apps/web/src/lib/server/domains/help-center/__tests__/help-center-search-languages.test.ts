import { describe, expect, it } from 'vitest'
import { LOCALE_TO_REGCONFIG, regconfigForLocale } from '@/lib/server/db'
import { LANGUAGE_LIST } from '@/lib/shared/languages'
import { SUBSTRING_SEARCH_LOCALES, substringPatterns } from '../help-center-keyword-match'

describe('help center search languages', () => {
  it("indexes each product language with the language table's search config", () => {
    for (const language of LANGUAGE_LIST) {
      expect(regconfigForLocale(language.code), language.code).toBe(language.regconfig)
    }
  })

  it('never falls back to English word rules for a language without a stemmer', () => {
    expect(regconfigForLocale('pl')).toBe('simple')
    expect(regconfigForLocale('uk')).toBe('simple')
    expect(regconfigForLocale('th')).toBe('simple')
    expect(regconfigForLocale('xx')).toBe('simple')
    expect(regconfigForLocale('constructor')).toBe('simple')
    expect(Object.values(LOCALE_TO_REGCONFIG)).not.toContain('simple')
  })

  it('matches Chinese and Thai by substring, and Polish by words', () => {
    expect(SUBSTRING_SEARCH_LOCALES).toEqual(expect.arrayContaining(['th', 'zh-cn', 'zh-tw']))
    expect(SUBSTRING_SEARCH_LOCALES).not.toContain('pl')
  })

  it('takes LIKE wildcards in a term literally, and drops corpus stopwords', () => {
    expect(substringPatterns(' 50%_off  a\\b ')).toEqual(['%50\\%\\_off%', '%a\\\\b%'])
    expect(substringPatterns('Quackback รหัสผ่าน', new Set(['quackback']))).toEqual(['%รหัสผ่าน%'])
    expect(substringPatterns('   ')).toEqual([])
  })
})
