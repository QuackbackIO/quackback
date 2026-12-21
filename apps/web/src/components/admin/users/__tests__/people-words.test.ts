/**
 * The people area's worded values: segment rule fields and operators, the
 * filter operators, invitation failures and country names, in English as
 * before and in the teammate's language.
 */
import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import ar from '@/locales/ar.json'
import de from '@/locales/de.json'
import {
  BUILTIN_FIELDS,
  DEFAULT_OPERATORS,
  getFieldOperators,
} from '@/lib/shared/segment-builtin-fields'
import { countryName } from '@/lib/shared/country'
import {
  FIELD_WORDS,
  OPERATOR_WORDS,
  allowedValueLabel,
  fieldLabel,
  operatorLabel,
} from '@/components/admin/segments/segment-rule-words'
import { FILTER_OPERATOR_WORDS, filterOperatorLabel } from '../people-filter-words'
import {
  inviteFailureText,
  inviteFormErrorText,
  inviteHeldText,
  inviteSentText,
  inviteSendOutcome,
} from '../invite-words'

const english = createIntl({ locale: 'en', messages: {} })
const german = createIntl({ locale: 'de', messages: de })
const arabic = createIntl({ locale: 'ar', messages: ar })

describe('segment rule words', () => {
  it('has words for every built-in field and every operator the registry offers', () => {
    expect(
      BUILTIN_FIELDS.map((field) => field.key).filter((key) => !FIELD_WORDS.includes(key))
    ).toEqual([])
    const labels = new Set<string>()
    for (const list of Object.values(DEFAULT_OPERATORS)) for (const op of list) labels.add(op.label)
    for (const field of BUILTIN_FIELDS)
      for (const op of getFieldOperators(field)) labels.add(op.label)
    expect([...labels].filter((label) => !OPERATOR_WORDS.includes(label))).toEqual([])
  })

  it('reads as the registry in English', () => {
    for (const field of BUILTIN_FIELDS) expect(fieldLabel(english, field)).toBe(field.label)
    for (const label of OPERATOR_WORDS) expect(operatorLabel(english, label)).toBe(label)
    expect(allowedValueLabel(english, 'anonymous')).toBe('anonymous')
  })

  it('reads in German, and keeps what it does not know', () => {
    const email = BUILTIN_FIELDS.find((field) => field.key === 'email_verified')!
    expect(fieldLabel(german, email)).toBe('E-Mail bestätigt')
    expect(operatorLabel(german, 'has never signed in')).toBe('hat sich noch nie angemeldet')
    expect(allowedValueLabel(german, 'anonymous')).toBe('anonym')
    expect(fieldLabel(german, { key: 'future_field', label: 'Future field' })).toBe('Future field')
    expect(operatorLabel(german, 'sounds like')).toBe('sounds like')
  })
})

describe('filter operator words', () => {
  it('reads as before in English and in Arabic otherwise', () => {
    for (const word of FILTER_OPERATOR_WORDS) expect(filterOperatorLabel(english, word)).toBe(word)
    expect(filterOperatorLabel(arabic, 'at least')).toBe('على الأقل')
    expect(filterOperatorLabel(german, 'exactly')).toBe('genau')
  })
})

describe('invitation words', () => {
  it('lists invalid addresses as before in English', () => {
    expect(inviteFormErrorText(english, { kind: 'invalid', emails: ['a@x', 'b@y'] })).toBe(
      'Invalid emails: a@x, b@y'
    )
    expect(inviteFormErrorText(english, { kind: 'invalid', emails: ['a@x'] })).toBe(
      'Invalid email: a@x'
    )
    expect(inviteSentText(english, 1)).toBe('Sent 1 invite.')
    expect(inviteSentText(english, 3)).toBe('Sent 3 invites.')
  })

  it('words the refusals an invitation raises, and keeps any other sentence', () => {
    expect(inviteFailureText(german, { email: 'a@x', error: 'x', code: 'INVITE_PENDING' })).toBe(
      de['admin.people.invites.failure.pending']
    )
    expect(inviteFailureText(german, { email: 'a@x', error: 'x', code: 'ALREADY_MEMBER' })).toBe(
      de['admin.people.invites.failure.alreadyMember']
    )
    expect(inviteFailureText(german, { email: 'a@x', error: 'Mailbox full' })).toBe('Mailbox full')
    expect(inviteSentText(german, 2)).toBe('2 Einladungen gesendet.')
  })

  it('says how many invitations are held until the daily limit allows', () => {
    expect(inviteHeldText(english, 1)).toBe("1 invite held until today's limit allows.")
    expect(inviteHeldText(english, 4)).toBe("4 invites held until today's limit allows.")
    expect(inviteHeldText(german, 2)).toBe(
      '2 Einladungen zurückgehalten, bis das heutige Limit es zulässt.'
    )
  })

  it('counts a send by what became of each address: sent, held or failed', () => {
    expect(
      inviteSendOutcome([
        { email: 'a@example.com', ok: true, inviteId: 'invite_a', emailSent: true },
        { email: 'b@example.com', ok: true, inviteId: 'invite_b', emailSent: false, held: true },
        { email: 'c@example.com', ok: false, error: 'Already invited', code: 'INVITE_PENDING' },
        // Recorded, the email not confirmed: it still counts as sent, as before.
        { email: 'd@example.com', ok: true, inviteId: 'invite_d', emailSent: false },
      ])
    ).toEqual({
      sent: 2,
      held: 1,
      failed: [
        { email: 'c@example.com', ok: false, error: 'Already invited', code: 'INVITE_PENDING' },
      ],
    })
  })
})

describe('country names', () => {
  it('follow the page language, English by default', () => {
    expect(countryName('de')).toBe('Germany')
    expect(countryName('DE', 'de')).toBe('Deutschland')
  })
})
