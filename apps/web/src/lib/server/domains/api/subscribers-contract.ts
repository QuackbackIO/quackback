import { z } from 'zod'

const email = z.string().trim().max(320).email()
export const importSubscribers = z.strictObject({
  emails: z.array(email).min(1).max(5000),
  consent: z.literal(true).describe('Confirm the people named in the file agreed to these emails.'),
})
export const singleSubscriber = z.strictObject({ email, consent: z.literal(true) })
export const subscriberPage = z.strictObject({
  cursor: z.string().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
})
export const subscriberFilters = subscriberPage.extend({
  search: z.string().trim().min(1).max(200).optional(),
})
export const ownChoice = z.strictObject({ subscribed: z.boolean() })
export const choice = ownChoice
  .extend({ consent: z.literal(true).optional() })
  .refine((v) => !v.subscribed || v.consent === true)
