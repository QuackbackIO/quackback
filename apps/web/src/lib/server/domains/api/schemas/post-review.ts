import { resource } from './resource'
import { validationErrors } from './errors'
import {
  suggestionFilters,
  previewQuery,
  postNoticeLevel,
  voterNoticeLevel,
} from '../post-review-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'

resource('/suggestions', 'Suggestions', {
  get: {
    summary: 'List merge suggestions by post and state',
    query: suggestionFilters,
    data: z.array(
      z.object({
        id,
        sourcePostId: id,
        sourceTitle: z.string(),
        targetPostId: id,
        targetTitle: z.string(),
        status: z.string(),
        confidence: z.number(),
        score: z.number(),
        createdAt: z.string(),
      })
    ),
  },
})
resource('/posts/{postId}/merge-preview', 'Posts', {
  get: {
    summary: 'Preview the surviving post and combined public counts',
    query: previewQuery,
    errors: validationErrors('INVALID_MERGE', 'INVALID_MERGE_TARGET'),
    data: z.object({
      canonicalPostId: id,
      canonicalTitle: z.string(),
      duplicatePostId: id,
      duplicateTitle: z.string(),
      differentBoards: z.boolean(),
      voteCount: z.number(),
      commentCount: z.number(),
    }),
  },
})
resource('/posts/owners', 'Posts', {
  get: {
    summary: 'List active teammates eligible to own a post',
    data: z.array(z.object({ principalId: id, name: z.string() })),
  },
})
resource('/posts/{postId}/status-audience', 'Posts', {
  get: {
    summary: 'Count people and emails for a status change',
    description: 'Requires read:feedback and all corresponding workspace permissions.',
    data: z.object({ people: z.number(), emails: z.number() }),
  },
})
resource('/posts/{postId}/subscription', 'Posts', {
  get: {
    summary: 'Show your notifications for a post and its merged sources',
    data: z.object({
      subscribed: z.boolean(),
      level: z.string(),
      reason: z.string().nullable(),
      notifyComments: z.boolean(),
      notifyStatusChanges: z.boolean(),
    }),
  },
  put: {
    summary: 'Choose which post notifications you receive',
    body: postNoticeLevel,
    data: z.object({
      subscribed: z.boolean(),
      level: z.string(),
      reason: z.string().nullable(),
      notifyComments: z.boolean(),
      notifyStatusChanges: z.boolean(),
    }),
  },
})
resource('/posts/{postId}/voter-subscription', 'Posts', {
  put: {
    summary: 'Change a voter’s notification level at their request',
    description: 'Requires write:feedback and all corresponding workspace permissions.',
    body: voterNoticeLevel,
    errors: validationErrors('NOT_A_VOTER'),
    data: z.object({ postId: id, principalId: id, level: z.string() }),
  },
})
resource('/boards/{boardId}/tag-backfill', 'Tags', {
  post: {
    summary: 'Apply configured AI tags to a batch of untagged posts',
    description: 'Requires write:feedback and all corresponding workspace permissions.',
    data: z.object({ scanned: z.number(), tagged: z.number(), hasMore: z.boolean() }),
  },
})
