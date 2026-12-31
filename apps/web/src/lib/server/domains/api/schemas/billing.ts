import 'zod-openapi'
import { z } from 'zod'
import { scheduledDowngradeSchema } from '@/lib/shared/billing/paid-downgrade'
import { registerPath, TypeIdSchema, ErrorResponseSchema } from '../openapi'
import {
  billingRequest,
  billingConfirmation,
  billingReviewId,
  billingReceiptStatus,
  billingSelection,
} from '../billing-contract'

const cents = z.number().int().nonnegative()
const date = z.string().nullable()
const period = z.enum(['monthly', 'annual']).nullable()
const plan = z.enum(['free', 'pro', 'business', 'enterprise'])
const current = z.object({
  plan,
  planName: z.string(),
  status: date,
  trialActive: z.boolean(),
  trialEnded: z.boolean().optional(),
  trialExpiresAt: date,
  trialPlanId: plan.nullable().optional(),
  trialPlanName: date.optional(),
  renewalAt: date,
  cancellationAt: date,
  scheduledDowngrade: scheduledDowngradeSchema.optional(),
  canUpgrade: z.boolean(),
  canManageBilling: z.boolean(),
  billingPeriod: period,
  hideBranding: z.boolean(),
  purchasablePlans: z.array(z.object({ id: plan, name: z.string() })),
  seats: z.object({
    used: cents,
    pending: cents,
    members: cents,
    limit: cents.nullable().optional(),
  }),
  ai: z.object({ includedCents: cents, usedCents: cents, resetsAt: date }).nullable(),
})
const catalogue = z.object({
  plans: z.array(
    z.object({
      id: plan,
      name: z.string(),
      priceMonthlyCents: cents,
      priceYearlyCents: cents,
      billedPer: z.enum(['seat', 'workspace']),
      highlights: z.array(z.string()),
    })
  ),
  currency: z.literal('usd'),
  brandingRemoval: z.object({ monthlyCents: cents, annualCents: cents }),
  trialDays: cents.nullable(),
  trialedPlanIds: z.array(plan),
  recommendedPlanId: plan,
})
const issue = z.object({ key: z.string(), used: cents, cap: cents, message: z.string() })
const terms = z.object({
  currentPlan: plan,
  currentPeriod: period,
  currentStatus: date,
  trialActive: z.boolean(),
  trialEndsAt: date,
  cancellationAt: date,
  renewalAt: date,
  effectiveAt: z.iso.datetime({ offset: true }).optional(),
  scheduledDowngrade: scheduledDowngradeSchema.optional(),
  brandingRemoved: z.boolean(),
  selection: billingSelection,
  currency: z.literal('usd'),
  planId: plan,
  billingPeriod: period,
  planCents: cents.nullable(),
  addOnCents: cents.nullable(),
  trialDays: cents.nullable(),
  impact: z
    .object({
      planId: plan,
      planName: z.string(),
      issues: z.array(issue.extend({ actionLabel: z.string(), href: z.string() })),
      info: z.array(issue),
      featuresDisabled: z.array(z.string()),
      featureKeysDisabled: z.array(z.string()),
    })
    .nullable(),
})
const review = billingConfirmation.extend({
  terms,
  expiresAt: z.string(),
  status: z.union([billingReceiptStatus, z.enum(['reviewed', 'pending', 'unknown', 'declined'])]),
})
const receipt = z.object({
  workspaceId: TypeIdSchema,
  reviewId: billingReviewId,
  status: z.union([billingReceiptStatus, z.enum(['pending', 'unknown', 'declined'])]),
  replayed: z.boolean(),
  url: z.string().optional(),
})
const invoice = z.object({
  id: z.string(),
  number: z.string().nullable(),
  createdAt: z.string(),
  amountCents: z.number().int(),
  currency: z.string(),
  status: z.string(),
})
const line = z.object({ key: z.string(), label: z.string(), used: cents, limit: cents.nullable() })
function describe(summary: string, data: z.ZodType, write = false, note = '') {
  return {
    tags: ['Billing'],
    summary,
    description:
      'Requires a personal API key with explicit ' +
      (write ? 'write:billing' : 'read:billing') +
      ' access and a teammate with billing.manage. Available on Quackback Cloud.' +
      note,
    responses: {
      200: {
        description: summary,
        content: { 'application/json': { schema: z.object({ data }) } },
      },
      ...Object.fromEntries(
        [400, 401, 403, 404, 409, 412, 429, 503].map((status) => [
          status,
          {
            description:
              'Billing request invalid, unauthenticated, refused, rate limited, unavailable or out of date',
            content: { 'application/json': { schema: ErrorResponseSchema } },
          },
        ])
      ),
    },
  }
}
const body = (schema: z.ZodType) => ({
  required: true,
  content: { 'application/json': { schema } },
})
registerPath('/billing', {
  get: describe('Read subscription, cycle, trial, seats and AI allowance', current),
})
registerPath('/billing/plans', {
  get: describe('List currently offered plans and recurring prices in cents', catalogue),
})
registerPath('/billing/invoices', {
  get: describe('List invoices without private links', z.array(invoice)),
})
registerPath('/billing/usage', {
  get: describe('List metered usage and finite plan limits', z.array(line)),
})
registerPath('/billing/reviews', {
  post: {
    ...describe(
      'Preview a subscription change for ten minutes. Prices are recurring list prices. Actual charges, credits and tax are calculated by the provider.',
      review,
      true,
      ' Returns 409 BILLING_CHANGES_OFF unless the operator enables API subscription changes. Refused with 409 BILLING_PENDING while an earlier change is being confirmed.'
    ),
    requestBody: body(billingRequest),
  },
})
registerPath('/billing/reviews/{reviewId}', {
  get: {
    ...describe('Read the original billing review and its outcome for one day', review, true),
    parameters: [
      { name: 'reviewId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
    ],
  },
})
registerPath('/billing/changes', {
  post: {
    ...describe(
      'Apply a reviewed billing change once. May charge the current payment method or return a one-time link.',
      receipt,
      true,
      ' Bound to the key ID that created the review. Rotating that key keeps its ID, so the rotated secret can still confirm the review within its ten minutes. Returns 409 BILLING_CHANGES_OFF unless the operator enables API subscription changes. Stored receipts remain available. Returns 409 BILLING_PENDING while another change is being confirmed.'
    ),
    requestBody: body(billingConfirmation),
  },
})
