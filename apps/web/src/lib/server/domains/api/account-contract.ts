import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'

export const profilePatch = z
  .strictObject({
    name: z.string().trim().min(2).max(100).optional(),
    language: z
      .string()
      .max(64)
      .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/)
      .nullable()
      .optional(),
  })
  .refine((v) => Object.keys(v).length > 0)
const toggle = z.boolean().optional()
export const preferencePatch = z
  .strictObject({
    emailStatusChange: toggle,
    emailNewComment: toggle,
    emailMuted: toggle,
    matrix: z
      .record(
        z.string().regex(/^[a-z][a-z0-9._-]{0,99}$/),
        z.strictObject({ email: toggle, inApp: toggle, push: toggle })
      )
      .optional(),
  })
  .refine((v) => Object.keys(v).length > 0)
export const bellFilters = z.strictObject({
  cursor: z
    .string()
    .refine((id) => isValidTypeId(id, 'notification'))
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  unreadOnly: z.enum(['true', 'false']).optional(),
})
