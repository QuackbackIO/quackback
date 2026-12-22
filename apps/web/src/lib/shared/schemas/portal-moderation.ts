import { z } from 'zod'
export const moderationDefaultSchema = z.strictObject({
  requireApproval: z.enum(['none', 'anonymous', 'authenticated', 'all']),
  holdImages: z.boolean().optional(),
  holdLinks: z.boolean().optional(),
  emailDecisions: z.boolean().optional(),
})
