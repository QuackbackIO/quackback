import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'

export const instructionEmail = z.strictObject({ email: z.string().trim().email().max(320) })
export const importRunPage = z.strictObject({
  view: z.enum(['mine', 'workspace']).default('mine'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z
    .string()
    .refine((id) => isValidTypeId(id, 'import_run'))
    .optional(),
})
