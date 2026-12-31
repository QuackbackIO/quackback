import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { isSameOriginFormPost } from '@/lib/server/http/same-origin-form'
import { PAID_PLAN_IDS, parsePaidPlanId } from '@/lib/shared/billing/checkout-path'
import {
  downgradeApprovalSchema,
  type DowngradeApproval,
} from '@/lib/shared/billing/paid-downgrade'
import { PERMISSIONS } from '@/lib/shared/permissions'

export function billingErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  if (message === 'already_on_plan') return 'already_on_plan'
  if (message === 'already_on_addon') return 'already_on_addon'
  if (message === 'subscription_pending') return 'subscription_pending'
  if (message === 'already_subscribed') return 'already_subscribed'
  if (message === 'billing_interval_conflict') return 'billing_interval_conflict'
  if (message === 'legacy_change_pending') return 'legacy_change_pending'
  if (
    [
      'workspace_changed',
      'downgrade_pending',
      'cancellation_pending',
      'billing_out_of_sync',
    ].includes(message)
  )
    return 'workspace_changed'
  if (message === 'not_on_addon') return 'not_on_addon'
  if (message === 'seat_cap_exceeded') return 'seat_cap_exceeded'
  if (message === 'over_free_limits') return 'over_free_limits'
  if (message === 'over_plan_limits') return 'over_plan_limits'
  if (message === 'Authentication required') return 'unauthorized'
  if (message === 'Access denied: Not a team member') return 'not_teammate'
  if (message.startsWith('Access denied:')) return 'forbidden'
  return 'unavailable'
}

/** Browser form POSTs must 303 back to billing. Raw JSON is a dead end. */
export function billingFormErrorResponse(error: unknown, code = billingErrorCode(error)): Response {
  return new Response(null, {
    status: 303,
    headers: { location: `/admin/settings/billing?billing_error=${encodeURIComponent(code)}` },
  })
}

export function billingSessionErrorResponse(error: unknown): Response {
  return billingFormErrorResponse(error)
}

/** Switch to Free after the trial window lapsed is already commercially Free.
 *  Treat that conflict as success so the expired page can confirm Free. */
export function billingDowngradeAlreadyOnPlanResponse(error: unknown): Response | null {
  if (billingErrorCode(error) !== 'already_on_plan') return null
  return new Response(null, {
    status: 303,
    headers: { location: '/admin/settings/billing' },
  })
}

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('keep-plan'), revision: z.uuid() }),
  z.object({ action: z.literal('portal'), flow: z.enum(['card', 'details']).optional() }),
  z.object({
    action: z.literal('checkout'),
    planId: z.enum(PAID_PLAN_IDS),
    billingPeriod: z.enum(['monthly', 'annual']),
    // A checked checkbox posts "true"; an unchecked one posts nothing.
    brandingRemoval: z.enum(['true']).optional(),
    // Posted by Resume: the plan and period shown must still be the live ones.
    intent: z.enum(['resume', 'downgrade']).optional(),
    fromPlan: z.string().optional(),
    fromPeriod: z.string().optional(),
    revision: z.uuid().optional(),
    // The end date the resume form showed.
    endsAt: z.string().optional(),
  }),
  z.object({
    action: z.literal('downgrade'),
    planId: z.literal('free'),
    revision: z.uuid().optional(),
  }),
  z.object({
    action: z.literal('branding'),
    billingPeriod: z.enum(['monthly', 'annual']),
  }),
  z.object({
    action: z.literal('branding-remove'),
  }),
])

export const Route = createFileRoute('/api/billing/session')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!isSameOriginFormPost(request)) {
          return Response.json({ error: 'invalid_origin' }, { status: 403 })
        }
        let action: string | undefined
        try {
          const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
          await requireAuth({ permission: PERMISSIONS.BILLING_MANAGE })
          const form = await request.formData()
          const parsed = actionSchema.safeParse(Object.fromEntries(form.entries()))
          if (!parsed.success) return billingFormErrorResponse(null, 'invalid')
          action = parsed.data.action
          const { getCloudConfig } =
            await import('@/lib/server/domains/settings/cloud/cloud.service')
          const cloud = await getCloudConfig()
          const actionAllowed =
            parsed.data.action === 'portal' || parsed.data.action === 'keep-plan'
              ? cloud.canManageBilling
              : cloud.canUpgrade || cloud.canManageBilling
          if (!cloud.enabled || !actionAllowed) {
            return billingFormErrorResponse(null, 'unavailable')
          }
          if (parsed.data.action === 'downgrade') {
            const { assertFitsPlan } = await import('@/lib/server/domains/billing/usage-counts')
            await assertFitsPlan(parsed.data.planId)
          }
          if (parsed.data.action === 'checkout' && parsed.data.intent === 'resume') {
            if (!parsed.data.endsAt) return billingFormErrorResponse(null, 'invalid')
            const stillResumable = await resumeStillMatches(cloud, {
              ...parsed.data,
              endsAt: parsed.data.endsAt,
            })
            if (!stillResumable) return billingFormErrorResponse(null, 'workspace_changed')
          }
          let downgrade: DowngradeApproval | undefined
          if (parsed.data.action === 'checkout') {
            const { isPlanDowngrade } = await import('@/lib/shared/billing/plan-action')
            const lower = cloud.plan && isPlanDowngrade(cloud.plan, parsed.data.planId)
            if (lower) {
              const { assertFitsPlan } = await import('@/lib/server/domains/billing/usage-counts')
              await assertFitsPlan(parsed.data.planId)
            }
            if (parsed.data.intent === 'downgrade') {
              const shown = downgradeApprovalSchema.safeParse({
                planId: parsed.data.fromPlan,
                billingPeriod: parsed.data.fromPeriod,
                effectiveAt: parsed.data.endsAt,
                revision: parsed.data.revision ?? null,
              })
              if (!lower || !shown.success || shown.data.planId !== cloud.plan)
                return billingFormErrorResponse(null, 'workspace_changed')
              downgrade = shown.data
            } else if (
              lower &&
              !cloud.trialActive &&
              (cloud.subscriptionStatus === 'active' || cloud.subscriptionStatus === 'past_due')
            ) {
              // An older tab must not send an unreviewed immediate checkout.
              return billingFormErrorResponse(null, 'workspace_changed')
            }
          }
          const { createHostedBillingSession } = await import('@/lib/server/control-plane/client')
          const session =
            parsed.data.action === 'checkout'
              ? await createCheckoutSession(parsed.data, downgrade)
              : await createHostedBillingSession(sessionInput(parsed.data))
          const flashSuccess =
            parsed.data.action === 'checkout' || parsed.data.action === 'branding'
          // Choosing the current plan while it is set to end keeps it.
          const { isResumable } = await import('@/lib/shared/billing/plan-action')
          const resumed =
            parsed.data.action === 'checkout' &&
            isResumable(
              {
                plan: cloud.plan,
                status: cloud.subscriptionStatus,
                trialActive: cloud.trialActive,
                cancellationAt: cloud.cancellationAt,
              },
              parsed.data.planId
            )
          const location =
            typeof session.url === 'string' && session.url.startsWith('https://')
              ? session.url
              : flashSuccess && session.status === 'updated'
                ? `/admin/settings/billing?checkout=${resumed ? 'resumed' : 'success'}`
                : '/admin/settings/billing'
          return new Response(null, { status: 303, headers: { location } })
        } catch (error) {
          if (action === 'downgrade') {
            const already = billingDowngradeAlreadyOnPlanResponse(error)
            if (already) return already
          }
          return billingSessionErrorResponse(error)
        }
      },
    },
  },
})

/**
 * A resume is checkout on the plan and period the page showed. When another
 * change landed since (a different plan, the end cleared, another period),
 * the same post would be a plan change nobody confirmed, so it is refused.
 */
async function resumeStillMatches(
  live: {
    plan: string | null
    subscriptionStatus: string | null
    trialActive: boolean
    cancellationAt: string | null
  },
  input: { planId: string; billingPeriod: 'monthly' | 'annual'; endsAt: string }
): Promise<boolean> {
  const { isResumable } = await import('@/lib/shared/billing/plan-action')
  const resumable = isResumable(
    {
      plan: live.plan,
      status: live.subscriptionStatus,
      trialActive: live.trialActive,
      cancellationAt: live.cancellationAt,
    },
    input.planId
  )
  if (!resumable || !sameInstant(live.cancellationAt, input.endsAt)) return false
  // A catalogue that cannot be read is an outage, not a change: it throws.
  const { fetchBillingCatalogue } = await import('@/lib/server/control-plane/client')
  const catalogue = await fetchBillingCatalogue()
  return catalogue.currentBillingPeriod === input.billingPeriod
}

function sameInstant(a: string | null, b: string): boolean {
  if (!a) return false
  const left = Date.parse(a)
  return Number.isFinite(left) && left === Date.parse(b)
}

/**
 * The card update is the portal's default, so only `details` is sent: a
 * billing backend that refuses fields it does not know still opens the card.
 */
function sessionInput<T extends { action: string; flow?: 'card' | 'details' }>(input: T): T {
  if (input.action !== 'portal' || input.flow === 'details') return input
  const { flow: _flow, ...rest } = input
  return rest as T
}

async function createCheckoutSession(
  input: {
    planId: (typeof PAID_PLAN_IDS)[number]
    billingPeriod: 'monthly' | 'annual'
    brandingRemoval?: 'true'
    intent?: 'resume' | 'downgrade'
    endsAt?: string
  },
  downgrade?: DowngradeApproval
) {
  const planId = parsePaidPlanId(input.planId)
  if (!planId) throw new Error('invalid')
  const { createHostedBillingSession } = await import('@/lib/server/control-plane/client')
  return createHostedBillingSession({
    action: 'checkout',
    planId,
    billingPeriod: input.billingPeriod,
    ...(downgrade ? { downgrade } : {}),
    ...(input.brandingRemoval === 'true' ? { brandingRemoval: true } : {}),
    // The backend checks this again in the same step as the change.
    ...(input.intent === 'resume' && input.endsAt
      ? { resume: { planId, billingPeriod: input.billingPeriod, cancelAt: input.endsAt } }
      : {}),
  })
}
