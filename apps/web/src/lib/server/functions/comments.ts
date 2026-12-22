/**
 * Server functions for comment operations
 */

import { z } from 'zod'
import { withFeedbackReceipt } from '@/lib/server/feedback-receipt'
import { createServerFn, createServerOnlyFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { type PostCommentId, type PostId, type PostStatusId, type UserId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { createActivity } from '@/lib/server/domains/activity/activity.service'
import { logger } from '@/lib/server/logger'

import { createComment } from '@/lib/server/domains/comments/comment.service'
import { commentForClient } from '@/lib/server/domains/comments/comment.query'
import { assertNotBlocked } from '@/lib/server/domains/principals/blocking'
import { policyActorFromAuth } from './auth-helpers'
import { addReaction, removeReaction } from '@/lib/server/domains/comments/comment.reactions'
import {
  canDeleteComment,
  canEditComment,
  softDeleteComment,
  userEditComment,
} from '@/lib/server/domains/comments/comment.permissions'
import {
  canPinComment,
  pinComment,
  restoreComment,
  unpinComment,
} from '@/lib/server/domains/comments/comment.pin'
import { ForbiddenError, NotFoundError } from '@/lib/shared/errors'
import { isAttachmentRefusal } from '@/lib/shared/files/attachment-refusal'
import {
  signInToAttachRefusal,
  withAttachmentRefusals,
} from '@/lib/server/domains/files/files.refusal'
import { getOptionalAuth, requireAuth, hasAuthCredentials } from './auth-helpers'
import {
  createCommentSchema,
  addReactionSchema,
  reactionSchema,
  type CreateCommentInput,
  type ReactionInput,
} from '@/lib/shared/schemas/comments'

const log = logger.child({ component: 'comments' })

const getCommentPermissionsSchema = z.object({
  commentId: z.string(),
})

const userEditCommentSchema = z.object({
  commentId: z.string(),
  content: z.string(),
  contentJson: z.unknown().nullable().optional(),
  /** The comment's whole set of files. Omitted leaves them alone; [] clears. */
  attachments: z
    .array(z.object({ fileId: z.string() }))
    .max(50)
    .optional(),
})

const userDeleteCommentSchema = z.object({
  commentId: z.string(),
})

export interface UpdateCommentInput {
  id: string
  content: string
}
export interface DeleteCommentInput {
  id: string
}
export type GetCommentPermissionsInput = z.infer<typeof getCommentPermissionsSchema>
export type UserEditCommentInput = z.infer<typeof userEditCommentSchema>
export type UserDeleteCommentInput = z.infer<typeof userDeleteCommentSchema>

// Write Operations
export const runCreateComment = createServerOnlyFn(async function runCreateComment(
  auth: Awaited<ReturnType<typeof requireAuth>>,
  data: CreateCommentInput
) {
  log.info({ post_id: data.postId }, 'create comment')
  await assertNotBlocked(auth.principal.id)
  // Only a signed-in person attaches files; an anonymous visitor is told so.
  const signIn = signInToAttachRefusal(auth.principal.type, data.attachments)
  if (signIn) return signIn
  // Block anonymous users unless the workspace master switch allows
  // anonymous interaction. Per-board comment tiers are still checked
  // downstream; this is the workspace-wide ceiling collapsed in
  // migration 0084 from the legacy anonymousCommenting flag.
  if (auth.principal.type === 'anonymous') {
    // Fail closed on a missing flag — read the raw config, not
    // getPortalConfig's permissive merged default (matches the vote/post
    // gates). The per-board comment tier is enforced downstream.
    const { getSettings } = await import('./workspace')
    const { workspaceAllowsAnonymous } =
      await import('@/lib/server/domains/settings/settings.types')
    const settings = await getSettings()
    if (!workspaceAllowsAnonymous(settings?.portalConfig)) {
      throw new ForbiddenError('ANONYMOUS_NOT_ALLOWED', 'Anonymous interaction is not enabled')
    }
  }

  const actor = await policyActorFromAuth(auth)

  const created = await withAttachmentRefusals(() =>
    withFeedbackReceipt('comment', auth.principal.id, data, (receipt) =>
      createComment(
        {
          postId: data.postId as PostId,
          content: data.content,
          contentJson: (data.contentJson ?? undefined) as
            import('@/lib/shared/db-types').TiptapContent | undefined,
          parentId: data.parentId as PostCommentId | undefined,
          statusId: data.statusId as PostStatusId | undefined,
          isPrivate: data.isPrivate,
          attachments: data.attachments,
        },
        {
          principalId: auth.principal.id,
          userId: auth.user.id as UserId,
          name: auth.user.name,
          email: auth.user.email,
          role: auth.principal.role,
        },
        actor,
        {
          headers: getRequestHeaders(),
          ...(receipt && { receipt }),
          // A teammate's status change from the comment form is one change: its
          // followers get one email and one notice, carrying the comment.
          ...(data.statusId
            ? { statusChange: { notifySubscribers: data.notifySubscribers ?? true } }
            : {}),
        }
      )
    )
  )
  if (isAttachmentRefusal(created)) return created
  const result = created

  // Events are dispatched by the service layer

  log.info({ comment_id: result.comment.id }, 'comment created')
  return { ...result, comment: commentForClient(result.comment) }
})

export const createCommentFn = createServerFn({ method: 'POST' })
  .validator(createCommentSchema)
  .handler(async ({ data }) => {
    const { resolvePortalAccessForRequest } = await import('./portal-access')
    const access = await resolvePortalAccessForRequest()
    if (!access.granted) {
      throw new ForbiddenError('PORTAL_ACCESS_REQUIRED', 'Portal access required')
    }
    return runCreateComment(await requireAuth(), data)
  })

export const runAddReaction = createServerOnlyFn(async function runAddReaction(
  auth: Awaited<ReturnType<typeof requireAuth>>,
  data: ReactionInput
) {
  log.info({ comment_id: data.commentId, emoji: data.emoji }, 'add reaction')
  await assertNotBlocked(auth.principal.id)
  // The workspace anonymous switch is the ceiling for reactions as it is for
  // comments, votes and posts. Fail closed on a missing flag.
  if (auth.principal.type === 'anonymous') {
    const { getSettings } = await import('./workspace')
    const { workspaceAllowsAnonymous } =
      await import('@/lib/server/domains/settings/settings.types')
    if (!workspaceAllowsAnonymous((await getSettings())?.portalConfig)) {
      throw new ForbiddenError('ANONYMOUS_NOT_ALLOWED', 'Anonymous interaction is not enabled')
    }
  }
  // The reaction service now runs canViewPost + isPrivate using
  // the actor; without that, an authenticated user could probe
  // commentIds on team-only / private comments.
  const actor = await policyActorFromAuth(auth)
  const result = await addReaction(
    data.commentId as PostCommentId,
    data.emoji,
    auth.principal.id,
    actor
  )
  log.debug({ added: result.added }, 'add reaction result')
  return result
})

export const addReactionFn = createServerFn({ method: 'POST' })
  .validator(addReactionSchema)
  .handler(async ({ data }) => {
    const { resolvePortalAccessForRequest } = await import('./portal-access')
    const access = await resolvePortalAccessForRequest()
    if (!access.granted) {
      throw new ForbiddenError('PORTAL_ACCESS_REQUIRED', 'Portal access required')
    }
    return runAddReaction(await requireAuth(), data)
  })

export const runRemoveReaction = createServerOnlyFn(async function runRemoveReaction(
  auth: Awaited<ReturnType<typeof requireAuth>>,
  data: ReactionInput
) {
  log.info({ comment_id: data.commentId, emoji: data.emoji }, 'remove reaction')
  await assertNotBlocked(auth.principal.id)
  const actor = await policyActorFromAuth(auth)
  const result = await removeReaction(
    data.commentId as PostCommentId,
    data.emoji,
    auth.principal.id,
    actor
  )
  log.debug('reaction removed')
  return result
})

export const removeReactionFn = createServerFn({ method: 'POST' })
  .validator(reactionSchema)
  .handler(async ({ data }) => {
    const { resolvePortalAccessForRequest } = await import('./portal-access')
    const access = await resolvePortalAccessForRequest()
    if (!access.granted) {
      throw new ForbiddenError('PORTAL_ACCESS_REQUIRED', 'Portal access required')
    }
    return runRemoveReaction(await requireAuth(), data)
  })

// Read Operations
export const getCommentPermissionsFn = createServerFn({ method: 'GET' })
  .validator(getCommentPermissionsSchema)
  .handler(async ({ data }) => {
    log.debug({ comment_id: data.commentId }, 'get comment permissions')
    try {
      // Early bailout: no session cookie = no permissions (skip DB queries)
      if (!hasAuthCredentials()) {
        log.debug('no session cookie, skipping auth')
        return { canEdit: false, canDelete: false }
      }

      const ctx = await getOptionalAuth()
      if (!ctx?.principal) {
        log.debug('no auth context')
        return { canEdit: false, canDelete: false }
      }

      const actor = {
        principalId: ctx.principal.id,
        role: ctx.principal.role,
        permissions: ctx.permissions,
      }
      const [editResult, deleteResult] = await Promise.all([
        canEditComment(data.commentId as PostCommentId, actor),
        canDeleteComment(data.commentId as PostCommentId, actor),
      ])

      log.debug(
        { can_edit: editResult.allowed, can_delete: deleteResult.allowed },
        'comment permissions resolved'
      )
      return {
        canEdit: editResult.allowed,
        canDelete: deleteResult.allowed,
      }
    } catch (error) {
      if (error instanceof NotFoundError) {
        log.debug('comment not found')
        return { canEdit: false, canDelete: false }
      }
      throw error
    }
  })

export const userEditCommentFn = createServerFn({ method: 'POST' })
  .validator(userEditCommentSchema)
  .handler(async ({ data }) => {
    log.info({ comment_id: data.commentId }, 'user edit comment')
    // Portal-visibility gate + per-comment audience gate. Same shape
    // as the userEditPostFn / userDeletePostFn fixes: the existing
    // canEditComment policy only checks authorship + lock state, so
    // an authenticated portal user could mutate a comment on a
    // team-only or segment-restricted board they had no business
    // seeing (or commenting on after the audience change).
    const { resolvePortalAccessForRequest } = await import('./portal-access')
    const access = await resolvePortalAccessForRequest()
    if (!access.granted) {
      throw new ForbiddenError('PORTAL_ACCESS_REQUIRED', 'Portal access required')
    }
    return runUserEditComment(await requireAuth(), data)
  })

/** The author edits their comment, and its files when `attachments` is sent. */
export const runUserEditComment = createServerOnlyFn(async function runUserEditComment(
  ctx: Awaited<ReturnType<typeof requireAuth>>,
  data: UserEditCommentInput
) {
  const signIn = signInToAttachRefusal(ctx.principal.type, data.attachments)
  if (signIn) return signIn
  const { assertCommentViewable } = await import('@/lib/server/domains/posts/post.access')
  const policyActor = await policyActorFromAuth(ctx)
  await assertCommentViewable(data.commentId as PostCommentId, policyActor)

  const actor = {
    principalId: ctx.principal.id,
    role: ctx.principal.role,
    permissions: ctx.permissions,
  }

  const result = await withAttachmentRefusals(() =>
    userEditComment(data.commentId as PostCommentId, data.content, actor, {
      contentJson: (data.contentJson ?? undefined) as
        import('@/lib/shared/db-types').TiptapContent | undefined,
      attachments: data.attachments,
    })
  )
  if (isAttachmentRefusal(result)) return result
  log.info({ comment_id: data.commentId }, 'comment edited')
  return commentForClient(result)
})

export const userDeleteCommentFn = createServerFn({ method: 'POST' })
  .validator(userDeleteCommentSchema)
  .handler(async ({ data }) => {
    log.info({ comment_id: data.commentId }, 'user delete comment')
    const { resolvePortalAccessForRequest } = await import('./portal-access')
    const access = await resolvePortalAccessForRequest()
    if (!access.granted) {
      throw new ForbiddenError('PORTAL_ACCESS_REQUIRED', 'Portal access required')
    }
    const ctx = await requireAuth()
    const { assertCommentViewable } = await import('@/lib/server/domains/posts/post.access')
    const policyActor = await policyActorFromAuth(ctx)
    await assertCommentViewable(data.commentId as PostCommentId, policyActor)

    const actor = {
      principalId: ctx.principal.id,
      role: ctx.principal.role,
      permissions: ctx.permissions,
    }

    await softDeleteComment(data.commentId as PostCommentId, actor)
    log.info({ comment_id: data.commentId }, 'comment deleted')
    return { id: data.commentId }
  })

// Restore Operations
const restoreCommentSchema = z.object({
  commentId: z.string(),
})

export type RestoreCommentInput = z.infer<typeof restoreCommentSchema>

export const restoreCommentFn = createServerFn({ method: 'POST' })
  .validator(restoreCommentSchema)
  .handler(async ({ data }) => {
    log.info({ comment_id: data.commentId }, 'restore comment')
    const auth = await requireAuth({ permission: PERMISSIONS.COMMENT_MODERATE })

    await restoreComment(data.commentId as PostCommentId, {
      permissions: auth.permissions,
      principalId: auth.principal.id,
      role: auth.principal.role,
    })
    log.info({ comment_id: data.commentId }, 'comment restored')
    return { id: data.commentId }
  })

// Pin/Unpin Operations
const pinCommentSchema = z.object({
  commentId: z.string(),
})

const unpinCommentSchema = z.object({
  postId: z.string(),
})

const canPinCommentSchema = z.object({
  commentId: z.string(),
})

export type PinCommentInput = z.infer<typeof pinCommentSchema>
export type UnpinCommentInput = z.infer<typeof unpinCommentSchema>
export type CanPinCommentInput = z.infer<typeof canPinCommentSchema>

export const pinCommentFn = createServerFn({ method: 'POST' })
  .validator(pinCommentSchema)
  .handler(async ({ data }) => {
    log.info({ comment_id: data.commentId }, 'pin comment')
    const auth = await requireAuth({ permission: PERMISSIONS.COMMENT_PIN })

    const result = await pinComment(data.commentId as PostCommentId, {
      principalId: auth.principal.id,
      role: auth.principal.role,
    })

    createActivity({
      postId: result.postId,
      principalId: auth.principal.id,
      type: 'comment.pinned',
      metadata: { commentId: data.commentId },
    })

    log.info({ comment_id: data.commentId, post_id: result.postId }, 'comment pinned')
    return result
  })

export const unpinCommentFn = createServerFn({ method: 'POST' })
  .validator(unpinCommentSchema)
  .handler(async ({ data }) => {
    log.info({ post_id: data.postId }, 'unpin comment')
    const auth = await requireAuth({ permission: PERMISSIONS.COMMENT_PIN })

    await unpinComment(data.postId as PostId, {
      principalId: auth.principal.id,
      role: auth.principal.role,
    })

    createActivity({
      postId: data.postId as PostId,
      principalId: auth.principal.id,
      type: 'comment.unpinned',
    })

    log.info({ post_id: data.postId }, 'comment unpinned')
    return { postId: data.postId }
  })

export const canPinCommentFn = createServerFn({ method: 'GET' })
  .validator(canPinCommentSchema)
  .handler(async ({ data }) => {
    log.debug({ comment_id: data.commentId }, 'can pin comment')
    try {
      // Early bailout: no session cookie = can't pin (skip DB queries)
      if (!hasAuthCredentials()) {
        log.debug('no session cookie, skipping auth')
        return { canPin: false, reason: 'Only team members can pin comments' }
      }

      const ctx = await getOptionalAuth()
      // Must hold comment.pin to pin
      // Gate-resolved (assignment-derived) permissions from getOptionalAuth.
      if (!ctx?.principal || !(ctx.permissions ?? []).includes(PERMISSIONS.COMMENT_PIN)) {
        return { canPin: false, reason: 'Only team members can pin comments' }
      }

      const result = await canPinComment(data.commentId as PostCommentId)
      log.debug({ can_pin: result.canPin }, 'can pin comment result')
      return result
    } catch (error) {
      if (error instanceof NotFoundError) {
        log.debug('comment not found')
        return { canPin: false, reason: 'Comment not found' }
      }
      throw error
    }
  })
