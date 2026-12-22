import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import { updateMacroSchema } from '@/lib/shared/schemas/macros'
export { createMacroSchema } from '@/lib/shared/schemas/macros'

export const macroPatch = updateMacroSchema
  .omit({ id: true })
  .refine((input) => Object.keys(input).length > 0)
export const macroList = z.strictObject({ surface: z.enum(['support', 'feedback']).optional() })
export const macroTarget = z.strictObject({
  conversationId: z.string().refine((id) => isValidTypeId(id, 'conversation')),
})
