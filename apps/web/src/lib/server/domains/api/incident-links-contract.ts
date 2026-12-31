import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
export const linkSearch = z.strictObject({ query: z.string().trim().max(200).optional() })
export const linkChoice = z.strictObject({
  targetId: z
    .string()
    .refine(
      (value) => isValidTypeId(value, 'status_incident') || isValidTypeId(value, 'status_downtime')
    )
    .describe('Posted incident or unposted downtime ID from incidents linkable'),
})
export const sharedReply = z.strictObject({
  body: z
    .string()
    .trim()
    .min(1)
    .max(10000)
    .describe('Reply to all linked conversations when the incident resolves'),
})
