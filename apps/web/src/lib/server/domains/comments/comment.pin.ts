/**
 * Comment Pin/Unpin and Restore Operations
 *
 * Handles pinning, unpinning, and restoring comments.
 * Only accessible to team members.
 */

import { db, eq, and, sql, postComments, posts, principal } from '@/lib/server/db'
import { type PostCommentId, type PostId, type PrincipalId } from '@quackback/ids'
import { NotFoundError, ValidationError, ForbiddenError } from '@/lib/shared/errors'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { resolveActorPermissions } from '@/lib/server/policy/permissions'
import { isTeamMember, Role } from '@/lib/shared/roles'
import { createActivity } from '@/lib/server/domains/activity/activity.service'
import { logger } from '@/lib/server/logger'
import { adjustCanonicalCommentCount } from '@/lib/server/domains/posts/post.merge-ids'
import { notTestPrincipal } from '@/lib/server/test-data'

const log = logger.child({ component: 'comment-pin' })

/**
 * Restore a soft-deleted comment
 * Only team members can restore comments.
 *
 * @param commentId - Comment ID to restore
 * @param actor - Actor information with principalId and role
 */
export async function restoreComment(
  commentId: PostCommentId,
  actor: { principalId: PrincipalId; role: Role; permissions?: readonly PermissionKey[] }
): Promise<void> {
  log.info({ comment_id: commentId }, 'restore comment')

  if (!isTeamMember(actor.role)) {
    throw new ForbiddenError('UNAUTHORIZED', 'Only team members can restore comments')
  }

  const comment = await db.query.postComments.findFirst({
    where: eq(postComments.id, commentId),
    with: { post: true },
  })

  if (
    !comment ||
    (comment.isPrivate &&
      !(actor.permissions
        ? actor.permissions.includes(PERMISSIONS.COMMENT_VIEW_PRIVATE)
        : resolveActorPermissions(actor.role).has(PERMISSIONS.COMMENT_VIEW_PRIVATE)))
  ) {
    throw new NotFoundError('COMMENT_NOT_FOUND', `Comment with ID ${commentId} not found`)
  }

  if (!comment.deletedAt) {
    throw new ValidationError('NOT_DELETED', 'Comment is not deleted')
  }

  // Atomic transaction: restore comment + re-increment comment count
  const wasRestored = await db.transaction(async (tx) => {
    const [updatedComment] = await tx
      .update(postComments)
      .set({
        deletedAt: null,
        deletedByPrincipalId: null,
      })
      .where(and(eq(postComments.id, commentId), sql`${postComments.deletedAt} IS NOT NULL`))
      .returning()

    if (!updatedComment) return false

    // Re-increment comment count (only for public comments)
    if (!comment.isPrivate && updatedComment.moderationState !== 'pending') {
      const counted = await tx
        .update(posts)
        .set({ commentCount: sql`${posts.commentCount} + 1` })
        .where(
          and(
            eq(posts.id, comment.postId),
            and(
              notTestPrincipal(posts.principalId),
              notTestPrincipal(
                sql`(SELECT ${principal.id} FROM ${principal} WHERE ${eq(principal.id, updatedComment.principalId)})`
              )
            )!
          )
        )
        .returning({ id: posts.id })
      if (counted.length > 0) await adjustCanonicalCommentCount(comment.postId, 1, tx)
    }

    return true
  })

  if (!wasRestored) return

  createActivity({
    postId: comment.postId,
    principalId: actor.principalId,
    type: 'comment.restored',
    metadata: {
      commentId,
      commentAuthorPrincipalId: comment.principalId,
    },
  })
}

// ============================================================================
// Pin/Unpin Operations
// ============================================================================

/**
 * Check if a comment can be pinned
 *
 * A comment can be pinned if:
 * - It exists and is not deleted
 * - It's a root-level comment (no parent)
 * - It's from a team member (isTeamMember = true)
 *
 * @param commentId - Comment ID to check
 * @returns Whether the comment can be pinned
 */
export async function canPinComment(commentId: PostCommentId): Promise<{
  canPin: boolean
  reason?: string
}> {
  log.debug({ comment_id: commentId }, 'can pin comment check')
  const comment = await db.query.postComments.findFirst({
    where: eq(postComments.id, commentId),
  })

  if (!comment) {
    return { canPin: false, reason: 'Comment not found' }
  }

  if (comment.deletedAt) {
    return { canPin: false, reason: 'Cannot pin a deleted comment' }
  }

  if (comment.parentId) {
    return { canPin: false, reason: 'Only root-level comments can be pinned' }
  }

  if (!comment.isTeamMember) {
    return { canPin: false, reason: 'Only team member comments can be pinned' }
  }

  if (comment.isPrivate) {
    return { canPin: false, reason: 'Private comments cannot be pinned' }
  }

  return { canPin: true }
}

/**
 * Pin a comment on a post
 *
 * Validates that:
 * - The comment can be pinned (team member, root-level, not deleted)
 * - The actor has permission (admin or member role)
 *
 * @param commentId - Comment ID to pin
 * @param actor - Actor information with principalId and role
 * @returns The updated post ID
 */
export async function pinComment(
  commentId: PostCommentId,
  actor: { principalId: PrincipalId; role: Role }
): Promise<{ postId: PostId }> {
  log.info({ comment_id: commentId }, 'pin comment')
  // Only team members can pin comments
  if (!isTeamMember(actor.role)) {
    throw new ForbiddenError('UNAUTHORIZED', 'Only team members can pin comments')
  }

  // Check if comment can be pinned
  const pinCheck = await canPinComment(commentId)
  if (!pinCheck.canPin) {
    throw new ValidationError('CANNOT_PIN', pinCheck.reason || 'Cannot pin this comment')
  }

  // Get the comment to find its post
  const comment = await db.query.postComments.findFirst({
    where: eq(postComments.id, commentId),
    with: {
      post: {
        with: { board: true },
      },
    },
  })

  if (!comment || !comment.post) {
    throw new NotFoundError('COMMENT_NOT_FOUND', `Comment with ID ${commentId} not found`)
  }

  // Update the post to set pinnedCommentId
  await db.update(posts).set({ pinnedCommentId: commentId }).where(eq(posts.id, comment.postId))

  return { postId: comment.postId }
}

/**
 * Unpin the currently pinned comment from a post
 *
 * @param postId - Post ID to unpin the comment from
 * @param actor - Actor information with principalId and role
 */
export async function unpinComment(
  postId: PostId,
  actor: { principalId: PrincipalId; role: Role }
): Promise<void> {
  log.info({ post_id: postId }, 'unpin comment')
  // Only team members can unpin comments
  if (!isTeamMember(actor.role)) {
    throw new ForbiddenError('UNAUTHORIZED', 'Only team members can unpin comments')
  }

  // Verify post exists
  const post = await db.query.posts.findFirst({
    where: eq(posts.id, postId),
    with: { board: true },
  })

  if (!post) {
    throw new NotFoundError('POST_NOT_FOUND', `Post with ID ${postId} not found`)
  }

  // Clear the pinnedCommentId
  await db.update(posts).set({ pinnedCommentId: null }).where(eq(posts.id, postId))
}
