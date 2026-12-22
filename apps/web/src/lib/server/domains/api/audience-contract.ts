import { z } from 'zod'
import {
  createSegmentSchema,
  updateSegmentSchema,
  fetchSegmentAttributeValuesSchema,
} from '@/lib/shared/schemas/segment-input'
import { SEGMENT_SLUG_RE, SEGMENT_SLUG_MAX } from '@/lib/shared/schemas/segments'
const slug = z.string().regex(SEGMENT_SLUG_RE).max(SEGMENT_SLUG_MAX).optional()
const name = z.string().trim().min(1).max(255)
export const segmentCreate = createSegmentSchema.extend({ name, slug }).strict()
export const segmentPatch = updateSegmentSchema
  .omit({ segmentId: true })
  .extend({ name: name.optional(), slug })
  .strict()
  .refine((p) => Object.keys(p).length > 0, 'Choose a field to update')
export const valueQuery = fetchSegmentAttributeValuesSchema
  .omit({ query: true })
  .extend({ prefix: fetchSegmentAttributeValuesSchema.shape.query })
  .strict()
export const memberQuery = z.strictObject({
  limit: z.number().int().min(1).max(100).optional(),
  cursor: z.string().optional(),
})
export const assignTag = z
  .strictObject({
    name: z.string().trim().min(1).max(100).optional(),
    userTagId: z.string().optional(),
  })
  .refine((p) => !!p.name !== !!p.userTagId, 'Supply a tag id or a name')
export const mergeLead = z.strictObject({ targetPrincipalId: z.string() })
