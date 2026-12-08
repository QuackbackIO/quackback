/**
 * Post fields the list (GET /posts) and the detail (GET /posts/:id) share.
 */
import 'zod-openapi'
import { z } from 'zod'
import { TypeIdSchema } from '../openapi'
import { NullableTimestampSchema, TimestampSchema } from './common'

export const PostSummarySchema = z
  .object({
    summary: z.string(),
    keyQuotes: z.array(z.string()),
    nextSteps: z.array(z.string()),
  })
  .nullable()
  .meta({ description: 'AI-written summary of the post and its discussion, null when none exists' })
export const CanonicalPostIdSchema = TypeIdSchema.nullable().meta({
  description: 'The post this one was merged into, null when it is not merged',
})
export const MergedAtSchema = NullableTimestampSchema.meta({
  description: 'When the post was merged into another, null when it is not merged',
})
export const IsCommentsLockedSchema = z.boolean().meta({
  description: 'Whether new comments are closed on the post',
  example: false,
})

export const MergedPostSchema = z.object({
  id: TypeIdSchema,
  title: z.string(),
  voteCount: z.number(),
  authorName: z.string().nullable(),
  createdAt: TimestampSchema,
  mergedAt: TimestampSchema,
})
