/**
 * The role under an audit row's actor: the role they held by name when the
 * row recorded one, else the tier that older rows carry.
 */
import { describe, it, expect } from 'vitest'
import { createIntl } from 'react-intl'
import { actorRoleLabel } from '../audit-log-page'

const intl = createIntl({ locale: 'en', messages: {}, onError: () => {} })

describe('actorRoleLabel', () => {
  it('names the role the actor held, not their tier', () => {
    expect(actorRoleLabel({ actorRole: 'member', actorRoleName: 'Admin' }, intl)).toBe('Admin')
    expect(actorRoleLabel({ actorRole: 'member', actorRoleName: 'Billing bot' }, intl)).toBe(
      'Billing bot'
    )
  })

  it('keeps the tier label on rows that recorded no role name', () => {
    expect(actorRoleLabel({ actorRole: 'member', actorRoleName: null }, intl)).toBe('Member')
    expect(actorRoleLabel({ actorRole: 'admin', actorRoleName: null }, intl)).toBe('Admin')
    expect(actorRoleLabel({ actorRole: null, actorRoleName: null }, intl)).toBeNull()
  })
})
