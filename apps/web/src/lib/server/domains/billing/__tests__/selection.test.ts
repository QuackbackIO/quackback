import { describe, expect, it } from 'vitest'
import type { BillingCatalogue } from '@/lib/server/control-plane/client'
import type { BillingProjectionOverview } from '../projection-overview'
import { reviewSelection } from '../selection'
import { billingSelection, type BillingSelection } from '../../api/billing-contract'

const free: BillingProjectionOverview = {
  plan: 'free',
  planName: 'Free',
  status: null,
  trialActive: false,
  trialExpiresAt: null,
  cancellationAt: null,
  renewalAt: null,
  canManageBilling: false,
  canUpgrade: true,
  purchasablePlans: [],
  seats: { used: 1, pending: 0, members: 1 },
  ai: null,
  hideBranding: false,
}
const paid: BillingProjectionOverview = {
  ...free,
  plan: 'pro',
  planName: 'Pro',
  status: 'active',
  canManageBilling: true,
}
const catalogue: BillingCatalogue = {
  version: 1,
  currency: 'usd',
  annualDiscountMonths: 2,
  recommendedPlanId: 'business',
  currentBillingPeriod: 'monthly',
  paidDowngradeAt: '2031-06-01T00:00:00.000Z',
  trialDays: 14,
  trialedPlanIds: ['business'],
  brandingRemoval: { monthlyCents: 600, annualCents: 6000 },
  plans: (['pro', 'business'] as const).map((id, i) => ({
    id,
    name: id,
    rank: i + 1,
    priceMonthlyCents: 2000 * (i + 1),
    priceYearlyCents: 20000 * (i + 1),
    billedPer: 'workspace',
    bestFor: '',
    highlights: [],
    recommended: i === 1,
  })),
}
const subscribe = { action: 'upgrade', planId: 'business', billingPeriod: 'annual' } as const

describe('billing requests use the same plan actions and prices as the dashboard', () => {
  const higher = { ...paid, plan: 'business' as const, planName: 'Business' }
  const lower = { action: 'downgrade', planId: 'pro', billingPeriod: 'annual' } as const
  const pending = {
    planId: 'pro' as const,
    billingPeriod: 'monthly' as const,
    effectiveAt: catalogue.paidDowngradeAt!,
    brandingRemoval: false,
    revision: '0145b3af-b09e-4e0c-92e0-62dc3975ea07',
  }
  const scheduled = { ...catalogue, scheduledDowngrade: pending }
  it('binds a lower paid tier to the live renewal date and the change being replaced', () => {
    const result = reviewSelection({ ...lower, brandingRemoval: true }, higher, scheduled)
    expect(result.summary).toMatchObject({
      scheduledDowngrade: pending,
      effectiveAt: pending.effectiveAt,
      planCents: 20000,
      billingPeriod: 'annual',
      addOnCents: 6000,
    })
    expect(result.action).toEqual({
      action: 'checkout',
      planId: 'pro',
      billingPeriod: 'annual',
      brandingRemoval: true,
      downgrade: {
        planId: 'business',
        billingPeriod: 'monthly',
        effectiveAt: pending.effectiveAt,
        revision: pending.revision,
      },
    })
    expect(result.checkLimits).toBe(true)
  })
  it('only offers the current period when a change would charge an add-on early', () => {
    const fixed = { ...catalogue, paidDowngradeSamePeriodOnly: true as const }
    expect(() => reviewSelection(lower, higher, fixed)).toThrow()
    expect(
      reviewSelection({ ...lower, billingPeriod: 'monthly' }, higher, fixed).summary.effectiveAt
    ).toBe(catalogue.paidDowngradeAt)
  })

  it('stops a paid downgrade when the renewal cannot be confirmed', () => {
    for (const fields of [
      { paidDowngradeAt: undefined },
      { currentBillingPeriod: null },
      { paidDowngradeAt: 'bad' },
      { paidDowngradeAt: '2030-12-01T12:00:00Z' },
    ])
      expect(() => reviewSelection(lower, higher, { ...scheduled, ...fields })).toThrow()
    expect(() =>
      reviewSelection(lower, higher, { ...catalogue, paidDowngradeAt: undefined })
    ).toThrow()
    expect(() =>
      reviewSelection(lower, { ...higher, cancellationAt: pending.effectiveAt }, catalogue)
    ).toThrow()
    const trial = reviewSelection(
      lower,
      { ...higher, trialActive: true, status: 'trialing' },
      catalogue
    )
    expect(trial.summary.effectiveAt).toBeUndefined()
    expect(trial.action).not.toHaveProperty('downgrade')
  })
  it('keeps the current plan by revision, without checkout, and protects pending changes', () => {
    const result = reviewSelection({ action: 'resume' }, higher, scheduled)
    expect(result.summary).toMatchObject({
      scheduledDowngrade: pending,
      planId: 'business',
      billingPeriod: 'monthly',
      planCents: 4000,
    })
    expect(result.action).toEqual({ action: 'keep-plan', revision: pending.revision })
    expect(() =>
      reviewSelection({ action: 'resume' }, { ...higher, canManageBilling: false }, scheduled)
    ).toThrow()
    expect(() => reviewSelection({ action: 'resume' }, paid, scheduled)).toThrow()
    expect(() => reviewSelection({ ...subscribe, action: 'switch' }, higher, scheduled)).toThrow()
    expect(() =>
      reviewSelection({ action: 'branding', billingPeriod: 'monthly' }, higher, scheduled)
    ).toThrow()
    const cancel = reviewSelection({ action: 'cancel' }, higher, scheduled)
    expect(cancel.summary.scheduledDowngrade).toEqual(pending)
    expect(cancel.action).toEqual({
      action: 'downgrade',
      planId: 'free',
      revision: pending.revision,
    })
    expect(reviewSelection({ action: 'portal', flow: 'card' }, higher, scheduled).action).toEqual({
      action: 'portal',
    })
  })
  it('previews the entire annual amount and the separate recurring add-on', () => {
    const result = reviewSelection({ ...subscribe, brandingRemoval: true }, paid, catalogue)
    expect(result).toMatchObject({
      summary: {
        currentPlan: 'pro',
        currentPeriod: 'monthly',
        planCents: 40000,
        addOnCents: 6000,
        billingPeriod: 'annual',
      },
      checkLimits: false,
      action: { ...subscribe, action: 'checkout', brandingRemoval: true },
    })
  })
  it.each([0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'rejects an unusable price of %s',
    (priceYearlyCents) => {
      const plans = catalogue.plans.map((p) => ({ ...p, priceYearlyCents }))
      expect(() => reviewSelection(subscribe, paid, { ...catalogue, plans })).toThrow()
    }
  )
  it('refuses absent, ambiguous and per-seat prices', () => {
    const plan = catalogue.plans[1]
    for (const plans of [[], [plan, plan], [{ ...plan, billedPer: 'seat' as const }]]) {
      expect(() => reviewSelection(subscribe, paid, { ...catalogue, plans })).toThrow()
    }
  })
  it('checks caps for lower plans and cancellation', () => {
    const higher = { ...paid, plan: 'business' as const }
    const lower = { planId: 'pro', billingPeriod: 'monthly' } as const
    expect(reviewSelection({ ...lower, action: 'downgrade' }, higher, catalogue)).toMatchObject({
      checkLimits: true,
      action: { ...lower, action: 'checkout' },
      summary: { planCents: 2000 },
    })
    for (const action of ['upgrade', 'switch'] as const)
      expect(() => reviewSelection({ ...lower, action }, higher, catalogue)).toThrow()
    expect(() => reviewSelection({ ...subscribe, action: 'downgrade' }, paid, catalogue)).toThrow()
    expect(reviewSelection({ action: 'cancel' }, paid, catalogue)).toMatchObject({
      checkLimits: true,
      action: { action: 'downgrade', planId: 'free' },
      summary: { planCents: 0, billingPeriod: null },
    })
    expect(() => reviewSelection({ action: 'cancel' }, free, catalogue)).toThrow()
  })
  it('separates changing the billing period from resuming a scheduled cancellation', () => {
    const cancellationAt = '2031-05-01T00:00:00Z'
    const ending = { ...paid, cancellationAt }
    const change = { action: 'switch', planId: 'pro', billingPeriod: 'annual' } as const
    expect(reviewSelection(change, paid, catalogue).summary.planCents).toBe(20000)
    expect(() =>
      reviewSelection({ ...change, billingPeriod: 'monthly' }, paid, catalogue)
    ).toThrow()
    expect(() => reviewSelection(change, ending, catalogue)).toThrow()
    expect(() => reviewSelection({ action: 'resume' }, paid, catalogue)).toThrow()
    expect(() =>
      reviewSelection({ action: 'resume' }, ending, { ...catalogue, currentBillingPeriod: null })
    ).toThrow()
    const resumed = reviewSelection({ action: 'resume' }, ending, catalogue)
    expect(resumed.action).toEqual({
      action: 'checkout',
      planId: 'pro',
      billingPeriod: 'monthly',
      resume: { planId: 'pro', billingPeriod: 'monthly', cancelAt: cancellationAt },
    })
  })
  it('uses trial history and the advertised trial length', () => {
    expect(reviewSelection({ action: 'trial', planId: 'pro' }, free, catalogue)).toMatchObject({
      action: { action: 'trial', planId: 'pro' },
      summary: { trialDays: 14, planCents: null },
    })
    expect(() =>
      reviewSelection({ action: 'trial', planId: 'business' }, free, catalogue)
    ).toThrow()
    expect(() => reviewSelection({ action: 'trial', planId: 'pro' }, paid, catalogue)).toThrow()
  })
  it('keeps hosted payment and branding actions explicit', () => {
    expect(reviewSelection({ action: 'portal', flow: 'card' }, paid, catalogue).action).toEqual({
      action: 'portal',
    })
    const details = { action: 'portal', flow: 'details' } as const
    expect(reviewSelection(details, paid, catalogue).action).toEqual(details)
    expect(() => reviewSelection(details, free, catalogue)).toThrow()
    const addon = { action: 'branding', billingPeriod: 'monthly' } as const
    const remove = { action: 'branding-remove' } as const
    const branded = { ...paid, hideBranding: true }
    expect(reviewSelection(addon, paid, catalogue).summary.addOnCents).toBe(600)
    expect(reviewSelection(remove, branded, catalogue).summary.addOnCents).toBe(0)
    expect(() => reviewSelection(addon, branded, catalogue)).toThrow()
    expect(() => reviewSelection(remove, paid, catalogue)).toThrow()
  })
  it('refuses all changes if neither commercial permission is active', () => {
    const disabled = { ...paid, canManageBilling: false, canUpgrade: false }
    const choices: BillingSelection[] = [
      subscribe,
      { action: 'portal', flow: 'card' },
      { action: 'trial', planId: 'business' },
      { action: 'cancel' },
      { action: 'branding', billingPeriod: 'monthly' },
    ]
    for (const choice of choices)
      expect(() => reviewSelection(choice, disabled, catalogue)).toThrow()
  })
  it('refuses extra fields that could alter an inferred plan or interval', () => {
    for (const input of [
      { action: 'resume', billingPeriod: 'annual' },
      { action: 'cancel', planId: 'pro' },
      { ...subscribe, planCents: 1 },
      { action: 'portal', flow: 'unknown' },
      { ...subscribe, planId: 'free' },
    ]) {
      expect(billingSelection.safeParse(input).success).toBe(false)
    }
  })
})
