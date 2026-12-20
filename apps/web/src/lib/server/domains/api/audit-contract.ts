import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'

export const auditFilters = z.strictObject({
  eventType: z.string().trim().min(1).max(128).optional(),
  actorUserId: z
    .string()
    .refine((id) => isValidTypeId(id, 'user'))
    .optional(),
  actorEmail: z.string().trim().min(1).max(254).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  cursor: z
    .string()
    .refine((id) => isValidTypeId(id, 'audit'))
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
})
