import { z } from 'zod'

export const providerName = z.string().regex(/^[a-z][a-z0-9_-]{0,49}$/)
export const syncPage = z.strictObject({
  provider: providerName,
  filter: z.enum(['all', 'attention', 'progress', 'successful']).default('all'),
  cursor: z.string().min(1).max(512).optional(),
})
export const syncId = z.uuid()
const reference = z.string().trim().min(1).max(500)
export const syncReference = z.strictObject({ reference })
export const syncRecovery = z
  .strictObject({
    revision: z.number().int().positive(),
    actionId: z.uuid(),
    action: z.enum(['retry', 'cancel', 'reconcile', 'keep_remote', 'link_existing']),
    reference: reference.optional(),
    expectedRemoteId: z.string().min(1).max(500).optional(),
  })
  .refine(
    (input) =>
      input.action === 'link_existing'
        ? Boolean(input.reference && input.expectedRemoteId)
        : input.reference === undefined && input.expectedRemoteId === undefined,
    'Only link_existing accepts a reference and the remote ID returned by verify. Supply both.'
  )
