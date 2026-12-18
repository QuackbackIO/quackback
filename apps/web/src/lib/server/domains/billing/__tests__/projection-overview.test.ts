import { describe, expect, it } from 'vitest'
import { aiBudgetWindow } from '@/lib/server/domains/ai/ai-budget'
import { composeAiUsage, trialPlanIdForOverview } from '../projection-overview'

describe('composeAiUsage', () => {
  it('converts tokens at the catalogue blended rate', () => {
    // $5 / 1M tokens: 5.04M tokens used is $25.20 of the $30 included.
    expect(
      composeAiUsage({
        usedTokens: 5_040_000,
        includedCents: 3000,
        blendedCentsPerMTok: 500,
      })
    ).toEqual({
      includedCents: 3000,
      usedCents: 2520,
      resetsAt: null,
    })
  })

  it('reports the trial end as the AI reset for a trial crossing a month', () => {
    const window = aiBudgetWindow(
      {
        enabled: true,
        trialActive: true,
        trialStartedAt: '2026-10-25T09:00:00.000Z',
        trialExpiresAt: '2026-11-08T09:00:00.000Z',
      },
      new Date('2026-10-28T12:00:00.000Z')
    )
    const ai = composeAiUsage({
      usedTokens: 0,
      includedCents: 3000,
      blendedCentsPerMTok: 500,
      window,
    })
    expect(ai.resetsAt).toBe('2026-11-08T09:00:00.000Z')
  })

  it('leaves the AI reset to the monthly copy outside a trial', () => {
    const window = aiBudgetWindow(
      { enabled: true, trialActive: false, trialStartedAt: null, trialExpiresAt: null },
      new Date('2026-10-28T12:00:00.000Z')
    )
    const ai = composeAiUsage({
      usedTokens: 0,
      includedCents: 3000,
      blendedCentsPerMTok: 500,
      window,
    })
    expect(ai.resetsAt).toBeNull()
  })
})

describe('trialPlanIdForOverview', () => {
  it('uses the live plan while the product trial is running', () => {
    expect(
      trialPlanIdForOverview({
        trialActive: true,
        trialEnded: false,
        plan: 'pro',
        lastTrialPlanId: 'business',
      })
    ).toBe('pro')
  })

  it('uses lastTrialPlanId only in the ended window', () => {
    expect(
      trialPlanIdForOverview({
        trialActive: false,
        trialEnded: true,
        plan: 'free',
        lastTrialPlanId: 'business',
      })
    ).toBe('business')
  })

  it('ignores historical trial plans on a paid workspace', () => {
    expect(
      trialPlanIdForOverview({
        trialActive: false,
        trialEnded: false,
        plan: 'enterprise',
        lastTrialPlanId: 'pro',
      })
    ).toBeNull()
  })
})
