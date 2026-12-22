import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { fetchBillingCatalogueFn, fetchDowngradePreviewFn } from '../billing'

const deps = vi.hoisted(() => ({
  auth: vi.fn(),
  cloud: vi.fn(),
  catalogue: vi.fn(),
  usage: vi.fn(),
  Unavailable: class extends Error {},
}))

vi.mock('@/lib/server/functions/auth-helpers', () => ({ requireAuth: deps.auth }))
vi.mock('@/lib/server/domains/settings/cloud/cloud.service', () => ({ getCloudConfig: deps.cloud }))
vi.mock('@/lib/server/control-plane/client', () => ({
  fetchBillingCatalogue: deps.catalogue,
  ControlPlaneUnavailableError: deps.Unavailable,
}))
vi.mock('@/lib/server/domains/settings/tier-limits.service', () => ({ getTierLimits: () => ({}) }))
vi.mock('@/lib/server/domains/principals/seat-usage', () => ({
  countSeatUsage: () => ({ used: 1, pendingInvites: 0, members: 1 }),
}))
vi.mock('@/lib/server/domains/ai/ai-budget', () => ({ aiBudgetWindow: () => ({}) }))
vi.mock('@/lib/server/domains/ai/usage-counter', () => ({ aiTokensInWindow: () => 0 }))
vi.mock('@/lib/server/domains/billing/usage-counts', () => ({
  parseTargetPlanId: (value: string) => value,
  loadUsageCounts: deps.usage,
}))
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const chain = {
      validator: () => chain,
      handler: (fn: unknown) => fn,
    }
    return chain
  },
}))

const advertised = { currency: 'usd', plans: [{ id: 'business', priceMonthlyCents: 9000 }] }
const full = {
  ...advertised,
  paidDowngradeAt: '2031-06-01T00:00:00.000Z',
  paidDowngradeSamePeriodOnly: true,
  scheduledDowngrade: {
    planId: 'pro',
    revision: 'eb9da067-0259-4929-8872-96a35d5c3cde',
    effectiveAt: '2031-06-01T00:00:00.000Z',
    billingPeriod: 'monthly',
    brandingRemoval: true,
  },
}

describe('billing catalogue audience', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    deps.auth.mockResolvedValue({ permissions: [] })
    deps.cloud.mockResolvedValue({ enabled: true })
    deps.catalogue.mockResolvedValue(full)
  })

  it('keeps dates, add-on constraints and pending changes out of upgrade offers', async () => {
    expect(await fetchBillingCatalogueFn()).toEqual(advertised)
    deps.auth.mockResolvedValue({ permissions: [PERMISSIONS.BILLING_MANAGE] })
    expect(await fetchBillingCatalogueFn()).toEqual(full)
    expect(full.scheduledDowngrade.revision).toBeDefined()
  })

  it('keeps self-hosted catalogue and downgrade requests local', async () => {
    deps.auth.mockResolvedValue({ permissions: [PERMISSIONS.BILLING_MANAGE] })
    deps.cloud.mockResolvedValue({ enabled: false })
    expect(await fetchBillingCatalogueFn()).toBeNull()
    await expect(fetchDowngradePreviewFn({ data: { planId: 'free' } })).rejects.toThrow(
      'unavailable'
    )
    expect(deps.auth).toHaveBeenLastCalledWith({ permission: PERMISSIONS.BILLING_MANAGE })
    expect(deps.catalogue).not.toHaveBeenCalled()
    expect(deps.usage).not.toHaveBeenCalled()
  })
})

describe('downgrade previews when the Cloud catalogue is unavailable', () => {
  const lapsed = {
    enabled: true,
    plan: 'free',
    subscriptionStatus: null,
    trialActive: false,
    trialExpiresAt: '2025-01-01T00:00:00.000Z',
    entitlements: {},
  }

  beforeEach(() => {
    vi.clearAllMocks()
    deps.auth.mockResolvedValue({ permissions: [PERMISSIONS.BILLING_MANAGE] })
    deps.cloud.mockResolvedValue(lapsed)
    deps.usage.mockResolvedValue({ maxBoards: 4 })
    deps.catalogue.mockRejectedValue(new deps.Unavailable())
  })

  it('shows the local Free limits after a trial ends without retrying the catalogue', async () => {
    const preview = await fetchDowngradePreviewFn({ data: { planId: 'free' } })
    expect(preview).toMatchObject({
      planId: 'free',
      planName: 'Free',
      issues: [{ key: 'maxBoards', used: 4, cap: 1 }],
      approval: null,
      samePeriodOnly: false,
    })
    expect(deps.auth).toHaveBeenCalledWith({ permission: PERMISSIONS.BILLING_MANAGE })
    expect(deps.catalogue).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['active subscription', { plan: 'business', subscriptionStatus: 'active' }],
    ['overdue subscription', { plan: 'business', subscriptionStatus: 'past_due' }],
    ['running trial', { plan: 'business', trialActive: true }],
    ['Free without a trial', { trialExpiresAt: null }],
    ['Free with a live subscription', { subscriptionStatus: 'active' }],
  ])('requires the catalogue for a Free preview on %s', async (_, current) => {
    deps.cloud.mockResolvedValue({ ...lapsed, ...current })
    await expect(fetchDowngradePreviewFn({ data: { planId: 'free' } })).rejects.toBeInstanceOf(
      deps.Unavailable
    )
    expect(deps.catalogue).toHaveBeenCalledTimes(1)
  })

  it('stops if a paid subscription starts during the catalogue request', async () => {
    deps.cloud
      .mockResolvedValueOnce(lapsed)
      .mockResolvedValue({ ...lapsed, plan: 'business', subscriptionStatus: 'active' })
    await expect(fetchDowngradePreviewFn({ data: { planId: 'free' } })).rejects.toBeInstanceOf(
      deps.Unavailable
    )
    expect(deps.catalogue).toHaveBeenCalledTimes(1)
  })

  it('keeps the catalogue requirement for paid plans and passes through unexpected errors', async () => {
    await expect(fetchDowngradePreviewFn({ data: { planId: 'pro' } })).rejects.toBeInstanceOf(
      deps.Unavailable
    )
    deps.catalogue.mockRejectedValueOnce(new Error('unexpected failure'))
    await expect(fetchDowngradePreviewFn({ data: { planId: 'free' } })).rejects.toThrow(
      'unexpected failure'
    )
  })

  it('keeps the exact pending approval when moving a paid workspace to Free', async () => {
    deps.cloud.mockResolvedValue({ ...lapsed, plan: 'business', subscriptionStatus: 'active' })
    deps.catalogue.mockResolvedValue({ ...full, currentBillingPeriod: 'annual' })
    const preview = await fetchDowngradePreviewFn({ data: { planId: 'free' } })
    expect(preview.approval).toEqual({
      planId: 'business',
      billingPeriod: 'annual',
      effectiveAt: full.paidDowngradeAt,
      revision: full.scheduledDowngrade.revision,
    })
    expect(deps.catalogue).toHaveBeenCalledTimes(1)
  })
})
