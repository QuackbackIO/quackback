/**
 * Post activity, merge and merge-suggestion API Schema Registrations
 */
import 'zod-openapi'
import { z } from 'zod'
import {
  registerPath,
  TypeIdSchema,
  createItemResponseSchema,
  createRequestBodySchema,
  asSchema,
} from '../openapi'
import { TimestampSchema } from './common'
import { conflictErrors, errorResponses, validationErrors } from './errors'
import { STATUS_CHANGE_MAX_POSTS } from '@/lib/shared/status-change-limit'

const ActivitySchema = z.object({
  id: TypeIdSchema,
  postId: TypeIdSchema.meta({ example: 'post_01h455vb4pex5vsknk084sn02q' }),
  principalId: TypeIdSchema.nullable().meta({ description: 'Who acted, null for system events' }),
  actorName: z.string().nullable(),
  type: z.string().meta({ description: 'Activity type', example: 'status.changed' }),
  metadata: z
    .record(z.string(), z.unknown())
    .meta({ description: 'Event details, shape depends on the type' }),
  createdAt: TimestampSchema,
})

const MergeBodySchema = createRequestBodySchema({
  canonicalPostId: TypeIdSchema.meta({
    description: 'The post that survives. Votes and comments move onto it.',
  }),
})

const MergeResultSchema = z.object({
  canonicalPost: z.object({ id: TypeIdSchema, voteCount: z.number().int() }),
  duplicatePost: z.object({ id: TypeIdSchema }),
})

const AcceptBodySchema = createRequestBodySchema({
  swapDirection: z.boolean().optional().meta({
    description: 'Merge the suggestion target into the source instead of the reverse',
  }),
})

const postIdParam = {
  name: 'postId',
  in: 'path',
  required: true,
  schema: { type: 'string' },
  description: 'Post ID',
} as const

const suggestionIdParam = {
  name: 'suggestionId',
  in: 'path',
  required: true,
  schema: { type: 'string' },
  description: 'Merge suggestion ID (post_merge_sug_...)',
} as const

const suggestionResult = (flag: string, description: string) => ({
  200: {
    description,
    content: {
      'application/json': {
        schema: createItemResponseSchema(
          z.object({ [flag]: z.literal(true), id: z.string() }),
          description
        ),
      },
    },
  },
})

registerPath('/posts/{postId}/activity', {
  get: {
    tags: ['Posts'],
    summary: 'Get post activity',
    description:
      'Returns the 200 most recent activity entries for a post, newest first. Requires the post.view_private permission.',
    parameters: [postIdParam],
    responses: {
      200: {
        description: 'Activity log',
        content: { 'application/json': { schema: z.object({ data: z.array(ActivitySchema) }) } },
      },
      ...errorResponses(400, 403, 404),
    },
  },
})

registerPath('/posts/{postId}/merge', {
  post: {
    tags: ['Posts'],
    summary: 'Merge a duplicate post',
    description:
      'Merges this post (the duplicate) into a canonical post. Requires the post.merge permission.',
    parameters: [postIdParam],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(MergeBodySchema) } },
    },
    responses: {
      200: {
        description: 'Posts merged',
        content: {
          'application/json': {
            schema: createItemResponseSchema(MergeResultSchema, 'Merge result'),
          },
        },
      },
      ...errorResponses(403, 404),
      ...validationErrors('INVALID_MERGE', 'INVALID_MERGE_TARGET'),
      ...conflictErrors('ALREADY_MERGED', 'INVALID_MERGE_TARGET'),
    },
  },
})

registerPath('/suggestions/{suggestionId}/accept', {
  post: {
    tags: ['Posts'],
    summary: 'Accept a merge suggestion',
    description:
      'Accepts a suggested post-to-post merge. The body is optional. Requires the suggestion.manage permission.',
    parameters: [suggestionIdParam],
    requestBody: {
      required: false,
      content: { 'application/json': { schema: asSchema(AcceptBodySchema) } },
    },
    responses: {
      ...suggestionResult('accepted', 'Suggestion accepted'),
      ...errorResponses(403, 404),
      ...validationErrors('INVALID_MERGE', 'INVALID_MERGE_TARGET'),
      ...conflictErrors('ALREADY_MERGED', 'INVALID_MERGE_TARGET'),
    },
  },
})

registerPath('/suggestions/{suggestionId}/dismiss', {
  post: {
    tags: ['Posts'],
    summary: 'Dismiss a merge suggestion',
    description: 'Requires the suggestion.manage permission.',
    parameters: [suggestionIdParam],
    responses: {
      ...suggestionResult('dismissed', 'Suggestion dismissed'),
      ...errorResponses(400, 403, 404, 409),
    },
  },
})

registerPath('/suggestions/{suggestionId}/restore', {
  post: {
    tags: ['Posts'],
    summary: 'Restore a dismissed merge suggestion',
    description:
      'Returns a dismissed suggestion to pending. Requires the suggestion.manage permission.',
    parameters: [suggestionIdParam],
    responses: {
      ...suggestionResult('restored', 'Suggestion restored'),
      ...errorResponses(400, 403, 404, 409),
    },
  },
})

const BulkStatusChangeSchema = z
  .object({
    postIds: z
      .array(TypeIdSchema)
      .min(1)
      .max(STATUS_CHANGE_MAX_POSTS)
      .meta({ description: `Posts to change (1 to ${STATUS_CHANGE_MAX_POSTS})` }),
    statusId: TypeIdSchema.meta({ description: 'The new status ID' }),
    comment: z.string().min(1).max(5000).optional().meta({
      description:
        'A comment (markdown) posted as the caller on each post with the change. Each follower gets one email and one notification per post they follow, carrying the new status and this comment. An @name in it is text, not a mention, so it notifies nobody. The comment needs no permission of its own: the change needs post.set_status, as the Change status dialog in the app does',
    }),
    notifySubscribers: z.boolean().optional().meta({
      default: true,
      description:
        'False changes the statuses (and posts the comments) without emailing or notifying any follower. Webhooks and integrations still receive each change',
    }),
  })
  .meta({ description: 'Bulk status change request body' })

const BulkStatusChangeResultSchema = z.object({
  succeeded: z.array(TypeIdSchema).meta({ description: 'Posts now at the new status' }),
  failed: z
    .array(
      z.object({
        id: TypeIdSchema,
        code: z.string().meta({ example: 'POST_NOT_FOUND' }),
        message: z.string(),
      })
    )
    .meta({ description: 'Posts left as they were, each with the reason' }),
})

// Register POST /posts/bulk-status
registerPath('/posts/bulk-status', {
  post: {
    tags: ['Posts'],
    summary: 'Change the status of many posts',
    description: `Changes up to ${STATUS_CHANGE_MAX_POSTS} posts to one status in one request. Each post changes as PATCH /posts/{postId} with statusId would change it. A post that cannot be changed (missing, deleted, or not visible to the key) is listed in failed and the others still change. Requires the post.set_status permission.`,
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(BulkStatusChangeSchema) } },
    },
    responses: {
      200: {
        description: 'Each post changed, or listed with the reason it was not',
        content: {
          'application/json': {
            schema: createItemResponseSchema(BulkStatusChangeResultSchema, 'Bulk status change'),
          },
        },
      },
      ...errorResponses(400, 403, 404),
    },
  },
})
