/**
 * announcePublishedPost — deferred external dispatch for moderated posts.
 *
 * Fired when a post becomes publicly visible:
 *  - At create time, when the post is NOT held for moderation.
 *  - At approve time (approvePostFn), after a pending post is released.
 *
 * Sends the post.created webhook event and @-mention notifications.
 * The actor is always the post's original author, not the moderator.
 */

import { db, boards, posts, principal as principalTable, eq, type Post } from '@/lib/server/db'
import { contentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import { realEmail } from '@/lib/shared/anonymous-email'
import { type PostId, type PrincipalId, type UserId } from '@quackback/ids'
import { dispatchPostCreated, buildEventActor } from '@/lib/server/events/dispatch'
import { ownerAttachmentsForApi } from '@/lib/server/domains/files/files.links'
import { extractMentions, extractMentionExcerpts } from './extract-mentions'
import { syncPostMentions } from './sync-post-mentions'
import { buildPostUrl } from '@/lib/server/integrations/message-utils'
import { getSectionOrigins } from '@/lib/server/domains/settings/section-links'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'post-announce' })

type PostSnapshot = Pick<
  Post,
  'id' | 'title' | 'content' | 'boardId' | 'contentJson' | 'voteCount' | 'attachments'
>
type AuthorSnapshot = {
  principalId: PrincipalId
  userId?: UserId
  name?: string
  email?: string
  displayName?: string
}

/**
 * Dispatch the post.created event and @-mention notifications for a post that
 * has just become visible. Called by createPost (published path) and
 * approvePostFn (after a pending post is approved).
 *
 * Pass `assembled` when the data is already in memory (create path). On the
 * approve path, pass only `postId` — the function loads the post, board, and
 * author from the database so the approve call site stays simple.
 */
export async function announcePublishedPost(
  postId: PostId,
  assembled?: {
    post: PostSnapshot
    board: { slug: string; name: string }
    author: AuthorSnapshot
    /**
     * Who wrote the text, when not the author: a teammate creating a post on
     * a customer's behalf. Decides whether its mentions notify anyone.
     */
    writerPrincipalId?: PrincipalId
  },
  opts?: { skipCreatedWebhook?: boolean; skipMentions?: boolean }
): Promise<void> {
  let post: PostSnapshot
  let board: { slug: string; name: string }
  let author: AuthorSnapshot

  if (assembled) {
    post = assembled.post
    board = assembled.board
    author = assembled.author
  } else {
    const postRow = await db.query.posts.findFirst({ where: eq(posts.id, postId) })
    if (!postRow) return
    const boardRow = await db.query.boards.findFirst({ where: eq(boards.id, postRow.boardId) })
    if (!boardRow) return
    const authorRow = await db.query.principal.findFirst({
      where: eq(principalTable.id, postRow.principalId),
      with: { user: { columns: { id: true, name: true, email: true } } },
    })
    post = {
      id: postRow.id,
      title: postRow.title,
      content: postRow.content,
      boardId: postRow.boardId,
      contentJson: postRow.contentJson,
      voteCount: postRow.voteCount,
      attachments: postRow.attachments,
    }
    board = { slug: boardRow.slug, name: boardRow.name }
    author = {
      principalId: postRow.principalId,
      userId: authorRow?.user?.id,
      name: authorRow?.user?.name ?? undefined,
      email: authorRow?.user?.email ?? undefined,
      displayName: authorRow?.displayName ?? undefined,
    }
  }

  const actorName = author.displayName ?? author.name
  if (!opts?.skipCreatedWebhook) {
    await dispatchPostCreated(buildEventActor(author), {
      id: post.id,
      title: post.title,
      content: contentJsonToMarkdown(post.contentJson, post.content),
      boardId: post.boardId,
      boardSlug: board.slug,
      authorEmail: realEmail(author.email) ?? undefined,
      authorName: actorName,
      voteCount: post.voteCount,
      attachments: ownerAttachmentsForApi({ postId: post.id }, post.attachments),
    })
  }

  if (!opts?.skipMentions && post.contentJson) {
    const mentionedIds = extractMentions(post.contentJson)
    if (mentionedIds.size > 0) {
      // The post is already saved: a failure telling the people it mentions
      // is logged, never turned into a failed request a retry would duplicate.
      try {
        await syncPostMentions({
          postId: post.id,
          postTitle: post.title,
          postUrl: buildPostUrl(await getSectionOrigins(), board.slug, post.id),
          boardId: post.boardId,
          mentionedIds,
          excerptByPrincipalId: extractMentionExcerpts(post.contentJson),
          actor: buildEventActor(author),
          ...(assembled?.writerPrincipalId
            ? { mentionerPrincipalId: assembled.writerPrincipalId }
            : {}),
        })
      } catch (error) {
        log.error({ err: error, post_id: post.id }, 'post mention notices failed')
      }
    }
  }
}
