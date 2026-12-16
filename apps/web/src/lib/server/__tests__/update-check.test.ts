import { afterEach, describe, expect, it, vi } from 'vitest'

const flags = vi.hoisted(() => ({ pooled: false, disableUpdateCheck: false }))

vi.mock('@/lib/server/config', () => ({
  config: {
    get isPooledTenancy() {
      return flags.pooled
    },
    get disableUpdateCheck() {
      return flags.disableUpdateCheck
    },
  },
}))

import { updateCheckAllowedHere } from '../update-check'

describe('updateCheckAllowedHere', () => {
  afterEach(() => {
    flags.pooled = false
    flags.disableUpdateCheck = false
  })

  it('allows the check on a self-hosted install', () => {
    expect(updateCheckAllowedHere(false)).toBe(true)
  })

  it('never allows it on a cloud workspace', () => {
    expect(updateCheckAllowedHere(true)).toBe(false)
  })

  it('never allows it on the pooled Cloud fleet, whatever the billing record says', () => {
    flags.pooled = true
    expect(updateCheckAllowedHere(false)).toBe(false)
  })

  it('honours DISABLE_UPDATE_CHECK on a self-hosted install', () => {
    flags.disableUpdateCheck = true
    expect(updateCheckAllowedHere(false)).toBe(false)
  })
})
