import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { fetchBillingCatalogueFn, fetchDowngradePreviewFn } from '../billing'

const deps = vi.hoisted(() => ({
  auth: vi.fn(),
  cloud: vi.fn(),
  catalogue: vi.fn(),
  usage: vi.fn(),
}))

vi.mock('@/lib/server/functions/auth-helpers', () => ({ requireAuth: deps.auth }))
vi.mock('@/lib/server/domains/settings/cloud/cloud.service', () => ({ getCloudConfig: deps.cloud }))
vi.mock('@/lib/server/control-plane/client', () => ({ fetchBillingCatalogue: deps.catalogue }))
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
