/**
 * Boards API Schema Registrations
 */
import 'zod-openapi'
import { z } from 'zod'
import {
  registerPath,
  TypeIdSchema,
  createItemResponseSchema,
  createPaginatedResponseSchema,
  asSchema,
} from '../openapi'
import {
  TimestampSchema,
  SlugSchema,
  UnauthorizedErrorSchema,
  NotFoundErrorSchema,
  ValidationErrorSchema,
} from './common'
import { ForbiddenErrorSchema, errorResponses } from './errors'

// Board audience — legacy API contract. The internal storage shape is now
// the BoardAccess matrix (view/comment/submit + segmentIds + approval), but
// REST consumers see a synthesised `audience` derived from access.view via
// accessToAudience() in board.service.ts. Kept in lockstep with that helper.
const BoardAudienceSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('public') }),
    z.object({ kind: z.literal('authenticated') }),
    z.object({ kind: z.literal('team') }),
    z.object({
      kind: z.literal('segments'),
      segmentIds: z.array(TypeIdSchema).max(50),
    }),
  ])
  .meta({
    description:
      'Who can view this board (legacy shape — derived from the internal access matrix). public = everyone; authenticated = signed-in portal users; team = admins & members only; segments = members of the listed segments.',
    example: { kind: 'public' },
  })

// Board list item schema (GET /boards)
const BoardListItemSchema = z.object({
  id: TypeIdSchema.meta({ example: 'board_01h455vb4pex5vsknk084sn02q' }),
  name: z.string().meta({ example: 'Feature Requests' }),
  slug: SlugSchema.meta({ example: 'feature-requests' }),
  description: z.string().nullable().meta({ example: 'Submit and vote on feature ideas' }),
  audience: BoardAudienceSchema,
  postCount: z.number().meta({ description: 'Number of posts in this board', example: 42 }),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
})

// Board detail schema (GET /boards/:id, PATCH /boards/:id)
const BoardDetailSchema = z.object({
  id: TypeIdSchema.meta({ example: 'board_01h455vb4pex5vsknk084sn02q' }),
  name: z.string().meta({ example: 'Feature Requests' }),
  slug: SlugSchema.meta({ example: 'feature-requests' }),
  description: z.string().nullable().meta({ example: 'Submit and vote on feature ideas' }),
  audience: BoardAudienceSchema,
  settings: z.record(z.string(), z.unknown()).meta({ description: 'Board-specific settings' }),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
})

// Board update response schema (PATCH /boards/:id)
const BoardUpdateResponseSchema = BoardDetailSchema.extend({
  readOnly: z.boolean().meta({
    description: 'Whether the board is closed to new posts',
    example: false,
  }),
})

// Board create response schema (POST /boards)
const BoardCreateResponseSchema = z.object({
  id: TypeIdSchema.meta({ example: 'board_01h455vb4pex5vsknk084sn02q' }),
  name: z.string().meta({ example: 'Feature Requests' }),
  slug: SlugSchema.meta({ example: 'feature-requests' }),
  description: z.string().nullable().meta({ example: 'Submit and vote on feature ideas' }),
  audience: BoardAudienceSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
})

// Request body schemas
//
// `audience` is intentionally excluded from create and update — board
// visibility is a policy-level setting that only the admin UI can change
// (admin-only, audited). New boards always start as { kind: 'public' };
// admins reshape them via the dashboard.
const CreateBoardSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(100)
      .meta({ description: 'Board name', example: 'Feature Requests' }),
    slug: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[a-z0-9-]+$/)
      .optional()
      .meta({
        description: 'URL-friendly slug (auto-generated from name if omitted)',
        example: 'feature-requests',
      }),
    description: z.string().max(500).optional().meta({ description: 'Board description' }),
  })
  .meta({ description: 'Create board request body' })

// Same rationale as CreateBoardSchema: `audience` is admin-UI only.
const UpdateBoardSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    slug: z.string().min(1).max(100).optional(),
    description: z.string().max(500).nullable().optional(),
  })
  .meta({ description: 'Update board request body' })

// Register GET /boards
registerPath('/boards', {
  get: {
    tags: ['Boards'],
    summary: 'List boards',
    description:
      'Returns all boards in the workspace. Requires the read:feedback scope and the post.view_private permission.',
    responses: {
      200: {
        description: 'List of boards',
        content: {
          'application/json': {
            schema: createPaginatedResponseSchema(BoardListItemSchema, 'List of boards'),
          },
        },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      403: {
        description:
          'The key lacks the read:feedback scope, or its creator lacks the post.view_private permission',
        content: { 'application/json': { schema: ForbiddenErrorSchema } },
      },
    },
  },
})

// Register POST /boards
registerPath('/boards', {
  post: {
    tags: ['Boards'],
    summary: 'Create a board',
    description: 'Create a new feedback board',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: asSchema(CreateBoardSchema),
        },
      },
    },
    responses: {
      201: {
        description: 'Board created',
        content: {
          'application/json': {
            schema: createItemResponseSchema(BoardCreateResponseSchema, 'Created board'),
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
      402: {
        description: 'The workspace has reached the board limit for its plan.',
        content: {
          'application/json': {
            schema: z.object({
              error: z.literal('tier_limit_exceeded'),
              limit: z.literal('maxBoards'),
              message: z.string(),
              current: z.number().int(),
              max: z.number().int(),
            }),
          },
        },
      },
    },
  },
})

// Register GET /boards/{boardId}
registerPath('/boards/{boardId}', {
  get: {
    tags: ['Boards'],
    summary: 'Get a board',
    description:
      'Get a single board by ID. Requires the read:feedback scope and the post.view_private permission.',
    parameters: [
      {
        name: 'boardId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Board ID',
      },
    ],
    responses: {
      200: {
        description: 'Board details',
        content: {
          'application/json': {
            schema: createItemResponseSchema(BoardDetailSchema, 'Board details'),
          },
        },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      403: {
        description:
          'The key lacks the read:feedback scope, or its creator lacks the post.view_private permission',
        content: { 'application/json': { schema: ForbiddenErrorSchema } },
      },
      404: {
        description: 'Board not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})

// Register PATCH /boards/{boardId}
registerPath('/boards/{boardId}', {
  patch: {
    tags: ['Boards'],
    summary: 'Update a board',
    description: 'Update an existing board',
    parameters: [
      {
        name: 'boardId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Board ID',
      },
    ],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: asSchema(UpdateBoardSchema),
        },
      },
    },
    responses: {
      ...errorResponses(409),
      200: {
        description: 'Board updated',
        content: {
          'application/json': {
            schema: createItemResponseSchema(BoardUpdateResponseSchema, 'Updated board'),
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
        description: 'Board not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})

// Register DELETE /boards/{boardId}
registerPath('/boards/{boardId}', {
  delete: {
    tags: ['Boards'],
    summary: 'Delete a board',
    description: 'Delete a board by ID',
    parameters: [
      {
        name: 'boardId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Board ID',
      },
    ],
    responses: {
      204: { description: 'Board deleted' },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      404: {
        description: 'Board not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})
