/**
 * Post Status Service
 *
 * Handles status change operations for posts.
 */

import { db, posts, boards, postStatuses, eq, type Transaction } from '@/lib/server/db'
import { type PostId, type PostStatusId, type UserId, type PrincipalId } from '@quackback/ids'
import { dispatchPostStatusChanged, buildEventActor } from '@/lib/server/events/dispatch'
import { ConflictError, ForbiddenError, NotFoundError } from '@/lib/shared/errors'
import { createActivity } from '@/lib/server/domains/activity/activity.service'
import { isTeamMember, type Role } from '@/lib/shared/roles'
import type { Actor } from '@/lib/server/policy/types'
import type { TiptapContent } from '@/lib/shared/db-types'
import type { ChangeStatusResult } from './post.types'
import {
  heldNoticeFollowers,
  openHeldStatusNotice,
  takeHeldStatusNotice,
  takeOverHeldStatusNotice,
  waitingHoldTokens,
  type HeldStatusNoticeInfo,
} from './post.status-hold'

/**
 * The comment a teammate posts with a status change. It is posted as their
 * own comment, and the status email and bell carry it.
 */
export interface StatusChangeCommentInput {
  /** Apply accompanying edits inside the comment transaction and return the new title. */
  writeFields?: (tx: Transaction) => Promise<string>
  /** Markdown, as a comment's content is. */
  content: string
  contentJson?: TiptapContent | null
  /** Who the comment is from: the teammate changing the status. */
  author: {
    principalId: PrincipalId
    userId?: UserId
    name?: string
    email?: string
    displayName?: string
    role: Role
  }
  /** The caller, for the comment's access checks. */
  actor: Actor
}

export interface ChangeStatusOptions {
  /** False: the status changes (and the comment posts) but no follower is told. Default true. */
  notifySubscribers?: boolean
  comment?: StatusChangeCommentInput
  /**
   * Hold the followers' notice for STATUS_NOTICE_HOLD_MS (a roadmap drag, a
   * portal team action): the change is saved and reaches webhooks now, and
   * followers are told when the hold runs out unless it is cancelled, taken
   * over by a comment, or undone. Never with a comment.
   */
  holdNotice?: boolean
  /**
   * An Undo: the status the caller expects the post to have now (the move it
   * undoes) and the token of that move's held notice. Refused with
   * STATUS_MOVED_ON when the post has moved on since, or when the waiting
   * hold belongs to a later move, so an undo never overwrites someone else's
   * change or drops their notice.
   */
  undo?: { expectedStatusId: PostStatusId; token?: string | null }
}

/** What an undo is refused with when the post has moved on (typed: the UI shows it). */
export const STATUS_MOVED_ON_MESSAGE = 'This post has moved on since'

/**
 * Whether a status change ships something: a move into a complete status from
 * one that is not. Moving between complete statuses is housekeeping.
 */
export function entersComplete(previousCategory: string | null, nextCategory: string): boolean {
  return nextCategory === 'complete' && previousCategory !== 'complete'
}

/**
 * Change the status of a post
 *
 * Validates that:
 * - Post exists and belongs to the organization
 * - New status is valid
 *
 * Dispatches a post.status_changed event for webhooks, Slack, etc.
 *
 * Note: Authorization is handled at the action layer before calling this function.
 *
 * @param postId - Post ID to update
 * @param statusId - New status ID
 * @param actor - Who is making the change (userId, email)
 * @param options - Whether followers are told, and a comment to post with the change
 * @returns Result containing the updated post or an error
 */
export async function changeStatus(
  postId: PostId,
  statusId: PostStatusId,
  actor: {
    principalId: PrincipalId
    userId?: UserId
    email?: string
    displayName?: string
  },
  options: ChangeStatusOptions = {}
): Promise<ChangeStatusResult> {
  const notifySubscribers = options.notifySubscribers ?? true
  // Get existing post
  const existingPost = await db.query.posts.findFirst({ where: eq(posts.id, postId) })
  if (!existingPost) {
    throw new NotFoundError('POST_NOT_FOUND', `Post with ID ${postId} not found`)
  }

  // Verify post belongs to this organization and get status info in parallel
  const [board, newStatus, prevStatus] = await Promise.all([
    db.query.boards.findFirst({ where: eq(boards.id, existingPost.boardId) }),
    db.query.postStatuses.findFirst({ where: eq(postStatuses.id, statusId) }),
    existingPost.statusId
      ? db.query.postStatuses.findFirst({ where: eq(postStatuses.id, existingPost.statusId) })
      : null,
  ])

  if (!board) {
    throw new NotFoundError('BOARD_NOT_FOUND', `Board with ID ${existingPost.boardId} not found`)
  }

  if (!newStatus) {
    throw new NotFoundError('STATUS_NOT_FOUND', `Status with ID ${statusId} not found`)
  }

  const previousStatusName = prevStatus?.name ?? 'Open'

  if (options.comment) {
    const result = await changeStatusWithComment(
      postId,
      statusId,
      options.comment,
      notifySubscribers,
      {
        boardSlug: board.slug,
        changed: existingPost.statusId !== statusId,
        previousStatus: previousStatusName,
        previousCategory: prevStatus?.category ?? null,
        newStatus,
      }
    )
    if (existingPost.statusId !== statusId) {
      void import('@/lib/server/domains/onboarding/try-it').then((m) =>
        m.markTriedForTestPost(postId)
      )
    }
    return result
  }

  const eventActor = buildEventActor(actor)
  // One change at a time per post: the post row is locked while its status
  // changes and its held notice is taken over or opened, in one transaction,
  // so racing changes leave one notice from the status followers last heard.
  const outcome = await db.transaction(async (tx) => {
    // No key update: see lockPostForHold (votes and comment inserts may run).
    const [locked] = await tx.select().from(posts).where(eq(posts.id, postId)).for('no key update')
    if (!locked) throw new NotFoundError('POST_NOT_FOUND', `Post with ID ${postId} not found`)
    if (options.undo) {
      const tokens = await waitingHoldTokens(postId, tx)
      const someoneElsesHold =
        tokens.length > 0 && (!options.undo.token || !tokens.includes(options.undo.token))
      if (locked.statusId !== options.undo.expectedStatusId || someoneElsesHold) {
        throw new ConflictError('STATUS_MOVED_ON', STATUS_MOVED_ON_MESSAGE)
      }
    }
    // Re-picking the current status is not a change: no activity, no event,
    // so no subscriber is told the post moved from Open to Open. Confirming
    // it quietly still cancels a notice held for the post's last move.
    if (locked.statusId === statusId) {
      if (!notifySubscribers) await takeHeldStatusNotice(postId, tx)
      return { changed: false as const, post: locked }
    }
    const prev = locked.statusId
      ? await tx.query.postStatuses.findFirst({ where: eq(postStatuses.id, locked.statusId) })
      : null
    const [updated] = await tx
      .update(posts)
      .set({ statusId })
      .where(eq(posts.id, postId))
      .returning()
    if (!updated) throw new NotFoundError('POST_NOT_FOUND', `Post with ID ${postId} not found`)
    if (options.holdNotice && notifySubscribers) {
      // A move inside an earlier move's hold keeps what followers last heard.
      const held = await takeHeldStatusNotice(postId, tx)
      const from = held
        ? { id: held.fromStatusId, name: held.fromStatusName }
        : { id: locked.statusId, name: prev?.name ?? 'Open' }
      // Back where followers last heard: nothing to tell.
      const opened =
        from.id !== statusId
          ? await openHeldStatusNotice(
              {
                postId,
                fromStatusId: from.id,
                fromStatusName: from.name,
                toStatusId: statusId,
                actor: eventActor,
              },
              tx
            )
          : null
      return { changed: true as const, post: updated, prev, toldSeparately: true, opened }
    }
    // An immediate change inside a hold takes it over: followers are told
    // once, from where they last heard (or not at all when quiet).
    const tookOver = await takeOverHeldStatusNotice(postId, statusId, notifySubscribers, tx)
    return {
      changed: true as const,
      post: updated,
      prev,
      toldSeparately: tookOver && notifySubscribers,
      opened: null,
    }
  })

  if (!outcome.changed) {
    return {
      ...outcome.post,
      boardSlug: board.slug,
      previousStatus: previousStatusName,
      newStatus: newStatus.name,
      enteredComplete: false,
      heldNotice: null,
    }
  }
  const updatedPost = outcome.post
  const prevStatusNow = outcome.prev
  const previousNow = prevStatusNow?.name ?? 'Open'

  // The status event reaches webhooks and integrations now, after the commit.
  await dispatchPostStatusChanged(
    eventActor,
    { id: updatedPost.id, title: updatedPost.title, boardId: board.id, boardSlug: board.slug },
    previousNow,
    newStatus.name,
    outcome.toldSeparately ? { followersToldSeparately: true } : { notifySubscribers }
  )
  const heldNotice: HeldStatusNoticeInfo | null = outcome.opened
    ? { ...outcome.opened, followers: await heldNoticeFollowers(postId, actor.principalId) }
    : null

  // A test idea given a status finishes the launch plan's feedback try-out.
  void import('@/lib/server/domains/onboarding/try-it').then((m) => m.markTriedForTestPost(postId))

  createActivity({
    postId,
    principalId: actor.principalId,
    type: 'status.changed',
    metadata: {
      fromName: previousNow,
      fromColor: prevStatusNow?.color ?? null,
      toName: newStatus.name,
      // Stable identifier (names are editable) so analytics can match the
      // target status by slug even after a rename.
      toSlug: newStatus.slug,
      toColor: newStatus.color ?? null,
    },
  })

  return {
    ...updatedPost,
    boardSlug: board.slug,
    previousStatus: previousNow,
    newStatus: newStatus.name,
    enteredComplete: entersComplete(prevStatusNow?.category ?? null, newStatus.category),
    heldNotice,
  }
}

/**
 * A status change with a comment: the comment and the new status are written
 * together by the comment service (the comment shows the move it was posted
 * with), and the status email and bell carry the comment, so a follower is
 * told once. On an unchanged status the comment posts on its own.
 */
async function changeStatusWithComment(
  postId: PostId,
  statusId: PostStatusId,
  comment: StatusChangeCommentInput,
  notifySubscribers: boolean,
  known: {
    boardSlug: string
    changed: boolean
    previousStatus: string
    previousCategory: string | null
    newStatus: { name: string; category: string }
  }
): Promise<ChangeStatusResult> {
  // Only a teammate's comment moves the status (see createComment); refuse
  // anyone else before anything is written, rather than post a bare comment.
  if (!isTeamMember(comment.author.role)) {
    throw new ForbiddenError(
      'STATUS_CHANGE_FORBIDDEN',
      'You do not have permission to change the status of this post'
    )
  }
  const { createComment } = await import('@/lib/server/domains/comments/comment.service')
  await createComment(
    { postId, content: comment.content, contentJson: comment.contentJson, statusId },
    comment.author,
    comment.actor,
    { statusChange: { notifySubscribers }, writeFields: comment.writeFields }
  )
  const updatedPost = await db.query.posts.findFirst({ where: eq(posts.id, postId) })
  if (!updatedPost) {
    throw new NotFoundError('POST_NOT_FOUND', `Post with ID ${postId} not found`)
  }
  return {
    ...updatedPost,
    boardSlug: known.boardSlug,
    previousStatus: known.previousStatus,
    newStatus: known.newStatus.name,
    enteredComplete:
      known.changed && entersComplete(known.previousCategory, known.newStatus.category),
    heldNotice: null,
  }
}
