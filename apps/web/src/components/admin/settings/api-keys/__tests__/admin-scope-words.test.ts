import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import { englishIntl } from '@/test/english-intl'
import { summarizeDomainAccess } from '@/lib/shared/api-key-scopes'
import { adminScopeWords, summarizeKeyAccess } from '../admin-scope-words'

const german = createIntl({ locale: 'de', messages: de })

describe('API key access words on the Developers page', () => {
  it('summarizes a key in German', () => {
    expect(summarizeKeyAccess(german, null)).toBe(de['portal.settings.apiKeys.summary.legacy'])
    expect(summarizeKeyAccess(german, ['read:feedback', 'read:settings'])).toBe(
      `${de['portal.settings.apiKeys.scope.feedback']} (Lesen), ${de['apiKeys.scopes.settingsReadSummary']}`
    )
  })

  it('reads exactly as the shared English summary for an English teammate', () => {
    for (const scopes of [
      null,
      [],
      ['read:feedback'],
      ['read:feedback', 'write:feedback', 'write:changelog'],
      ['read:chat', 'read:settings', 'write:settings'],
      ['read:article', 'read:settings'],
    ] as const) {
      expect(summarizeKeyAccess(englishIntl, scopes)).toBe(summarizeDomainAccess(scopes))
    }
  })

  it('names each domain of the picker in German', () => {
    const words = adminScopeWords(german)
    expect(words.label('chat')).toBe(de['portal.settings.apiKeys.scope.chat'])
    expect(words.chipName(words.label('feedback'), words.read)).toBe(
      `${de['portal.settings.apiKeys.scope.feedback']}: ${de['apiKeys.scopes.read']}`
    )
  })
})
