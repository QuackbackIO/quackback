import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import { ADD_REFUSAL_REASONS } from '@/lib/shared/team-people'
import { addRefusalText } from '../add-refusal-words'
import type { AddChip } from '../add-people'

const english = createIntl({ locale: 'en', messages: {} })
const german = createIntl({ locale: 'de', messages: de })

const maya: AddChip = {
  kind: 'person',
  principalId: 'principal_maya',
  name: 'Maya Chen',
  avatarUrl: null,
  detail: '',
}

describe('the Add people dialog words a refusal from its reason', () => {
  it('names a person by their chip and an address as typed', () => {
    expect(
      addRefusalText(
        english,
        { code: 'ALREADY_MEMBER', reason: 'member', principalId: 'principal_maya' },
        [maya]
      )
    ).toBe('Maya Chen is already on the team.')
    expect(
      addRefusalText(
        english,
        { code: 'INVITE_PENDING', reason: 'invite_pending', email: 'kim@example.com' },
        []
      )
    ).toBe('kim@example.com already has a pending invitation.')
  })

  it('says how many invitations are left today, or that there are none', () => {
    const words = (intl: typeof english, remaining: number) =>
      addRefusalText(intl, { code: 'TEAM_INVITE_LIMIT', remaining }, [])
    expect(words(english, 3)).toBe(
      'Invitations left today: 3. Add fewer people or try again later.'
    )
    expect(words(english, 0)).toBe("Today's invitation limit is reached. Try again later.")
    expect(words(german, 3)).toContain('Heute noch verfügbare Einladungen: 3.')
  })

  it('reads in the page language', () => {
    const text = addRefusalText(
      german,
      { code: 'INVITE_PENDING', reason: 'invite_pending', email: 'kim@example.com' },
      []
    )
    expect(text).toContain('kim@example.com')
    expect(text).not.toContain('pending invitation')
    expect(text).toBe(
      de['admin.settings.workspace.addPeopleDialog.refusal.invitePending'].replace(
        '{who}',
        'kim@example.com'
      )
    )
  })

  it('words every reason the server sends, none as the general failure', () => {
    const general = addRefusalText(english, { code: null }, [])
    expect(general).toBe("Couldn't add people. Try again.")
    for (const reason of ADD_REFUSAL_REASONS) {
      const text = addRefusalText(german, { code: 'VALIDATION_ERROR', reason, email: 'a@b.co' }, [])
      expect(text, reason).not.toBe(addRefusalText(german, { code: null }, []))
      expect(text, reason).not.toMatch(/\{|already|listed/)
    }
  })

  it('falls back to "this person" when a principal has no chip', () => {
    expect(
      addRefusalText(
        german,
        { code: 'NOT_ELIGIBLE', reason: 'not_signed_in', principalId: 'principal_gone' },
        []
      )
    ).toContain(de['admin.settings.workspace.addPeopleDialog.refusal.thisPerson'])
  })
})
