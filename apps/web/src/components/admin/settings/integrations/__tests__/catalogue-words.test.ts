import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import { englishIntl } from '@/test/english-intl'
import { INTEGRATION_CATEGORIES, type IntegrationCategory } from '@/lib/shared/integration-types'
import { categoryWord, credentialFieldWord } from '../catalogue-words'

describe('integration catalogue words', () => {
  it('names every category as the catalogue does for an English teammate', () => {
    for (const [id, category] of Object.entries(INTEGRATION_CATEGORIES)) {
      expect(categoryWord(englishIntl, id as IntegrationCategory)).toBe(category.label)
    }
  })

  it('words categories and credential fields in German, and keeps an unknown field as named', () => {
    const german = createIntl({ locale: 'de', messages: de })
    expect(categoryWord(german, 'user_data')).toBe('Nutzerdaten')
    expect(credentialFieldWord(german, 'Bot Token')).toBe('Bot-Token')
    expect(credentialFieldWord(german, 'Some New Field')).toBe('Some New Field')
  })
})
