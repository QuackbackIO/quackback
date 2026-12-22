import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
const post = z.string().refine((value) => isValidTypeId(value, 'post'))
export const suggestionFilters = z.strictObject({
  postId: post.optional().describe('Limit to suggestions involving this post'),
  status: z.enum(['pending', 'accepted', 'dismissed', 'expired']).default('pending'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z
    .string()
    .refine((value) => isValidTypeId(value, 'post_merge_sug'))
    .optional(),
})
export const previewQuery = z.strictObject({
  canonicalPostId: post.describe('The post that would remain after the merge'),
})
export const postNoticeLevel = z.strictObject({ level: z.enum(['all', 'status_only', 'none']) })
export const voterNoticeLevel = postNoticeLevel
  .extend({
    principalId: z.string().refine((id) => isValidTypeId(id, 'principal')),
    consent: z
      .literal(true)
      .optional()
      .describe('Required to enroll a voter. Confirm they requested these emails.'),
  })
  .refine(
    (data) => data.level === 'none' || data.consent === true,
    'Confirm that the voter requested these emails'
  )
