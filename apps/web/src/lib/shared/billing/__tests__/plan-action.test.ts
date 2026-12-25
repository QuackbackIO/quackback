import { describe, expect, it } from 'vitest'
import {
  billingPlanAction,
  isPlanDowngrade,
  resumePeriod,
  type CataloguePlanId,
} from '../plan-action'
import type { BillingProjectionOverview } from '@/lib/server/domains/billing/projection-overview'

const unpaidFree: BillingProjectionOverview = {
  plan: 'free',
  planName: 'Free',
  status: null,
  trialActive: false,
  trialExpiresAt: null,
  renewalAt: null,
  cancellationAt: null,
  canUpgrade: true,
  canManageBilling: false,
  purchasablePlans: [
    { id: 'pro', name: 'Pro' },
    { id: 'business', name: 'Business' },
    { id: 'enterprise', name: 'Enterprise' },
  ],
  seats: { used: 1, pending: 0, members: 1 },
  ai: null,
  hideBranding: false,
}

describe('billingPlanAction', () => {
  it('offers a 7-day trial of untried paid plans on Free', () => {
    expect(billingPlanAction('free', unpaidFree).kind).toBe('current')
    expect(billingPlanAction('pro', unpaidFree)).toEqual({ kind: 'trial', planId: 'pro' })
    expect(billingPlanAction('business', unpaidFree)).toEqual({
      kind: 'trial',
      planId: 'business',
    })
  })

  it('does not re-trial a plan already in the ledger', () => {
    expect(billingPlanAction('pro', unpaidFree, ['pro'])).toEqual({
      kind: 'subscribe',
      planId: 'pro',
    })
    expect(billingPlanAction('business', unpaidFree, ['pro'])).toEqual({
      kind: 'trial',
      planId: 'business',
    })
  })

  it('ends an active trial via Free and converts other plans via checkout', () => {
    const trialing: BillingProjectionOverview = {
      ...unpaidFree,
      plan: 'pro',
      planName: 'Pro',
      trialActive: true,
      trialExpiresAt: '2026-09-01T00:00:00.000Z',
    }
    expect(billingPlanAction('pro', trialing).kind).toBe('current')
    expect(billingPlanAction('free', trialing).kind).toBe('downgrade')
    expect(billingPlanAction('business', trialing)).toEqual({
      kind: 'subscribe',
      planId: 'business',
    })
  })

  it('switches paid plans and always allows a Free downgrade', () => {
    const paid: BillingProjectionOverview = {
      ...unpaidFree,
      plan: 'pro',
      planName: 'Pro',
      status: 'active',
      canUpgrade: false,
      canManageBilling: true,
      renewalAt: '2026-09-14T00:00:00.000Z',
    }
    expect(billingPlanAction('pro', paid).kind).toBe('current')
    expect(billingPlanAction('business', paid)).toEqual({ kind: 'switch', planId: 'business' })
    expect(billingPlanAction('free', paid)).toEqual({ kind: 'downgrade', planId: 'free' })
    expect(billingPlanAction('pro', { ...paid, plan: 'business', planName: 'Business' })).toEqual({
      kind: 'downgrade',
      planId: 'pro',
    })
  })

  it('ranks a lower plan as a downgrade', () => {
    expect(isPlanDowngrade('scale', 'pro')).toBe(true)
    expect(isPlanDowngrade('pro', 'pro')).toBe(false)
    expect(isPlanDowngrade('pro', 'free')).toBe(true)
    expect(isPlanDowngrade('enterprise', 'business')).toBe(true)
  })

  it('does not let a complimentary grant self-downgrade', () => {
    const grant: BillingProjectionOverview = {
      ...unpaidFree,
      plan: 'enterprise',
      planName: 'Enterprise',
      status: null,
      canUpgrade: true,
      canManageBilling: false,
    }
    expect(billingPlanAction('enterprise', grant).kind).toBe('current')
    expect(billingPlanAction('free', grant).kind).toBe('unavailable')
    expect(billingPlanAction('business', grant)).toEqual({
      kind: 'subscribe',
      planId: 'business',
    })
  })

  it('treats an ended trial as choosing a plan, with Free as a gated downgrade', () => {
    const ended: BillingProjectionOverview = {
      ...unpaidFree,
      trialEnded: true,
      trialPlanId: 'business',
      trialPlanName: 'Business',
      trialExpiresAt: '2026-08-18T00:00:00.000Z',
    }
    expect(billingPlanAction('business', ended)).toEqual({
      kind: 'subscribe',
      planId: 'business',
    })
    expect(billingPlanAction('pro', ended)).toEqual({ kind: 'subscribe', planId: 'pro' })
    expect(billingPlanAction('free', ended).kind).toBe('downgrade')
  })

  it('covers every catalogue id', () => {
    const ids: CataloguePlanId[] = ['free', 'pro', 'business', 'enterprise']
    for (const id of ids) {
      expect(billingPlanAction(id, unpaidFree).kind).toBeTruthy()
    }
  })

  it('treats leftover growth/scale as the current pro/enterprise actions', () => {
    expect(billingPlanAction('growth', unpaidFree)).toEqual(billingPlanAction('pro', unpaidFree))
    expect(billingPlanAction('scale', unpaidFree)).toEqual(
      billingPlanAction('enterprise', unpaidFree)
    )
  })
  describe('a paid plan set to end', () => {
    const ending: BillingProjectionOverview = {
      ...unpaidFree,
      plan: 'pro',
      planName: 'Pro',
      status: 'active',
      canUpgrade: false,
      canManageBilling: true,
      renewalAt: null,
      cancellationAt: '2026-09-14T00:00:00.000Z',
    }

    it('resumes the current plan on its current billing period', () => {
      expect(billingPlanAction('pro', ending, [], 'monthly')).toEqual({
        kind: 'resume',
        planId: 'pro',
        period: 'monthly',
        endsAt: '2026-09-14T00:00:00.000Z',
      })
      expect(billingPlanAction('growth', ending, [], 'annual')).toEqual({
        kind: 'resume',
        planId: 'pro',
        period: 'annual',
        endsAt: '2026-09-14T00:00:00.000Z',
      })
    })

    it('keeps the other plans as they were', () => {
      expect(billingPlanAction('business', ending, [], 'monthly')).toEqual({
        kind: 'switch',
        planId: 'business',
      })
      expect(billingPlanAction('free', ending, [], 'monthly')).toEqual({
        kind: 'downgrade',
        planId: 'free',
      })
    })

    it('stays the current plan without a known billing period', () => {
      expect(billingPlanAction('pro', ending).kind).toBe('current')
      expect(billingPlanAction('pro', ending, [], null).kind).toBe('current')
    })

    it('stays the current plan when nothing is set to end', () => {
      expect(
        billingPlanAction('pro', { ...ending, cancellationAt: null }, [], 'monthly').kind
      ).toBe('current')
    })

    it('stays the current plan for a viewer the workspace cannot act for', () => {
      const locked = { ...ending, canUpgrade: false, canManageBilling: false }
      expect(billingPlanAction('pro', locked, [], 'monthly').kind).toBe('current')
    })

    it('never resumes a trial, a grant or an ended subscription', () => {
      // A live status, so the trial guard alone refuses.
      const trial = {
        ...ending,
        status: 'active',
        trialActive: true,
        trialExpiresAt: ending.cancellationAt,
      }
      expect(billingPlanAction('pro', trial, [], 'monthly').kind).toBe('current')
      const grant = { ...ending, status: null }
      expect(billingPlanAction('pro', grant, [], 'monthly').kind).toBe('current')
      const ended = { ...ending, status: 'canceled' }
      expect(billingPlanAction('pro', ended, [], 'monthly').kind).toBe('current')
    })
  })

  describe('resumePeriod', () => {
    it('reads the period only for a viewer who can change the plan', () => {
      expect(resumePeriod({ currentBillingPeriod: 'annual' }, true)).toBe('annual')
      expect(resumePeriod({ currentBillingPeriod: 'annual' }, false)).toBeNull()
      expect(resumePeriod({ currentBillingPeriod: 'weekly' } as never, true)).toBeNull()
      expect(resumePeriod({}, true)).toBeNull()
      expect(resumePeriod(null, true)).toBeNull()
    })
  })
})
