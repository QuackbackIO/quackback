/**
 * Post Query Service
 *
 * Handles post detail and comment queries.
 * - post.inbox.ts  - Inbox listing with filtering and pagination
 * - post.export.ts - Export and feedback source queries
 */

import { ownerAttachmentsForClient } from '@/lib/server/domains/files/files.links'
import {
  db,
  posts,
  boards,
  postTagAssignments,
  postTags,
  postComments,
  eq,
  and,
  or,
  lt,
  inArray,
  asc,
  desc,
  isNull,
  count,
} from '@/lib/server/db'
import { loadAuthors } from '@/lib/server/domains/principals/principal-display'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { realEmail } from '@/lib/shared/anonymous-email'
import { type PostId, type PostCommentId, type PrincipalId } from '@quackback/ids'
import { NotFoundError } from '@/lib/shared/errors'
import { buildCommentTree, toStatusChange, type CommentTreeNode } from '@/lib/shared'
import type { PostWithDetails, PinnedComment } from './post.types'
import { hydrateMentions } from './hydrate-mentions'
import type { JSONContent } from '@tiptap/core'
import type { TiptapContent } from '@/lib/shared/db-types'
import { contentJsonForClient } from '@/lib/server/content/storage-read-urls'

/**
 * Get a post with full details including board, tags, and comment count.
 * Uses Drizzle query builder with parallel queries for compatibility across drivers.
 *
 * SECURITY: this function returns the full board object alongside the
 * post and does NOT apply `canViewBoard` / `canViewPost`. All current
 * callers are team-authed paths (admin REST, MCP, merge action,
 * server-fn for admin/team views) where team actors see everything.
 * If you're wiring this into a non-team-authed surface (portal, public
 * REST, widget), wrap it with a `canViewPost` check first or refactor
 * to take an `Actor` parameter — otherwise team-only board metadata
 * leaks to portal viewers.
 *
 * @param postId - Post ID to fetch
 * @returns Result containing the post with details or an error
 */
export async function getPostWithDetails(postId: PostId): Promise<PostWithDetails> {
  // Get the post with author relation (exclude internal/heavy fields)
  const post = await db.query.posts.findFirst({
    columns: {
      id: true,
      boardId: true,
      title: true,
      content: true,
      contentJson: true,
      principalId: true,
      statusId: true,
      ownerPrincipalId: true,
      voteCount: true,
      commentCount: true,
      pinnedCommentId: true,
      createdAt: true,
      updatedAt: true,
      deletedAt: true,
      eta: true,
      isCommentsLocked: true,
      moderationState: true,
      canonicalPostId: true,
      mergedAt: true,
      summaryJson: true,
      summaryUpdatedAt: true,
      attachments: true,
    },
    where: eq(posts.id, postId),
    with: {
      author: {
        columns: { displayName: true },
        with: {
          user: {
            columns: { email: true },
          },
        },
      },
    },
  })
  if (!post) {
    throw new NotFoundError('POST_NOT_FOUND', `Post with ID ${postId} not found`)
  }

  // Get board, tags, and pinned comment in parallel.
  const [board, postTagsResult, pinnedCommentData] = await Promise.all([
    db.query.boards.findFirst({ where: eq(boards.id, post.boardId) }),
    db
      .select({
        id: postTags.id,
        name: postTags.name,
        color: postTags.color,
      })
      .from(postTagAssignments)
      .innerJoin(postTags, eq(postTags.id, postTagAssignments.tagId))
      .where(eq(postTagAssignments.postId, postId)),
    post.pinnedCommentId
      ? db.query.postComments.findFirst({
          where: eq(postComments.id, post.pinnedCommentId),
        })
      : undefined,
  ])

  if (!board) {
    throw new NotFoundError('BOARD_NOT_FOUND', `Board with ID ${post.boardId} not found`)
  }

  let pinnedComment: PinnedComment | null = null
  if (
    pinnedCommentData &&
    !pinnedCommentData.deletedAt &&
    !pinnedCommentData.isPrivate &&
    pinnedCommentData.moderationState === 'published'
  ) {
    // Name and avatar both come from the shared author loader, so they always
    // describe the same person (a personal key's comment shows its creator).
    const author = (await loadAuthors([pinnedCommentData.principalId])).get(
      pinnedCommentData.principalId
    )
    const avatarUrl = author?.avatarUrl ?? null

    const pinnedRawContentJson = pinnedCommentData.contentJson ?? null
    const pinnedHydratedContentJson = contentJsonForClient(
      pinnedRawContentJson
        ? ((await hydrateMentions(pinnedRawContentJson as JSONContent)) as TiptapContent | null)
        : null
    )
    pinnedComment = {
      id: pinnedCommentData.id,
      content: pinnedCommentData.content,
      contentJson: pinnedHydratedContentJson,
      authorName: author?.displayName ?? null,
      principalId: pinnedCommentData.principalId,
      avatarUrl,
      createdAt: pinnedCommentData.createdAt,
      isTeamMember: pinnedCommentData.isTeamMember,
    }
  }

  // Hydrate mention labels on the post body so renamed users render correctly.
  // Remint storage read tokens after that: persist stays unsigned, and posts
  // created before private-object tokens existed still have to render.
  const hydratedPostContentJson = contentJsonForClient(
    post.contentJson
      ? ((await hydrateMentions(post.contentJson as JSONContent)) as TiptapContent | null)
      : post.contentJson
  )

  // Cast needed: columns selection omits heavy internal fields (embedding, searchVector,
  // etc.) that no caller reads, but PostWithDetails extends the full Post type.
  const postWithDetails = {
    ...post,
    contentJson: hydratedPostContentJson,
    // As a client may hold them: stable links, no storage keys. Done at the
    // source, like the author email below, so no consumer can pass them on raw.
    attachments: ownerAttachmentsForClient({ postId: post.id }, post.attachments),
    board: {
      id: board.id,
      name: board.name,
      slug: board.slug,
      readOnly: board.readOnly,
    },
    tags: postTagsResult.map((t) => ({
      id: t.id,
      name: t.name,
      color: t.color,
    })),
    pinnedComment,
    pinnedCommentId: pinnedComment?.id ?? null,
    authorName: post.author?.displayName ?? null,
    // Sanitize at the source so every consumer (admin detail, v1 API, …) is safe.
    authorEmail: realEmail(post.author?.user?.email),
  } as unknown as PostWithDetails

  return postWithDetails
}

// Private notes and unpublished comments have independent grants. Use the
// same predicate for roots, totals, replies and full-thread reads.
function commentAudience(permissions: Iterable<string> = []) {
  const held = new Set(permissions)
  const moderate = held.has(PERMISSIONS.COMMENT_MODERATE)
  return {
    where: and(
      held.has(PERMISSIONS.COMMENT_VIEW_PRIVATE) ? undefined : eq(postComments.isPrivate, false),
      moderate ? undefined : eq(postComments.moderationState, 'published')
    ),
    // Preserve the tree under a soft-deleted parent. Only moderators can
    // review the removed text and files.
    removed: (deletedAt: Date | null) =>
      deletedAt && !moderate
        ? {
            content: '',
            contentJson: null,
            authorName: null,
            statusChange: null,
            reactions: [],
            attachments: [],
          }
        : {},
  }
}

/**
 * Get comments with nested replies and reactions for a post.
 *
 * SECURITY: the post is fetched without a `canViewBoard` /
 * `canViewPost` check. Current callers (admin merge, team server fn,
 * MCP, team-authed REST) are all team-level, where the policy
 * short-circuits. If you wire this into a portal/public surface,
 * verify the actor can view the parent post first — otherwise
 * comments on team-only or pending posts leak.
 *
 * @param postId - Post ID to fetch comments for
 * @param principalId - Principal ID to check for reactions (optional)
 * @returns Result containing nested comment tree or an error
 */
export async function getCommentsWithReplies(
  postId: PostId,
  principalId?: PrincipalId,
  permissions?: Iterable<string>
): Promise<CommentTreeNode[]> {
  const postIds = await resolveCommentPostIds(postId)

  const audience = commentAudience(permissions)
  // Get all comments with reactions, author info, and status changes (including from merged posts)
  const allComments = await db.query.postComments.findMany({
    where: and(
      postIds.length === 1
        ? eq(postComments.postId, postId)
        : inArray(postComments.postId, postIds),
      audience.where
    ),
    with: {
      reactions: true,
      author: {
        columns: { displayName: true },
      },
      statusChangeFrom: {
        columns: { name: true, color: true },
      },
      statusChangeTo: {
        columns: { name: true, color: true },
      },
    },
    orderBy: asc(postComments.createdAt),
  })

  // Build nested tree using the utility function
  const commentsWithAuthor = allComments.map((c) => ({
    ...c,
    // As a client may hold them: stable links, no storage keys.
    attachments: ownerAttachmentsForClient({ commentId: c.id }, c.attachments),
    authorName: c.author?.displayName ?? null,
    statusChange: toStatusChange(c.statusChangeFrom, c.statusChangeTo),
    ...audience.removed(c.deletedAt),
  }))

  return buildCommentTree(commentsWithAuthor, principalId)
}

/**
 * Resolve the set of post ids whose comments belong to this post's thread,
 * after checking the post and its board exist: the unbounded read's callers
 * rely on it for their not-found answer.
 */
async function resolveCommentPostIds(postId: PostId): Promise<PostId[]> {
  // Verify post exists and belongs to organization
  const post = await db.query.posts.findFirst({ where: eq(posts.id, postId) })
  if (!post) {
    throw new NotFoundError('POST_NOT_FOUND', `Post with ID ${postId} not found`)
  }

  const board = await db.query.boards.findFirst({ where: eq(boards.id, post.boardId) })
  if (!board) {
    throw new NotFoundError('BOARD_NOT_FOUND', `Board with ID ${post.boardId} not found`)
  }

  return resolveThreadPostIds(postId)
}

/**
 * The post ids whose comments belong to this post's thread: the post itself
 * plus any posts merged into it (excluding sources on a soft-deleted board).
 */
async function resolveThreadPostIds(postId: PostId): Promise<PostId[]> {
  const mergedPosts = await db
    .select({ id: posts.id })
    .from(posts)
    .innerJoin(boards, eq(posts.boardId, boards.id))
    .where(
      and(eq(posts.canonicalPostId, postId), isNull(posts.deletedAt), isNull(boards.deletedAt))
    )
  return [postId, ...mergedPosts.map((p) => p.id)] as PostId[]
}

/**
 * Paginated variant of {@link getCommentsWithReplies} for the admin post
 * detail. Page through roots by `(created_at, id)` descending so the first
 * request only loads the newest threads.
 * Each returned root carries its full reply subtree.
 *
 * The unbounded `getCommentsWithReplies` is kept for the REST/MCP contract
 * (which promises the full list) and the merge path — this is opt-in.
 */
export async function getPaginatedCommentsWithReplies(
  postId: PostId,
  opts: {
    principalId?: PrincipalId
    limit?: number
    cursor?: string | null
    permissions?: Iterable<string>
  } = {}
): Promise<{
  comments: CommentTreeNode[]
  hasMore: boolean
  nextCursor: string | null
  totalRootCount: number
}> {
  const { encodeCommentCursor, decodeCommentCursor, DEFAULT_COMMENT_PAGE_SIZE } =
    await import('./comment-page')
  const rootLimit = Math.max(1, opts.limit ?? DEFAULT_COMMENT_PAGE_SIZE)
  const cursor = decodeCommentCursor(opts.cursor)

  // No existence check: the only caller loads the post (and its board) in
  // parallel and answers not-found from that.
  const postIds = await resolveThreadPostIds(postId)
  const audience = commentAudience(opts.permissions)
  const postFilter = and(
    postIds.length === 1 ? eq(postComments.postId, postId) : inArray(postComments.postId, postIds),
    audience.where
  )!

  // Page of root comments (parent_id IS NULL), keyset on (created_at, id)
  // DESCENDING so page 1 is the newest roots (matching the newest-first UI);
  // "show more" walks toward older roots via the strict `<` compare.
  const roots = and(postFilter, isNull(postComments.parentId))
  const [rootRows, [totalRootRow]] = await Promise.all([
    db.query.postComments.findMany({
      where: ({ createdAt, id }, { sql }) => {
        if (!cursor) return roots
        // Normalize legacy inputs through Date as before. Pass through the exact
        // UTC timestamp only when it matches the cursor format we emit.
        const millis = new Date(cursor.createdAt).toISOString()
        const canonical = cursor.createdAt.replace(/(\.\d{3})\d{3}Z$/, '$1Z') === millis
        const at = sql`${canonical ? cursor.createdAt : millis}::timestamptz`
        return and(
          roots,
          or(lt(createdAt, at), and(eq(createdAt, at), lt(id, cursor.id as PostCommentId)))
        )
      },
      columns: { id: true },
      // Keep PostgreSQL's microseconds on both sides of the page boundary.
      // A JS Date rounds the cursor down and skips older roots in the same millisecond.
      extras: ({ createdAt }, { sql }) => ({
        cursorTime:
          sql<string>`to_char(${createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as(
            'cursor_time'
          ),
      }),
      orderBy: [desc(postComments.createdAt), desc(postComments.id)],
      limit: rootLimit + 1,
    }),
    db.select({ count: count() }).from(postComments).where(roots),
  ])
  const hasMore = rootRows.length > rootLimit
  const pageRoots = hasMore ? rootRows.slice(0, rootLimit) : rootRows
  const rootIds = pageRoots.map((r) => r.id)
  const totalRootCount = Number(totalRootRow?.count ?? 0)

  const nextCursor =
    hasMore && pageRoots.length > 0
      ? encodeCommentCursor(
          pageRoots[pageRoots.length - 1].cursorTime,
          pageRoots[pageRoots.length - 1].id
        )
      : null

  if (rootIds.length === 0) {
    return { comments: [], hasMore, nextCursor, totalRootCount }
  }

  // Fetch the roots + all their descendants (arbitrary depth) via a recursive
  // walk, then hydrate reactions/author/status and build the tree.
  const descendantIds = await collectDescendantIds(rootIds as PostCommentId[])
  const allIds = [...rootIds, ...descendantIds] as PostCommentId[]

  const allComments = await db.query.postComments.findMany({
    where: and(inArray(postComments.id, allIds), audience.where),
    with: {
      reactions: true,
      author: { columns: { displayName: true } },
      statusChangeFrom: { columns: { name: true, color: true } },
      statusChangeTo: { columns: { name: true, color: true } },
    },
    orderBy: asc(postComments.createdAt),
  })

  const commentsWithAuthor = allComments.map((c) => ({
    ...c,
    // As a client may hold them: stable links, no storage keys.
    attachments: ownerAttachmentsForClient({ commentId: c.id }, c.attachments),
    authorName: c.author?.displayName ?? null,
    statusChange: toStatusChange(c.statusChangeFrom, c.statusChangeTo),
    ...audience.removed(c.deletedAt),
  }))

  return {
    comments: buildCommentTree(commentsWithAuthor, opts.principalId),
    hasMore,
    nextCursor,
    totalRootCount,
  }
}

/** Breadth-first collect all descendant comment ids under the given roots. */
async function collectDescendantIds(rootIds: PostCommentId[]): Promise<PostCommentId[]> {
  const collected: PostCommentId[] = []
  let frontier = rootIds
  // Reply chains are shallow in practice; this loop terminates quickly.
  while (frontier.length > 0) {
    const children = await db.query.postComments.findMany({
      where: inArray(postComments.parentId, frontier),
      columns: { id: true },
    })
    const childIds = children.map((c) => c.id)
    if (childIds.length === 0) break
    collected.push(...childIds)
    frontier = childIds
  }
  return collected
}
