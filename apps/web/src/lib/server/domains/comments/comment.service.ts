import {
  db,
  eq,
  and,
  isNull,
  sql,
  postComments,
  posts,
  principal,
  postStatuses,
  type PostComment,
  type ModerationState,
  type Transaction,
} from '@/lib/server/db'
import {
  type PostCommentId,
  type PrincipalId,
  type PostStatusId,
  type UserId,
} from '@quackback/ids'
import { NotFoundError, ValidationError, ForbiddenError } from '@/lib/shared/errors'
import { isTeamMember, Role } from '@/lib/shared/roles'
import { subscribeToPost } from '@/lib/server/domains/subscriptions/subscription.service'
import {
  dispatchCommentDeleted,
  dispatchPostStatusChanged,
  buildEventActor,
} from '@/lib/server/events/dispatch'
import { dispatchCommentCreatedEvent, statusChangeCommentText } from './comment.announce'
import {
  announceStatusChangeToFollowers,
  lockPostForHold,
  takeHeldStatusNotice,
  type HeldStatusNotice,
} from '@/lib/server/domains/posts/post.status-hold'
import { discardRehostedImages } from '@/lib/server/content/rehost-images'
import { prepareCommentContent } from './comment-content'
import { contentHoldReason } from '@/lib/server/content/content-holds'
import type { CreateCommentInput, CreateCommentResult } from './comment.types'
import type { FeedbackReceipt } from '@/lib/server/feedback-receipt'
import { canCreateComment, canViewPost } from '@/lib/server/policy/posts'
import type { Actor } from '@/lib/server/policy/types'
import { can } from '@/lib/server/policy/authorize'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { recordAuditEvent } from '@/lib/server/audit/log'
import { getPortalConfig } from '@/lib/server/domains/settings/settings.service'
import { createActivity } from '@/lib/server/domains/activity/activity.service'
import { logger } from '@/lib/server/logger'
import { adjustCanonicalCommentCount } from '@/lib/server/domains/posts/post.merge-ids'
import { isTestCustomer, notTestPrincipal } from '@/lib/server/test-data'
import { assertBoardOpen } from '@/lib/server/domains/plan-limits/plan-limits.board-guard'
import {
  attachFilesToComment,
  namesHeldMediaFile,
  prepareAttachments,
} from '@/lib/server/domains/files/files.attach'
import type { AttachmentSender } from '@/lib/server/domains/files/files.service'

const log = logger.child({ component: 'comments' })

interface CommentAuthor {
  principalId: PrincipalId
  userId?: UserId
  name?: string
  email?: string
  displayName?: string
  role: Role
}

/** Copies of uploads a comment body shows, held until the comment is written or refused. */
interface InlineCopiesSlot {
  uploadedKeys: string[]
  copies: { discard(): Promise<void>; committed(): Promise<void> } | null
}

export async function createComment(
  input: CreateCommentInput,
  author: CommentAuthor,
  actor: Actor,
  options?: CreateCommentOptions
): Promise<CreateCommentResult> {
  // A refusal anywhere before the comment is written deletes the copies made
  // of uploads its body shows; after it is written, discard does nothing.
  const inline: InlineCopiesSlot = { copies: null, uploadedKeys: [] }
  try {
    return await writeComment(input, author, actor, options, inline)
  } catch (err) {
    if (inline.uploadedKeys.length) await discardRehostedImages(inline.uploadedKeys)
    await inline.copies?.discard()
    throw err
  }
}

interface CreateCommentOptions {
  receipt?: FeedbackReceipt<PostCommentId>
  /** Other post edits submitted with this status comment. */
  writeFields?: (tx: Transaction) => Promise<string>
  skipDispatch?: boolean
  headers?: Headers
  /**
   * The comment is the note on a status change (Change status). Its
   * followers are told once, by the status email and bell, which carry the
   * comment; its own comment.created tells no follower. notifySubscribers
   * false tells nobody at all. Absent: the same, with followers told,
   * whenever a teammate's comment moves the status.
   */
  statusChange?: { notifySubscribers: boolean }
  /**
   * Who is attaching `input.attachments`: the caller, not the author a
   * teammate may be writing for. Defaults to the author attaching only
   * their own uploads.
   */
  attachmentSender?: AttachmentSender
  /**
   * Strip file URLs the body can't keep instead of refusing the comment:
   * for text carried over from elsewhere (a conversation turned into a post).
   */
  unusableFiles?: 'refuse' | 'strip'
}

async function writeComment(
  input: CreateCommentInput,
  author: CommentAuthor,
  actor: Actor,
  options: CreateCommentOptions | undefined,
  inline: InlineCopiesSlot
): Promise<CreateCommentResult> {
  log.info({ post_id: input.postId, parent_id: input.parentId ?? null }, 'create comment')
  // Validate post exists (and is not deleted) and eagerly load board in single query.
  // The relational `with: { board: true }` can't push isNull(boards.deletedAt) into
  // the join, so we filter the soft-deleted case in JS. Surface it as POST_NOT_FOUND
  // — a public caller doesn't need to distinguish post-not-found from board-deleted.
  const post = await db.query.posts.findFirst({
    where: and(eq(posts.id, input.postId), isNull(posts.deletedAt)),
    with: { board: true },
  })
  if (!post || !post.board || post.board.deletedAt) {
    throw new NotFoundError('POST_NOT_FOUND', `Post with ID ${input.postId} not found`)
  }
  const board = post.board
  const postShape = {
    moderationState: post.moderationState,
    principalId: post.principalId,
    authorIsTest: await isTestCustomer(post.principalId),
  }
  // A post the caller cannot see answers exactly like a missing one, so a
  // refusal never confirms that a held or hidden post exists.
  if (!canViewPost(actor, postShape, { access: board.access }).allowed) {
    throw new NotFoundError('POST_NOT_FOUND', `Post with ID ${input.postId} not found`)
  }
  await assertBoardOpen(board.id, board.readOnly ?? false)

  // Enforce access-control policy: board audience + post visibility + comments-locked
  // + merged. Workspace moderation default is the fallback for board-level `inherit`.
  const portalConfig = await getPortalConfig()
  const decision = canCreateComment(
    actor,
    {
      ...postShape,
      isCommentsLocked: post.isCommentsLocked,
      isMerged: !!post.canonicalPostId,
    },
    { access: board.access },
    portalConfig.moderationDefault.requireApproval
  )
  if (!decision.allowed) {
    throw new ForbiddenError('FORBIDDEN', decision.reason)
  }
  // Author-type hold is decided here; content holds (images/links) are OR'd
  // on after we have canonical contentJson below.

  // Validate parent comment exists if specified
  let parentIsPrivate = false
  if (input.parentId) {
    const parentComment = await db.query.postComments.findFirst({
      where: eq(postComments.id, input.parentId),
    })
    if (!parentComment) {
      throw new ValidationError(
        'INVALID_PARENT',
        `Parent comment with ID ${input.parentId} not found`
      )
    }

    // Ensure parent comment belongs to the same post
    if (parentComment.postId !== input.postId) {
      throw new ValidationError('VALIDATION_ERROR', 'Parent comment belongs to a different post')
    }

    parentIsPrivate = parentComment.isPrivate
  }

  // Validate input
  if (!input.content?.trim()) {
    throw new ValidationError('VALIDATION_ERROR', 'Content is required')
  }
  if (input.content.length > 5000) {
    throw new ValidationError('VALIDATION_ERROR', 'Content must be 5,000 characters or less')
  }

  // Determine if user is a team member
  const authorIsTeamMember = isTeamMember(author.role)
  const countedComment = and(
    notTestPrincipal(posts.principalId),
    notTestPrincipal(
      sql`(SELECT ${principal.id} FROM ${principal} WHERE ${eq(principal.id, author.principalId)})`
    )
  )!

  // Inherit privacy from parent: replies to private comments are always private
  const isPrivate = parentIsPrivate || (input.isPrivate ?? false)

  // Enforce team-only for private comments (after inheritance, so replying to
  // a private parent with isPrivate omitted is also caught)
  if (isPrivate && !authorIsTeamMember) {
    throw new ForbiddenError(
      'PRIVATE_COMMENT_FORBIDDEN',
      'Only team members can post private comments'
    )
  }

  if (isPrivate && !can(actor, PERMISSIONS.COMMENT_VIEW_PRIVATE)) {
    if (parentIsPrivate) throw new NotFoundError('COMMENT_NOT_FOUND', 'Comment not found')
    throw new ForbiddenError(
      'PRIVATE_COMMENT_FORBIDDEN',
      'Private comments require comment.view_private'
    ).requiring({ permission: PERMISSIONS.COMMENT_VIEW_PRIVATE })
  }
  // Determine if a status change should be applied
  // Only for team members, root-level comments, with a valid statusId
  // Re-picking the post's current status is no change: the comment posts as a
  // plain comment, with no status activity or event.
  const shouldChangeStatus = !!(
    input.statusId &&
    input.statusId !== post.statusId &&
    authorIsTeamMember &&
    !input.parentId
  )
  // Changing status through a comment is still changing status: it needs
  // post.set_status, checked before anything is written.
  if (shouldChangeStatus && !can(actor, PERMISSIONS.POST_SET_STATUS)) {
    throw new ForbiddenError(
      'STATUS_CHANGE_FORBIDDEN',
      'You do not have permission to change the status of this post'
    ).requiring({ permission: PERMISSIONS.POST_SET_STATUS })
  }

  // A receipt acknowledges this author's comment only after today's
  // visibility, privacy and status permissions have been checked above.
  if (options?.receipt?.savedId) {
    const saved = await db.query.postComments.findFirst({
      where: and(
        eq(postComments.id, options.receipt.savedId),
        eq(postComments.postId, post.id),
        eq(postComments.principalId, author.principalId),
        eq(postComments.isPrivate, isPrivate),
        isNull(postComments.deletedAt)
      ),
    })
    if (!saved || (saved.moderationState !== 'published' && saved.moderationState !== 'pending'))
      throw new NotFoundError('COMMENT_NOT_FOUND', 'Comment not found')
    return { comment: saved, post: { id: post.id, title: post.title, boardSlug: board.slug } }
  }

  const trimmedContent = input.content.trim()
  // Who takes files into the comment, inline or attached.
  const sender = options?.attachmentSender ?? {
    principalId: author.principalId,
    canAttachAnyFile: false,
  }
  const {
    content: storedContent,
    contentJson,
    inlineCopies,
  } = await prepareCommentContent({
    content: trimmedContent,
    contentJson: input.contentJson,
    authorIsTeamMember,
    principalId: author.principalId,
    uploadedKeys: inline.uploadedKeys,
    sender,
    unusableFiles: options?.unusableFiles,
  })
  inline.copies = inlineCopies
  const holdReason = authorIsTeamMember
    ? null
    : contentHoldReason(
        portalConfig.moderationDefault,
        contentJson,
        storedContent,
        // An attached image or video is held as an inline one is.
        !!portalConfig.moderationDefault?.holdImages &&
          (await namesHeldMediaFile(input.attachments))
      )
  const initialModerationState: ModerationState =
    decision.requiresApproval || holdReason ? 'pending' : 'published'

  let comment: PostComment
  let previousStatusName: string | null = null
  let newStatusName: string | null = null
  // A teammate's top-level comment with a status change (Change status, the
  // comment form's status picker): its status email and bell carry it.
  // Every caller gets this when the comment also moves the status, so its
  // followers get one email (not a comment email and a status email).
  const statusChangeOption =
    options?.statusChange ?? (shouldChangeStatus ? { notifySubscribers: true } : undefined)
  const asStatusComment = !!statusChangeOption && authorIsTeamMember && !input.parentId
  // What the status email and bell show of this comment, read before the
  // comment is written: a failed read refuses the call and writes nothing. A
  // private comment's words never ride the status email (customers get it).
  const statusCommentText =
    asStatusComment && !isPrivate
      ? await statusChangeCommentText(author, { content: storedContent, contentJson })
      : null

  // A status move still held from moments ago (a roadmap drag) has told no
  // follower yet: this comment takes it over, in the comment's own
  // transaction under the post lock, so no other change races it.
  const takesHold =
    asStatusComment && !options?.skipDispatch && initialModerationState === 'published'
  const taken: { held: HeldStatusNotice | null } = { held: null }

  // The status the comment moves the post to, and the one it leaves. Read
  // before any file is copied: an unknown status refuses the comment.
  const statusMove = shouldChangeStatus
    ? await Promise.all([
        db.query.postStatuses.findFirst({
          where: eq(postStatuses.id, input.statusId as PostStatusId),
        }),
        post.statusId
          ? db.query.postStatuses.findFirst({ where: eq(postStatuses.id, post.statusId) })
          : null,
      ])
    : null
  if (statusMove && !statusMove[0]) {
    throw new NotFoundError('STATUS_NOT_FOUND', `Status with ID ${input.statusId} not found`)
  }

  // Files are checked and copied last of all, once nothing else can refuse the
  // comment, and before the transaction: a copy is a storage call.
  const preparedAttachments = input.attachments?.length
    ? await prepareAttachments(input.attachments, sender, null)
    : null
  const finishInsert = async (tx: Transaction, inserted: PostComment): Promise<PostComment> => {
    await options?.receipt?.remember?.(tx, inserted.id)
    // Include held comments so the author follows the thread after approval.
    // A retry with a saved receipt skips this step, so commit both together.
    if (!options?.skipDispatch && author.principalId) {
      await subscribeToPost(author.principalId, input.postId, 'comment', { tx })
    }
    const result = preparedAttachments
      ? {
          ...inserted,
          attachments: await attachFilesToComment(tx, preparedAttachments, inserted.id),
        }
      : inserted
    // Both transactions return here. If COMMIT succeeds but its reply is
    // lost, the saved comment still needs these images.
    inline.uploadedKeys.length = 0
    return result
  }

  try {
    const newStatus = statusMove?.[0]
    const prevStatus = statusMove?.[1]
    if (newStatus) {
      previousStatusName = prevStatus?.name ?? 'Open'
      newStatusName = newStatus.name

      // Atomic transaction: insert comment + update post status + conditionally increment comment count
      const result = await db.transaction(async (tx) => {
        if (options?.writeFields) post.title = await options.writeFields(tx)
        // The post lock comes first, before the insert and counter update, so
        // it never waits behind a vote while holding them.
        if (takesHold) await lockPostForHold(tx, post.id)
        const [insertedComment] = await tx
          .insert(postComments)
          .values({
            postId: input.postId,
            content: storedContent,
            contentJson,
            parentId: input.parentId || null,
            principalId: author.principalId,
            isTeamMember: authorIsTeamMember,
            isPrivate,
            moderationState: initialModerationState,
            statusChangeFromId: prevStatus?.id ?? null,
            statusChangeToId: newStatus.id,
            ...(input.createdAt && { createdAt: input.createdAt }),
          })
          .returning()

        const [updatedPost] = await tx
          .update(posts)
          .set({
            statusId: input.statusId as PostStatusId,
            // Private and pending comments don't count toward the public
            // commentCount. Pending comments are held back from public reads
            // (see post.public.detail.ts) — `approveCommentFn` re-increments
            // the count when the comment becomes visible. Rejected (soft-
            // deleted) pending comments stay uncounted since they never
            // incremented in the first place.
            ...(isPrivate || initialModerationState === 'pending'
              ? {}
              : {
                  commentCount: sql`CASE WHEN ${countedComment} THEN ${posts.commentCount} + 1 ELSE ${posts.commentCount} END`,
                }),
          })
          .where(eq(posts.id, input.postId))
          .returning({ countsComment: countedComment })

        if (updatedPost?.countsComment && !isPrivate && initialModerationState !== 'pending') {
          await adjustCanonicalCommentCount(input.postId, 1, tx)
        }

        if (takesHold) taken.held = await takeHeldStatusNotice(post.id, tx)
        return finishInsert(tx, insertedComment)
      })

      comment = result

      // Mirror the status transition into the post_activity log, exactly as the
      // direct status-change paths (post.status.ts, post.service.ts) do. Without
      // this the audit timeline silently omits status changes made through a
      // comment, and analytics has to union the comments table to find them.
      // Fire-and-forget, like the other paths; the status was already committed.
      createActivity({
        postId: input.postId,
        principalId: author.principalId,
        type: 'status.changed',
        metadata: {
          fromName: previousStatusName,
          fromColor: prevStatus?.color ?? null,
          toName: newStatus.name,
          // Stable identifier (names are editable) so analytics can match the
          // target status by slug even after a rename.
          toSlug: newStatus.slug,
          toColor: newStatus.color ?? null,
        },
      })
    } else {
      // Atomic transaction: insert comment + conditionally increment comment count
      const result = await db.transaction(async (tx) => {
        if (options?.writeFields) post.title = await options.writeFields(tx)
        // The post lock comes first, before the insert and counter update, so
        // it never waits behind a vote while holding them.
        if (takesHold) await lockPostForHold(tx, post.id)
        const [insertedComment] = await tx
          .insert(postComments)
          .values({
            postId: input.postId,
            content: storedContent,
            contentJson,
            parentId: input.parentId || null,
            principalId: author.principalId,
            isTeamMember: authorIsTeamMember,
            isPrivate,
            moderationState: initialModerationState,
            ...(input.createdAt && { createdAt: input.createdAt }),
          })
          .returning()

        // Private and pending comments don't count toward the public
        // commentCount. Pending comments are held back from public reads
        // (see post.public.detail.ts) — `approveCommentFn` re-increments
        // the count when the comment becomes visible.
        if (!isPrivate && initialModerationState !== 'pending') {
          const counted = await tx
            .update(posts)
            .set({ commentCount: sql`${posts.commentCount} + 1` })
            .where(and(eq(posts.id, input.postId), countedComment))
            .returning({ id: posts.id })
          if (counted.length > 0) await adjustCanonicalCommentCount(input.postId, 1, tx)
        }

        if (takesHold) taken.held = await takeHeldStatusNotice(post.id, tx)
        return finishInsert(tx, insertedComment)
      })

      comment = result
    }
  } catch (err) {
    // The copies made for this comment belong to nothing now.
    await preparedAttachments?.discard()
    throw err
  }
  await inlineCopies.committed()

  if (initialModerationState === 'pending') {
    // Record audit trail for held comments. Mirrors the post.moderation.held
    // pattern in post.service.ts so moderators have a uniform timeline.
    await recordAuditEvent({
      event: 'comment.moderation.held',
      actor: {
        userId: author.userId,
        email: author.email,
        role: actor.role,
        type: actor.principalType,
      },
      headers: options?.headers,
      target: { type: 'comment', id: comment.id },
      after: { moderationState: 'pending' },
      metadata: {
        postId: post.id,
        boardId: board.id,
        principalType: actor.principalType,
        ...(holdReason ? { reason: holdReason } : {}),
        previouslyPublished: false,
      },
    })
  }

  // External dispatch (webhooks, Slack, @-mention emails) is deferred until
  // the comment is visible. Held comments fire dispatch only on approval
  // via approveCommentFn — mirroring the post-moderation flow.
  if (!options?.skipDispatch && initialModerationState === 'published') {
    // Dispatch comment.created for webhooks, Slack, etc. Shares the payload
    // mapping with approveCommentFn's release path via dispatchCommentCreatedEvent.
    // The caller wrote the text: the author, or a teammate or API key that
    // files the comment for them (REST authorPrincipalId).
    const statusChange = asStatusComment ? statusChangeOption : undefined
    const changedStatus = shouldChangeStatus && previousStatusName && newStatusName
    // A taken-over hold: followers hear of its move once, with the comment,
    // from the status they last heard of. Quiet dropped it.
    const held = taken.held
    const finalStatusId = shouldChangeStatus ? (input.statusId as PostStatusId) : post.statusId
    const announceHeld =
      !!held && !!statusChange?.notifySubscribers && held.fromStatusId !== finalStatusId
    const postRef = { id: post.id, title: post.title, boardId: board.id, boardSlug: board.slug }
    // Whether a status notice reaches followers for this comment's move: the
    // taken-over held one, or (with no hold) the status event's own.
    const statusNoticeSent = held ? announceHeld : !!changedStatus
    await dispatchCommentCreatedEvent(
      author,
      {
        id: comment.id,
        content: comment.content,
        isPrivate,
        contentJson,
        attachments: comment.attachments,
      },
      postRef,
      actor.principalId ?? author.principalId,
      // With a status change, the status email and bell carry this comment
      // to everyone they reach; only the followers they miss hear of it here.
      // With notify off, nobody does. A private comment is told as one.
      !statusChange
        ? {}
        : !statusChange.notifySubscribers
          ? { notifySubscribers: false }
          : statusNoticeSent && statusCommentText
            ? { postedWithStatusChange: true }
            : {}
    )

    const commentNotice = statusCommentText ? { id: comment.id, ...statusCommentText } : undefined
    // Dispatch status change event if status was changed
    if (changedStatus && previousStatusName && newStatusName) {
      await dispatchPostStatusChanged(
        buildEventActor(author),
        postRef,
        previousStatusName,
        newStatusName,
        !statusChange
          ? {}
          : held && statusChange.notifySubscribers
            ? { followersToldSeparately: true }
            : {
                notifySubscribers: statusChange.notifySubscribers,
                ...(commentNotice ? { comment: commentNotice } : {}),
              }
      )
    }

    if (announceHeld && held) {
      const finalStatus =
        !newStatusName && finalStatusId
          ? await db.query.postStatuses.findFirst({
              where: eq(postStatuses.id, finalStatusId),
              columns: { name: true },
            })
          : undefined
      const finalName = newStatusName ?? finalStatus?.name ?? 'Open'
      // The comment is saved: a failed notice is logged, never turned into a
      // failed request a retry would duplicate.
      try {
        await announceStatusChangeToFollowers({
          eventId: comment.id,
          postId: post.id,
          previousStatus: held.fromStatusName,
          newStatus: finalName,
          actor: buildEventActor(author),
          ...(commentNotice ? { comment: commentNotice } : {}),
        })
      } catch (err) {
        log.error({ err, post_id: post.id, comment_id: comment.id }, 'held status notice failed')
      }
    }
  }

  return { comment, post: { id: post.id, title: post.title, boardSlug: board.slug } }
}

/**
 * Delete a comment
 *
 * Validates that:
 * - Comment exists and belongs to the organization
 * - User has permission to delete the comment (must be the author or team member)
 *
 * Note: Deleting a comment will cascade delete all replies due to database constraints
 *
 * @param id - Comment ID to delete
 * @param actor - Actor information with principalId and role
 * @returns Result indicating success or an error
 */
export async function deleteComment(
  id: PostCommentId,
  actor: { principalId: PrincipalId; role: Role; userId?: UserId }
): Promise<void> {
  log.info({ comment_id: id }, 'delete comment')
  // Get existing comment with post and board in single query
  const existingComment = await db.query.postComments.findFirst({
    where: eq(postComments.id, id),
    with: {
      post: {
        with: { board: true },
      },
    },
  })
  if (!existingComment) {
    throw new NotFoundError('COMMENT_NOT_FOUND', `Comment with ID ${id} not found`)
  }
  if (!existingComment.post || !existingComment.post.board) {
    throw new NotFoundError('POST_NOT_FOUND', `Post with ID ${existingComment.postId} not found`)
  }

  // Authorization check - user must be comment author or team member
  const isAuthor = existingComment.principalId === actor.principalId

  if (!isAuthor && !isTeamMember(actor.role)) {
    throw new ForbiddenError('UNAUTHORIZED', 'You are not authorized to delete this comment')
  }

  // Atomic transaction: delete comment + conditionally decrement comment count
  await db.transaction(async (tx) => {
    const countedRows = await tx.execute(sql`
      WITH RECURSIVE subtree AS (
        SELECT id, principal_id, is_private, moderation_state, deleted_at
        FROM ${postComments} WHERE ${eq(postComments.id, id)}
        UNION ALL
        SELECT child.id, child.principal_id, child.is_private, child.moderation_state, child.deleted_at
        FROM ${postComments} child
        JOIN subtree parent ON child.parent_id = parent.id
      )
      SELECT count(*)::int AS count FROM subtree
      WHERE deleted_at IS NULL AND is_private = false AND moderation_state <> 'pending'
        AND ${notTestPrincipal(sql`principal_id`)}
    `)
    const [counted] = Array.from(countedRows as Iterable<{ count: number }>)
    const result = await tx.delete(postComments).where(eq(postComments.id, id)).returning()
    if (result.length === 0) {
      throw new NotFoundError('COMMENT_NOT_FOUND', `Comment with ID ${id} not found`)
    }

    // Decide the decrement from the deleted row's own state (DELETE locks the
    // row), not the pre-transaction snapshot: a concurrent approval could have
    // published + counted a previously-pending comment between the read and
    // here. Skip when already soft-deleted (the soft-delete already decremented)
    // or when the comment was never counted (private / still-pending).
    const decrement = Number(counted?.count ?? 0)
    if (decrement > 0) {
      const counted = await tx
        .update(posts)
        .set({ commentCount: sql`GREATEST(0, ${posts.commentCount} - ${decrement})` })
        .where(and(eq(posts.id, existingComment.postId), notTestPrincipal(posts.principalId)))
        .returning({ id: posts.id })
      if (counted.length > 0)
        await adjustCanonicalCommentCount(existingComment.postId, -decrement, tx)
    }
  })

  // Dispatch comment.deleted event for webhooks and integrations
  const post = existingComment.post
  const board = post.board
  dispatchCommentDeleted(
    buildEventActor({ principalId: actor.principalId, userId: actor.userId }),
    {
      id,
      isPrivate: existingComment.isPrivate ?? undefined,
    },
    {
      id: post.id,
      title: post.title,
      boardId: board.id,
      boardSlug: board.slug,
    }
  )
}
