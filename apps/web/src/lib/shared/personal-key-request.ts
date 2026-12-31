import { z } from 'zod'
import { PERSONAL_KEY_SCOPES, EMPTY_SCOPES_MESSAGE } from '@/lib/shared/api-key-scopes'
import { PERSONAL_KEY_EXPIRY_CHOICES } from '@/lib/shared/api-key-refusal'

export const personalKeyRequest = z.object({
  name: z.string().min(1, 'Name is required').max(255, 'Name must be 255 characters or less'),
  scopes: z.array(z.enum(PERSONAL_KEY_SCOPES)).min(1, EMPTY_SCOPES_MESSAGE),
  expiry: z.enum(PERSONAL_KEY_EXPIRY_CHOICES),
})

export type PersonalKeyRequest = z.infer<typeof personalKeyRequest>
