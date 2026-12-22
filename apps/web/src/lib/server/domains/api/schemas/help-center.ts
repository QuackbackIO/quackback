/**
 * Help Center API Schema Registrations
 *
 * All help-center routes return 404 when the help center feature is disabled.
 */
import 'zod-openapi'
import { z } from 'zod'
import {
  registerPath,
  PaginationMetaSchema,
  TypeIdSchema,
  createItemResponseSchema,
  createPaginatedResponseSchema,
  asSchema,
} from '../openapi'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'

import {
  TimestampSchema,
  NullableTimestampSchema,
  NotFoundErrorSchema,
  cursorListParameters,
} from './common'
import { cursorListErrors, errorResponses } from './errors'
import {
  CreateCategoryBodySchema,
  UpdateCategoryBodySchema,
  CreateArticleBodySchema,
  UpdateArticleBodySchema,
  FeedbackBodySchema,
} from './help-center-requests'

const CategorySchema = z.object({
  id: TypeIdSchema.meta({ example: 'kb_category_01h455vb4pex5vsknk084sn02q' }),
  slug: z.string().meta({ example: 'getting-started' }),
  name: z.string().meta({ example: 'Getting started' }),
  description: z.string().nullable(),
  icon: z.string().nullable().meta({ description: 'Icon name' }),
  parentId: TypeIdSchema.nullable().meta({ description: 'Parent category, null at the top level' }),
  isPublic: z.boolean(),
  position: z.number().int(),
  segmentIds: z.array(TypeIdSchema).optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
})

const CategoryWithCountSchema = CategorySchema.extend({
  articleCount: z.number().int(),
})

const ArticleSchema = z.object({
  id: TypeIdSchema.meta({ example: 'article_01h455vb4pex5vsknk084sn02q' }),
  locale: z.string().meta({
    description:
      "The language the title, description and content are in: the article's own language, or the requested one when it has a version in it",
    example: 'en',
  }),
  slug: z.string(),
  title: z.string(),
  position: z.number().int().nullable(),
  segmentIds: z.array(TypeIdSchema).optional(),
  description: z.string().nullable(),
  content: z.string().meta({ description: 'Article body as markdown' }),
  publishedAt: NullableTimestampSchema.meta({ description: 'Null while the article is a draft' }),
  viewCount: z.number().int(),
  helpfulCount: z.number().int(),
  notHelpfulCount: z.number().int(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  category: z.object({
    id: TypeIdSchema,
    urlId: z.number().int(),
    slug: z.string(),
    name: z.string(),
  }),
  author: z
    .object({ id: TypeIdSchema, name: z.string(), avatarUrl: z.string().nullable() })
    .nullable(),
})

/** One translation of an article (see the translations endpoints). */
export const ArticleTranslationSummarySchema = z.object({
  locale: z.string().meta({ example: 'de' }),
  status: z.enum(['draft', 'published']),
  title: z.string(),
  updatedAt: TimestampSchema,
  needsUpdate: z
    .boolean()
    .meta({ description: 'The article changed after this translation was made' }),
  updateReady: z.boolean().meta({
    description:
      'An AI update is waiting for review beside the live text (publish-update or discard-update)',
  }),
})

const ArticleWithLanguagesSchema = ArticleSchema.extend({
  requestedLocale: z
    .string()
    .optional()
    .meta({ description: 'The locale asked for, when one was' }),
  fallback: z.boolean().optional().meta({
    description:
      'True when the article has no version in the requested language and its own text is returned',
  }),
  translations: z.array(ArticleTranslationSummarySchema),
})

const featureOff = {
  404: {
    description: 'Not found, or the help center feature is disabled',
    content: { 'application/json': { schema: NotFoundErrorSchema } },
  },
}

const idParam = (kind: 'article' | 'category') => ({
  name: `${kind}Id`,
  in: 'path' as const,
  required: true as const,
  schema: { type: 'string' as const },
  description: `Help center ${kind} ID`,
})

const MANAGE = 'Requires the help_center.manage permission.'
const PUBLIC_READ =
  'Requires the read:article scope. A key reads what is published to everyone; drafts, private categories and segment-gated content need the help_center.manage permission.'

registerPath('/help-center/categories', {
  get: {
    tags: ['Help Center'],
    summary: 'List help center categories',
    description:
      'Requires the read:article scope. Returns every category with its article count. A key without the help_center.manage permission gets the public categories only, counted by the articles everyone can open.',
    responses: {
      200: {
        description: 'List of categories',
        content: {
          'application/json': { schema: z.object({ data: z.array(CategoryWithCountSchema) }) },
        },
      },
      ...errorResponses(403),
      ...featureOff,
    },
  },
  post: {
    tags: ['Help Center'],
    summary: 'Create a help center category',
    description: MANAGE,
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(CreateCategoryBodySchema) } },
    },
    responses: {
      201: {
        description: 'Category created',
        content: {
          'application/json': { schema: createItemResponseSchema(CategorySchema, 'Category') },
        },
      },
      ...errorResponses(400, 403, 409),
      ...featureOff,
    },
  },
})

registerPath('/help-center/categories/{categoryId}', {
  get: {
    tags: ['Help Center'],
    summary: 'Get a help center category',
    description: PUBLIC_READ,
    parameters: [idParam('category')],
    responses: {
      200: {
        description: 'Category details',
        content: {
          'application/json': { schema: createItemResponseSchema(CategorySchema, 'Category') },
        },
      },
      ...errorResponses(400, 403),
      ...featureOff,
    },
  },
  patch: {
    tags: ['Help Center'],
    summary: 'Update a help center category',
    description: MANAGE,
    parameters: [idParam('category')],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(UpdateCategoryBodySchema) } },
    },
    responses: {
      200: {
        description: 'Category updated',
        content: {
          'application/json': { schema: createItemResponseSchema(CategorySchema, 'Category') },
        },
      },
      ...errorResponses(400, 403, 409),
      ...featureOff,
    },
  },
  delete: {
    tags: ['Help Center'],
    summary: 'Delete a help center category',
    description: MANAGE,
    parameters: [idParam('category')],
    responses: {
      204: { description: 'Category deleted' },
      ...errorResponses(400, 403, 409),
      ...featureOff,
    },
  },
})

registerPath('/help-center/articles', {
  get: {
    tags: ['Help Center'],
    summary: 'List help center articles',
    description:
      'Requires the read:article scope. Returns articles newest first, with cursor pagination. A key without the help_center.manage permission gets published public articles only, whatever the status filter.',
    parameters: [
      {
        name: 'categoryId',
        in: 'query',
        required: false,
        schema: { type: 'string' },
        description: 'Only articles in this category',
      },
      {
        name: 'status',
        in: 'query',
        required: false,
        schema: { type: 'string', enum: ['draft', 'published', 'all'], default: 'all' },
        description: 'Filter by publish state',
      },
      {
        name: 'search',
        in: 'query',
        required: false,
        schema: { type: 'string' },
        description: 'Text to match against the title and body',
      },
      ...cursorListParameters,
    ],
    responses: {
      200: {
        description: 'List of articles',
        content: {
          'application/json': {
            schema: createPaginatedResponseSchema(
              ArticleSchema,
              'List of articles',
              PaginationMetaSchema.extend({
                searchMode: z.literal('keyword').optional().meta({
                  description:
                    'Present on searches that page through all matching articles visible to this key, without a ranked result cap.',
                }),
              })
            ),
          },
        },
      },
      ...cursorListErrors,
      ...featureOff,
    },
  },
  post: {
    tags: ['Help Center'],
    summary: 'Create a help center article',
    description: `Creates a draft article. ${MANAGE}`,
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(CreateArticleBodySchema) } },
    },
    responses: {
      201: {
        description: 'Article created',
        content: {
          'application/json': { schema: createItemResponseSchema(ArticleSchema, 'Article') },
        },
      },
      ...errorResponses(400, 403, 404),
      ...featureOff,
    },
  },
})

registerPath('/help-center/articles/{articleId}', {
  get: {
    tags: ['Help Center'],
    summary: 'Get a help center article',
    description: `${PUBLIC_READ} With locale, the title, description and content are the article's version in that language; when it has none a reader would get (a published one, or any for a key with help_center.manage), they are the article's own and fallback is true. The translations list each version the article has; a key without help_center.manage sees the published ones.`,
    parameters: [
      idParam('article'),
      {
        name: 'locale',
        in: 'query',
        required: false,
        schema: { type: 'string' },
        description: `Read the article in this language (${SUPPORTED_LOCALES.join(', ')})`,
      },
    ],
    responses: {
      200: {
        description: 'Article details',
        content: {
          'application/json': {
            schema: createItemResponseSchema(ArticleWithLanguagesSchema, 'ArticleWithLanguages'),
          },
        },
      },
      ...errorResponses(400, 403),
      ...featureOff,
    },
  },
  patch: {
    tags: ['Help Center'],
    summary: 'Update a help center article',
    description: `Updates fields and, through publishedAt, the publish state. ${MANAGE}`,
    parameters: [idParam('article')],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(UpdateArticleBodySchema) } },
    },
    responses: {
      200: {
        description: 'Article updated',
        content: {
          'application/json': { schema: createItemResponseSchema(ArticleSchema, 'Article') },
        },
      },
      ...errorResponses(400, 403),
      ...featureOff,
    },
  },
  delete: {
    tags: ['Help Center'],
    summary: 'Delete a help center article',
    description: `Soft deletes the article. ${MANAGE}`,
    parameters: [idParam('article')],
    responses: {
      204: { description: 'Article deleted' },
      ...errorResponses(400, 403),
      ...featureOff,
    },
  },
})

registerPath('/help-center/articles/{articleId}/feedback', {
  post: {
    tags: ['Help Center'],
    summary: 'Record article feedback',
    description:
      'Records whether the article was helpful, on behalf of the API key owner. Requires the read:article scope; a draft, or an article in a private or gated category, needs the help_center.manage permission.',
    parameters: [idParam('article')],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(FeedbackBodySchema) } },
    },
    responses: {
      200: {
        description: 'Feedback recorded',
        content: {
          'application/json': {
            schema: createItemResponseSchema(z.object({ success: z.boolean() }), 'Result'),
          },
        },
      },
      ...errorResponses(400, 403),
      ...featureOff,
    },
  },
})
