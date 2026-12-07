import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import { localeChromeError } from '../domains-languages-tab'
import { fixedTranslationsError, protectedTermsError } from '../auto-translate-card'

const german = createIntl({ locale: 'de', messages: de as Record<string, string> })

describe('the help center settings checks read in the page language', () => {
  it('keeps the English when no language is given', () => {
    expect(
      localeChromeError({ homepageTitle: ' ', homepageDescription: '', searchPlaceholder: '' })
    ).toBe('Add a homepage title.')
    expect(protectedTermsError(Array.from({ length: 101 }, (_, i) => `t${i}`))).toBe(
      'Use at most 100 terms.'
    )
  })

  it('words each check in German, with its limit', () => {
    expect(
      localeChromeError(
        { homepageTitle: 'x'.repeat(201), homepageDescription: '', searchPlaceholder: '' },
        german
      )
    ).toBe('Der Titel der Startseite darf höchstens 200 Zeichen lang sein.')
    expect(protectedTermsError(['x'.repeat(101)], german)).toBe(
      'Jeder Begriff darf höchstens 100 Zeichen lang sein.'
    )
    expect(fixedTranslationsError([{ term: 'Board', translation: 'x'.repeat(101) }], german)).toBe(
      'Jedes Wort darf höchstens 100 Zeichen lang sein.'
    )
  })
})
