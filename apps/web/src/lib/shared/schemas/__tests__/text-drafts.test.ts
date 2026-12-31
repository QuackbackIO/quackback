import { describe, it, expect } from 'vitest'
import { helpDraft, messengerDraft } from '../text-drafts'
import { HELP_CENTER_TEXT_LIMITS, MESSENGER_TEXT_LIMITS } from '../../settings-texts'

describe.each([
  ['help center', helpDraft, HELP_CENTER_TEXT_LIMITS, 'welcomeMessage'],
  ['messenger', messengerDraft, MESSENGER_TEXT_LIMITS, 'homepageTitle'],
] as const)('%s translation drafts', (_, schema, limits, unrelated) => {
  it('accepts sparse text up to the limit of each field and preserves line breaks', () => {
    for (const [field, max] of Object.entries(limits)) {
      const value = 'Bonjour\n' + 'a'.repeat(max - 8)
      const request = { language: 'fr', texts: { [field]: value } }
      expect(schema.parse(request)).toEqual(request)
      expect(schema.safeParse({ ...request, texts: { [field]: value + '!' } }).success).toBe(false)
    }
  })

  it('requires translatable text from the selected surface and a supported language', () => {
    const field = Object.keys(limits)[0]!
    const request = { language: 'fr', texts: { [field]: 'Bienvenue' } }
    for (const input of [
      { ...request, texts: {} },
      { ...request, texts: { [field]: '   \n ' } },
      { ...request, texts: { ...request.texts, [unrelated]: 'Unrelated' } },
      { ...request, language: 'not-a-locale' },
      { ...request, extra: true },
    ])
      expect(schema.safeParse(input).success).toBe(false)
  })
})
