import { afterEach, describe, expect, it } from 'vitest'
import { DISABLED_CLOUD_CONFIG, type CloudConfig } from '../cloud.types'
import { isEntitled } from '../entitlements'
import { shouldShowPoweredBy } from '../powered-by'

function cloudOn(overrides: Partial<CloudConfig> = {}): CloudConfig {
  return {
    ...DISABLED_CLOUD_CONFIG,
    enabled: true,
    plan: 'pro',
    ...overrides,
  }
}

describe('shouldShowPoweredBy', () => {
  it('always shows on a self-hosted install, even though isEntitled(hideBranding) is true', () => {
    expect(isEntitled(DISABLED_CLOUD_CONFIG, 'hideBranding')).toBe(true)
    expect(shouldShowPoweredBy(DISABLED_CLOUD_CONFIG)).toBe(true)
  })

  describe('HIDE_POWERED_BY on a self-hosted install', () => {
    afterEach(() => {
      delete process.env.HIDE_POWERED_BY
    })

    it('hides the badge when set to true', () => {
      process.env.HIDE_POWERED_BY = 'true'
      expect(shouldShowPoweredBy(DISABLED_CLOUD_CONFIG)).toBe(false)
    })

    it('keeps the badge for any other value, and never affects cloud', () => {
      process.env.HIDE_POWERED_BY = 'false'
      expect(shouldShowPoweredBy(DISABLED_CLOUD_CONFIG)).toBe(true)
      process.env.HIDE_POWERED_BY = 'true'
      expect(shouldShowPoweredBy(cloudOn({ entitlements: {} }))).toBe(true)
    })
  })

  it('is the same rule for portal, widget, and branded emails', () => {
    expect(shouldShowPoweredBy(DISABLED_CLOUD_CONFIG)).toBe(true)
    expect(shouldShowPoweredBy(cloudOn({ entitlements: { hideBranding: true } }))).toBe(false)
  })

  it('shows on cloud until the add-on is purchased', () => {
    expect(shouldShowPoweredBy(cloudOn({ entitlements: {} }))).toBe(true)
    expect(shouldShowPoweredBy(cloudOn({ entitlements: { hideBranding: false } }))).toBe(true)
  })

  it('hides on cloud only when the overlay is purchased', () => {
    expect(shouldShowPoweredBy(cloudOn({ entitlements: { hideBranding: true } }))).toBe(false)
  })
})
