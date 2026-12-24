import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import { publishPortalCustomisationSchema } from '@/lib/shared/schemas/portal-customise'
export { moderationDefaultSchema } from '@/lib/shared/schemas/portal-moderation'

const revision = z.string().regex(/^[a-f0-9]{64}$/)
export const accessPolicy = z
  .strictObject({
    revision,
    visibility: z.enum(['private', 'public']).optional(),
    allowedDomains: z.array(z.string().trim().min(1).max(254)).max(500).optional(),
    allowedSegmentIds: z
      .array(z.string().refine((s) => isValidTypeId(s, 'segment')))
      .max(500)
      .optional(),
    widgetSignIn: z.boolean().optional(),
    openSignup: z.boolean().optional(),
    allowAnonymous: z.boolean().optional(),
    support: z.boolean().optional(),
  })
  .refine((input) => Object.keys(input).length > 1, 'Supply at least one access change.')

export const appearanceChange = publishPortalCustomisationSchema
  .omit({ before: true })
  .extend({ revision })

export { sendPortalInviteSchema } from '@/lib/shared/schemas/portal-invitation'
export const invitationPage = z.strictObject({
  status: z.enum(['accepted', 'pending', 'held', 'canceled', 'expired']).optional(),
  cursor: z
    .string()
    .refine((id) => isValidTypeId(id, 'invite'))
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})
