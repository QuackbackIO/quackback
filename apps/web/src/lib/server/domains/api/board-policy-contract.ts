import { z } from 'zod'
import { boardAccessSchema } from '@/lib/shared/schemas/boards'
export const boardPolicyBody = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  access: boardAccessSchema,
})
