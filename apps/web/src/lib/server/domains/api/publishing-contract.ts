import { z } from 'zod'
import {
  OptionalHexColorPatternSchema,
  OptionalHexColorPatternWithDefaultSchema,
  TaxonomyNameSchema,
} from '@/lib/shared/schemas/taxonomy'
export const translationStatus = z.strictObject({ status: z.enum(['draft', 'published']) })
export const publishingLimit = z.strictObject({
  limit: z.number().int().positive().max(100).optional(),
})
export const performanceLimit = publishingLimit.extend({
  limit: z.number().int().positive().max(200).optional(),
})
export const searchTermQuery = performanceLimit.extend({
  days: z.number().int().positive().max(365).optional(),
})
export const shippedQuery = publishingLimit.extend({
  search: z.string().max(512).optional(),
  boardId: z.string().optional(),
})
export const audienceQuery = z.strictObject({ segmentIds: z.string().max(2400).optional() })
export const targetSegments = z.array(z.string()).max(50).optional()
export const changelogLabelCreate = z.strictObject({
  name: TaxonomyNameSchema,
  color: OptionalHexColorPatternWithDefaultSchema,
  segmentIds: targetSegments,
})
export const changelogLabelPatch = z
  .strictObject({
    name: TaxonomyNameSchema.optional(),
    color: OptionalHexColorPatternSchema,
    segmentIds: targetSegments,
  })
  .refine((row) => Object.keys(row).length > 0, 'Choose at least one field')
export const labelOrder = z.strictObject({ ids: z.array(z.string()).min(1).max(500) })
export const entryExtras = {
  notify: z
    .boolean()
    .optional()
    .meta({ description: 'Email eligible subscribers on publication. Omit only on drafts.' }),
  featuredImageUrl: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .nullable()
    .optional(),
  categoryIds: z.array(z.string()).max(50).optional(),
  segmentIds: targetSegments,
}
