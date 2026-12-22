import 'zod-openapi'
import { z } from 'zod'
import { TypeIdSchema, createRequestBodySchema } from '../openapi'
import { INT4_MAX } from '@/lib/shared/schemas/taxonomy'
import { MarkdownBodySchema } from './common'

export const CreateCategoryBodySchema = createRequestBodySchema({
  name: z.string().min(1).max(200),
  slug: z
    .string()
    .max(200)
    .optional()
    .meta({ description: 'Generated from the name when omitted' }),
  description: z.string().max(2000).optional(),
  isPublic: z.boolean().optional(),
  segmentIds: z.array(TypeIdSchema).max(50).optional(),
  position: z.number().int().min(0).max(INT4_MAX).optional(),
  parentId: TypeIdSchema.nullable().optional(),
  icon: z.string().max(50).nullable().optional(),
})

export const UpdateCategoryBodySchema = createRequestBodySchema({
  name: z.string().min(1).max(200).optional(),
  slug: z.string().max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  isPublic: z.boolean().optional(),
  segmentIds: z.array(TypeIdSchema).max(50).optional(),
  position: z.number().int().min(0).max(INT4_MAX).optional(),
  parentId: TypeIdSchema.nullable().optional(),
  icon: z.string().max(50).nullable().optional(),
})

export const CreateArticleBodySchema = createRequestBodySchema({
  categoryId: TypeIdSchema.meta({ description: 'Category the article belongs to' }),
  title: z.string().min(1).max(200),
  content: MarkdownBodySchema.meta({ description: 'Article body as markdown' }),
  slug: z
    .string()
    .max(200)
    .optional()
    .meta({ description: 'Generated from the title when omitted' }),
  description: z.string().max(300).optional(),
  position: z.number().int().min(0).max(INT4_MAX).optional(),
  segmentIds: z.array(TypeIdSchema).max(50).optional(),
  authorId: TypeIdSchema.meta({
    description:
      'Principal ID of the team member credited as the author. Required, because API keys act as a service identity rather than a person.',
  }),
})

export const UpdateArticleBodySchema = createRequestBodySchema({
  categoryId: TypeIdSchema.optional(),
  title: z.string().min(1).max(200).optional(),
  content: MarkdownBodySchema.optional().meta({ description: 'Article body as markdown' }),
  slug: z.string().max(200).optional(),
  description: z.string().max(300).optional(),
  position: z.number().int().min(0).max(INT4_MAX).optional(),
  segmentIds: z.array(TypeIdSchema).max(50).optional(),
  publishedAt: z.string().datetime().nullable().optional().meta({
    description:
      'Any timestamp publishes the article now; null unpublishes it. The timestamp value itself is not stored.',
  }),
  authorId: TypeIdSchema.optional(),
})

export const FeedbackBodySchema = createRequestBodySchema({
  helpful: z.boolean().meta({ description: 'Whether the article was helpful' }),
})
