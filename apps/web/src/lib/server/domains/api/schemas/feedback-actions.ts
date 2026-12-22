import { z } from 'zod'
import { resource } from './resource'
import { TypeIdSchema as id } from '../openapi'
import {
  movePostBody,
  postEtaBody,
  postLockBody,
  reactionBody,
  roadmapOrderBody,
} from '../feedback-contract'

const restored = z.object({ id, restored: z.boolean() })
resource('/posts/{postId}/restore', 'Posts', {
  post: { summary: 'Restore a deleted post', data: restored },
})
resource('/posts/{postId}/unmerge', 'Posts', {
  post: {
    summary: 'Restore a merged duplicate as a separate post',
    data: z.object({ id, canonicalPostId: id, voteCount: z.number() }),
  },
})
resource('/posts/{postId}/board', 'Posts', {
  put: {
    summary: 'Move a post to a different board',
    body: movePostBody,
    data: z.object({ id, boardId: id }),
  },
})
resource('/posts/{postId}/eta', 'Posts', {
  put: {
    summary: 'Set the delivery month (YYYY-MM) or clear it with null',
    body: postEtaBody,
    data: z.object({ id, eta: z.string().nullable() }),
  },
})
resource('/posts/{postId}/comments-lock', 'Posts', {
  put: {
    summary: 'Lock or reopen comments on a post',
    body: postLockBody,
    data: z.object({ id, isCommentsLocked: z.boolean() }),
  },
})
resource('/comments/{commentId}/restore', 'Comments', {
  post: { summary: 'Restore a deleted comment', data: restored },
})
resource('/comments/{commentId}/pin', 'Comments', {
  post: { summary: 'Pin a comment as the official response', data: z.object({ id, postId: id }) },
})
resource('/posts/{postId}/unpin', 'Comments', {
  post: { summary: 'Unpin the official response from a post', data: z.object({ postId: id }) },
})
resource('/comments/{commentId}/reactions', 'Comments', {
  post: {
    summary: 'Add or remove an emoji reaction on a visible comment',
    body: reactionBody,
    data: z.object({
      commentId: id,
      emoji: z.string(),
      added: z.boolean(),
      reactions: z.array(
        z.object({ emoji: z.string(), count: z.number(), hasReacted: z.boolean() })
      ),
    }),
  },
})
resource('/roadmaps/order', 'Roadmaps', {
  put: {
    summary: 'Set the display order using every roadmap ID',
    body: roadmapOrderBody,
    data: roadmapOrderBody,
  },
})
resource('/widget/install', 'Widget', {
  get: {
    summary: 'Check whether the widget is installed and up to date',
    data: z.object({
      connected: z.boolean(),
      enabled: z.boolean(),
      lastDetectedAt: z.string().nullable(),
      originHost: z.string().nullable(),
      sdkVersion: z.string().nullable(),
      currentSdkVersion: z.string(),
      sdkNeedsUpdate: z.boolean(),
    }),
  },
})
