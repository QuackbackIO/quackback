import type { z } from 'zod'
import { alias } from 'drizzle-orm/pg-core'
import type { PostId, BoardId, PrincipalId, PostMergeSuggestionId } from '@quackback/ids'
import {
  db,
  posts,
  boards,
  principal,
  user,
  and,
  inArray,
  eq,
  ne,
  lt,
  isNull,
  desc,
  or,
  mergeSuggestions,
} from '@/lib/server/db'
import { notTestPrincipal } from '@/lib/server/test-data'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { statusEmailFollowerSummary } from '@/lib/server/events/targets'
import { mergedThreadCounts } from '../posts/post.merge-ids'
import { assertPostViewable } from '../posts/post.access'
import { teamMemberWhere } from '../principals/principal.service'
import { withoutPausedSeats } from '../plan-limits/plan-limits.seats'
import {
  getSubscriptionStatus,
  updateSubscriptionLevel,
} from '../subscriptions/subscription.service'
import { setVoterLevel } from '../subscriptions/voter-level'
import { self } from './account'
import type { ApiAuthContext } from './auth'
import { serviceActorFromApiAuth } from './service-actor'
import { parseTypeId } from './validation'
import { validatedQuery } from './query'
import {
  suggestionFilters,
  previewQuery,
  type postNoticeLevel,
  type voterNoticeLevel,
} from './post-review-contract'

export async function suggestions(url: URL) {
  const { postId, status, cursor, limit } = validatedQuery(url, suggestionFilters)
  const source = alias(posts, 'source_post'),
    target = alias(posts, 'target_post')
  const from = alias(boards, 'source_board'),
    to = alias(boards, 'target_board')
  const s = mergeSuggestions
  const rows = await db
    .select({
      id: s.id,
      sourcePostId: s.sourcePostId,
      sourceTitle: source.title,
      targetPostId: s.targetPostId,
      targetTitle: target.title,
      status: s.status,
      confidence: s.llmConfidence,
      score: s.hybridScore,
      createdAt: s.createdAt,
    })
    .from(s)
    .innerJoin(source, eq(source.id, s.sourcePostId))
    .innerJoin(target, eq(target.id, s.targetPostId))
    .innerJoin(from, eq(source.boardId, from.id))
    .innerJoin(to, eq(target.boardId, to.id))
    .where(
      and(
        eq(s.status, status),
        isNull(source.deletedAt),
        isNull(target.deletedAt),
        isNull(from.deletedAt),
        isNull(to.deletedAt),
        ne(source.moderationState, 'deleted'),
        ne(target.moderationState, 'deleted'),
        notTestPrincipal(source.principalId),
        notTestPrincipal(target.principalId),
        postId
          ? or(eq(s.sourcePostId, postId as PostId), eq(s.targetPostId, postId as PostId))
          : undefined,
        cursor ? lt(s.id, cursor as PostMergeSuggestionId) : undefined
      )
    )
    .orderBy(desc(s.id))
    .limit(limit + 1)
  const data = rows.slice(0, limit),
    hasMore = rows.length > limit
  return { data, pagination: { hasMore, cursor: hasMore ? data.at(-1)!.id : null } }
}
async function visible(auth: ApiAuthContext, id: string) {
  const postId = parseTypeId<PostId>(id, 'post')
  await assertPostViewable(postId, serviceActorFromApiAuth(auth))
  return postId
}
export async function preview(id: string, url: URL) {
  const duplicateId = parseTypeId<PostId>(id, 'post')
  const { canonicalPostId } = validatedQuery(url, previewQuery)
  if (duplicateId === canonicalPostId)
    throw new ValidationError('INVALID_MERGE', 'Choose two different posts.')
  const rows = await db
    .select({
      id: posts.id,
      title: posts.title,
      boardId: posts.boardId,
      canonicalPostId: posts.canonicalPostId,
    })
    .from(posts)
    .innerJoin(boards, eq(posts.boardId, boards.id))
    .where(
      and(
        inArray(posts.id, [duplicateId, canonicalPostId as PostId]),
        isNull(posts.deletedAt),
        isNull(boards.deletedAt),
        ne(posts.moderationState, 'deleted'),
        notTestPrincipal(posts.principalId)
      )
    )
  const canonical = rows.find((row) => row.id === canonicalPostId)
  const duplicate = rows.find((row) => row.id === duplicateId)
  if (!canonical || !duplicate) throw new NotFoundError('POST_NOT_FOUND', 'Post not found')
  if (canonical.canonicalPostId || duplicate.canonicalPostId)
    throw new ValidationError('INVALID_MERGE_TARGET', 'Choose two unmerged posts.')
  const [child] = await db
    .select({ id: posts.id })
    .from(posts)
    .where(and(eq(posts.canonicalPostId, duplicateId), isNull(posts.deletedAt)))
    .limit(1)
  if (child)
    throw new ValidationError(
      'INVALID_MERGE_TARGET',
      'The duplicate already has merged posts. Unmerge them first.'
    )
  const counts = await mergedThreadCounts(canonical.id, duplicate.id)
  return {
    canonicalPostId: canonical.id,
    canonicalTitle: canonical.title,
    duplicatePostId: duplicate.id,
    duplicateTitle: duplicate.title,
    differentBoards: canonical.boardId !== duplicate.boardId,
    ...counts,
  }
}

export async function owners() {
  const rows = await db
    .select({ principalId: principal.id, name: user.name, displayName: principal.displayName })
    .from(principal)
    .innerJoin(user, eq(principal.userId, user.id))
    .where(and(teamMemberWhere(), isNull(principal.blockedAt)))
    .orderBy(user.name, principal.id)
  const active = new Set(await withoutPausedSeats(rows.map((row) => row.principalId)))
  return rows
    .filter((r) => active.has(r.principalId))
    .map((r) => ({ principalId: r.principalId, name: r.name || r.displayName || 'Teammate' }))
}
export async function recipients(auth: ApiAuthContext, id: string) {
  return statusEmailFollowerSummary([await visible(auth, id)], auth.principalId)
}
export async function subscription(auth: ApiAuthContext, id: string) {
  return getSubscriptionStatus(self(auth), await visible(auth, id))
}
export async function changeSubscription(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof postNoticeLevel>
) {
  const postId = await visible(auth, id),
    person = self(auth)
  await updateSubscriptionLevel(person, postId, input.level)
  return getSubscriptionStatus(person, postId)
}
export async function subscribeVoter(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof voterNoticeLevel>
) {
  return setVoterLevel(input.principalId as PrincipalId, await visible(auth, id), input.level)
}
export async function backfill(id: string) {
  const boardId = parseTypeId<BoardId>(id, 'board')
  const [board] = await db
    .select({ id: boards.id })
    .from(boards)
    .where(and(eq(boards.id, boardId), isNull(boards.deletedAt)))
    .limit(1)
  if (!board) throw new NotFoundError('BOARD_NOT_FOUND', 'Board not found')
  const { backfillAiTagsForBoard } = await import('../posts/post.autotag')
  return backfillAiTagsForBoard(boardId)
}
