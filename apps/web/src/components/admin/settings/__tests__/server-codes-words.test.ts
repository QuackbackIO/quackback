/**
 * Server refusals and notes the workspace settings show are worded on the
 * page by their code, so the teammate reads them in their language and a
 * change to the server's English cannot bring English back. Each case hands
 * the helper an English sentence the catalogue does not hold, to show the
 * words come from the code.
 */
import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import { englishIntl } from '@/test/english-intl'
import { describeError, ENGLISH_NOTICE_WORDS } from '@/lib/shared/describe-error'
import { ERROR_CODE_MESSAGES } from '@/lib/shared/error-code-messages'
import { domainRefusal, verifiableDomain } from '@/lib/server/auth/normalize-domain'
import {
  featureKeysDisabledOnDowngrade,
  featuresDisabledOnDowngrade,
} from '@/lib/shared/billing/plan-downgrade'
import { sectionDomainRefusalText } from '../domain-words'
import { infoRowNoteText, lostFeatureText, removeActionText } from '../billing/billing-words'
import { hintText, stepWords } from '../security/sso/sso-test-words'

const german = createIntl({ locale: 'de', messages: de as Record<string, string> })
const team = { team: true, online: true }

describe('a name that is not a public domain', () => {
  it('is refused with its own code, and an empty name keeps INVALID_DOMAIN', () => {
    const local = verifiableDomain.safeParse('localhost')
    expect(local.success).toBe(false)
    if (!local.success) expect(domainRefusal(local.error.issues).code).toBe('DOMAIN_NOT_PUBLIC')
    const empty = verifiableDomain.safeParse('')
    if (!empty.success) expect(domainRefusal(empty.error.issues).code).toBe('INVALID_DOMAIN')
  })

  it('reads in German whatever English the server sent', () => {
    const refused = Object.assign(new Error('Some other English'), {
      code: 'DOMAIN_NOT_PUBLIC',
      statusCode: 400,
    })
    const codes = {
      DOMAIN_NOT_PUBLIC: german.formatMessage(ERROR_CODE_MESSAGES.DOMAIN_NOT_PUBLIC),
    }
    const words = { ...ENGLISH_NOTICE_WORDS, codes }
    expect(describeError(refused, 'x', team, words).title).toBe(
      de['admin.shell.errorNotice.code.domainNotPublic']
    )
  })
})

describe('section domain refusals', () => {
  it('word the refusal by its code and name the hostname', () => {
    const refusal = { code: 'SECTION_DOMAIN_TAKEN', message: 'Old English' }
    expect(sectionDomainRefusalText(german, refusal, 'help.acme.com')).toBe(
      'help.acme.com wird bereits für einen anderen Bereich verwendet.'
    )
    expect(sectionDomainRefusalText(englishIntl, refusal, 'help.acme.com')).toBe(
      'help.acme.com is already used for another section.'
    )
  })

  it("keep the server's sentence for a code the page does not know", () => {
    expect(
      sectionDomainRefusalText(german, { code: 'SOMETHING_NEW', message: 'As sent' }, 'x.com')
    ).toBe('As sent')
  })
})

describe('plan change notes', () => {
  it('word each paused feature by its key, in the order the server lists them', () => {
    const keys = featureKeysDisabledOnDowngrade('enterprise', 'free')
    expect(keys.map((key) => lostFeatureText(englishIntl, key))).toEqual(
      featuresDisabledOnDowngrade('enterprise', 'free')
    )
    expect(lostFeatureText(german, 'webhooks')).toBe('Webhooks pausieren nach 7 Tagen.')
  })

  it('word the fix on an over-cap row by its key, with the count', () => {
    expect(removeActionText(englishIntl, 'maxBoards', 2)).toBe('Remove 2 boards')
    expect(removeActionText(englishIntl, 'maxTeamSeats', 1)).toBe('Remove 1 seat')
    expect(removeActionText(german, 'maxCustomRoles', 3)).toBe('Entferne 3 eigene Rollen')
  })

  it('word the used-up meters by key, with the updates not sent', () => {
    const row = { key: 'emailsPerMonth', message: 'Old English', cap: 100, skipped: 3 }
    expect(infoRowNoteText(englishIntl, row)).toBe(
      'Emails for this month are used up. 3 updates were not sent.'
    )
    expect(infoRowNoteText(german, row)).toBe(
      'Die E-Mails für diesen Monat sind aufgebraucht. 3 Updates wurden nicht gesendet.'
    )
    expect(infoRowNoteText(german, { ...row, key: 'aiTokensPerMonth' })).toBe(
      'Das KI-Kontingent für diesen Monat ist aufgebraucht.'
    )
  })
})

describe('the Test sign-in result', () => {
  it('words a step by its code, keeping the values it names', () => {
    const step = {
      code: 'emailResolved' as const,
      values: { source: 'idToken' },
      label: 'Old English',
    }
    expect(stepWords(german, step)).toEqual({
      label: 'E-Mail-Adresse ermittelt',
      detail: 'aus dem ID-Token',
    })
    expect(
      stepWords(german, { code: 'userinfoFailed', values: { status: 502 }, label: 'x' }).label
    ).toBe('UserInfo fehlgeschlagen (502)')
  })

  it("keeps a step's English when it has no code", () => {
    expect(stepWords(german, { label: 'Stored before codes', detail: 'as sent' })).toEqual({
      label: 'Stored before codes',
      detail: 'as sent',
    })
  })

  it('words why a test stopped, the provider error and its own words included', () => {
    expect(
      hintText(german, {
        hint: 'Old English',
        hintCode: 'jwksStatus',
        hintValues: { status: 404 },
      })
    ).toBe(
      'Der JWKS-Endpunkt hat 404 zurückgegeben. Die jwks_uri des IdP muss den Satz der Signaturschlüssel liefern.'
    )
    const authorize = hintText(englishIntl, {
      hint: 'Old English',
      hintCode: 'authorize',
      hintValues: { error: 'access_denied', description: 'User said no.', scopes: '', prompt: '' },
    })
    expect(authorize).toBe(
      'User said no. The IdP refused the request. Either the user clicked Deny, or an IdP policy (geo, MFA, device) blocked sign-in.'
    )
    expect(
      hintText(englishIntl, {
        hint: 'Old English',
        hintCode: 'token',
        hintValues: { error: '', description: '', status: 500 },
      })
    ).toBe("Token endpoint returned HTTP 500. Check the IdP application's logs for details.")
  })

  it('names a failure the server could not describe, as its English does', () => {
    const unreachable = {
      hint: 'x',
      hintCode: 'tokenUnreachable' as const,
      hintValues: { detail: '' },
    }
    expect(hintText(englishIntl, unreachable)).toBe(
      'Token endpoint could not be reached: network error.'
    )
    expect(hintText(german, unreachable)).toBe(
      'Der Token-Endpunkt war nicht erreichbar: Netzwerkfehler.'
    )
    expect(hintText(german, { ...unreachable, hintValues: { detail: 'ECONNREFUSED' } })).toBe(
      'Der Token-Endpunkt war nicht erreichbar: ECONNREFUSED.'
    )
  })

  it("keeps the server's hint when it sent no code", () => {
    expect(hintText(german, { hint: 'As sent' })).toBe('As sent')
  })
})
