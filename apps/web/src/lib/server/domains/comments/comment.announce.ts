/**
 * announcePublishedComment — deferred external dispatch for moderated comments.
 *
 * Fired when a comment becomes publicly visible:
 *  - At create time (in comment.service.ts) when the comment is NOT held.
 *  - At approve time (approveCommentFn), after a pending comment is released.
 *
 * Sends the comment.created webhook event and tells anyone the comment
 * @-mentions. The actor is always the comment's original author, not the
 * moderator. Mirrors announcePublishedPost.
 */

import {
  db,
  boards,
  postComments,
  posts,
  principal as principalTable,
  eq,
  type ConversationAttachment,
} from '@/lib/server/db'
import { ownerAttachmentsForApi } from '@/lib/server/domains/files/files.links'
import { accountDisplayName } from '@/lib/shared/greeting-name'
import { realEmail } from '@/lib/shared/anonymous-email'
import {
  type PostCommentId,
  type PostId,
  type BoardId,
  type PrincipalId,
  type UserId,
} from '@quackback/ids'
import { dispatchCommentCreated, buildEventActor } from '@/lib/server/events/dispatch'
import { dispatchCommentMentions } from './comment-mentions'
import { logger } from '@/lib/server/logger'
import { loadApiKeyFeedbackAuthors } from '@/lib/server/domains/principals/principal-display'
import { commentPlainText } from '@/lib/server/markdown-tiptap'
import { firstCharacters } from '@/lib/shared/utils/string'
import type { EventStatusChangeComment } from '@/lib/server/events/types'

/** A status comment as its followers read it, before it has an id. */
export type StatusChangeCommentText = Omit<EventStatusChangeComment, 'id'>

const log = logger.child({ component: 'comment-announce' })

/** Author of a published comment, as the `comment.created` event sees it. */
export interface PublishedCommentAuthor {
  principalId: PrincipalId
  userId?: UserId
  name?: string
  email?: string
  displayName?: string
}

/** The post a published comment sits on. */
export interface PublishedPostRef {
  id: PostId
  title: string
  boardId: BoardId
  boardSlug: string
}

/**
 * Map a resolved (author, comment, post) triple onto the `comment.created`
 * event and dispatch it. Single source of truth for the event payload shape
 * shared by the create path (comment.service.ts, comment NOT held) and the
 * approve path ({@link announcePublishedComment}) so the two can't drift —
 * notably the `displayName ?? name` author-name precedence.
 */
export async function dispatchCommentCreatedEvent(
  author: PublishedCommentAuthor,
  comment: {
    id: PostCommentId
    content: string
    isPrivate: boolean
    contentJson?: unknown
    /** As stored; the event names each file by its stable link. */
    attachments?: ConversationAttachment[] | null
  },
  post: PublishedPostRef,
  /**
   * Who sent the comment's text, when that is not its author: a teammate or
   * an API key filing it for a customer. Only a teammate's, an API key's or
   * an integration's text tells the people it mentions.
   */
  writerPrincipalId?: PrincipalId | null,
  /**
   * notifySubscribers false: no follower is told of this comment.
   * postedWithStatusChange: the status email and bell carry it, so only the
   * followers they miss are told of it here.
   */
  opts: { notifySubscribers?: boolean; postedWithStatusChange?: boolean } = {}
): Promise<void> {
  const actor = buildEventActor(author)
  await dispatchCommentCreated(
    actor,
    {
      id: comment.id,
      content: comment.content,
      authorName: author.displayName ?? author.name,
      authorEmail: realEmail(author.email) ?? undefined,
      isPrivate: comment.isPrivate,
      attachments: ownerAttachmentsForApi({ commentId: comment.id }, comment.attachments),
    },
    {
      id: post.id,
      title: post.title,
      boardId: post.boardId,
      boardSlug: post.boardSlug,
    },
    opts
  )
  // The comment is already saved: a failure telling the people it mentions
  // is logged, never turned into a failed request a retry would duplicate.
  try {
    await dispatchCommentMentions(
      actor,
      author.principalId,
      comment,
      post,
      writerPrincipalId ?? author.principalId
    )
  } catch (error) {
    log.error({ err: error, comment_id: comment.id }, 'comment mention notices failed')
  }
}

/**
 * Dispatch the comment.created event for a comment that has just become
 * visible after moderator approval. Loads the comment, parent post, board,
 * and author from the database so the approve call site stays simple.
 */
export async function announcePublishedComment(commentId: PostCommentId): Promise<void> {
  const commentRow = await db.query.postComments.findFirst({
    where: eq(postComments.id, commentId),
  })
  if (!commentRow) return
  const postRow = await db.query.posts.findFirst({ where: eq(posts.id, commentRow.postId) })
  if (!postRow) return
  const boardRow = await db.query.boards.findFirst({ where: eq(boards.id, postRow.boardId) })
  if (!boardRow) return
  const authorRow = await db.query.principal.findFirst({
    where: eq(principalTable.id, commentRow.principalId),
    with: { user: { columns: { id: true, name: true, email: true } } },
  })

  await dispatchCommentCreatedEvent(
    {
      principalId: commentRow.principalId,
      userId: authorRow?.user?.id,
      name: authorRow?.user?.name ?? undefined,
      email: authorRow?.user?.email ?? undefined,
      displayName: authorRow?.displayName ?? undefined,
    },
    {
      id: commentRow.id,
      content: commentRow.content,
      isPrivate: commentRow.isPrivate ?? false,
      contentJson: commentRow.contentJson,
      attachments: commentRow.attachments,
    },
    {
      id: postRow.id,
      title: postRow.title,
      boardId: boardRow.id,
      boardSlug: boardRow.slug,
    }
  )
}

/** How long the comment a status change carries may be in its email and bell. */
const STATUS_COMMENT_EXCERPT_LENGTH = 1000

/**
 * The comment posted with a status change, as its followers read it in the
 * status email and bell: the name the post page shows for its author (an API
 * key's comment shows the support team, never the key's name) and its text,
 * plain. Built here because the relay knows the actor by principal id only,
 * and built before the comment is written, so a failure here writes nothing.
 */
export async function statusChangeCommentText(
  author: PublishedCommentAuthor,
  comment: { content: string; contentJson?: unknown }
): Promise<StatusChangeCommentText> {
  const keyAuthor = (await loadApiKeyFeedbackAuthors([author.principalId])).get(author.principalId)
  const authorName = keyAuthor
    ? keyAuthor.displayName || 'Someone'
    : (accountDisplayName(author.displayName || author.name, realEmail(author.email)) ?? 'Someone')
  return {
    authorName,
    excerpt: firstCharacters(
      commentPlainText({
        content: comment.content,
        contentJson: comment.contentJson as Parameters<typeof commentPlainText>[0]['contentJson'],
      }),
      STATUS_COMMENT_EXCERPT_LENGTH,
      '...'
    ),
  }
}
