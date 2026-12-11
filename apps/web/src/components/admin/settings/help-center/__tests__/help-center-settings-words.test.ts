import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import { localeChromeError } from '../domains-languages-tab'

const german = createIntl({ locale: 'de', messages: de as Record<string, string> })

describe('the help center settings checks read in the page language', () => {
  it('keeps the English when no language is given', () => {
    expect(
      localeChromeError({ homepageTitle: ' ', homepageDescription: '', searchPlaceholder: '' })
    ).toBe('Add a homepage title.')
  })

  it('words each check in German, with its limit', () => {
    expect(
      localeChromeError(
        { homepageTitle: 'x'.repeat(201), homepageDescription: '', searchPlaceholder: '' },
        german
      )
    ).toBe('Der Titel der Startseite darf höchstens 200 Zeichen lang sein.')
  })
})
