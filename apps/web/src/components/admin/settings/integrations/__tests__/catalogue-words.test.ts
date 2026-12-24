import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import { englishIntl } from '@/test/english-intl'
import { INTEGRATION_CATEGORIES, type IntegrationCategory } from '@/lib/shared/integration-types'
import schema from '@/lib/shared/platform-schema.generated.json'
import { categoryWord, credentialFieldWord, credentialHelpWord } from '../catalogue-words'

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

  it("words every credential field's help in German, so the catalogue's English cannot drift", () => {
    const german = createIntl({ locale: 'de', messages: de })
    const helps = (schema as { providers: { fields?: { helpText?: string }[] }[] }).providers
      .flatMap((provider) => provider.fields ?? [])
      .flatMap((field) => (field.helpText ? [field.helpText] : []))
    expect(helps.length).toBeGreaterThan(0)
    const untranslated = helps.filter((help) => credentialHelpWord(german, help) === help)
    expect(untranslated).toEqual([])
    for (const help of helps) expect(credentialHelpWord(englishIntl, help)).toBe(help)
  })
})
