import { describe, expect, it } from 'vitest'
import { canChangePlan } from '../can-change-plan'
import { PERMISSIONS } from '@/lib/shared/permissions'

const manager = [PERMISSIONS.BILLING_MANAGE]

describe('canChangePlan', () => {
  it.each([
    ['an ended card-free trial (no billing account)', true, false],
    ['a paid, past-due or cancelling plan', false, true],
    ['free after a cancelled subscription', true, true],
  ])('lets a billing manager choose a plan on %s', (_state, canUpgrade, canManageBilling) => {
    expect(canChangePlan({ enabled: true, canUpgrade, canManageBilling }, manager)).toBe(true)
    expect(canChangePlan({ enabled: true, canUpgrade, canManageBilling }, new Set(manager))).toBe(
      true
    )
  })

  it('refuses when the billing projection allows no change', () => {
    expect(
      canChangePlan({ enabled: true, canUpgrade: false, canManageBilling: false }, manager)
    ).toBe(false)
  })

  it('refuses on an install that does not sell plans', () => {
    expect(
      canChangePlan({ enabled: false, canUpgrade: true, canManageBilling: true }, manager)
    ).toBe(false)
  })

  it('refuses a teammate without billing.manage', () => {
    expect(
      canChangePlan({ enabled: true, canUpgrade: true, canManageBilling: true }, [
        PERMISSIONS.SETTINGS_MANAGE,
      ])
    ).toBe(false)
  })
})
