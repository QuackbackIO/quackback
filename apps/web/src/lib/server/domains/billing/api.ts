import { createHash, randomUUID } from 'node:crypto'
import { config } from '@/lib/server/config'
import { db } from '@/lib/server/db'
import { kvGet, kvSet, kvSetNx } from '@/lib/server/kv/pg-kv'
import { getCloudConfig } from '@/lib/server/domains/settings/cloud/cloud.service'
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PreconditionFailedError,
  UnauthorizedError,
} from '@/lib/shared/errors'
import {
  createHostedBillingSession,
  fetchBillingCatalogue,
  fetchBillingInvoices,
  startWorkspaceTrial,
  ControlPlaneUnavailableError,
} from '@/lib/server/control-plane/client'
import { apiWorkspaceId } from '../api/identity'
import { requireApiKey, type ApiAuthContext } from '../api/auth'
import {
  billingSelection,
  billingReviewId,
  type BillingConfirmation,
  type BillingReceiptStatus,
  type BillingSelection,
} from '../api/billing-contract'
import { hasBillingAccess } from '../api/billing-access'
import { reviewSelection } from './selection'
import { getBillingProjectionOverview } from './projection-overview'
import { loadUsageCounts, assertFitsPlan } from './usage-counts'
import { loadDowngradePreview } from './downgrade-preview'
import { finiteUsageLines, planUsageLines } from './plan-usage'

const lifetime = 600
const retention = 86400
const generationKey = 'billing-review:generation'
const claimKey = (generation: string) => 'billing-review:claim:' + generation
const storageKey = (id: string) => 'billing-review:plan:' + id
const resultKey = (id: string) => 'billing-review:result:' + id
const stale = () =>
  new PreconditionFailedError(
    'BILLING_STALE',
    'Billing changed or the review expired. Preview the change again.'
  )
const absent = () => new NotFoundError('BILLING_NOT_FOUND', 'Billing review not found.')
type Outcome = 'pending' | 'unknown' | 'declined' | BillingReceiptStatus

export function requireBilling(auth: ApiAuthContext, write: boolean) {
  if (!hasBillingAccess(auth, write))
    throw new ForbiddenError(
      'FORBIDDEN',
      'Use a personal key with explicit billing access and billing.manage.'
    )
}

function requireBillingChanges() {
  if (!config.apiBillingChanges)
    throw new ConflictError(
      'BILLING_CHANGES_OFF',
      'Subscription changes through the API are off. Open Plan & billing in your workspace settings.'
    )
}

async function available() {
  const cloud = await getCloudConfig()
  if (!cloud.enabled || !cloud.plan)
    throw new ConflictError('BILLING_DISABLED', 'Cloud billing is unavailable for this workspace.')
}

export async function billingRead(
  auth: ApiAuthContext,
  resource: 'status' | 'plans' | 'invoices' | 'usage'
) {
  requireBilling(auth, false)
  await available()
  if (resource === 'usage') {
    const { getTierLimits } = await import('@/lib/server/domains/settings/tier-limits.service')
    const [limits, used] = await Promise.all([getTierLimits(), loadUsageCounts()])
    return finiteUsageLines(planUsageLines(limits, used))
  }
  if (resource === 'invoices') {
    const invoices = await fetchBillingInvoices()
    // Invoice links may be bearer capabilities. Do not include them in listings.
    return invoices.map(({ id, number, createdAt, amountCents, currency, status }) => ({
      id,
      number,
      createdAt,
      amountCents,
      currency,
      status,
    }))
  }
  const catalog = await fetchBillingCatalogue()
  if (resource === 'plans')
    return {
      plans: catalog.plans.map(
        ({ id, name, priceMonthlyCents, priceYearlyCents, billedPer, highlights }) => ({
          id,
          name,
          priceMonthlyCents,
          priceYearlyCents,
          billedPer,
          highlights,
        })
      ),
      currency: catalog.currency,
      brandingRemoval: catalog.brandingRemoval,
      trialDays: catalog.trialDays ?? null,
      trialedPlanIds: catalog.trialedPlanIds ?? [],
      recommendedPlanId: catalog.recommendedPlanId,
    }
  const overview = await getBillingProjectionOverview(catalog)
  if (!overview) throw stale()
  return {
    ...overview,
    canUpgrade: config.apiBillingChanges && overview.canUpgrade,
    canManageBilling: config.apiBillingChanges && overview.canManageBilling,
    billingPeriod: catalog.currentBillingPeriod ?? null,
    ...(catalog.scheduledDowngrade ? { scheduledDowngrade: catalog.scheduledDowngrade } : {}),
  }
}

async function prepare(selection: BillingSelection) {
  const catalog = await fetchBillingCatalogue()
  const overview = await getBillingProjectionOverview(catalog)
  if (!overview) throw stale()
  const { summary, action, checkLimits } = reviewSelection(selection, overview, catalog)
  const impact = checkLimits
    ? await loadDowngradePreview({
        planId: summary.planId,
        overview,
        used: await loadUsageCounts(),
        catalogue: catalog,
      })
    : null
  return { terms: { ...summary, impact }, action }
}

async function generation() {
  return (await kvGet<string>(generationKey)) ?? 'initial'
}

type Review = {
  workspaceId: string
  keyId: string
  generation: string
  reviewId: string
  expiresAt: string
  terms: Awaited<ReturnType<typeof prepare>>['terms']
  revision: string
}

function expose(review: Review, status: Outcome | 'reviewed') {
  const { workspaceId, reviewId, expiresAt, revision, terms } = review
  return { workspaceId, reviewId, expiresAt, revision, terms, status }
}

export async function reviewBilling(
  auth: ApiAuthContext,
  workspaceId: string,
  selection: BillingSelection
) {
  requireBilling(auth, true)
  await available()
  requireBillingChanges()
  if ((await apiWorkspaceId()) !== workspaceId) throw stale()
  // A claim locks its generation for lifetime + 60 seconds. After an unknown
  // outcome the generation is not rotated, so a review issued during that lock
  // would become confirmable once the lock lapsed. Refuse to issue one while
  // any claim on this generation is held, before contacting the control plane.
  //
  // The expiry counts from `startedAt`, taken before the claim check. A claim
  // taken after the check therefore began after `startedAt` and lapses at
  // least 660 seconds later, while this review expires 600 seconds after
  // `startedAt`. So a review never outlives a claim taken while it was being
  // prepared, however long the preparation ran. A claim already held at the
  // check refuses the review. The 60 second margin absorbs clock skew between
  // the application and Postgres, which times the claim.
  const startedAt = Date.now()
  const previous = await generation()
  if (await kvGet<string>(claimKey(previous)))
    throw new ConflictError(
      'BILLING_PENDING',
      'An earlier billing change is still being confirmed. Check its status, then preview again later.'
    )
  const { terms } = await prepare(selection)
  const id = randomUUID()
  const review: Review = {
    workspaceId,
    keyId: auth.apiKey.id,
    generation: previous,
    reviewId: id,
    terms,
    expiresAt: new Date(startedAt + lifetime * 1000).toISOString(),
    revision: createHash('sha256').update(JSON.stringify(terms)).digest('hex'),
  }
  await kvSet(storageKey(id), review, retention)
  return expose(review, 'reviewed')
}

async function owned(auth: ApiAuthContext, id: string) {
  requireBilling(auth, true)
  if (!billingReviewId.safeParse(id).success) throw absent()
  const review = await kvGet<Review>(storageKey(id))
  if (!review || review.keyId !== auth.apiKey.id || review.workspaceId !== (await apiWorkspaceId()))
    throw absent()
  return review
}

export async function billingReview(auth: ApiAuthContext, id: string) {
  const review = await owned(auth, id)
  return expose(review, (await kvGet<Outcome>(resultKey(id))) ?? 'reviewed')
}

// Commit the claim and its visible status together. The provider call must
// happen outside the transaction so a lost response cannot reopen the review.
async function claim(review: Review) {
  await db.transaction(async (executor) => {
    const opts = { executor }
    const claimed = await kvSetNx(claimKey(review.generation), review.reviewId, lifetime + 60, opts)
    if (!claimed)
      throw new ConflictError(
        'BILLING_PENDING',
        'Another request has claimed this review. Check its status.'
      )
    const current = await kvGet<string>(generationKey, opts)
    if (review.generation !== (current ?? 'initial') || Date.parse(review.expiresAt) <= Date.now())
      throw stale()
    await kvSet(resultKey(review.reviewId), 'pending', retention, opts)
  })
}

async function complete(key: string, status: BillingReceiptStatus | 'declined' | 'unknown') {
  await db.transaction(async (executor) => {
    await kvSet(key, status, retention, { executor })
    // A provider timeout leaves the generation locked through the lifetime
    // of every already-issued review. Its receipt must remain indeterminate.
    // reviewBilling issues no new review on a locked generation, so once the
    // lock lapses only a review prepared after it can be confirmed.
    if (status !== 'unknown') await kvSet(generationKey, randomUUID(), retention, { executor })
  })
}

export async function applyBilling(
  auth: ApiAuthContext,
  input: BillingConfirmation,
  request: Request
) {
  const review = await owned(auth, input.reviewId)
  // The stored revision pins the terms the caller reviewed. Without it a newer
  // review's revision could confirm an older review ID at the newer price.
  if (input.workspaceId !== review.workspaceId || input.revision !== review.revision) throw stale()
  const key = resultKey(review.reviewId)
  const receipt = (status: Outcome, replayed: boolean, url?: string) => ({
    workspaceId: review.workspaceId,
    reviewId: review.reviewId,
    status,
    replayed,
    ...(url ? { url } : {}),
  })
  const existing = await kvGet<Outcome>(key)
  if (existing) return receipt(existing, true)
  await available()
  requireBillingChanges()
  if (Date.parse(review.expiresAt) <= Date.now() || review.generation !== (await generation()))
    throw stale()
  // JSONB reorders object keys. Reparse through the strict schema to get the
  // same property order before deriving the price and workspace fingerprint.
  const { terms, action } = await prepare(billingSelection.parse(review.terms.selection))
  if (createHash('sha256').update(JSON.stringify(terms)).digest('hex') !== input.revision)
    throw stale()
  if (terms.impact) await assertFitsPlan(terms.planId)
  // Re-read the credential and role after remote price checks. A revoked key,
  // a secret rotated during this request or an intervening role change cancels
  // the operation. Reviews bind to the key ID, not its secret: rotating a
  // personal key's secret keeps its ID, so a review issued before the rotation
  // stays confirmable with the new secret until it expires (10 minutes). A
  // different key, even for the same teammate, cannot confirm it.
  const latest = await requireApiKey(request)
  if (
    !latest ||
    latest.apiKey.id !== review.keyId ||
    latest.scopePrincipalId !== auth.scopePrincipalId
  )
    throw new UnauthorizedError('The billing credential is no longer active.')
  requireBilling(latest, true)
  await claim(review)
  let status: BillingReceiptStatus
  let url: string | undefined
  try {
    if (action.action === 'trial') status = await startWorkspaceTrial(action.planId)
    else {
      const result = await createHostedBillingSession(action)
      if (result.url) {
        const target = new URL(result.url)
        if (target.protocol !== 'https:' || target.username || target.password)
          throw new ControlPlaneUnavailableError()
        url = target.href
        status = action.action === 'portal' ? 'portal_ready' : 'checkout_required'
      } else if (result.status) status = result.status
      else throw new ControlPlaneUnavailableError()
    }
  } catch (error) {
    // Preserve an indeterminate outcome after a disconnect. Never leak provider
    // messages, URLs or credentials into a receipt, audit record or API error.
    const refused =
      error instanceof ControlPlaneUnavailableError &&
      error.status != null &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408
    await complete(key, refused ? 'declined' : 'unknown')
    if (refused) {
      if (error.status === 409) {
        switch (error.message) {
          case 'workspace_changed':
            throw stale()
          case 'downgrade_pending':
            throw new ConflictError(
              'BILLING_DOWNGRADE_PENDING',
              'A downgrade is already scheduled. Review it in Billing.'
            )
          case 'cancellation_pending':
            throw new ConflictError(
              'BILLING_USE_RESUME',
              'The plan is set to end. Resume it before changing plans.'
            )
          case 'billing_out_of_sync':
            throw new ConflictError(
              'BILLING_OUT_OF_SYNC',
              'Quackback could not confirm the subscription. Check your plan and renewal date.'
            )
          case 'legacy_change_pending':
            throw new ConflictError(
              'BILLING_LEGACY_CHANGE_PENDING',
              'A previous plan change is still pending. Contact support before you change plans.'
            )
          case 'billing_interval_conflict':
            throw new ConflictError(
              'BILLING_INTERVAL_CONFLICT',
              'Keep the current billing period. An add-on renews separately.'
            )
        }
      }
      throw new ConflictError(
        'BILLING_DECLINED',
        'The billing provider declined this request. Check the workspace subscription.'
      )
    }
    throw new ControlPlaneUnavailableError()
  }
  await complete(key, status)
  return receipt(status, false, url)
}
