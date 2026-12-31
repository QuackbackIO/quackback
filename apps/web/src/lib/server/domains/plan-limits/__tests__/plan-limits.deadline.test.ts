import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/server/db', () => ({ db: {}, settings: {} }))

import { nextPlanLimitsWorkAt, PLAN_LIMITS_WAKE_WINDOW_MS } from '../plan-limits.deadline'
import type { BillingProjection } from '@/lib/server/domains/settings/cloud/billing-projection'

const HOUR = 60 * 60_000
const DAY = 24 * HOUR

const LIMITS = {
  maxBoards: 25,
  maxPosts: 1_000,
  maxTeamSeats: 10,
  maxStatusComponents: 25,
  maxCustomRoles: 5,
  maxSendingDomains: 3,
  aiTokensPerMonth: 100_000,
  emailsPerMonth: null,
  apiRequestsPerMonth: 100_000,
  apiRequestsPerMinute: 600,
  maxInboundEmailAddresses: null,
  maxHelpCenterLocales: null,
  maxStatusSubscribers: null,
  maxStatusMonitors: null,
  minStatusMonitorIntervalSeconds: null,
  maxStatusMonitorLocations: null,
  portalInvitesPerDay: null,
  teamInvitesPerDay: null,
}

const projection = (planLimitsExpireAt: string | null): BillingProjection => ({
  version: 7,
  effectivePlan: 'pro',
  trialStartedAt: '2026-11-20T00:00:00.000Z',
  trialExpiresAt: '2026-12-04T00:00:00.000Z',
  subscriptionStatus: null,
  entitlements: {},
  freeLimits: { ...LIMITS, maxBoards: 1 },
  planLimits: LIMITS,
  planLimitsExpireAt,
  canUpgrade: true,
  canManageBilling: false,
  renewalAt: null,
  cancellationAt: null,
})

const SINCE = '2026-12-01T09:00:00.000Z'
const END = '2026-12-08T12:00:00.000Z'
const REMIND = Date.parse(END) - 2 * DAY

const state = (emailsSent: string[] = ['start']) => ({
  since: SINCE,
  graceEndsAt: END,
  fromPlan: 'pro',
  fromFeatures: {},
  limitsKey: 'k',
  emailsSent,
})

const at = (inputs: Parameters<typeof nextPlanLimitsWorkAt>[0], now: number | string) =>
  nextPlanLimitsWorkAt(inputs, new Date(now))?.toISOString() ?? null

describe('nextPlanLimitsWorkAt', () => {
  it('has nothing to do for a workspace with no grace and no term ending', () => {
    expect(at({ planLimitsState: null, cloud: null }, SINCE)).toBeNull()
    expect(at({ planLimitsState: null, cloud: { projection: projection(null) } }, SINCE)).toBeNull()
  })

  it("wakes for the term's expiry, which can start a grace", () => {
    const cloud = { projection: projection('2026-12-04T00:00:00.000Z') }
    expect(at({ planLimitsState: null, cloud }, '2026-12-02T00:00:00.000Z')).toBe(
      '2026-12-04T00:00:00.000Z'
    )
  })

  it('wakes for the reminder, then the end of the grace, as each email is sent', () => {
    const now = Date.parse(SINCE) + HOUR
    expect(at({ planLimitsState: state(), cloud: null }, now)).toBe(new Date(REMIND).toISOString())
    expect(at({ planLimitsState: state(['start', 'reminder']), cloud: null }, now)).toBe(END)
    expect(
      at({ planLimitsState: state(['start', 'reminder', 'enforced']), cloud: null }, now)
    ).toBeNull()
  })

  it('keeps a moment due until its email is sent, so the next hourly slot can send it', () => {
    // Woken at the reminder: still due a while after it, until the slot runs.
    const justAfter = REMIND + 40 * 60_000
    expect(at({ planLimitsState: state(), cloud: null }, justAfter)).toBe(
      new Date(REMIND).toISOString()
    )
  })

  it('gives up on a moment after the window, so an email that never completes never keeps a workspace awake', () => {
    const past = REMIND + PLAN_LIMITS_WAKE_WINDOW_MS
    expect(at({ planLimitsState: state(), cloud: null }, past)).toBe(END)
    const cloud = { projection: projection('2026-12-04T00:00:00.000Z') }
    expect(
      at(
        { planLimitsState: null, cloud },
        Date.parse('2026-12-04T00:00:00.000Z') + PLAN_LIMITS_WAKE_WINDOW_MS
      )
    ).toBeNull()
  })

  it('catches a start email that did not finish', () => {
    expect(at({ planLimitsState: state([]), cloud: null }, Date.parse(SINCE) + HOUR)).toBe(SINCE)
  })

  it('takes the earliest of every moment, and ignores a malformed state', () => {
    const cloud = { projection: projection('2026-12-05T00:00:00.000Z') }
    expect(at({ planLimitsState: state(), cloud }, Date.parse(SINCE) + HOUR)).toBe(
      '2026-12-05T00:00:00.000Z'
    )
    expect(at({ planLimitsState: { since: 'nope' }, cloud: null }, SINCE)).toBeNull()
  })
})
