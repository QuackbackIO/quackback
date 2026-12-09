import { describe, expect, it } from 'vitest'
import { SUPPORTED_LOCALES, type SupportedLocale } from '@/lib/shared/i18n'
import { NON_LATIN_DIGITS, checkScript } from '../tooling/checks'
import { CATALOGUES } from './catalogues'
import { SAME_AS_ENGLISH, SAME_AS_ENGLISH_EVERYWHERE } from './same-as-english'

/**
 * Each catalogue is written in its language's script (the language table's
 * `script`): no letters from another one (Cyrillic in Polish, Han in Thai),
 * and, for a language not written in Latin letters, at least one letter of
 * its own script in any message whose English has words. Latin letters are
 * always allowed, for product and brand names.
 *
 * A message of one or two words (example.com, UserInfo, "ping URL") is a
 * name or example kept as written and is not checked for its own script.
 */
const locales = SUPPORTED_LOCALES.filter((locale) => locale !== 'en')
const en = CATALOGUES.en

function scan(locale: SupportedLocale) {
  const allowed = new Set([...SAME_AS_ENGLISH_EVERYWHERE, ...(SAME_AS_ENGLISH[locale] ?? [])])
  const foreign: string[] = []
  const noOwn: string[] = []
  for (const [key, value] of Object.entries(CATALOGUES[locale])) {
    if (!(key in en)) continue
    const check = checkScript(locale, en[key], value)
    if (check.foreign.length > 0) foreign.push(`${key}: ${check.foreign.join(' ')}`)
    if (check.noOwnScript && value !== en[key] && !allowed.has(value)) noOwn.push(key)
  }
  return { foreign, noOwn }
}

const scans = Object.fromEntries(locales.map((locale) => [locale, scan(locale)]))

describe('catalogue scripts', () => {
  it.each(locales)('%s has no letters from another script', (locale) => {
    expect(scans[locale].foreign).toEqual([])
  })

  it.each(locales)('%s writes every phrase in its own script', (locale) => {
    expect(
      scans[locale].noOwn,
      'Translate these, or add the English to SAME_AS_ENGLISH if it is right.'
    ).toEqual([])
  })

  it.each(locales)('%s writes numbers in Latin digits, as the app formats them', (locale) => {
    const native = Object.entries(CATALOGUES[locale])
      .filter(([, value]) => NON_LATIN_DIGITS.test(value))
      .map(([key]) => key)
    expect(native).toEqual([])
  })
})
