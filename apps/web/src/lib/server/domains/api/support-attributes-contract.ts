import { z } from 'zod'
import { TICKET_INTAKE_TEXT_MAX_LENGTH } from '@/lib/shared/tickets'
import { attributeValueSchema } from '@/lib/shared/schemas/inbox-bulk'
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
  value: attributeValueSchema,
})

export const setTicketValueSchema = setSupportValue.extend({
  kind: z.literal('field').optional(),
})

/** A new ticket's answers to its type's fields, by key. */
export const ticketFieldValuesSchema = z.record(
  z.string().min(1).max(64),
  z.union([z.string().max(TICKET_INTAKE_TEXT_MAX_LENGTH), z.number(), z.boolean(), z.null()])
)
