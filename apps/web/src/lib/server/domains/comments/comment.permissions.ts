/**
 * Comment Permission Operations
 *
 * Handles permission checks and user-facing edit/delete operations for comments.
 */

import {
  db,
  eq,
  and,
  isNull,
  sql,
  postComments,
  postCommentEditHistory,
  posts,
  principal,
  type PostComment,
} from '@/lib/server/db'
import { type PostCommentId, type PrincipalId } from '@quackback/ids'
import { NotFoundError, ValidationError, ForbiddenError } from '@/lib/shared/errors'
import { Role } from '@/lib/shared/roles'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { resolveActorPermissions } from '@/lib/server/policy/permissions'
import { adjustCanonicalCommentCount } from '@/lib/server/domains/posts/post.merge-ids'
import { notTestPrincipal } from '@/lib/server/test-data'

/**
 * Minimal actor shape the comment policy consumes. `permissions` is the
 * gate-resolved (assignment-derived) set from requireAuth/getOptionalAuth;
 * when absent the checks fall back to the legacy preset expansion.
 */
export interface CommentActor {
  principalId: PrincipalId
  role: Role
  permissions?: readonly PermissionKey[]
}

function actorHolds(actor: CommentActor, permission: PermissionKey): boolean {
  return actor.permissions
    ? actor.permissions.includes(permission)
    : resolveActorPermissions(actor.role).has(permission)
}
import { createActivity } from '@/lib/server/domains/activity/activity.service'
import { dispatchCommentUpdated, buildEventActor } from '@/lib/server/events/dispatch'
import { getPortalConfig } from '@/lib/server/domains/settings/settings.service'
import { recordAuditEvent } from '@/lib/server/audit/log'
import { isTeamMember as roleIsTeamMember } from '@/lib/shared/roles'
import { prepareCommentContent } from './comment-content'
import { contentHoldReason } from '@/lib/server/content/content-holds'
import type { TiptapContent } from '@/lib/shared/db-types'
import type { CommentPermissionCheckResult } from './comment.types'
import { logger } from '@/lib/server/logger'
import {
  attachFilesToComment,
  carriesHeldMediaFile,
  namesHeldMediaFile,
  prepareAttachments,
} from '@/lib/server/domains/files/files.attach'
import { publishedAttachments } from '@/lib/server/domains/files/files.links'
import type { AttachmentSender } from '@/lib/server/domains/files/files.service'

const log = logger.child({ component: 'comment-permissions' })

// ============================================================================
// Helper Functions (Internal)
// ============================================================================

/**
 * Check if a comment has any reply from a team member
 * Recursively checks all descendants
 */
export async function hasTeamMemberReply(commentId: PostCommentId): Promise<boolean> {
  const replies = await db.query.postComments.findMany({
    where: and(eq(postComments.parentId, commentId), isNull(postComments.deletedAt)),
  })

  for (const reply of replies) {
    if (reply.isTeamMember) {
      return true
    }
    if (await hasTeamMemberReply(reply.id)) {
      return true
    }
  }

  return false
}

// ============================================================================
// Permission Checks
// ============================================================================

/**
 * Check if a user can edit a comment
 * User can edit if: they are the author AND no team member has replied
 *
 * @param commentId - Comment ID to check
 * @param actor - Actor information with principalId and role
 * @returns Result containing permission check result
 */
export async function canEditComment(
  commentId: PostCommentId,
  actor: CommentActor
): Promise<CommentPermissionCheckResult> {
  log.debug({ comment_id: commentId }, 'can edit comment check')
  // Get the comment
  const comment = await db.query.postComments.findFirst({
    where: eq(postComments.id, commentId),
  })

  if (!comment || (comment.isPrivate && !actorHolds(actor, PERMISSIONS.COMMENT_VIEW_PRIVATE))) {
    throw new NotFoundError('COMMENT_NOT_FOUND', `Comment with ID ${commentId} not found`)
  }

  // Check if comment is deleted
  if (comment.deletedAt) {
    return { allowed: false, reason: 'Cannot edit a deleted comment' }
  }

  // Operators holding comment.edit can edit any comment.
  if (actorHolds(actor, PERMISSIONS.COMMENT_EDIT)) {
    return { allowed: true }
  }

  // Must be the author
  if (comment.principalId !== actor.principalId) {
    return { allowed: false, reason: 'You can only edit your own comments' }
  }

  // Check if any team member has replied to this comment
  const hasTeamReply = await hasTeamMemberReply(commentId)
  if (hasTeamReply) {
    return {
      allowed: false,
      reason: 'Cannot edit comments that have received team member replies',
    }
  }

  return { allowed: true }
}

/**
 * Check if a user can delete a comment
 * User can delete if: they are the author AND no team member has replied
 *
 * @param commentId - Comment ID to check
 * @param actor - Actor information with principalId and role
 * @returns Result containing permission check result
 */
export async function canDeleteComment(
  commentId: PostCommentId,
  actor: CommentActor
): Promise<CommentPermissionCheckResult> {
  log.debug({ comment_id: commentId }, 'can delete comment check')
  // Get the comment
  const comment = await db.query.postComments.findFirst({
    where: eq(postComments.id, commentId),
  })

  if (!comment || (comment.isPrivate && !actorHolds(actor, PERMISSIONS.COMMENT_VIEW_PRIVATE))) {
    throw new NotFoundError('COMMENT_NOT_FOUND', `Comment with ID ${commentId} not found`)
  }

  // Check if comment is already deleted
  if (comment.deletedAt) {
    return { allowed: false, reason: 'Comment has already been deleted' }
  }

  // Operators holding comment.edit can delete any comment.
  if (actorHolds(actor, PERMISSIONS.COMMENT_EDIT)) {
    return { allowed: true }
  }

  // Must be the author
  if (comment.principalId !== actor.principalId) {
    return { allowed: false, reason: 'You can only delete your own comments' }
  }

  // Check if any team member has replied to this comment
  const hasTeamReply = await hasTeamMemberReply(commentId)
  if (hasTeamReply) {
    return {
      allowed: false,
      reason: 'Cannot delete comments that have received team member replies',
    }
  }

  return { allowed: true }
}

// ============================================================================
// User Edit/Delete Operations
// ============================================================================

/**
 * User edits their own comment
 * Validates permissions and updates content only (not timestamps)
 *
 * @param commentId - Comment ID to edit
 * @param content - New content
 * @param actor - Actor information with principalId and role
 * @returns Result containing updated comment or error
 */
export async function userEditComment(
  commentId: PostCommentId,
  content: string,
  actor: CommentActor,
  options?: UserEditCommentOptions
): Promise<PostComment> {
  // A refusal anywhere before the edit is written deletes the copies made of
  // uploads its body shows; after it is written, discard does nothing.
  const inline: { copies: { discard(): Promise<void> } | null } = { copies: null }
  try {
    return await writeCommentEdit(commentId, content, actor, options, inline)
  } catch (err) {
    await inline.copies?.discard()
    throw err
  }
}

interface UserEditCommentOptions {
  contentJson?: TiptapContent | null
  /**
   * The comment's whole set of files: files it already carries stay, new
   * ones are taken, the rest are dropped. `[]` clears; omitted leaves them
   * alone.
   */
  attachments?: ReadonlyArray<{ fileId: string }>
  /** Who is attaching them. Defaults to the actor's own uploads. */
  attachmentSender?: AttachmentSender
}

async function writeCommentEdit(
  commentId: PostCommentId,
  content: string,
  actor: CommentActor,
  options: UserEditCommentOptions | undefined,
  inline: { copies: { discard(): Promise<void> } | null }
): Promise<PostComment> {
  log.debug({ comment_id: commentId }, 'user edit comment')
  // Check permission first
  const permResult = await canEditComment(commentId, actor)
  if (!permResult.allowed) {
    throw new ForbiddenError('EDIT_NOT_ALLOWED', permResult.reason || 'Edit not allowed')
  }

  const existingComment = await db.query.postComments.findFirst({
    where: eq(postComments.id, commentId),
    with: { post: { with: { board: true } } },
  })
  if (!existingComment) {
    throw new NotFoundError('COMMENT_NOT_FOUND', `Comment with ID ${commentId} not found`)
  }
  if (!existingComment.post || !existingComment.post.board) {
    throw new NotFoundError('POST_NOT_FOUND', `Post for comment ${commentId} not found`)
  }

  // Validate input
  if (!content?.trim()) {
    throw new ValidationError('VALIDATION_ERROR', 'Content is required')
  }
  if (content.length > 5000) {
    throw new ValidationError('VALIDATION_ERROR', 'Content must be 5,000 characters or less')
  }

  const trimmed = content.trim()
  const authorIsTeamMember = roleIsTeamMember(actor.role)
  // Who takes files into the comment, inline or attached.
  const sender = options?.attachmentSender ?? {
    principalId: actor.principalId,
    canAttachAnyFile: false,
  }
  const prepared = await prepareCommentContent({
    content: trimmed,
    contentJson: options?.contentJson,
    authorIsTeamMember,
    principalId: actor.principalId,
    sender,
    previous: existingComment.contentJson,
  })
  inline.copies = prepared.inlineCopies

  const portalConfig = await getPortalConfig()
  // The files the comment will carry: the set sent, or the ones it has. An
  // image among them is held as an inline one is.
  const attachesImage =
    !authorIsTeamMember &&
    !!portalConfig.moderationDefault?.holdImages &&
    (options?.attachments
      ? await namesHeldMediaFile(options.attachments)
      : carriesHeldMediaFile(existingComment.attachments))
  const holdReason = authorIsTeamMember
    ? null
    : contentHoldReason(
        portalConfig.moderationDefault,
        prepared.contentJson,
        prepared.content,
        attachesImage
      )
  const wasPublished = existingComment.moderationState === 'published'
  const nextModerationState =
    holdReason && wasPublished ? ('pending' as const) : existingComment.moderationState

  // Files are checked and copied last, once nothing else can refuse the edit,
  // and before the transaction: a copy is a storage call.
  const preparedAttachments = options?.attachments
    ? await prepareAttachments(options.attachments, sender, { commentId })
    : null

  const updatedComment = await db
    .transaction(async (tx) => {
      if (actor.principalId) {
        await tx.insert(postCommentEditHistory).values({
          commentId,
          editorPrincipalId: actor.principalId,
          previousContent: existingComment.content,
          previousContentJson: existingComment.contentJson ?? null,
        })
      }

      const [result] = await tx
        .update(postComments)
        .set({
          content: prepared.content,
          contentJson: prepared.contentJson,
          updatedAt: new Date(),
          ...(nextModerationState !== existingComment.moderationState
            ? { moderationState: nextModerationState }
            : {}),
        })
        .where(eq(postComments.id, commentId))
        .returning()

      if (!result) {
        throw new NotFoundError('COMMENT_NOT_FOUND', `Comment with ID ${commentId} not found`)
      }

      if (wasPublished && nextModerationState === 'pending' && !result.isPrivate) {
        const counted = await tx
          .update(posts)
          .set({ commentCount: sql`GREATEST(${posts.commentCount} - 1, 0)` })
          .where(
            and(
              eq(posts.id, existingComment.postId),
              and(
                notTestPrincipal(posts.principalId),
                notTestPrincipal(
                  sql`(SELECT ${principal.id} FROM ${principal} WHERE ${eq(principal.id, result.principalId)})`
                )
              )!
            )
          )
          .returning({ id: posts.id })
        if (counted.length > 0) await adjustCanonicalCommentCount(existingComment.postId, -1, tx)
      }

      if (!preparedAttachments) return result
      const attachments = await attachFilesToComment(tx, preparedAttachments, commentId)
      return { ...result, attachments: attachments.length > 0 ? attachments : null }
    })
    .catch(async (err) => {
      await preparedAttachments?.discard()
      throw err
    })
  await prepared.inlineCopies.committed()

  if (wasPublished && nextModerationState === 'pending') {
    await recordAuditEvent({
      event: 'comment.moderation.held',
      actor: { role: actor.role, type: 'user' },
      target: { type: 'comment', id: commentId },
      after: { moderationState: 'pending' },
      metadata: {
        postId: existingComment.postId,
        reason: holdReason,
        previouslyPublished: true,
      },
    })
  }

  const changedFields: string[] = []
  if (
    updatedComment.content !== existingComment.content ||
    JSON.stringify(updatedComment.contentJson) !== JSON.stringify(existingComment.contentJson)
  )
    changedFields.push('content')
  // The set was sent, so it was rewritten; re-sending the same set says so too.
  if (preparedAttachments) changedFields.push('attachments')

  dispatchCommentUpdated(
    buildEventActor({ principalId: actor.principalId }),
    {
      id: updatedComment.id,
      content: updatedComment.content,
      isPrivate: updatedComment.isPrivate ?? undefined,
      ...publishedAttachments({ commentId }, updatedComment),
    },
    {
      id: existingComment.post.id,
      title: existingComment.post.title,
      boardId: existingComment.post.board.id,
      boardSlug: existingComment.post.board.slug,
    },
    changedFields
  )

  return updatedComment
}

/**
 * Soft delete a comment
 * Sets deletedAt timestamp, shows placeholder text in threads
 *
 * @param commentId - Comment ID to delete
 * @param actor - Actor information with principalId and role
 * @returns Result indicating success or error
 */
export async function softDeleteComment(
  commentId: PostCommentId,
  actor: CommentActor
): Promise<void> {
  log.info({ comment_id: commentId }, 'soft delete comment')
  // Check permission first
  const permResult = await canDeleteComment(commentId, actor)
  if (!permResult.allowed) {
    throw new ForbiddenError('DELETE_NOT_ALLOWED', permResult.reason || 'Delete not allowed')
  }

  // Get the comment to find its post (needed for auto-unpin check)
  const comment = await db.query.postComments.findFirst({
    where: eq(postComments.id, commentId),
    with: { post: true },
  })

  if (!comment || (comment.isPrivate && !actorHolds(actor, PERMISSIONS.COMMENT_VIEW_PRIVATE))) {
    throw new NotFoundError('COMMENT_NOT_FOUND', `Comment with ID ${commentId} not found`)
  }

  // Atomic transaction: soft-delete comment + decrement comment count + auto-unpin
  // Guard: only update comments that aren't already soft-deleted (idempotent)
  const wasDeleted = await db.transaction(async (tx) => {
    const [updatedComment] = await tx
      .update(postComments)
      .set({
        deletedAt: new Date(),
        deletedByPrincipalId: actor.principalId,
      })
      .where(and(eq(postComments.id, commentId), isNull(postComments.deletedAt)))
      .returning()

    if (!updatedComment) {
      // Already soft-deleted or gone — no-op
      return false
    }

    // Decrement comment count (only for public comments) and auto-unpin if this comment was pinned.
    // Private comments and held (pending) comments never incremented the count
    // — pending comments are counted only on approval (approveCommentFn) — so
    // deleting one before approval must not decrement, or it underflows the
    // count of already-published comments. Read the state from the LOCKED
    // returning row, not the pre-transaction snapshot: a concurrent approval
    // could have published + counted a previously-pending comment between the
    // read above and this UPDATE.
    const shouldDecrementCount =
      !updatedComment.isPrivate && updatedComment.moderationState !== 'pending'
    const shouldUnpin = comment.post?.pinnedCommentId === commentId

    if (shouldUnpin) {
      await tx.update(posts).set({ pinnedCommentId: null }).where(eq(posts.id, comment.postId))
    }
    if (shouldDecrementCount) {
      const counted = await tx
        .update(posts)
        .set({ commentCount: sql`GREATEST(0, ${posts.commentCount} - 1)` })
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
      if (counted.length > 0) await adjustCanonicalCommentCount(comment.postId, -1, tx)
    }

    return true
  })

  if (!wasDeleted) return

  // Record activity (fire-and-forget)
  const isSelfDelete = actor.principalId === comment.principalId
  createActivity({
    postId: comment.postId,
    principalId: actor.principalId,
    type: isSelfDelete ? 'comment.deleted' : 'comment.removed',
    metadata: {
      commentId,
      commentAuthorPrincipalId: comment.principalId,
    },
  })
}
