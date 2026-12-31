import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import { englishIntl } from '@/test/english-intl'
import { summarizeScopes } from '@/components/settings/api-keys/portal-key-messages'
import { summarizeDomainAccess } from '@/lib/shared/api-key-scopes'
import { adminScopeWords, summarizeKeyAccess } from '../admin-scope-words'

const german = createIntl({ locale: 'de', messages: de })

describe('API key access words on the Developers page', () => {
  it('explains the effect of combining account and chat writes in each key list', () => {
    const notice = 'This key can edit or delete messages sent by its owner.'
    for (const summarize of [summarizeKeyAccess, summarizeScopes]) {
      expect(summarize(englishIntl, ['write:chat', 'write:account'])).toContain(notice)
      expect(summarize(englishIntl, ['write:account', 'read:chat'])).not.toContain(notice)
      expect(summarize(englishIntl, ['read:account', 'write:chat'])).not.toContain(notice)
      expect(summarize(englishIntl, null)).not.toContain(notice)
    }
    expect(summarizeDomainAccess(['write:chat', 'write:account'])).toContain(notice)
    expect(summarizeDomainAccess(['read:chat', 'write:account'])).not.toContain(notice)
    expect(summarizeDomainAccess(null)).not.toContain(notice)
  })

  it('shows the translated notice when the Developers page loads without portal strings', () => {
    const admin = createIntl({
      locale: 'de',
      messages: Object.fromEntries(Object.entries(de).filter(([id]) => !id.startsWith('portal.'))),
    })
    const scopes = ['write:chat', 'write:account'] as const
    expect(summarizeKeyAccess(admin, [...scopes])).toContain(
      de['admin.settings.developers.scope.authoredMessages']
    )
    expect(summarizeScopes(german, [...scopes])).toContain(
      de['portal.settings.apiKeys.scope.authoredMessages']
    )
  })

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
