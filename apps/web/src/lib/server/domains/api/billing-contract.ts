import { isValidTypeId } from '@quackback/ids'
import { z } from 'zod'
import { PAID_PLAN_IDS } from '@/lib/shared/billing/checkout-path'

const plan = z.enum(PAID_PLAN_IDS)
const period = z.enum(['annual', 'monthly'])
const workspaceId = z.string().refine((id) => isValidTypeId(id, 'workspace'))
const paid = { planId: plan, billingPeriod: period, brandingRemoval: z.literal(true).optional() }
export const billingSelection = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('upgrade'), ...paid }),
  z.strictObject({ action: z.literal('switch'), ...paid }),
  z.strictObject({ action: z.literal('downgrade'), ...paid }),
  z.strictObject({ action: z.literal('cancel') }),
  z.strictObject({ action: z.literal('resume') }),
  z.strictObject({ action: z.literal('trial'), planId: plan }),
  z.strictObject({ action: z.literal('portal'), flow: z.enum(['card', 'details']) }),
  z.strictObject({ action: z.literal('branding'), billingPeriod: period }),
  z.strictObject({ action: z.literal('branding-remove') }),
])
export const billingRequest = z.strictObject({ workspaceId, selection: billingSelection })
export const billingReviewId = z.uuid()
export const billingConfirmation = z.strictObject({
  workspaceId,
  reviewId: billingReviewId,
  revision: z.string().regex(/^[a-f0-9]{64}$/),
})
export const billingReceiptStatus = z.enum([
  'checkout_required',
  'portal_ready',
  'updated',
  'scheduled',
  'downgraded',
  'started',
  'already_started',
])
export type BillingSelection = z.infer<typeof billingSelection>
export type BillingConfirmation = z.infer<typeof billingConfirmation>
export type BillingReceiptStatus = z.infer<typeof billingReceiptStatus>
