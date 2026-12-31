import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import { API_KEY_SCOPES } from '@/lib/shared/api-key-scopes'

const name = z.string().trim().min(1).max(255)
export const keyRole = z.strictObject({
  roleId: z.string().refine((v) => isValidTypeId(v, 'role')),
})
export const keyRename = z.strictObject({ name })
export const keyCreate = keyRole.extend({
  name,
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1).max(API_KEY_SCOPES.length),
  expiresAt: z.iso.datetime().optional(),
})
