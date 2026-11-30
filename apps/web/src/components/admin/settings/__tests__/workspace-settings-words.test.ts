/**
 * The workspace settings' worded helpers (domains, plan limits, team and the
 * SSO role preview) speak the teammate's language and keep the English as it
 * read before. Each one builds its text outside React, so each takes `intl`.
 */
import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import ar from '@/locales/ar.json'
import { englishIntl } from '@/test/english-intl'
import {
  domainRefusalText,
  usedForName,
  verifiedThroughText,
  sectionNotAnswering,
} from '../domain-words'
import {
  capConsequenceText,
  featureConsequenceText,
  keepEverythingText,
  usageLineLabel,
} from '../billing/billing-words'
import { joinNames, primaryLabel, summarySentences, type AddChip } from '../team/add-people'
import { describeSignInRole } from '../security/identity-providers/role-outcome'
import { domainRows } from '../domains-overview'

const german = createIntl({ locale: 'de', messages: de as Record<string, string> })
const arabic = createIntl({ locale: 'ar', messages: ar as Record<string, string> })

describe('domain words', () => {
  it('names what a custom domain is used for and how it was verified, in German', () => {
    expect(usedForName(german, 'help')).toBe('Hilfe-Center')
    expect(verifiedThroughText('sso', german)).toBe('Über Single Sign-On verifiziert')
    expect(verifiedThroughText('sso')).toBe('Verified through single sign-on')
  })

  it('dates a hostname that stopped answering in the page language', () => {
    const note = sectionNotAnswering(german, {
      hostname: 'help.example.com',
      verifiedAt: '2026-01-01T00:00:00.000Z',
      unconfirmedSince: '2026-01-01T00:00:00.000Z',
      unconfirmedReason: 'record',
    } as never)
    expect(note).toContain('Einstellungen > Domains')
    expect(note).toContain('8. Januar 2026')
  })

  it('words the Verified domains rows from the page language', () => {
    const [row] = domainRows({
      sending: [],
      signIn: [{ id: 'd1', name: 'example.com', verified: true, provenBy: 'workspace' } as never],
      intl: german,
    })
    expect(row?.uses[0]?.detail).toBe('Von diesem Workspace verifiziert')
  })
})

describe('plan limits words', () => {
  it('says what pauses after the deadline with the right plural, in German and English', () => {
    expect(capConsequenceText(german, 'maxBoards', 2, 'grace', '8. Jan.')).toBe(
      'Ab dem 8. Jan. werden 2 Boards schreibgeschützt. Ihre Beiträge bleiben sichtbar.'
    )
    expect(capConsequenceText(englishIntl, 'maxBoards', 1, 'grace', 'Jan 8')).toBe(
      'After Jan 8, 1 board becomes read-only. Their posts stay visible.'
    )
    expect(featureConsequenceText(german, 'sso', 0, 'enforced', 'Free')).toBe(
      'Im Tarif Free pausiert. Dein Team meldet sich per E-Mail-Link an.'
    )
  })

  it('names the usage meters by key, keeping a cap it does not know as sent', () => {
    expect(usageLineLabel(german, { key: 'maxBoards', label: 'boards' })).toBe('Boards')
    expect(usageLineLabel(arabic, { key: 'maxTeamSeats', label: 'team seats' })).toBe(
      ar['admin.settings.workspace.billing.cap.teamSeats']
    )
    expect(usageLineLabel(german, { key: 'somethingNew', label: 'widgets' })).toBe('Widgets')
  })

  it('keeps the English "A, B and C" for the plan that keeps everything', () => {
    const lines = keepEverythingText(
      englishIntl,
      {
        issues: [],
        infoRows: [],
        featureIssues: [
          { key: 'webhooks', label: 'Webhooks', count: 1 },
          { key: 'workflows', label: 'Workflows', count: 1 },
          { key: 'customCss', label: 'Custom CSS', count: 1 },
        ],
      } as never,
      'enterprise' as never
    )
    expect(lines.at(-1)).toBe('Webhooks, workflows and custom CSS')
  })
})

describe('team words', () => {
  const chips: AddChip[] = [
    { kind: 'person', principalId: 'p1', name: 'Maya', avatarUrl: null, detail: '' },
    { kind: 'email', address: 'a@example.com' },
  ]
  const member = { role: 'member' as const, label: 'Member' }

  it('says what Add people does in German, and in English as before', () => {
    expect(summarySentences(chips, member, german)).toEqual([
      'Maya kommt jetzt als Member dazu und meldet sich weiter so an wie bisher.',
      'a@example.com bekommt eine E-Mail-Einladung, die 30 Tage gilt.',
    ])
    expect(summarySentences(chips, member, englishIntl)[0]).toBe(
      'Maya joins now as a Member and keeps signing in the way they do today.'
    )
    expect(primaryLabel(chips, german)).toBe('2 Personen hinzufügen')
    expect(joinNames(['A', 'B', 'C'], englishIntl)).toBe('A, B and C')
  })

  it('describes the SSO role outcome in the page language', () => {
    expect(
      describeSignInRole({ source: 'rule', role: 'admin', ruleIndex: 0 } as never, {
        unsaved: true,
        intl: german,
      })
    ).toBe('Admin (Regel 1, nicht gespeichert)')
    expect(describeSignInRole({ source: 'none' } as never)).toBe('Portal user')
  })
})

describe('domain refusals', () => {
  it('words the not-a-public-domain refusal in the page language, other text as sent', () => {
    const sent = 'Must be a public FQDN (e.g. "acme.com")'
    expect(domainRefusalText(german, sent)).toBe(
      'Muss eine öffentliche Domain sein (z. B. „acme.com“)'
    )
    expect(domainRefusalText(englishIntl, sent)).toBe(sent)
    expect(domainRefusalText(german, 'Something else')).toBe('Something else')
  })
})
