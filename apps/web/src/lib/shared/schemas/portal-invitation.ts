import { z } from 'zod'
export const PORTAL_INVITE_BATCH_CAP = 50

export const sendPortalInviteSchema = z.strictObject({
  emails: z
    .array(z.string().email())
    .min(1, 'At least one email is required')
    .max(PORTAL_INVITE_BATCH_CAP, `Send at most ${PORTAL_INVITE_BATCH_CAP} invites at a time`),
  message: z.string().trim().max(500).optional(),
})
