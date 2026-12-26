/**
 * Per-post access assertions for write paths.
 *
 * Read paths already gate via `getPublicBoardById(boardId, actor)` and
 * `getPublicPostDetail(postId, actor)` — both apply `canViewBoard` /
 * `canViewPost` internally. Write paths (vote, comment, reaction, edit,
 * delete) used to gate only on portal-access + the actor's role, NOT on
 * whether the actor was entitled to view the target post under its
 * board's audience / moderation state. That let an authenticated portal
 * user mutate posts on team-only boards if they could guess an id.
 *
 * `assertPostViewable` is the chokepoint: every write handler that
 * accepts a post id must call this before any mutation. It throws a
 * NotFoundError-shaped error (don't leak existence to denied callers).
 */
import {
  db,
  eq,
  and,
  or,
  inArray,
  isNull,
  posts,
  boards,
  postComments,
  principal,
  userSegments,
} from '@/lib/server/db'
import {
  type BoardId,
  type PostCommentId,
  type PostId,
  type PrincipalId,
  type SegmentId,
} from '@quackback/ids'
import { NotFoundError, ForbiddenError } from '@/lib/shared/errors'
import { can } from '@/lib/server/policy/authorize'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { notTestPrincipal } from '@/lib/server/test-data'
import {
  canViewPost,
  canVotePost,
  isTeamActor,
  postViewFilter,
  type Actor,
  type BoardShape,
} from '@/lib/server/policy'

/**
 * Resolve a post's board `access` matrix for capability gates, applying the
 * same soft-delete predicate as the assert chokepoints. Returns null when the
 * post / board doesn't exist or is soft-deleted — callers map that to their
 * denied/empty response. Centralizing this join keeps the audience gate sound:
 * the INNER + isNull predicate can't drift between the read paths that compose
 * `boardCapabilitiesForActor` / `canVotePost` off `boards.access`.
 */
export async function loadBoardAccessForPost(postId: PostId) {
  const rows = await db
    .select({ access: boards.access, boardId: boards.id, readOnly: boards.readOnly })
    .from(posts)
    .innerJoin(boards, eq(posts.boardId, boards.id))
    .where(and(eq(posts.id, postId), isNull(posts.deletedAt), isNull(boards.deletedAt)))
    .limit(1)
  return rows[0] ?? null
}

/**
 * Same resolution as {@link loadBoardAccessForPost}, plus the post's own
 * author and moderation state — the inputs a PER-POST comment capability
 * needs (`canCommentOnPost`): an author-only board decides the reply right
 * against the real post's author, which the board matrix alone can't answer.
 * Returns null on the same soft-delete/missing conditions.
 */
export async function loadCommentContextForPost(postId: PostId) {
  const rows = await db
    .select({
      access: boards.access,
      boardId: boards.id,
      boardReadOnly: boards.readOnly,
      moderationState: posts.moderationState,
      principalId: posts.principalId,
    })
    .from(posts)
    .innerJoin(boards, eq(posts.boardId, boards.id))
    .where(and(eq(posts.id, postId), isNull(posts.deletedAt), isNull(boards.deletedAt)))
    .limit(1)
  return rows[0] ?? null
}

export async function assertPostViewable(postId: PostId, actor: Actor): Promise<void> {
  // Fetch only the fields the policy needs. Soft-deleted post or board
  // is treated as "doesn't exist" — the join uses INNER + isNull
  // guards so any null falls into the !row branch below.
  const rows = await db
    .select({
      moderationState: posts.moderationState,
      principalId: posts.principalId,
      access: boards.access,
    })
    .from(posts)
    .innerJoin(boards, eq(posts.boardId, boards.id))
    .where(
      and(
        eq(posts.id, postId),
        isNull(posts.deletedAt),
        isNull(boards.deletedAt),
        postViewFilter(actor)
      )
    )
    .limit(1)

  const row = rows[0]
  if (!row) {
    throw new NotFoundError('POST_NOT_FOUND', `Post ${postId} not found`)
  }

  const decision = canViewPost(
    actor,
    {
      moderationState: row.moderationState,
      principalId: row.principalId,
    },
    { access: row.access }
  )
  if (!decision.allowed) {
    // 404-shape on deny so we don't leak existence to a denied caller.
    throw new NotFoundError('POST_NOT_FOUND', `Post ${postId} not found`)
  }
}

/**
 * Which of `principalIds` can view a post under its board's audience and its
 * moderation state right now. The notification fan-outs use it to drop
 * people who lost sight of a post after they subscribed, and adding a
 * subscriber uses it to refuse someone who can't see the post. Empty when the
 * post or its board is gone.
 *
 * Fast path: on an anonymous-tier board a published post is visible to
 * everyone, so no per-principal lookup is needed. That is the common case;
 * only the audience-restricted minority pays for the role + segment read.
 */
export async function principalsWhoCanViewPost(
  postId: PostId,
  principalIds: PrincipalId[],
  options: { includeDeletedPost?: boolean } = {}
): Promise<Set<PrincipalId>> {
  if (principalIds.length === 0) return new Set()

  const postRows = await db
    .select({
      moderationState: posts.moderationState,
      principalId: posts.principalId,
      access: boards.access,
    })
    .from(posts)
    .innerJoin(boards, eq(posts.boardId, boards.id))
    .where(
      and(
        eq(posts.id, postId),
        // A rejected post is soft-deleted but still pending: its author may be
        // told about it as long as they could see it where it was held.
        options.includeDeletedPost ? undefined : isNull(posts.deletedAt),
        isNull(boards.deletedAt)
      )
    )
    .limit(1)
  const post = postRows[0]
  if (!post) return new Set()

  // (The anonymous view tier is the access-matrix equivalent of the legacy
  // 'public' audience kind.)
  if (post.access?.view === 'anonymous' && post.moderationState === 'published') {
    return new Set(principalIds)
  }

  // Batch-load each principal's role + segments in one query each.
  const principals = await db
    .select({ id: principal.id, role: principal.role, type: principal.type })
    .from(principal)
    .where(inArray(principal.id, principalIds))
  const segmentRows = await db
    .select({ principalId: userSegments.principalId, segmentId: userSegments.segmentId })
    .from(userSegments)
    .where(inArray(userSegments.principalId, principalIds))
  const segmentsByPrincipal = new Map<string, Set<SegmentId>>()
  for (const row of segmentRows) {
    const key = String(row.principalId)
    const set = segmentsByPrincipal.get(key) ?? new Set<SegmentId>()
    set.add(row.segmentId as SegmentId)
    segmentsByPrincipal.set(key, set)
  }

  const allowed = new Set<PrincipalId>()
  for (const row of principals) {
    const actor: Actor = {
      principalId: row.id,
      role: (row.role ?? null) as Actor['role'],
      principalType: row.type as Actor['principalType'],
      segmentIds: segmentsByPrincipal.get(String(row.id)) ?? new Set(),
    }
    const decision = canViewPost(
      actor,
      { moderationState: post.moderationState, principalId: post.principalId },
      { access: post.access }
    )
    if (decision.allowed) allowed.add(row.id)
  }
  return allowed
}

/**
 * Vote-write chokepoint. Composes:
 *  - `canViewPost` (audience + moderation + own-pending), 404 on deny.
 *  - `canVotePost` (board.access.vote tier), 403 on deny — the post is
 *    visible to the caller, so leaking existence isn't a concern; the
 *    "Sign in to vote on this board" / "Only specific groups…" hint is
 *    deliberately surfaced.
 *
 * The workspace `features.allowAnonymous` master switch is composed by
 * the caller — this chokepoint is the per-board policy gate only.
 */
export async function assertPostVotable(postId: PostId, actor: Actor): Promise<void> {
  const rows = await db
    .select({
      moderationState: posts.moderationState,
      principalId: posts.principalId,
      access: boards.access,
    })
    .from(posts)
    .innerJoin(boards, eq(posts.boardId, boards.id))
    .where(
      and(
        eq(posts.id, postId),
        isNull(posts.deletedAt),
        isNull(boards.deletedAt),
        postViewFilter(actor)
      )
    )
    .limit(1)

  const row = rows[0]
  if (!row) {
    throw new NotFoundError('POST_NOT_FOUND', `Post ${postId} not found`)
  }

  const decision = canVotePost(
    actor,
    {
      moderationState: row.moderationState,
      principalId: row.principalId,
    },
    { access: row.access }
  )
  if (!decision.allowed) {
    // Distinguish view-deny (404) from vote-deny (403). canVotePost
    // already runs canViewPost internally, so a view denial gets the
    // NotFoundError shape — only "viewable but not votable" lands here.
    const viewDecision = canViewPost(
      actor,
      {
        moderationState: row.moderationState,
        principalId: row.principalId,
      },
      { access: row.access }
    )
    if (!viewDecision.allowed) {
      throw new NotFoundError('POST_NOT_FOUND', `Post ${postId} not found`)
    }
    throw new ForbiddenError('VOTE_NOT_ALLOWED', decision.reason)
  }
}

/**
 * Same chokepoint for comment-targeted mutations (userEditCommentFn /
 * userDeleteCommentFn / reaction toggles). Resolves the comment's post
 * + board in one query and:
 *
 *   1. 404s when comment / post / board is soft-deleted.
 *   2. Runs the actor through `canViewPost` (audience + moderation +
 *      own-pending).
 *   3. Refuses non-team actors on private comments.
 *
 * Throws NotFoundError on every deny path so the response shape is
 * uniform — denied callers can't probe existence by varying inputs.
 */
export async function assertCommentViewable(
  commentId: PostCommentId,
  actor: Actor
): Promise<{ boardId: BoardId; boardReadOnly: boolean; access: BoardShape['access'] }> {
  const rows = await db
    .select({
      isPrivate: postComments.isPrivate,
      postModerationState: posts.moderationState,
      postPrincipalId: posts.principalId,
      access: boards.access,
      boardId: boards.id,
      boardReadOnly: boards.readOnly,
    })
    .from(postComments)
    .innerJoin(posts, eq(postComments.postId, posts.id))
    .innerJoin(boards, eq(posts.boardId, boards.id))
    .where(
      and(
        eq(postComments.id, commentId),
        isNull(postComments.deletedAt),
        isNull(posts.deletedAt),
        isNull(boards.deletedAt),
        postViewFilter(actor),
        isTeamActor(actor)
          ? undefined
          : actor.principalId
            ? or(
                notTestPrincipal(postComments.principalId),
                eq(postComments.principalId, actor.principalId)
              )
            : notTestPrincipal(postComments.principalId)
      )
    )
    .limit(1)

  const row = rows[0]
  if (!row) {
    throw new NotFoundError('COMMENT_NOT_FOUND', `Comment ${commentId} not found`)
  }

  const decision = canViewPost(
    actor,
    {
      moderationState: row.postModerationState,
      principalId: row.postPrincipalId,
    },
    { access: row.access }
  )
  if (!decision.allowed) {
    throw new NotFoundError('COMMENT_NOT_FOUND', `Comment ${commentId} not found`)
  }

  // Private comments are team-only. Non-team actors must not even know
  // the comment exists — same NotFoundError shape.
  if (row.isPrivate && (!isTeamActor(actor) || !can(actor, PERMISSIONS.COMMENT_VIEW_PRIVATE))) {
    throw new NotFoundError('COMMENT_NOT_FOUND', `Comment ${commentId} not found`)
  }
  return { boardId: row.boardId, boardReadOnly: row.boardReadOnly, access: row.access }
}
