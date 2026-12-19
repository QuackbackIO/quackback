/**
 * Comments API Schema Registrations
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
  NullableTimestampSchema,
  UnauthorizedErrorSchema,
  NotFoundErrorSchema,
  ValidationErrorSchema,
} from './common'
import { ForbiddenErrorSchema } from './errors'
import { AttachmentSchema, AttachmentRefsSchema } from './files'

const AttachmentsSchema = z
  .array(AttachmentSchema)
  .meta({ description: 'Files attached to the comment, empty if none' })

// Reaction count schema
const ReactionCountSchema = z.object({
  emoji: z.string().meta({ example: '👍' }),
  count: z.number().meta({ example: 3 }),
  hasReacted: z
    .boolean()
    .meta({ description: 'Whether the authenticated user has reacted with this emoji' }),
  reactors: z.array(z.string()).optional().meta({
    description:
      'A limited list of display labels, which can be anonymous. Use count for the total.',
  }),
})

// Comment list item schema (GET /posts/:id/comments) - threaded with replies
const CommentListItemSchema: z.ZodType = z.lazy(() =>
  z.object({
    id: TypeIdSchema.meta({ example: 'post_comment_01h455vb4pex5vsknk084sn02q' }),
    postId: TypeIdSchema,
    parentId: TypeIdSchema.nullable().meta({ description: 'Parent comment ID for replies' }),
    content: z.string().meta({ example: 'Great idea! This would be very useful.' }),
    contentJson: z
      .record(z.string(), z.unknown())
      .nullable()
      .optional()
      .meta({ description: 'Rich text content as TipTap JSON' }),
    authorName: z.string().nullable().meta({ example: 'Jane Doe' }),
    principalId: TypeIdSchema.nullable().meta({
      description: 'Principal ID of the comment author',
    }),
    isTeamMember: z
      .boolean()
      .meta({ description: 'Whether the author is a team member', example: false }),
    isPrivate: z
      .boolean()
      .meta({ description: 'Whether the comment is only visible to team members', example: false }),
    createdAt: TimestampSchema,
    deletedAt: NullableTimestampSchema.meta({
      description: 'When the comment was deleted, null if it is live',
    }),
    isRemovedByTeam: z.boolean().meta({
      description: 'Whether a team member, not the author, deleted the comment',
      example: false,
    }),
    attachments: AttachmentsSchema,
    reactions: z.array(ReactionCountSchema).meta({ description: 'Aggregated reaction counts' }),
    replies: z.array(CommentListItemSchema).meta({ description: 'Nested reply comments' }),
  })
)

// Comment detail schema (GET /comments/:id)
const CommentDetailSchema = z.object({
  id: TypeIdSchema.meta({ example: 'post_comment_01h455vb4pex5vsknk084sn02q' }),
  postId: TypeIdSchema,
  parentId: TypeIdSchema.nullable().meta({ description: 'Parent comment ID for replies' }),
  content: z.string().meta({ example: 'Great idea! This would be very useful.' }),
  contentJson: z
    .record(z.string(), z.unknown())
    .nullable()
    .optional()
    .meta({ description: 'Rich text content as TipTap JSON' }),
  authorName: z.string().nullable().meta({ example: 'Jane Doe' }),
  authorEmail: z.string().nullable().meta({ example: 'user@example.com' }),
  principalId: TypeIdSchema.nullable().meta({ description: 'Principal ID of the comment author' }),
  isTeamMember: z
    .boolean()
    .meta({ description: 'Whether the author is a team member', example: false }),
  isPrivate: z
    .boolean()
    .meta({ description: 'Whether the comment is only visible to team members', example: false }),
  attachments: AttachmentsSchema,
  createdAt: TimestampSchema,
  deletedAt: NullableTimestampSchema.meta({
    description: 'When the comment was deleted, null if active',
  }),
})

// Comment create/update response schema
const CommentResponseSchema = z.object({
  id: TypeIdSchema.meta({ example: 'post_comment_01h455vb4pex5vsknk084sn02q' }),
  postId: TypeIdSchema,
  parentId: TypeIdSchema.nullable(),
  content: z.string(),
  contentJson: z
    .record(z.string(), z.unknown())
    .nullable()
    .optional()
    .meta({ description: 'Rich text content as TipTap JSON' }),
  authorName: z.string().nullable(),
  principalId: TypeIdSchema.nullable(),
  isTeamMember: z.boolean(),
  isPrivate: z.boolean(),
  attachments: AttachmentsSchema,
  createdAt: TimestampSchema,
})

// Request body schemas
const CreateCommentSchema = z
  .object({
    content: z.string().min(1).max(5000).meta({ description: 'Comment content' }),
    parentId: TypeIdSchema.optional()
      .nullable()
      .meta({ description: 'Parent comment ID for replies' }),
    isPrivate: z
      .boolean()
      .optional()
      .meta({ description: 'Mark comment as private (team-only). Defaults to false.' }),
    attachments: AttachmentRefsSchema.optional().meta({
      description: 'Files to attach, uploaded with POST /files. At most 10',
    }),
    authorPrincipalId: TypeIdSchema.optional().meta({
      description:
        "Principal to post the comment as. Admin keys only; ignored otherwise. Defaults to the API key's own principal. Cannot be a service principal. A private comment, including a reply to a private comment, needs an author who is a team member.",
      example: 'principal_01h455vb4pex5vsknk084sn02q',
    }),
    createdAt: z.string().datetime().optional().meta({
      description:
        'Creation time to record, for imports: an ISO 8601 UTC timestamp between the years 0100 and 9999. Admin keys only; ignored otherwise, though a malformed value is still rejected. Defaults to now.',
      example: '2024-01-15T10:30:00.000Z',
    }),
  })
  .meta({ description: 'Create comment request body' })

const UpdateCommentSchema = z
  .object({
    content: z.string().min(1).max(5000).meta({
      description:
        'Updated content. Required on every update, including one that only changes the files',
    }),
    attachments: AttachmentRefsSchema.optional().meta({
      description:
        'The whole set of files the comment carries. Omit it to leave them unchanged; send [] to remove them all. A file the comment already carries stays; a new one must come from POST /files. At most 10',
    }),
  })
  .meta({ description: 'Update comment request body' })

// Register GET /posts/{postId}/comments
registerPath('/posts/{postId}/comments', {
  get: {
    tags: ['Comments'],
    summary: 'List comments on a post',
    description: 'Returns all comments on a post as a threaded tree with nested replies',
    parameters: [
      {
        name: 'postId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Post ID',
      },
    ],
    responses: {
      200: {
        description: 'Threaded list of comments',
        content: {
          'application/json': {
            schema: createPaginatedResponseSchema(CommentListItemSchema, 'List of comments'),
          },
        },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      404: {
        description: 'Post not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})

// Register POST /posts/{postId}/comments
registerPath('/posts/{postId}/comments', {
  post: {
    tags: ['Comments'],
    summary: 'Add a comment to a post',
    description:
      "Create a new comment on a post. Requires the comment.moderate permission. The comment is attributed to the API key's own principal, unless an admin key names another author with authorPrincipalId.",
    parameters: [
      {
        name: 'postId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Post ID',
      },
    ],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: asSchema(CreateCommentSchema),
        },
      },
    },
    responses: {
      201: {
        description: 'Comment created',
        content: {
          'application/json': {
            schema: createItemResponseSchema(CommentResponseSchema, 'Created comment'),
          },
        },
      },
      400: {
        description: 'Validation error, or authorPrincipalId names a service principal',
        content: { 'application/json': { schema: ValidationErrorSchema } },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      403: {
        description:
          'The key lacks the comment.moderate permission, the post does not accept the comment, or a private comment names an author who is not a team member',
        content: { 'application/json': { schema: ForbiddenErrorSchema } },
      },
      404: {
        description: 'Post not found, or authorPrincipalId names no principal',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})

// Register GET /comments/{commentId}
registerPath('/comments/{commentId}', {
  get: {
    tags: ['Comments'],
    summary: 'Get a comment',
    description: 'Get a single comment by ID',
    parameters: [
      {
        name: 'commentId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Comment ID',
      },
    ],
    responses: {
      200: {
        description: 'Comment details',
        content: {
          'application/json': {
            schema: createItemResponseSchema(CommentDetailSchema, 'Comment details'),
          },
        },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      404: {
        description: 'Comment not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})

// Register PATCH /comments/{commentId}
registerPath('/comments/{commentId}', {
  patch: {
    tags: ['Comments'],
    summary: 'Update a comment',
    description: 'Update an existing comment',
    parameters: [
      {
        name: 'commentId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Comment ID',
      },
    ],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: asSchema(UpdateCommentSchema),
        },
      },
    },
    responses: {
      200: {
        description: 'Comment updated',
        content: {
          'application/json': {
            schema: createItemResponseSchema(CommentResponseSchema, 'Updated comment'),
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
        description: 'Comment not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})

// Register DELETE /comments/{commentId}
registerPath('/comments/{commentId}', {
  delete: {
    tags: ['Comments'],
    summary: 'Delete a comment',
    description: 'Delete a comment by ID',
    parameters: [
      {
        name: 'commentId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Comment ID',
      },
    ],
    responses: {
      204: { description: 'Comment deleted' },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      404: {
        description: 'Comment not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})
