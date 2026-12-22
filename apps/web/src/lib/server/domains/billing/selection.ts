import type { BillingCatalogue, HostedBillingSessionInput } from '@/lib/server/control-plane/client'
import { ConflictError } from '@/lib/shared/errors'
import { downgradeApproval } from '@/lib/shared/billing/paid-downgrade'
import {
  billingPlanAction,
  catalogueTrialDays,
  catalogueTrialedPlanIds,
  isPlanDowngrade,
  isResumable,
} from '@/lib/shared/billing/plan-action'
import { checkoutSummary, isPaidPlanId } from '@/lib/shared/billing/checkout-path'
import type { BillingSelection } from '../api/billing-contract'
import type { BillingProjectionOverview } from './projection-overview'

function refuse(code = 'BILLING_UNAVAILABLE'): never {
  throw new ConflictError(code, 'This billing action is unavailable for the current subscription.')
}
function price(cents: number) {
  if (!Number.isSafeInteger(cents) || cents <= 0) refuse('BILLING_PRICE_UNAVAILABLE')
  return cents
}

// The catalogue describes recurring list prices. Only the provider can
// establish the amount due now, credits, taxes and any partial period.
export function reviewSelection(
  input: BillingSelection,
  current: BillingProjectionOverview,
  catalog: BillingCatalogue
) {
  const period = catalog.currentBillingPeriod ?? null
  const pending = catalog.scheduledDowngrade
  if (catalog.version !== 1 || catalog.currency !== 'usd') refuse('BILLING_PRICE_UNAVAILABLE')
  if (
    input.action === 'portal' || (input.action === 'resume' && pending)
      ? !current.canManageBilling
      : !(current.canUpgrade || current.canManageBilling)
  )
    refuse()
  if (pending && !['resume', 'downgrade', 'cancel', 'portal'].includes(input.action))
    refuse('BILLING_DOWNGRADE_PENDING')
  const plans = catalog.plans
  const find = (id: string) => {
    const matches = plans.filter((p) => p.id === id)
    if (matches.length !== 1 || matches[0].billedPer !== 'workspace')
      refuse('BILLING_PRICE_UNAVAILABLE')
    return matches[0]
  }
  const addon = (p: 'monthly' | 'annual') =>
    price(
      p === 'annual' ? catalog.brandingRemoval?.annualCents : catalog.brandingRemoval?.monthlyCents
    )
  const snapshot = {
    currentPlan: current.plan,
    currentPeriod: period,
    currentStatus: current.status,
    trialActive: current.trialActive,
    trialEndsAt: current.trialExpiresAt,
    cancellationAt: current.cancellationAt,
    renewalAt: current.renewalAt,
    ...(pending ? { scheduledDowngrade: pending } : {}),
    brandingRemoved: current.hideBranding,
    selection: input,
    currency: catalog.currency,
  }
  let planId = current.plan
  let billingPeriod = period
  let planCents: number | null = null
  let addOnCents: number | null = null
  let trialDays: number | null = null
  let action: HostedBillingSessionInput | Extract<BillingSelection, { action: 'trial' }>
  let checkLimits = false
  switch (input.action) {
    case 'upgrade':
    case 'switch':
    case 'downgrade': {
      const different = input.planId !== current.plan
      const lower = isPlanDowngrade(current.plan, input.planId)
      if (
        input.action === 'upgrade' &&
        (lower ||
          (!different && !current.trialActive && !!current.status && current.status !== 'canceled'))
      )
        refuse('BILLING_NOT_UPGRADE')
      if (input.action === 'downgrade' && !lower) refuse('BILLING_NOT_DOWNGRADE')
      if (input.action === 'switch' && lower) refuse('BILLING_NOT_UPGRADE')
      if (!different && current.cancellationAt && isResumable(current, current.plan))
        refuse('BILLING_USE_RESUME')
      if (
        !different &&
        !current.trialActive &&
        period === input.billingPeriod &&
        current.status &&
        current.status !== 'canceled'
      )
        refuse('BILLING_ALREADY_ON_PLAN')
      if (input.brandingRemoval && current.hideBranding) refuse('BILLING_ALREADY_ON_ADDON')
      planId = input.planId
      billingPeriod = input.billingPeriod
      checkLimits = lower
      planCents = price(checkoutSummary(find(planId), billingPeriod).unitCents)
      if (input.brandingRemoval) addOnCents = addon(billingPeriod)
      if (lower && current.cancellationAt) refuse('BILLING_USE_RESUME')
      if (lower && catalog.paidDowngradeSamePeriodOnly && billingPeriod !== period)
        refuse('BILLING_INTERVAL_CONFLICT')
      const downgrade = lower ? downgradeApproval(current, catalog) : null
      if (downgrade === 'unavailable') refuse('BILLING_DOWNGRADE_UNAVAILABLE')
      action = {
        action: 'checkout',
        planId,
        billingPeriod,
        ...(downgrade ? { downgrade } : {}),
        ...(input.brandingRemoval ? { brandingRemoval: true } : {}),
      }
      break
    }
    case 'cancel':
      if (
        billingPlanAction('free', current).kind !== 'downgrade' ||
        isResumable(current, current.plan)
      )
        refuse('BILLING_CANNOT_CANCEL')
      planId = 'free'
      billingPeriod = null
      planCents = 0
      checkLimits = true
      action = {
        action: 'downgrade',
        planId: 'free',
        ...(pending ? { revision: pending.revision } : {}),
      }
      break
    case 'resume':
      if (pending) {
        if (
          !period ||
          !isPaidPlanId(planId) ||
          current.cancellationAt ||
          !isPlanDowngrade(current.plan, pending.planId) ||
          current.trialActive
        )
          refuse('BILLING_CANNOT_RESUME')
        planCents = price(checkoutSummary(find(planId), period).unitCents)
        action = { action: 'keep-plan', revision: pending.revision }
        break
      }
      if (
        !period ||
        !isPaidPlanId(planId) ||
        !current.cancellationAt ||
        !isResumable(current, planId)
      )
        refuse('BILLING_CANNOT_RESUME')
      planCents = price(checkoutSummary(find(planId), period).unitCents)
      action = {
        action: 'checkout',
        planId,
        billingPeriod: period,
        resume: { planId, billingPeriod: period, cancelAt: current.cancellationAt },
      }
      break
    case 'trial':
      if (
        !current.canUpgrade ||
        billingPlanAction(input.planId, current, catalogueTrialedPlanIds(catalog)).kind !== 'trial'
      )
        refuse('BILLING_TRIAL_UNAVAILABLE')
      find(input.planId)
      planId = input.planId
      billingPeriod = null
      trialDays = catalogueTrialDays(catalog)
      if (!Number.isSafeInteger(trialDays) || trialDays < 1) refuse()
      action = input
      break
    case 'portal':
      action = input.flow === 'details' ? input : { action: 'portal' }
      break
    case 'branding':
      if (current.hideBranding) refuse('BILLING_ALREADY_ON_ADDON')
      billingPeriod = input.billingPeriod
      addOnCents = addon(input.billingPeriod)
      action = input
      break
    case 'branding-remove':
      if (!current.hideBranding) refuse('BILLING_NOT_ON_ADDON')
      addOnCents = 0
      action = input
      break
  }
  return {
    summary: {
      ...snapshot,
      planId,
      billingPeriod,
      planCents,
      addOnCents,
      trialDays,
      ...(action.action === 'checkout' && action.downgrade
        ? { effectiveAt: action.downgrade.effectiveAt }
        : {}),
    },
    checkLimits,
    action,
  }
}
