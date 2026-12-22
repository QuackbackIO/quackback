import { describe, expect, it } from 'vitest'
import { quackbackConfigSchema } from '@/lib/server/config-file/schema'
import { OSS_TIER_LIMITS } from '../tier-limits.types'
import { mergeTierLimits, resolveEffectiveTierLimits } from '../tier-limits.service'
import {
  parseBillingProjection,
  type BillingProjection,
  type ProjectedLimits,
} from '../cloud/billing-projection'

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
  portalInvitesPerDay: 20,
  teamInvitesPerDay: null,
}

const PROJECTION: BillingProjection = {
  version: 1,
  effectivePlan: 'pro',
  trialStartedAt: null,
  trialExpiresAt: null,
  subscriptionStatus: 'active',
  entitlements: {},
  freeLimits: LIMITS,
  planLimits: { ...LIMITS, portalInvitesPerDay: 200 },
  planLimitsExpireAt: null,
  canUpgrade: true,
  canManageBilling: true,
  renewalAt: null,
  cancellationAt: null,
}

const NOW = new Date('2026-12-02T12:00:00.000Z')

const config = (tierLimits: Record<string, unknown>) =>
  quackbackConfigSchema.safeParse({
    apiVersion: 'quackback.io/v1',
    kind: 'QuackbackConfig',
    spec: { tierLimits },
  })

describe('portalInvitesPerDay', () => {
  it('is unlimited by default and when a stored row leaves it out', () => {
    expect(OSS_TIER_LIMITS.portalInvitesPerDay).toBeNull()
    expect(mergeTierLimits({ maxBoards: 3 }).portalInvitesPerDay).toBeNull()
    expect(mergeTierLimits({ portalInvitesPerDay: 25 }).portalInvitesPerDay).toBe(25)
  })

  it('reads the limit from a projection', () => {
    const parsed = parseBillingProjection(PROJECTION)
    expect(parsed?.freeLimits.portalInvitesPerDay).toBe(20)
    expect(resolveEffectiveTierLimits(null, parsed, NOW).portalInvitesPerDay).toBe(200)
  })

  it('treats a projection written before the key existed as unlimited', () => {
    const { portalInvitesPerDay: _omitted, ...legacy } = LIMITS
    const parsed = parseBillingProjection({ ...PROJECTION, freeLimits: legacy, planLimits: legacy })
    expect(parsed).not.toBeNull()
    expect(parsed?.planLimits.portalInvitesPerDay).toBeNull()
    expect(resolveEffectiveTierLimits(null, parsed, NOW).portalInvitesPerDay).toBeNull()
  })

  it('rejects a projection whose limit is not a whole number', () => {
    expect(
      parseBillingProjection({
        ...PROJECTION,
        planLimits: { ...LIMITS, portalInvitesPerDay: 1.5 },
      })
    ).toBeNull()
  })

  it('is accepted by the config file as a whole number or null', () => {
    const set = config({ portalInvitesPerDay: 25 })
    expect(set.success && set.data.spec.tierLimits).toEqual({ portalInvitesPerDay: 25 })
    const unlimited = config({ portalInvitesPerDay: null })
    expect(unlimited.success && unlimited.data.spec.tierLimits).toEqual({
      portalInvitesPerDay: null,
    })
    expect(config({ maxBoards: 3 }).success).toBe(true)
  })

  it('has a team counterpart that reads the same way', () => {
    expect(OSS_TIER_LIMITS.teamInvitesPerDay).toBeNull()
    const limited = { ...LIMITS, teamInvitesPerDay: 10 }
    const parsed = parseBillingProjection({
      ...PROJECTION,
      freeLimits: limited,
      planLimits: limited,
    })
    expect(resolveEffectiveTierLimits(null, parsed, NOW).teamInvitesPerDay).toBe(10)
    const { teamInvitesPerDay: _omitted, ...legacy } = LIMITS
    const older = parseBillingProjection({ ...PROJECTION, freeLimits: legacy, planLimits: legacy })
    expect(resolveEffectiveTierLimits(null, older, NOW).teamInvitesPerDay).toBeNull()
    expect(config({ teamInvitesPerDay: 10 }).success).toBe(true)
    expect(config({ teamInvitesPerDay: 1.5 }).success).toBe(false)
  })

  it.each([-1, 1.5, '3'])('is refused by the config file given %j', (value) => {
    const refused = config({ portalInvitesPerDay: value })
    expect(refused.success).toBe(false)
    if (!refused.success) {
      expect(refused.error.issues.map((issue) => issue.path.join('.'))).toEqual([
        'spec.tierLimits.portalInvitesPerDay',
      ])
    }
  })
})
