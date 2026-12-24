import type { BillingProjectionOverview } from './projection-overview'
import {
  featureKeysDisabledOnDowngrade,
  featuresDisabledOnDowngrade,
  planDowngradeInfo,
  planDowngradeIssues,
  type PlanCapInfo,
  type PlanDowngradeIssue,
  type PlanLostFeatureKey,
} from '@/lib/shared/billing/plan-downgrade'
import { PLAN_CATALOGUE, type PlanId } from '@/lib/server/domains/settings/cloud/cloud.types'

function planNameFor(planId: PlanId, catalogueName?: string | null): string {
  return catalogueName && catalogueName.length > 0 ? catalogueName : PLAN_CATALOGUE[planId].name
}

export type DowngradePreview = {
  planId: PlanId
  planName: string
  /** What must be removed before the switch. */
  issues: PlanDowngradeIssue[]
  /** Over a cap that never blocks the switch (posts): shown only. */
  info: PlanCapInfo[]
  featuresDisabled: string[]
  /** The keys of `featuresDisabled`, in the same order, for the admin to word. */
  featureKeysDisabled: PlanLostFeatureKey[]
}

export async function loadDowngradePreview(input: {
  planId: PlanId
  overview: BillingProjectionOverview | null
  used: Record<string, number>
  /** Omit to fetch. Null means the caller already tried and the catalogue is offline. */
  catalogue?: import('@/lib/server/control-plane/client').BillingCatalogue | null
}): Promise<DowngradePreview> {
  const { fetchBillingCatalogue } = await import('@/lib/server/control-plane/client')
  const catalogue =
    input.catalogue === undefined
      ? await fetchBillingCatalogue().catch(() => null)
      : input.catalogue
  const catalogueName = catalogue?.plans.find((plan) => plan.id === input.planId)?.name
  return {
    planId: input.planId,
    planName: planNameFor(input.planId, catalogueName),
    issues: planDowngradeIssues(input.used, input.planId),
    info: planDowngradeInfo(input.used, input.planId),
    featuresDisabled: featuresDisabledOnDowngrade(
      input.overview?.trialPlanId ?? input.overview?.plan,
      input.planId
    ),
    featureKeysDisabled: featureKeysDisabledOnDowngrade(
      input.overview?.trialPlanId ?? input.overview?.plan,
      input.planId
    ),
  }
}
