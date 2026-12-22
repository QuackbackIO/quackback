import type { z } from 'zod'
import type { PostId, BoardId, PostCommentId, RoadmapId } from '@quackback/ids'
import { ValidationError } from '@/lib/shared/errors'
import { createActivity } from '@/lib/server/domains/activity/activity.service'
import { restorePost } from '@/lib/server/domains/posts/post.user-actions'
import { unmergePost } from '@/lib/server/domains/posts/post.merge'
import { changeBoard } from '@/lib/server/domains/posts/post.board'
import { updatePost } from '@/lib/server/domains/posts/post.service'
import { setCommentsLocked } from '@/lib/server/domains/posts/post.comments-lock'
import { restoreComment, pinComment, unpinComment } from '@/lib/server/domains/comments/comment.pin'
import { addReaction, removeReaction } from '@/lib/server/domains/comments/comment.reactions'
import { assertNotBlocked } from '@/lib/server/domains/principals/blocking'
import { listRoadmaps, reorderRoadmaps } from '@/lib/server/domains/roadmaps/roadmap.service'
import type { ApiAuthContext } from './auth'
import { serviceActorFromApiAuth } from './service-actor'
import { parseTypeId } from './validation'
import type {
  movePostBody,
  postEtaBody,
  postLockBody,
  reactionBody,
  roadmapOrderBody,
} from './feedback-contract'

export { getWidgetInstallStatus as installStatus } from '@/lib/server/domains/settings/widget-install-pairing'

const post = (id: string) => parseTypeId<PostId>(id, 'post', 'post ID')
const comment = (id: string) => parseTypeId<PostCommentId>(id, 'post_comment', 'comment ID')
const actor = (auth: ApiAuthContext) => ({
  principalId: auth.principalId,
  displayName: auth.apiKey.name,
  role: auth.role,
})

export async function restoreApiPost(auth: ApiAuthContext, id: string) {
  const restored = await restorePost(post(id), auth.principalId)
  return { id: restored.id, restored: true }
}
export async function unmergeApiPost(auth: ApiAuthContext, id: string) {
  const result = await unmergePost(post(id), auth.principalId)
  return {
    id: result.post.id,
    canonicalPostId: result.canonicalPost.id,
    voteCount: result.canonicalPost.voteCount,
  }
}
export async function moveApiPost(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof movePostBody>
) {
  const result = await changeBoard(post(id), input.boardId as BoardId, actor(auth))
  return { id: result.id, boardId: result.boardId }
}
export async function setApiEta(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof postEtaBody>
) {
  const result = await updatePost(
    post(id),
    { eta: input.eta ? new Date(input.eta + '-01T00:00:00Z') : null },
    actor(auth)
  )
  return { id: result.id, eta: result.eta?.toISOString().slice(0, 7) ?? null }
}
export async function lockApiPost(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof postLockBody>
) {
  return setCommentsLocked(post(id), input.locked, auth.principalId)
}

export async function restoreApiComment(auth: ApiAuthContext, id: string) {
  const commentId = comment(id)
  await restoreComment(commentId, { ...actor(auth), permissions: [...auth.permissions] })
  return { id: commentId, restored: true }
}
export async function pinApiComment(auth: ApiAuthContext, id: string) {
  const commentId = comment(id)
  const { postId } = await pinComment(commentId, actor(auth))
  createActivity({
    postId,
    principalId: auth.principalId,
    type: 'comment.pinned',
    metadata: { commentId },
  })
  return { id: commentId, postId }
}
export async function unpinApiComment(auth: ApiAuthContext, id: string) {
  const postId = post(id)
  await unpinComment(postId, actor(auth))
  createActivity({ postId, principalId: auth.principalId, type: 'comment.unpinned' })
  return { postId }
}
export async function reactToComment(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof reactionBody>
) {
  await assertNotBlocked(auth.principalId)
  const change = input.action === 'add' ? addReaction : removeReaction
  const commentId = comment(id)
  const result = await change(
    commentId,
    input.emoji,
    auth.principalId,
    serviceActorFromApiAuth(auth)
  )
  return {
    commentId,
    emoji: input.emoji,
    added: result.added,
    reactions: result.reactions.map(({ emoji, count, hasReacted }) => ({
      emoji,
      count,
      hasReacted,
    })),
  }
}
export async function orderRoadmaps(input: z.infer<typeof roadmapOrderBody>) {
  const existing = new Set((await listRoadmaps()).map((r) => r.id))
  const ids = input.roadmapIds as RoadmapId[]
  if (ids.length !== existing.size || !ids.every((id) => existing.has(id)))
    throw new ValidationError('VALIDATION_ERROR', 'Provide every current roadmap ID exactly once')
  await reorderRoadmaps(ids)
  return { roadmapIds: ids }
}
