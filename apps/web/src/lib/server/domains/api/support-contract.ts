import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import { CONVERSATION_END_REASONS } from '@/lib/shared/db-types'
import { TaxonomyNameSchema, OptionalHexColorPatternSchema } from '@/lib/shared/schemas/taxonomy'

export const labelBody = z.strictObject({
  name: TaxonomyNameSchema,
  color: OptionalHexColorPatternSchema,
})
export const editLabelBody = labelBody
  .partial()
  .refine((d) => d.name !== undefined || d.color !== undefined)
export const linkBody = z.strictObject({
  trackerTicketId: z.string().refine((id) => isValidTypeId(id, 'ticket')),
})
export const pairBody = z.strictObject({
  conversationId: z.string().refine((id) => isValidTypeId(id, 'conversation')),
})
export const snoozeBody = z.strictObject({
  until: z.iso
    .datetime({ offset: true })
    .nullable()
    .describe('Wake time or null for the next customer reply'),
})
export const endBody = z.strictObject({
  reason: z.enum(CONVERSATION_END_REASONS),
  note: z.string().max(2000).optional(),
})

export const sharePostBody = z.strictObject({
  postId: z.string().refine((id) => isValidTypeId(id, 'post')),
})
export const suggestPostBody = z.strictObject({
  boardId: z.string().refine((id) => isValidTypeId(id, 'board')),
  title: z.string().trim().min(3).max(200),
  content: z.string().max(10000).optional(),
})
export const convertBody = suggestPostBody.extend({
  fileIds: z
    .array(z.string().refine((id) => isValidTypeId(id, 'file')))
    .max(50)
    .optional()
    .describe('Files explicitly selected from post-files for publication'),
})
