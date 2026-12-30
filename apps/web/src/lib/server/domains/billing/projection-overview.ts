import type { AiBudgetWindow } from '@/lib/server/domains/ai/ai-budget'
import { getCloudConfig } from '@/lib/server/domains/settings/cloud/cloud.service'
import {
  PLAN_CATALOGUE,
  canonicalPlanId,
  isPlanId,
  type PlanId,
} from '@/lib/server/domains/settings/cloud/cloud.types'
import type { BillingCatalogue, CataloguePlanId } from '@/lib/server/control-plane/client'
import { isTrialEnded } from '@/lib/shared/billing/trial-state'

export type BillingSeatsOverview = {
  used: number
  pending: number
  members: number
  /** Plan/enforcement cap. Null means unlimited. */
  limit?: number | null
}

export type BillingAiOverview = {
  includedCents: number
  usedCents: number
  /**
   * When the AI allowance resets, if that is not the start of the next
   * calendar month (a trial's allowance runs to the trial end). Null means
   * the monthly reset shown for the other meters applies.
   */
  resetsAt: string | null
}

export interface BillingProjectionOverview {
  plan: PlanId
  planName: string
  status: string | null
  trialActive: boolean
  trialEnded?: boolean
  trialExpiresAt: string | null
  trialPlanId?: Exclude<PlanId, 'free'> | null
  trialPlanName?: string | null
  renewalAt: string | null
  cancellationAt: string | null
  canUpgrade: boolean
  canManageBilling: boolean
  purchasablePlans: Array<{ id: Exclude<PlanId, 'free'>; name: string }>
  seats: BillingSeatsOverview
  ai: BillingAiOverview | null
  hideBranding: boolean
}

export function composeAiUsage(input: {
  usedTokens: number
  includedCents: number
  blendedCentsPerMTok: number
  window?: AiBudgetWindow
}): BillingAiOverview {
  const rate = input.blendedCentsPerMTok
  const usedCents = rate > 0 ? Math.round((input.usedTokens * rate) / 1_000_000) : 0
  const resetsAt = input.window?.kind === 'trial' ? input.window.end.toISOString() : null
  return { includedCents: input.includedCents, usedCents, resetsAt }
}

export function catalogueAiIncludedCents(
  catalogue: BillingCatalogue | null,
  plan: PlanId
): number | null {
  const value = catalogue?.aiIncludedCentsPerMonth?.[canonicalPlanId(plan) as CataloguePlanId]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** lastTrialPlanId is catalogue history. Only surface it while a product
 *  trial is running or in the 7-day ended window; a paid workspace must
 *  not keep a Continue-with CTA for a plan it already left. */
export function trialPlanIdForOverview(input: {
  trialActive: boolean
  trialEnded: boolean
  plan: PlanId
  lastTrialPlanId: Exclude<PlanId, 'free'> | null
}): Exclude<PlanId, 'free'> | null {
  if (input.trialActive && input.plan !== 'free') return input.plan
  if (input.trialEnded) return input.lastTrialPlanId
  return null
}

export async function getBillingProjectionOverview(
  catalogueOverride?: BillingCatalogue | null
): Promise<BillingProjectionOverview | null> {
  const cloud = await getCloudConfig()
  if (!cloud.enabled || !cloud.plan) return null

  const { getTierLimits } = await import('@/lib/server/domains/settings/tier-limits.service')
  const { countSeatUsage } = await import('@/lib/server/domains/principals/seat-usage')
  const { aiBudgetWindow } = await import('@/lib/server/domains/ai/ai-budget')
  const { aiTokensInWindow } = await import('@/lib/server/domains/ai/usage-counter')
  const aiWindow = aiBudgetWindow(cloud)

  const [limits, seats, usedTokens, catalogue] = await Promise.all([
    getTierLimits(),
    countSeatUsage(),
    aiTokensInWindow(aiWindow.start, aiWindow.end),
    // An explicit null means the caller already tried to load the catalogue.
    catalogueOverride === undefined ? loadCatalogue() : catalogueOverride,
  ])

  const includedCents = catalogueAiIncludedCents(catalogue, cloud.plan)
  const blended = catalogue?.aiBlendedCentsPerMTok
  const ai =
    includedCents != null && typeof blended === 'number' && blended > 0
      ? composeAiUsage({
          usedTokens,
          includedCents,
          blendedCentsPerMTok: blended,
          window: aiWindow,
        })
      : null

  const trialEnded = isTrialEnded({
    plan: cloud.plan,
    trialActive: cloud.trialActive,
    trialExpiresAt: cloud.trialExpiresAt,
    status: cloud.subscriptionStatus,
  })
  const lastRaw = catalogue?.lastTrialPlanId ? canonicalPlanId(catalogue.lastTrialPlanId) : null
  const lastTrialPlanId = lastRaw && lastRaw !== 'free' && isPlanId(lastRaw) ? lastRaw : null
  const trialPlanId = trialPlanIdForOverview({
    trialActive: cloud.trialActive,
    trialEnded,
    plan: cloud.plan,
    lastTrialPlanId,
  })

  return {
    plan: cloud.plan,
    planName: PLAN_CATALOGUE[cloud.plan].name,
    status: cloud.subscriptionStatus,
    trialActive: cloud.trialActive,
    trialEnded,
    trialExpiresAt: cloud.trialExpiresAt,
    trialPlanId,
    trialPlanName: trialPlanId ? PLAN_CATALOGUE[trialPlanId].name : null,
    renewalAt: cloud.renewalAt,
    cancellationAt: cloud.cancellationAt,
    canUpgrade: cloud.canUpgrade,
    canManageBilling: cloud.canManageBilling,
    purchasablePlans: (['pro', 'business', 'enterprise'] as const).map((id) => ({
      id,
      name: PLAN_CATALOGUE[id].name,
    })),
    seats: {
      used: seats.used,
      pending: seats.pendingInvites,
      members: seats.members,
      limit: limits.maxTeamSeats,
    },
    ai,
    hideBranding: cloud.entitlements.hideBranding === true,
  }
}

async function loadCatalogue(): Promise<BillingCatalogue | null> {
  try {
    const { fetchBillingCatalogue } = await import('@/lib/server/control-plane/client')
    return await fetchBillingCatalogue()
  } catch {
    return null
  }
}
