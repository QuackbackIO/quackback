/**
 * Posts API Schema Registrations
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
  HexColorSchema,
  UnauthorizedErrorSchema,
  NotFoundErrorSchema,
  ValidationErrorSchema,
} from './common'
import { errorResponses } from './errors'
import {
  CanonicalPostIdSchema,
  IsCommentsLockedSchema,
  MergedAtSchema,
  MergedPostSchema,
  PostSummarySchema,
} from './posts.fields'
import { AttachmentSchema, AttachmentRefsSchema } from './files'

const AttachmentsSchema = z
  .array(AttachmentSchema)
  .meta({ description: 'Files attached to the post, empty if none' })

// PostTag nested schema (shared between list and detail)
const TagSchema = z.object({
  id: TypeIdSchema,
  name: z.string(),
  color: HexColorSchema,
})

// Pinned comment nested schema
const PinnedCommentSchema = z
  .object({
    id: TypeIdSchema,
    content: z.string(),
    contentJson: z
      .record(z.string(), z.unknown())
      .nullable()
      .optional()
      .meta({ description: 'Rich text content as TipTap JSON' }),
    authorName: z.string().nullable(),
    createdAt: TimestampSchema,
  })
  .nullable()

// Post list item schema (GET /posts)
const PostListItemSchema = z.object({
  id: TypeIdSchema.meta({ example: 'post_01h455vb4pex5vsknk084sn02q' }),
  title: z.string().meta({ example: 'Add dark mode support' }),
  content: z.string().meta({ example: 'It would be great to have a dark mode option...' }),
  voteCount: z.number().meta({ example: 42 }),
  commentCount: z.number().meta({ example: 5 }),
  boardId: TypeIdSchema.meta({ example: 'board_01h455vb4pex5vsknk084sn02q' }),
  boardSlug: z
    .string()
    .meta({ description: 'Slug of the parent board', example: 'feature-requests' }),
  boardName: z
    .string()
    .meta({ description: 'Name of the parent board', example: 'Feature Requests' }),
  statusId: TypeIdSchema.nullable().meta({ example: 'post_status_01h455vb4pex5vsknk084sn02q' }),
  authorName: z.string().nullable().meta({ example: 'John Doe' }),
  ownerId: z.string().nullable().meta({ description: 'Assigned team member ID' }),
  tags: z.array(TagSchema).meta({ description: 'Tags assigned to this post' }),
  summaryJson: PostSummarySchema,
  canonicalPostId: CanonicalPostIdSchema,
  mergedAt: MergedAtSchema,
  isCommentsLocked: IsCommentsLockedSchema,
  attachments: AttachmentsSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  deletedAt: NullableTimestampSchema.meta({
    description: 'When the post was deleted, null if active',
  }),
})

// Post detail schema (GET /posts/:id)
const PostDetailSchema = z.object({
  id: TypeIdSchema.meta({ example: 'post_01h455vb4pex5vsknk084sn02q' }),
  title: z.string().meta({ example: 'Add dark mode support' }),
  content: z.string().meta({ example: 'It would be great to have a dark mode option...' }),
  contentJson: z
    .record(z.string(), z.unknown())
    .nullable()
    .meta({ description: 'Rich text content as TipTap JSON' }),
  voteCount: z.number().meta({ example: 42 }),
  commentCount: z.number().meta({ example: 5 }),
  boardId: TypeIdSchema.meta({ example: 'board_01h455vb4pex5vsknk084sn02q' }),
  boardSlug: z
    .string()
    .meta({ description: 'Slug of the parent board', example: 'feature-requests' }),
  boardName: z
    .string()
    .meta({ description: 'Name of the parent board', example: 'Feature Requests' }),
  statusId: TypeIdSchema.nullable().meta({ example: 'post_status_01h455vb4pex5vsknk084sn02q' }),
  authorName: z.string().nullable().meta({ example: 'John Doe' }),
  authorEmail: z.string().nullable().meta({ example: 'user@example.com' }),
  ownerPrincipalId: TypeIdSchema.nullable().meta({
    description: 'Principal ID of the assigned team member, null when unassigned',
  }),
  tags: z.array(TagSchema).meta({ description: 'Tags assigned to this post' }),
  pinnedComment: PinnedCommentSchema.meta({
    description: 'Pinned comment used as official response',
  }),
  summaryJson: PostSummarySchema,
  summaryUpdatedAt: NullableTimestampSchema.meta({
    description: 'When the summary was last written, null when none exists',
  }),
  canonicalPostId: CanonicalPostIdSchema,
  mergedAt: MergedAtSchema,
  isCommentsLocked: IsCommentsLockedSchema,
  mergedPosts: z
    .array(MergedPostSchema)
    .meta({ description: 'Posts that were merged into this one' }),
  eta: NullableTimestampSchema.meta({
    description: 'Target ship date for time-based roadmaps, null if unset',
  }),
  attachments: AttachmentsSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  deletedAt: NullableTimestampSchema.meta({
    description: 'When the post was deleted, null if active',
  }),
})

// Post create response schema (POST /posts)
const PostCreateResponseSchema = z.object({
  id: TypeIdSchema.meta({ example: 'post_01h455vb4pex5vsknk084sn02q' }),
  title: z.string(),
  content: z.string(),
  voteCount: z.number(),
  boardId: TypeIdSchema,
  statusId: TypeIdSchema.nullable(),
  authorName: z.string().nullable(),
  attachments: AttachmentsSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
})

// Post update response schema (PATCH /posts/:id)
const PostUpdateResponseSchema = z.object({
  id: TypeIdSchema,
  title: z.string(),
  content: z.string(),
  contentJson: z.record(z.string(), z.unknown()).nullable(),
  voteCount: z.number(),
  boardId: TypeIdSchema,
  statusId: TypeIdSchema.nullable(),
  ownerPrincipalId: TypeIdSchema.nullable(),
  attachments: AttachmentsSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
})

// Request body schemas
const CreatePostSchema = z
  .object({
    title: z
      .string()
      .min(1)
      .max(200)
      .meta({ description: 'Post title', example: 'Add dark mode support' }),
    content: z
      .string()
      .max(10000)
      .meta({ description: 'Post content (optional)', example: 'It would be great to have...' }),
    boardId: TypeIdSchema.meta({
      description: 'Board ID',
      example: 'board_01h455vb4pex5vsknk084sn02q',
    }),
    statusId: TypeIdSchema.optional().meta({ description: 'Initial status ID' }),
    tagIds: z.array(TypeIdSchema).optional().meta({ description: 'PostTag IDs to assign' }),
    attachments: AttachmentRefsSchema.optional().meta({
      description: 'Files to attach, uploaded with POST /files. At most 10',
    }),
  })
  .meta({ description: 'Create post request body' })

const UpdatePostSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    content: z.string().max(10000).optional(),
    statusId: z
      .string()
      .nullable()
      .optional()
      .meta({ description: 'Status ID (set to null to clear)' }),
    tagIds: z.array(TypeIdSchema).optional(),
    ownerPrincipalId: z.string().nullable().optional().meta({
      description: 'Principal ID of the team member to assign (set to null to unassign)',
    }),
    attachments: AttachmentRefsSchema.optional().meta({
      description:
        'The whole set of files the post carries. Omit it to leave them unchanged; send [] to remove them all. A file the post already carries stays; a new one must come from POST /files. Needs post.edit. At most 10',
    }),
    comment: z.string().min(1).max(5000).optional().meta({
      description:
        'A comment (markdown) posted as the caller with the status change. Requires statusId. Followers get one email and one notification carrying the new status and this comment, not a separate new-comment email. An @name in it is text, not a mention, so it notifies nobody. The comment needs no permission of its own: the change needs post.set_status, as the Change status dialog in the app does',
    }),
    notifySubscribers: z.boolean().optional().meta({
      default: true,
      description:
        'With statusId: false changes the status (and posts the comment) without emailing or notifying any follower. Webhooks and integrations still receive the change',
    }),
  })
  .meta({ description: 'Update post request body' })

// Register GET /posts
registerPath('/posts', {
  get: {
    tags: ['Posts'],
    summary: 'List posts',
    description: 'Returns a paginated list of posts with optional filtering',
    parameters: [
      {
        name: 'boardId',
        in: 'query',
        schema: { type: 'string' },
        description: 'Filter by board ID',
      },
      {
        name: 'status',
        in: 'query',
        schema: { type: 'string' },
        description: 'Filter by status slug',
      },
      {
        name: 'tagIds',
        in: 'query',
        schema: { type: 'string' },
        description: 'Filter by tag IDs (comma-separated)',
      },
      {
        name: 'search',
        in: 'query',
        schema: { type: 'string' },
        description: 'Search in title and content',
      },
      {
        name: 'sort',
        in: 'query',
        schema: { type: 'string', enum: ['newest', 'oldest', 'votes'] },
        description: 'Sort order',
      },
      {
        name: 'cursor',
        in: 'query',
        schema: { type: 'string' },
        description: 'Pagination cursor from previous response',
      },
      {
        name: 'limit',
        in: 'query',
        schema: { type: 'integer', default: 20, maximum: 100 },
        description: 'Items per page (max 100)',
      },
    ],
    responses: {
      200: {
        description: 'List of posts',
        content: {
          'application/json': {
            schema: createPaginatedResponseSchema(PostListItemSchema, 'Paginated posts list'),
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

// Register POST /posts
registerPath('/posts', {
  post: {
    tags: ['Posts'],
    summary: 'Create a post',
    description:
      'Create a new feedback post. The post is created on behalf of the authenticated API key holder.',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: asSchema(CreatePostSchema),
        },
      },
    },
    responses: {
      ...errorResponses(404),
      201: {
        description: 'Post created',
        content: {
          'application/json': {
            schema: createItemResponseSchema(PostCreateResponseSchema, 'Created post'),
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

// Register GET /posts/{postId}
registerPath('/posts/{postId}', {
  get: {
    tags: ['Posts'],
    summary: 'Get a post',
    description: 'Get a single post by ID with full details',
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
        description: 'Post details',
        content: {
          'application/json': {
            schema: createItemResponseSchema(PostDetailSchema, 'Post details'),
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

// Register PATCH /posts/{postId}
registerPath('/posts/{postId}', {
  patch: {
    tags: ['Posts'],
    summary: 'Update a post',
    description: 'Update an existing post',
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
          schema: asSchema(UpdatePostSchema),
        },
      },
    },
    responses: {
      200: {
        description: 'Post updated',
        content: {
          'application/json': {
            schema: createItemResponseSchema(PostUpdateResponseSchema, 'Updated post'),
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
        description: 'Post not found',
        content: { 'application/json': { schema: NotFoundErrorSchema } },
      },
    },
  },
})

// Register DELETE /posts/{postId}
registerPath('/posts/{postId}', {
  delete: {
    tags: ['Posts'],
    summary: 'Delete a post',
    description: 'Delete a post by ID',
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
      ...errorResponses(403),
      204: { description: 'Post deleted' },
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
