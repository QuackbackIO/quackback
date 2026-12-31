import { z } from 'zod'

const cycle = z.enum(['monthly', 'annual'])
const timestamp = z.iso.datetime({ offset: true })

export const scheduledDowngradeSchema = z.object({
  planId: z.enum(['pro', 'business']),
  billingPeriod: cycle,
  effectiveAt: timestamp,
  brandingRemoval: z.boolean(),
  revision: z.uuid(),
})

export type ScheduledDowngrade = z.infer<typeof scheduledDowngradeSchema>

export const downgradeApprovalSchema = z.object({
  planId: z.enum(['business', 'enterprise']),
  billingPeriod: cycle,
  effectiveAt: timestamp,
  revision: z.uuid().nullable(),
})

export type DowngradeApproval = z.infer<typeof downgradeApprovalSchema>

/** Bind a paid switch to the current subscription and any change it replaces.
 * A trial or a paused subscription has no active paid period to preserve. */
export function downgradeApproval(
  current: {
    plan: string
    status: string | null
    trialActive: boolean
    cancellationAt: string | null
  },
  catalogue: {
    currentBillingPeriod?: string | null
    paidDowngradeAt?: string
    scheduledDowngrade?: ScheduledDowngrade
  } | null
): DowngradeApproval | 'unavailable' | null {
  if (current.trialActive || current.status === 'trialing' || current.status === 'paused')
    return null
  if (!current.status || current.status === 'canceled' || current.plan === 'free') return null
  const pending = catalogue?.scheduledDowngrade
  if (current.cancellationAt || (pending && pending.effectiveAt !== catalogue?.paidDowngradeAt))
    return 'unavailable'
  const shown = downgradeApprovalSchema.safeParse({
    planId: current.plan,
    billingPeriod: catalogue?.currentBillingPeriod,
    effectiveAt: catalogue?.paidDowngradeAt,
    revision: pending?.revision ?? null,
  })
  return shown.success ? shown.data : 'unavailable'
}
