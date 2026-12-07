/**
 * Changelog API Schema Registrations
 */
import 'zod-openapi'
import { z } from 'zod'
import { registerPath, TypeIdSchema, createItemResponseSchema, asSchema } from '../openapi'
import {
  TimestampSchema,
  NullableTimestampSchema,
  HexColorSchema,
  UnauthorizedErrorSchema,
  NotFoundErrorSchema,
  ValidationErrorSchema,
  PaginationMetaSchema,
} from './common'

const LinkedPostSchema = z.object({
  id: TypeIdSchema.meta({ example: 'post_01h455vb4pex5vsknk084sn02q' }),
  title: z.string().meta({ example: 'Add dark mode support' }),
  voteCount: z.number().meta({ example: 42 }),
  status: z
    .object({
      name: z.string().meta({ example: 'Shipped' }),
      color: HexColorSchema,
    })
    .nullable(),
})

const LinkedPostIdsSchema = z
  .array(TypeIdSchema)
  .optional()
  .meta({
    description:
      'Post IDs to link to this entry. On update, replaces the existing set; an empty array unlinks all.',
    example: ['post_01h455vb4pex5vsknk084sn02q'],
  })

const ANNOUNCE_ON_LAUNCHER_DESCRIPTION =
  "Per-update launcher choice. True (Card): the widget may show the What's new card above the closed launcher for this entry. False (Dot): no card; the entry still counts as unread, which marks the launcher with a dot, and it is listed in the widget's Changelog tab. Only matters when the workspace shows cards for new updates; otherwise every entry just marks the launcher."
const AnnounceOnLauncherSchema = z.boolean()

/** One language of an entry, as the API lists it. */
export const ChangelogTranslationSummarySchema = z.object({
  locale: z.string().meta({ example: 'de' }),
  status: z.enum(['draft', 'published']),
  title: z.string().meta({ example: 'Dunkelmodus' }),
  updatedAt: TimestampSchema,
  needsUpdate: z.boolean().meta({
    description: "The entry's title or body changed after this version was made",
  }),
})

/** `?locale=`: the entry in one language. */
export const CHANGELOG_LOCALE_QUERY = {
  name: 'locale',
  in: 'query',
  schema: { type: 'string' },
  description:
    "Read the entry in this language (en, de, fr, es, ar, ru, pt-br, zh-cn, zh-tw, nl, pl, th, uk): its published version there, else its own text. The answer's language says which language the text is in, and fellBack is true when the entry has no published version in the asked language.",
} as const

// Changelog entry schema (API response)
const ChangelogEntrySchema = z.object({
  id: TypeIdSchema.meta({ example: 'changelog_01h455vb4pex5vsknk084sn02q' }),
  title: z.string().meta({ example: 'New Dark Mode Feature' }),
  content: z.string().meta({ example: "We've added a dark mode option..." }),
  language: z.string().meta({
    description:
      "The language the title and content are written in: the entry's own language, or the asked one (?locale=) when it has a published version there",
    example: 'en',
  }),
  fellBack: z.boolean().meta({
    description:
      'True when a language was asked for (?locale=) and the entry has no published version in it, so its own text is returned',
  }),
  publishedAt: NullableTimestampSchema.meta({
    description: 'When the entry was published (null if draft)',
  }),
  displayDate: NullableTimestampSchema.meta({
    description: 'Optional portal display override (null uses publishedAt for display)',
  }),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  announceOnLauncher: AnnounceOnLauncherSchema.meta({
    description: ANNOUNCE_ON_LAUNCHER_DESCRIPTION,
    example: true,
  }),
  linkedPosts: z.array(LinkedPostSchema).meta({
    description: 'Posts linked to this changelog entry',
  }),
  translations: z.array(ChangelogTranslationSummarySchema).meta({
    description: "The entry's versions in other languages, drafts included",
  }),
})

// Request body schemas
const CreateChangelogEntrySchema = z
  .object({
    title: z
      .string()
      .min(1)
      .max(200)
      .meta({ description: 'Entry title', example: 'New Dark Mode Feature' }),
    content: z.string().min(1).meta({ description: 'Entry content (supports markdown)' }),
    publishedAt: z
      .string()
      .datetime()
      .optional()
      .meta({ description: 'Publish date (omit to save as draft)' }),
    linkedPostIds: LinkedPostIdsSchema,
    announceOnLauncher: AnnounceOnLauncherSchema.optional().meta({
      description: `${ANNOUNCE_ON_LAUNCHER_DESCRIPTION} Defaults to true.`,
    }),
  })
  .meta({ description: 'Create changelog entry request body' })

const UpdateChangelogEntrySchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    content: z.string().min(1).optional(),
    publishedAt: z
      .string()
      .datetime()
      .nullable()
      .optional()
      .meta({ description: 'Set to null to unpublish' }),
    displayDate: z.string().datetime().nullable().optional().meta({
      description:
        'Portal display override for published entries. Null clears override. Must not be in the future.',
    }),
    linkedPostIds: LinkedPostIdsSchema,
    announceOnLauncher: AnnounceOnLauncherSchema.optional().meta({
      description: `${ANNOUNCE_ON_LAUNCHER_DESCRIPTION} Omit to leave it unchanged.`,
    }),
  })
  .meta({ description: 'Update changelog entry request body' })

// Response schemas
const ChangelogListResponseSchema = z
  .object({
    data: z.array(ChangelogEntrySchema),
    pagination: PaginationMetaSchema,
  })
  .meta({ description: 'Paginated changelog entries' })

// Register GET /changelog
registerPath('/changelog', {
  get: {
    tags: ['Changelog'],
    summary: 'List changelog entries',
    description: 'Returns changelog entries with optional filtering by published status',
    parameters: [
      {
        name: 'published',
        in: 'query',
        schema: { type: 'string', enum: ['true', 'false'] },
        description: 'Filter by published status',
      },
      {
        name: 'cursor',
        in: 'query',
        schema: { type: 'string' },
        description: 'Pagination cursor for next page',
      },
      {
        name: 'limit',
        in: 'query',
        schema: { type: 'integer', default: 20, maximum: 100 },
        description: 'Items per page',
      },
      CHANGELOG_LOCALE_QUERY,
    ],
    responses: {
      200: {
        description: 'List of changelog entries',
        content: {
          'application/json': {
            schema: asSchema(ChangelogListResponseSchema),
          },
        },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
    },
  },
})

// Register POST /changelog
registerPath('/changelog', {
  post: {
    tags: ['Changelog'],
    summary: 'Create a changelog entry',
    description: 'Create a new changelog entry',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: asSchema(CreateChangelogEntrySchema),
        },
      },
    },
    responses: {
      201: {
        description: 'Changelog entry created',
        content: {
          'application/json': {
            schema: createItemResponseSchema(ChangelogEntrySchema, 'Created changelog entry'),
          },
        },
      },
      400: {
        description: 'Validation error',
        content: { 'application/json': { schema: ValidationErrorSchema } },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
    },
  },
})

// Register GET /changelog/{entryId}
registerPath('/changelog/{entryId}', {
  get: {
    tags: ['Changelog'],
    summary: 'Get a changelog entry',
    description: 'Get a single changelog entry by ID',
    parameters: [
      {
        name: 'entryId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Changelog entry ID',
      },
      CHANGELOG_LOCALE_QUERY,
    ],
    responses: {
      200: {
        description: 'Changelog entry details',
        content: {
          'application/json': {
            schema: createItemResponseSchema(ChangelogEntrySchema, 'Changelog entry details'),
          },
        },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      404: {
        description: 'Changelog entry not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})

// Register PATCH /changelog/{entryId}
registerPath('/changelog/{entryId}', {
  patch: {
    tags: ['Changelog'],
    summary: 'Update a changelog entry',
    description: 'Update an existing changelog entry',
    parameters: [
      {
        name: 'entryId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Changelog entry ID',
      },
    ],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: asSchema(UpdateChangelogEntrySchema),
        },
      },
    },
    responses: {
      200: {
        description: 'Changelog entry updated',
        content: {
          'application/json': {
            schema: createItemResponseSchema(ChangelogEntrySchema, 'Updated changelog entry'),
          },
        },
      },
      400: {
        description: 'Validation error',
        content: { 'application/json': { schema: ValidationErrorSchema } },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      404: {
        description: 'Changelog entry not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})

// Register DELETE /changelog/{entryId}
registerPath('/changelog/{entryId}', {
  delete: {
    tags: ['Changelog'],
    summary: 'Delete a changelog entry',
    description: 'Delete a changelog entry by ID',
    parameters: [
      {
        name: 'entryId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Changelog entry ID',
      },
    ],
    responses: {
      204: { description: 'Changelog entry deleted' },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      404: {
        description: 'Changelog entry not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})
