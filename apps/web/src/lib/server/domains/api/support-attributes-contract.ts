import { z } from 'zod'
import {
  attributeValueCountsSchema,
  updateAttributeSchema,
} from '@/lib/shared/schemas/conversation-attributes'
export {
  createAttributeSchema,
  draftAttributeDescriptionsSchema,
  previewAttributeDetectionSchema,
} from '@/lib/shared/schemas/conversation-attributes'

export const attributeList = z.strictObject({
  includeArchived: z.enum(['true', 'false']).optional(),
})
export const countAttributes = attributeValueCountsSchema.extend({
  sinceDays: z.coerce.number().int().min(1).max(365).optional(),
})
export const patchAttribute = updateAttributeSchema
  .omit({ id: true })
  .refine((v) => Object.keys(v).length > 0)
export const setSupportValue = z.strictObject({
  key: z.string().min(1).max(64),
  value: z.union([
    z.string().max(64000),
    z.number(),
    z.boolean(),
    z.array(z.string().max(128)).max(100),
    z.null(),
  ]),
})

export const setTicketValueSchema = setSupportValue.extend({
  kind: z.literal('field').optional(),
})
