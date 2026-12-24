import { createHmac } from 'node:crypto'
import { z } from 'zod'
import {
  scheduledDowngradeSchema,
  type ScheduledDowngrade,
  type DowngradeApproval,
} from '@/lib/shared/billing/paid-downgrade'
import { canonicalPlanId, isPlanId } from '@/lib/server/domains/settings/cloud/cloud.types'
import type {
  HostnameProof,
  HostnameProofSource,
} from '@/lib/server/domains/domain-proof/hostname-proof'
import {
  getCurrentWorkspace,
  getWorkspaceSecretKey,
} from '@/lib/server/workspaces/workspace-context'

const CLOUD_UNAVAILABLE_MESSAGE = 'Quackback Cloud is temporarily unavailable. Please try again.'

export class ControlPlaneUnavailableError extends Error {
  readonly safeToShow = true
  /** CLOUD_UNAVAILABLE when the sentence is ours, so the admin can word it; none for the control plane's own. */
  readonly code?: 'CLOUD_UNAVAILABLE'
  constructor(
    message = CLOUD_UNAVAILABLE_MESSAGE,
    public readonly status?: number
  ) {
    super(message)
    this.name = 'ControlPlaneUnavailableError'
    if (message === CLOUD_UNAVAILABLE_MESSAGE) this.code = 'CLOUD_UNAVAILABLE'
  }
}

export type CustomDomainAction = 'add' | 'refresh' | 'makePrimary' | 'remove'

export type CustomDomainInstruction = {
  hostname: string
  readiness: 'pending' | 'ready' | 'failed'
  isPrimary: boolean
  updatedAt: string
  cnameTarget: string
  /** The hosting provider's own validation record. Never shown to admins. */
  ownershipTxt: { name: string; value: string } | null
  /**
   * The TXT record that proves this workspace controls the hostname, present
   * until the proof is seen. A domain goes live only after it is published.
   */
  ownershipProof?: { name: string; value: string } | null
  /** Set once a zone this workspace already proved was accepted in place of that record. */
  ownership?: 'proven-zone'
  ownershipSource?: HostnameProofSource
  /** The routing record and certificate alone; absent from older operators. */
  routing?: 'pending' | 'ready' | 'failed'
  /** Whether ownership is accepted; absent from older operators. */
  ownershipVerified?: boolean
}

const READINESS_VALUES: ReadonlySet<unknown> = new Set(['pending', 'ready', 'failed'])

export async function requestWorkspaceIdentityMutation(input: {
  displayName?: string
  platformLabel?: string
  /** `proof` goes with `add` and `refresh` only. */
  customDomain?: { action: CustomDomainAction; hostname: string; proof?: HostnameProof }
}): Promise<{ projectionToken: string }> {
  const result = await requestWorkspaceControlPlane<{ projectionToken?: unknown }>(
    '/api/v1/internal/identity',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
    input.customDomain ? 25_000 : 10_000
  )
  if (typeof result.projectionToken !== 'string' || result.projectionToken.length === 0) {
    throw new ControlPlaneUnavailableError()
  }
  return { projectionToken: result.projectionToken }
}

export async function fetchWorkspaceCustomDomains(): Promise<CustomDomainInstruction[]> {
  const result = await requestWorkspaceControlPlane<{ customDomains?: unknown }>(
    '/api/v1/internal/identity',
    { method: 'GET' }
  )
  if (!Array.isArray(result.customDomains)) return []
  return result.customDomains
    .filter((row): row is CustomDomainInstruction => {
      if (!row || typeof row !== 'object') return false
      const domain = row as CustomDomainInstruction
      return (
        typeof domain.hostname === 'string' &&
        READINESS_VALUES.has(domain.readiness) &&
        typeof domain.isPrimary === 'boolean' &&
        typeof domain.cnameTarget === 'string'
      )
    })
    .map(({ routing, ownershipVerified, ...domain }) => ({
      ...domain,
      ...(READINESS_VALUES.has(routing) ? { routing } : {}),
      ...(typeof ownershipVerified === 'boolean' ? { ownershipVerified } : {}),
    }))
}

export function deriveControlPlaneCredential(workspaceSecretKey: string): string {
  if (workspaceSecretKey.length < 32) throw new Error('workspace secret key is too short')
  return `qbint_${createHmac('sha256', workspaceSecretKey)
    .update('quackback-control-plane-credential-v1')
    .digest('base64url')}`
}

function controlPlaneOrigin(): URL {
  const raw = process.env.QUACKBACK_CONTROL_PLANE_URL
  if (!raw) throw new ControlPlaneUnavailableError()
  const origin = new URL(raw)
  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.port ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  ) {
    throw new Error('QUACKBACK_CONTROL_PLANE_URL must be an HTTPS origin')
  }
  return origin
}

export async function callWorkspaceControlPlane<T>(path: string, body: unknown): Promise<T> {
  return requestWorkspaceControlPlane<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export async function getWorkspaceControlPlane<T>(path: string): Promise<T> {
  return requestWorkspaceControlPlane<T>(path, { method: 'GET' })
}

export async function putWorkspaceControlPlane<T>(path: string, body: unknown): Promise<T> {
  return requestWorkspaceControlPlane<T>(path, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

export async function deleteWorkspaceControlPlane<T>(path: string): Promise<T> {
  return requestWorkspaceControlPlane<T>(path, { method: 'DELETE' })
}

async function requestWorkspaceControlPlane<T>(
  path: string,
  init: RequestInit,
  timeoutMs = 10_000
): Promise<T> {
  const workspace = getCurrentWorkspace()
  const secretKey = getWorkspaceSecretKey()
  if (!workspace || !secretKey) throw new ControlPlaneUnavailableError()
  const response = await fetch(new URL(path, controlPlaneOrigin()), {
    ...init,
    headers: {
      authorization: `Bearer ${deriveControlPlaneCredential(secretKey)}`,
      ...(init.headers ?? {}),
    },
    redirect: 'manual',
    signal: init.signal ?? AbortSignal.timeout(timeoutMs),
  }).catch(() => {
    throw new ControlPlaneUnavailableError()
  })
  const payload = (await response.json().catch(() => null)) as { error?: unknown } | null
  if (!response.ok) {
    const message = typeof payload?.error === 'string' ? payload.error : undefined
    throw new ControlPlaneUnavailableError(message, response.status)
  }
  return payload as T
}

export async function fetchBillingCatalogue(): Promise<BillingCatalogue> {
  const catalogue = await getWorkspaceControlPlane<BillingCatalogue>(
    '/api/v1/internal/billing/catalogue'
  )
  return normalizeBillingCatalogue(catalogue)
}

export async function fetchBillingInvoices(): Promise<CustomerInvoice[]> {
  const result = await getWorkspaceControlPlane<{ invoices?: CustomerInvoice[] }>(
    '/api/v1/internal/billing/invoices'
  )
  return Array.isArray(result.invoices) ? result.invoices : []
}

export type CanonicalCataloguePlanId = 'free' | 'pro' | 'business' | 'enterprise'
/** Incoming CP slugs; leftover growth/scale are normalised to {@link CanonicalCataloguePlanId} on fetch. */
export type CataloguePlanId = CanonicalCataloguePlanId | 'growth' | 'scale'
export type PaidCataloguePlanId = Exclude<CataloguePlanId, 'free'>

export type BillingCatalogue = {
  version: 1
  currency: 'usd'
  annualDiscountMonths: number
  recommendedPlanId: PaidCataloguePlanId
  /** @deprecated unread; older catalogues may still send this. */
  aiOutcomePriceCents?: number
  /** @deprecated unread; older catalogues may still send this. */
  copilot?: {
    freeConversationsPerSeat: number
    addonMonthlyCents: number
    addonAnnualCents: number
  }
  brandingRemoval: { monthlyCents: number; annualCents: number }
  /** @deprecated unread; older catalogues may still send this. */
  liteSeatsIncluded?: Record<CataloguePlanId, number | null>
  aiIncludedCentsPerMonth?: Partial<Record<CataloguePlanId, number>>
  aiBlendedCentsPerMTok?: number
  plans: Array<{
    id: CataloguePlanId
    name: string
    rank: number
    priceMonthlyCents: number
    priceYearlyCents: number
    billedPer: 'seat' | 'workspace'
    annualSavingsCents?: number
    bestFor: string
    highlights: string[]
    recommended: boolean
  }>
  trialDays?: number
  trialedPlanIds?: PaidCataloguePlanId[]
  lastTrialPlanId?: PaidCataloguePlanId | null
  /** The billing period of the workspace's live paid plan, when it has one. */
  currentBillingPeriod?: 'monthly' | 'annual' | null
  paidDowngradeAt?: string
  paidDowngradeSamePeriodOnly?: true
  scheduledDowngrade?: ScheduledDowngrade
}

function canonicalCataloguePlanId(id: string): CataloguePlanId {
  const canonical = canonicalPlanId(id)
  return isPlanId(canonical) ? canonical : (id as CataloguePlanId)
}

function remapPlanKeyedRecord<T>(
  record: Partial<Record<CataloguePlanId, T>> | undefined
): Partial<Record<CataloguePlanId, T>> | undefined {
  if (!record) return record
  const next: Partial<Record<CataloguePlanId, T>> = {}
  for (const [key, value] of Object.entries(record)) {
    next[canonicalCataloguePlanId(key)] = value as T
  }
  return next
}

/** Maps leftover `growth`/`scale` onto stored `pro`/`enterprise` without dropping the payload. */
export function normalizeBillingCatalogue(catalogue: BillingCatalogue): BillingCatalogue {
  const pending = scheduledDowngradeSchema.optional().safeParse(catalogue.scheduledDowngrade)
  const at = z.iso.datetime({ offset: true }).optional().safeParse(catalogue.paidDowngradeAt)
  const keepPeriod = z.literal(true).optional().safeParse(catalogue.paidDowngradeSamePeriodOnly)
  if (!pending.success || !at.success || !keepPeriod.success)
    throw new ControlPlaneUnavailableError()
  return {
    ...catalogue,
    ...(pending.data ? { scheduledDowngrade: pending.data } : {}),
    recommendedPlanId: canonicalCataloguePlanId(catalogue.recommendedPlanId) as PaidCataloguePlanId,
    lastTrialPlanId:
      catalogue.lastTrialPlanId == null
        ? catalogue.lastTrialPlanId
        : (canonicalCataloguePlanId(catalogue.lastTrialPlanId) as PaidCataloguePlanId),
    trialedPlanIds: catalogue.trialedPlanIds
      ? [
          ...new Set(
            catalogue.trialedPlanIds.map(
              (id) => canonicalCataloguePlanId(id) as PaidCataloguePlanId
            )
          ),
        ]
      : undefined,
    plans: catalogue.plans.map((plan) => ({
      ...plan,
      id: canonicalCataloguePlanId(plan.id),
    })),
    liteSeatsIncluded: remapPlanKeyedRecord(catalogue.liteSeatsIncluded) as
      Record<CataloguePlanId, number | null> | undefined,
    aiIncludedCentsPerMonth: remapPlanKeyedRecord(catalogue.aiIncludedCentsPerMonth),
  }
}

export type CustomerInvoice = {
  id: string
  number: string | null
  createdAt: string
  amountCents: number
  currency: string
  status: string
  hostedUrl: string | null
}

export type HostedBillingSessionInput =
  /** `card`, the default, updates the payment method; `details` the billing address and tax ID. */
  | { action: 'portal'; flow?: 'card' | 'details' }
  | {
      action: 'checkout'
      planId: PaidCataloguePlanId
      billingPeriod: 'monthly' | 'annual'
      /** Bundle branding removal into the same subscription and checkout. */
      brandingRemoval?: boolean
      downgrade?: DowngradeApproval
      /**
       * A resume: the plan, period and end date the page showed. The change
       * goes ahead only while they are still the live ones.
       */
      resume?: {
        planId: PaidCataloguePlanId
        billingPeriod: 'monthly' | 'annual'
        cancelAt: string
      }
    }
  | { action: 'downgrade'; planId: 'free'; revision?: string }
  | { action: 'keep-plan'; revision: string }
  | { action: 'branding'; billingPeriod: 'monthly' | 'annual' }
  | { action: 'branding-remove' }

export type HostedBillingSessionResult = {
  url?: string
  status?: 'downgraded' | 'scheduled' | 'updated'
}

function canonicalizeSessionInput(input: HostedBillingSessionInput): HostedBillingSessionInput {
  if (input.action !== 'checkout') return input
  const planId = canonicalCataloguePlanId(input.planId)
  const resume = input.resume
    ? {
        ...input.resume,
        planId: canonicalCataloguePlanId(input.resume.planId) as PaidCataloguePlanId,
      }
    : undefined
  return {
    ...input,
    planId: planId as PaidCataloguePlanId,
    ...(resume ? { resume } : {}),
  }
}

export async function createHostedBillingSession(
  input: HostedBillingSessionInput
): Promise<HostedBillingSessionResult> {
  const payload = canonicalizeSessionInput(input)
  const result = await callWorkspaceControlPlane<{ url?: unknown; status?: unknown }>(
    '/api/v1/internal/billing/session',
    payload
  )
  if (input.action === 'keep-plan' || (input.action === 'checkout' && input.downgrade)) {
    const expected = input.action === 'keep-plan' ? 'updated' : 'scheduled'
    if (result.url || result.status !== expected) throw new ControlPlaneUnavailableError()
    return { status: expected }
  }
  if (typeof result.url === 'string' && result.url.startsWith('https://')) {
    return { url: result.url }
  }
  if (input.action === 'downgrade') {
    if (result.status === 'downgraded' || result.status === 'scheduled') {
      return { status: result.status }
    }
    throw new ControlPlaneUnavailableError()
  }
  if (
    input.action === 'branding' ||
    input.action === 'branding-remove' ||
    input.action === 'checkout'
  ) {
    if (result.status === 'updated' || result.status === 'scheduled') {
      return { status: result.status }
    }
    throw new ControlPlaneUnavailableError()
  }
  throw new ControlPlaneUnavailableError()
}

export type WorkspaceUsageReport = {
  month: string
  aiTokens: number
  emailsSent: number
  teamSeatCount: number
  pendingInviteCount: number
  postCount: number
  boardCount: number
}

export async function reportWorkspaceUsage(report: WorkspaceUsageReport): Promise<void> {
  await callWorkspaceControlPlane('/api/v1/internal/usage/report', report)
}

export async function startWorkspaceTrial(
  planId: PaidCataloguePlanId
): Promise<'started' | 'already_started'> {
  const result = await callWorkspaceControlPlane<{ status?: unknown }>(
    '/api/v1/internal/billing/start-trial',
    { planId: canonicalCataloguePlanId(planId) }
  )
  if (result.status !== 'started' && result.status !== 'already_started') {
    throw new ControlPlaneUnavailableError()
  }
  return result.status
}

export async function reportTrialActivation(input: {
  idempotencyKey: string
  resolution: 'created' | 'configured'
  artifactType: 'board' | 'messenger' | 'article' | 'invitation'
  occurredAt: string
}): Promise<'started' | 'already_started'> {
  const result = await callWorkspaceControlPlane<{ status?: unknown }>(
    '/api/v1/internal/billing/activate-trial',
    input
  )
  if (result.status !== 'started' && result.status !== 'already_started') {
    throw new ControlPlaneUnavailableError()
  }
  return result.status
}

export type OwnerWorkspace = {
  instanceId: string
  displayName: string
  url: string | null
}

export type OwnerSiblingWorkspace = OwnerWorkspace

function isGeneratedSystemUrl(value: string): boolean {
  return /(?:^|\.|\/\/)ws-[0-9a-f]{24}(?:\.|$|\/)/i.test(value)
}

function sanitizeOwnerWorkspace(raw: unknown): OwnerWorkspace | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as { instanceId?: unknown; displayName?: unknown; url?: unknown }
  if (typeof row.instanceId !== 'string' || row.instanceId.length === 0) return null
  const displayName =
    typeof row.displayName === 'string' && row.displayName.trim()
      ? row.displayName.trim()
      : 'Untitled workspace'
  const url = typeof row.url === 'string' && row.url.startsWith('https://') ? row.url : null
  return {
    instanceId: row.instanceId,
    displayName,
    url: url && !isGeneratedSystemUrl(url) ? url : null,
  }
}

export async function fetchOwnerWorkspaces(): Promise<OwnerWorkspace[]> {
  const result = await getWorkspaceControlPlane<{ workspaces?: unknown }>(
    '/api/v1/internal/workspaces'
  )
  if (!Array.isArray(result.workspaces)) return []
  return result.workspaces
    .map(sanitizeOwnerWorkspace)
    .filter((row): row is OwnerWorkspace => row !== null)
}

export async function fetchWorkspaceOwnerEmail(): Promise<string | null> {
  const result = await getWorkspaceControlPlane<{ ownerEmail?: unknown }>(
    '/api/v1/internal/ownership'
  )
  return typeof result.ownerEmail === 'string' ? result.ownerEmail : null
}

export async function transferWorkspaceOwnership(toEmail: string): Promise<void> {
  await callWorkspaceControlPlane('/api/v1/internal/ownership', { toEmail })
}

export async function leaveCloudWorkspace(email: string): Promise<void> {
  await callWorkspaceControlPlane('/api/v1/internal/membership/leave', { email })
}

export async function pushWorkspaceMembership(emails: string[]): Promise<void> {
  await callWorkspaceControlPlane('/api/v1/internal/membership/reconcile', { emails })
}

export async function previewWorkspaceDeletion() {
  const preview = await getWorkspaceControlPlane<{
    host: string
    paid: boolean
    planName: string | null
    endsAt: string | null
    purgeAt: string
    openInvoice: boolean
  }>('/api/v1/internal/lifecycle/soft-delete')
  if (typeof preview?.paid !== 'boolean') throw new ControlPlaneUnavailableError()
  return preview
}

export async function wipeCloudWorkspace(): Promise<void> {
  await callWorkspaceControlPlane('/api/v1/internal/lifecycle/soft-delete', { confirm: 'wipe' })
}

export async function openOwnerWorkspace(instanceId: string): Promise<string> {
  const result = await callWorkspaceControlPlane<{ url?: unknown }>(
    '/api/v1/internal/workspaces/open',
    { instanceId }
  )
  if (typeof result.url !== 'string' || !result.url.startsWith('https://')) {
    throw new ControlPlaneUnavailableError()
  }
  return result.url
}
