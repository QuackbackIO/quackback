import { describe, expect, it } from 'vitest'
import type { LaunchStatus } from '@/lib/shared/launch-checklist'
import { launchStatusRefetchInterval } from '../use-launch-plan'

const AT = '2026-12-02T09:00:00.000Z'

const supportAndFeedback: LaunchStatus = {
  hasBoards: true,
  hasPublicBoard: true,
  memberCount: 1,
  hasBranding: false,
  goals: ['customer_support'],
  inLaunchWindow: true,
  features: {
    supportInbox: true,
    helpCenter: false,
    statusPage: false,
    integrations: true,
    assistant: false,
  },
}

describe('launch status polling', () => {
  it('polls in the launch window while a module waits on its first customer', () => {
    expect(launchStatusRefetchInterval(supportAndFeedback)).toBe(15_000)
  })

  it('keeps polling with every step done, until every module has its first customer', () => {
    const steps = { ...supportAndFeedback, hasWidgetInstalled: true, hasWidgetEnabled: true }
    expect(launchStatusRefetchInterval(steps)).toBe(15_000)
    // Support's customer alone leaves feedback waiting.
    expect(launchStatusRefetchInterval({ ...steps, firstWins: { support: AT } })).toBe(15_000)
    expect(
      launchStatusRefetchInterval({ ...steps, firstWins: { support: AT, feedback: AT } })
    ).toBe(false)
  })

  it('stops outside the launch window', () => {
    expect(launchStatusRefetchInterval({ ...supportAndFeedback, inLaunchWindow: false })).toBe(
      false
    )
  })

  it('waits for data', () => {
    expect(launchStatusRefetchInterval(undefined)).toBe(false)
  })
})
