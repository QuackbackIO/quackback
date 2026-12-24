import { describe, expect, it } from 'vitest'
import { OSS_TIER_LIMITS } from '../tier-limits.types'
import { mergeTierLimits, resolveEffectiveTierLimits } from '../tier-limits.service'
import {
  overlayProjectedLimits,
  parseBillingProjection,
  type BillingProjection,
  type ProjectedLimits,
} from '../cloud/billing-projection'
import {
  STATUS_MONITOR_INTERVAL_FLOOR_SECONDS,
  checkedMonitorsAllowed,
  monitorIntervalFloor,
  monitorIntervalWithinPlan,
  statusMonitorLimitError,
} from '../status-monitor-limits'

const MONITOR_KEYS = [
  'maxStatusMonitors',
  'minStatusMonitorIntervalSeconds',
  'maxStatusMonitorLocations',
] as const

const LIMITS: ProjectedLimits = {
  maxBoards: 1,
  maxPosts: 50,
  maxTeamSeats: 1,
  maxStatusComponents: 3,
  maxCustomRoles: 0,
  maxSendingDomains: 0,
  aiTokensPerMonth: 400_000,
  emailsPerMonth: 250,
  apiRequestsPerMonth: 10_000,
  apiRequestsPerMinute: 60,
  maxInboundEmailAddresses: 1,
  maxHelpCenterLocales: 1,
  maxStatusSubscribers: 100,
  maxStatusMonitors: 0,
  minStatusMonitorIntervalSeconds: null,
  maxStatusMonitorLocations: 0,
  portalInvitesPerDay: null,
  teamInvitesPerDay: null,
}

const PRO_LIMITS: ProjectedLimits = {
  ...LIMITS,
  maxStatusMonitors: 10,
  minStatusMonitorIntervalSeconds: 60,
  maxStatusMonitorLocations: 1,
}

const PROJECTION: BillingProjection = {
  version: 1,
  effectivePlan: 'pro',
  trialStartedAt: null,
  trialExpiresAt: null,
  subscriptionStatus: 'active',
  entitlements: {},
  freeLimits: LIMITS,
  planLimits: PRO_LIMITS,
  planLimitsExpireAt: null,
  canUpgrade: true,
  canManageBilling: true,
  renewalAt: null,
  cancellationAt: null,
}

const NOW = new Date('2026-12-02T12:00:00.000Z')

describe('status monitor tier limits', () => {
  it('are unlimited on a self-host and when a stored row omits them', () => {
    for (const key of MONITOR_KEYS) {
      expect(OSS_TIER_LIMITS[key]).toBeNull()
      expect(mergeTierLimits({ maxBoards: 2 })[key]).toBeNull()
    }
  })

  it('reads the keys from a projection that carries them', () => {
    const parsed = parseBillingProjection(PROJECTION)
    expect(parsed?.planLimits.maxStatusMonitors).toBe(10)
    expect(parsed?.planLimits.minStatusMonitorIntervalSeconds).toBe(60)
    expect(parsed?.planLimits.maxStatusMonitorLocations).toBe(1)
    expect(parsed?.freeLimits.maxStatusMonitors).toBe(0)
  })

  it('treats a projection written before the keys existed as unlimited', () => {
    const {
      maxStatusMonitors: _a,
      minStatusMonitorIntervalSeconds: _b,
      maxStatusMonitorLocations: _c,
      ...legacy
    } = PRO_LIMITS
    const parsed = parseBillingProjection({
      ...PROJECTION,
      freeLimits: legacy,
      planLimits: legacy,
    })
    expect(parsed).not.toBeNull()
    for (const key of MONITOR_KEYS) expect(parsed?.planLimits[key]).toBeNull()
  })

  it('applies the projected plan to a workspace with no operator row', () => {
    const effective = resolveEffectiveTierLimits(null, parseBillingProjection(PROJECTION), NOW)
    expect(effective.maxStatusMonitors).toBe(10)
    expect(effective.minStatusMonitorIntervalSeconds).toBe(60)
    expect(effective.maxStatusMonitorLocations).toBe(1)
  })

  it('applies the Free caps once the access window ends', () => {
    const lapsed = parseBillingProjection({
      ...PROJECTION,
      planLimitsExpireAt: '2026-12-01T00:00:00.000Z',
    })
    const effective = resolveEffectiveTierLimits(null, lapsed, NOW)
    expect(effective.maxStatusMonitors).toBe(0)
    expect(effective.maxStatusMonitorLocations).toBe(0)
    expect(checkedMonitorsAllowed(effective)).toBe(false)
  })

  it('overlays the shorter interval floor, since a lower minimum is the more generous one', () => {
    const baseline = { ...OSS_TIER_LIMITS, minStatusMonitorIntervalSeconds: 60 }
    const overlaid = overlayProjectedLimits(baseline, {
      ...PRO_LIMITS,
      minStatusMonitorIntervalSeconds: 30,
    })
    expect(overlaid.minStatusMonitorIntervalSeconds).toBe(30)
    // Counts still take the larger cap.
    const counts = overlayProjectedLimits({ ...OSS_TIER_LIMITS, maxStatusMonitors: 50 }, PRO_LIMITS)
    expect(counts.maxStatusMonitors).toBe(50)
  })

  it('takes the floor from whichever side sets one', () => {
    // An operator row written before the key existed reads as null: the plan's floor applies.
    expect(
      overlayProjectedLimits(OSS_TIER_LIMITS, PRO_LIMITS).minStatusMonitorIntervalSeconds
    ).toBe(60)
    expect(
      overlayProjectedLimits(
        { ...OSS_TIER_LIMITS, minStatusMonitorIntervalSeconds: 45 },
        { ...PRO_LIMITS, minStatusMonitorIntervalSeconds: null }
      ).minStatusMonitorIntervalSeconds
    ).toBe(45)
  })

  it('keeps the plan floor over a Free floor of none, so Pro checks no faster than a minute', () => {
    expect(LIMITS.minStatusMonitorIntervalSeconds).toBeNull()
    const stored = resolveEffectiveTierLimits(
      { maxBoards: 5 },
      parseBillingProjection(PROJECTION),
      NOW
    )
    expect(stored.minStatusMonitorIntervalSeconds).toBe(60)
    expect(monitorIntervalFloor(stored)).toBe(60)
  })
})

describe('checkedMonitorsAllowed', () => {
  it('is false only when the plan allows no checked monitors', () => {
    expect(checkedMonitorsAllowed({ maxStatusMonitors: 0 })).toBe(false)
    expect(checkedMonitorsAllowed({ maxStatusMonitors: 10 })).toBe(true)
    expect(checkedMonitorsAllowed({ maxStatusMonitors: null })).toBe(true)
  })
})

describe('monitor interval floor', () => {
  it('is 60 seconds on a self-host with no limits', () => {
    expect(STATUS_MONITOR_INTERVAL_FLOOR_SECONDS).toBe(60)
    expect(monitorIntervalFloor(OSS_TIER_LIMITS)).toBe(60)
  })

  it('is the plan minimum when one is set', () => {
    expect(monitorIntervalFloor({ minStatusMonitorIntervalSeconds: 300 })).toBe(300)
  })

  it('never drops below 60 seconds, whatever the plan says', () => {
    expect(monitorIntervalFloor({ minStatusMonitorIntervalSeconds: 5 })).toBe(60)
    expect(monitorIntervalFloor({ minStatusMonitorIntervalSeconds: 0 })).toBe(60)
  })

  it('raises an interval below the floor and keeps one above it', () => {
    const pro = { minStatusMonitorIntervalSeconds: 60 }
    expect(monitorIntervalWithinPlan(10, pro)).toBe(60)
    expect(monitorIntervalWithinPlan(60, pro)).toBe(60)
    expect(monitorIntervalWithinPlan(300, pro)).toBe(300)
    expect(monitorIntervalWithinPlan(45, OSS_TIER_LIMITS)).toBe(60)
    expect(monitorIntervalWithinPlan(90, OSS_TIER_LIMITS)).toBe(90)
  })
})

describe('statusMonitorLimitError', () => {
  it('is null when unlimited', () => {
    expect(statusMonitorLimitError(10_000, { maxStatusMonitors: null })).toBeNull()
  })

  it('is null while the count is under the cap', () => {
    expect(statusMonitorLimitError(9, { maxStatusMonitors: 10 })).toBeNull()
  })

  it('refuses once the count meets the cap', () => {
    const error = statusMonitorLimitError(10, { maxStatusMonitors: 10 })
    expect(error?.limit).toBe('maxStatusMonitors')
    expect(error?.current).toBe(10)
    expect(error?.max).toBe(10)
    expect(error?.message).toContain('(10)')
  })

  it('says checked monitors are not on the plan when the cap is 0', () => {
    const error = statusMonitorLimitError(0, { maxStatusMonitors: 0 })
    expect(error?.limit).toBe('maxStatusMonitors')
    expect(error?.message).toBe(
      'Checked monitors are not included on your plan. Upgrade to add them.'
    )
  })
})
