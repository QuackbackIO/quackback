/**
 * Post mutations for admin inbox
 *
 * Mutation hooks for post CRUD and status/tag operations.
 */

import { useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import {
  changePostStatusFn,
  changePostBoardFn,
  updatePostFn,
  setPostOwnerFn,
  setPostEtaFn,
  updatePostTagsFn,
  createPostFn,
  toggleCommentsLockFn,
  deletePostFn,
  restorePostFn,
  proxyVoteFn,
  removeVoteFn,
  bulkChangePostStatusFn,
} from '@/lib/server/functions/posts'
import { toggleVoteFn } from '@/lib/server/functions/public-posts'
import { inboxKeys } from '@/lib/client/hooks/use-inbox-query'
import {
  updatePostInInboxLists,
  removePostFromInboxLists,
} from '@/lib/client/mutations/inbox-list-cache'
import { roadmapPostsKeys } from '@/lib/client/hooks/use-roadmap-posts-query'
import { votedPostsKeys } from '@/lib/client/hooks/use-portal-posts-query'
import { adminQueries } from '@/lib/client/queries/admin'
import type { PostDetails } from '@/lib/shared/types'
import { ValidationError } from '@/lib/shared/errors'
import { STATUS_CHANGE_MAX_POSTS, STATUS_CHANGE_TOO_MANY } from '@/lib/shared/status-change-limit'
import type { PostListItem, InboxPostListResult, PostTag } from '@/lib/shared/db-types'
import type { PrincipalId, PostId, PostStatusId, PostTagId, BoardId } from '@quackback/ids'
import type { CreatePostInput } from '@/lib/shared/types'

// ============================================================================
// Types
// ============================================================================

interface UpdateTagsInput {
  postId: PostId
  tagIds: string[]
  allTags: PostTag[]
}

interface UpdatePostInput {
  postId: PostId
  title: string
  content: string
  contentJson: unknown
  statusId?: PostStatusId | null
  boardId?: string
  tagIds?: string[]
  allTags?: PostTag[]
}

interface UpdatePostResponse {
  id: string
  title: string
  content: string
  contentJson: unknown
  statusId: PostStatusId | null
  boardId: string
}

interface VotePostResponse {
  voteCount: number
  voted: boolean
}

// ============================================================================
// Cache Update Helpers
// ============================================================================

/** Rollback helper for mutations that update both detail and list caches */
function rollbackDetailAndLists<T>(
  queryClient: ReturnType<typeof useQueryClient>,
  postId: PostId,
  context?: {
    previousDetail?: T
    previousLists?: [readonly unknown[], InfiniteData<InboxPostListResult> | undefined][]
  }
): void {
  if (context?.previousDetail) {
    queryClient.setQueryData(inboxKeys.detail(postId), context.previousDetail)
  }
  if (context?.previousLists) {
    for (const [queryKey, data] of context.previousLists) {
      if (data) {
        queryClient.setQueryData(queryKey, data)
      }
    }
  }
}

/**
 * Narrowly invalidate every roadmap column cache that renders a given status,
 * across all roadmaps and filter combinations, without touching columns for
 * other statuses. The roadmap keys embed the status at a fixed slot:
 *   list:    ['roadmapPosts', 'list', statusId]
 *   byRoadmap: ['roadmapPosts', 'roadmap', roadmapId, statusId | bucketId, filters]
 *   portal:  ['portal', 'roadmapPosts', roadmapId, statusId | bucketId, filters]
 * so a predicate can match the status wherever it appears rather than blowing
 * away `roadmapPostsKeys.all`.
 */
function invalidateRoadmapForStatus(
  queryClient: ReturnType<typeof useQueryClient>,
  statusId: PostStatusId
): void {
  queryClient.invalidateQueries({
    predicate: (query) => {
      const key = query.queryKey
      if (!Array.isArray(key)) return false
      const isRoadmap =
        key[0] === 'roadmapPosts' || (key[0] === 'portal' && key[1] === 'roadmapPosts')
      return isRoadmap && key.includes(statusId)
    },
  })
}

/** Update a post in all infinite inbox list caches (skips non-list siblings). */
function updatePostInLists(
  queryClient: ReturnType<typeof useQueryClient>,
  postId: PostId,
  updater: (post: PostListItem) => PostListItem
): void {
  updatePostInInboxLists(queryClient, postId, updater)
}

// ============================================================================
// Status Mutations
// ============================================================================

/**
 * What a status change can carry besides the new status (the Change status
 * dialog): a comment posted as the caller, and whether followers are told.
 * Left out, the server's defaults apply (no comment, followers told).
 */
export interface StatusChangeOptions {
  comment?: string
  notifySubscribers?: boolean
}

interface ChangePostStatusInput extends StatusChangeOptions {
  postId: PostId
  statusId: PostStatusId
}

/** Only the options that were given, so a plain change sends just id and status. */
function statusChangeOptions({ comment, notifySubscribers }: StatusChangeOptions) {
  const trimmed = comment?.trim()
  return {
    ...(trimmed ? { comment: trimmed } : {}),
    ...(notifySubscribers !== undefined ? { notifySubscribers } : {}),
  }
}

/**
 * Hook to change a post's status using TypeID-based statusId.
 *
 * Optimistic like its owner/tags/vote siblings (QC-4): patches the list + detail
 * caches immediately and rolls back exactly from the snapshot on error, so the
 * inbox and any post-detail spinner reflect the new status without waiting for a
 * broad list refetch. The roadmap is a separate concern: a status change MOVES a
 * card between roadmap columns, and the roadmap column caches are keyed by
 * (roadmapId, statusId | bucketId, filters) — the moved post's row isn't cheaply
 * relocatable across that filter-parameterized key space, so we keep a NARROW
 * roadmap invalidation scoped to the two affected statuses (old + new) rather
 * than a blanket `roadmapPostsKeys.all` refetch.
 */
export function useChangePostStatusId() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ postId, statusId, ...options }: ChangePostStatusInput) =>
      changePostStatusFn({ data: { id: postId, statusId, ...statusChangeOptions(options) } }),
    onMutate: async ({ postId, statusId }) => {
      await queryClient.cancelQueries({ queryKey: inboxKeys.detail(postId) })
      await queryClient.cancelQueries({ queryKey: inboxKeys.lists() })

      const previousDetail = queryClient.getQueryData<PostDetails>(inboxKeys.detail(postId))
      const previousLists = queryClient.getQueriesData<InfiniteData<InboxPostListResult>>({
        queryKey: inboxKeys.lists(),
      })
      // Remember the pre-change status so we can invalidate the column it left.
      const previousStatusId = previousDetail?.statusId ?? null

      if (previousDetail) {
        queryClient.setQueryData<PostDetails>(inboxKeys.detail(postId), {
          ...previousDetail,
          statusId,
        })
      }
      updatePostInLists(queryClient, postId, (post) => ({ ...post, statusId }))

      return { previousDetail, previousLists, previousStatusId }
    },
    onError: (_err, { postId }, context) => {
      rollbackDetailAndLists(queryClient, postId, context)
    },
    onSuccess: (data, { postId, statusId }) => {
      queryClient.setQueryData<PostDetails>(inboxKeys.detail(postId), (old) =>
        old ? { ...old, statusId } : old
      )
      updatePostInLists(queryClient, postId, (post) => ({ ...post, statusId }))
      if (data.enteredComplete) announceShipMoment()
    },
    onSettled: (_data, _error, { postId, statusId }, context) => {
      queryClient.invalidateQueries({ queryKey: inboxKeys.detail(postId) })
      // Narrow roadmap refresh: only the source and destination status columns
      // (across every roadmap/filter combo) rather than the whole roadmap tree.
      const previousStatusId = context?.previousStatusId ?? null
      if (previousStatusId && previousStatusId !== statusId) {
        invalidateRoadmapForStatus(queryClient, previousStatusId)
      }
      invalidateRoadmapForStatus(queryClient, statusId)
    },
  })
}

/**
 * Per-item outcome of a bulk status change so the toolbar can toast partial
 * failures: a post that refuses the change (e.g. its status was archived
 * mid-batch) fails alone without aborting the rest of the selection.
 */
export interface BulkPostStatusSummary {
  succeeded: PostId[]
  failed: { id: PostId; reason: string }[]
}

/**
 * Apply one status to many posts in ONE request (bulkChangePostStatusFn). The
 * server takes each post down the exact path a single status change takes
 * (checks, comment, activity, follower notices), isolates a refused post
 * from the rest, and finishes the batch even if this tab closes meanwhile.
 */
export async function bulkChangePostStatuses(
  postIds: PostId[],
  statusId: PostStatusId,
  options: StatusChangeOptions = {}
): Promise<BulkPostStatusSummary> {
  if (postIds.length > STATUS_CHANGE_MAX_POSTS) {
    throw new ValidationError('TOO_MANY_POSTS', STATUS_CHANGE_TOO_MANY)
  }
  const result = await bulkChangePostStatusFn({
    data: { postIds, statusId, ...statusChangeOptions(options) },
  })
  return {
    succeeded: result.succeeded as PostId[],
    failed: result.failed.map((f) => ({ id: f.id as PostId, reason: f.reason })),
  }
}

/**
 * Bulk inbox status change behind the multi-select toolbar. No optimistic
 * writes (the selection can span pages and filters), so once it settles every inbox
 * list is invalidated along with the roadmap column the batch moved into.
 */
/** Key of the bulk change, so the bulk bar can tell a batch is running. */
export const BULK_POST_STATUS_MUTATION_KEY = ['posts', 'bulk-status'] as const

export function useBulkChangePostStatus() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: BULK_POST_STATUS_MUTATION_KEY,
    mutationFn: ({
      postIds,
      statusId,
      ...options
    }: { postIds: PostId[]; statusId: PostStatusId } & StatusChangeOptions) =>
      bulkChangePostStatuses(postIds, statusId, options),
    onSuccess: (summary) => {
      for (const postId of summary.succeeded) {
        queryClient.invalidateQueries({ queryKey: inboxKeys.detail(postId) })
      }
    },
    // Also on an error: the server may have finished the change even when the
    // answer never arrived, so the lists are read again either way.
    onSettled: (_summary, _error, { statusId }) => {
      queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })
      invalidateRoadmapForStatus(queryClient, statusId)
    },
  })
}

export function useSetPostEta() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ postId, eta }: { postId: PostId; eta: string | null }) =>
      setPostEtaFn({ data: { id: postId, eta } }),
    onMutate: async ({ postId, eta }) => {
      await queryClient.cancelQueries({ queryKey: inboxKeys.detail(postId) })
      await queryClient.cancelQueries({ queryKey: inboxKeys.lists() })

      const previousDetail = queryClient.getQueryData<PostDetails>(inboxKeys.detail(postId))
      const previousLists = queryClient.getQueriesData<InfiniteData<InboxPostListResult>>({
        queryKey: inboxKeys.lists(),
      })

      const etaDate = eta ? new Date(eta) : null
      if (previousDetail) {
        queryClient.setQueryData<PostDetails>(inboxKeys.detail(postId), {
          ...previousDetail,
          eta: etaDate,
        })
      }
      updatePostInLists(queryClient, postId, (post) => ({ ...post, eta: etaDate }))

      return { previousDetail, previousLists }
    },
    onError: (_err, { postId }, context) => {
      rollbackDetailAndLists(queryClient, postId, context)
    },
    onSuccess: (_data, { postId, eta }) => {
      const etaDate = eta ? new Date(eta) : null
      queryClient.setQueryData<PostDetails>(inboxKeys.detail(postId), (old) =>
        old ? { ...old, eta: etaDate } : old
      )
      updatePostInLists(queryClient, postId, (post) => ({ ...post, eta: etaDate }))
    },
    onSettled: (_data, _error, { postId }) => {
      queryClient.invalidateQueries({ queryKey: inboxKeys.detail(postId) })
      // ETA changes only shuffle cards within DATE-bucketed roadmaps, whose
      // columns are keyed by bucket rather than status — no single status column
      // to target, so refresh the roadmap tree (still narrower work than before:
      // no inbox list refetch).
      queryClient.invalidateQueries({ queryKey: roadmapPostsKeys.all })
    },
  })
}

// ============================================================================
// Board Mutations
// ============================================================================

export function useChangePostBoard() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ postId, boardId }: { postId: PostId; boardId: BoardId }) =>
      changePostBoardFn({ data: { id: postId, boardId } }),
    onSuccess: (_data, { postId }) => {
      queryClient.invalidateQueries({ queryKey: inboxKeys.detail(postId) })
      queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })
      queryClient.invalidateQueries({ queryKey: adminQueries.boardsWithCounts().queryKey })
    },
  })
}

// ============================================================================
// Owner Mutations
// ============================================================================

export function useUpdatePostOwner() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ postId, ownerId }: { postId: PostId; ownerId: PrincipalId | null }) =>
      setPostOwnerFn({ data: { id: postId, ownerId } }),
    onMutate: async ({ postId, ownerId }) => {
      await queryClient.cancelQueries({ queryKey: inboxKeys.detail(postId) })
      await queryClient.cancelQueries({ queryKey: inboxKeys.lists() })

      const previousDetail = queryClient.getQueryData<PostDetails>(inboxKeys.detail(postId))
      const previousLists = queryClient.getQueriesData<InfiniteData<InboxPostListResult>>({
        queryKey: inboxKeys.lists(),
      })

      if (previousDetail) {
        queryClient.setQueryData<PostDetails>(inboxKeys.detail(postId), {
          ...previousDetail,
          ownerPrincipalId: ownerId,
        })
      }
      updatePostInLists(queryClient, postId, (post) => ({ ...post, ownerPrincipalId: ownerId }))

      return { previousDetail, previousLists }
    },
    onError: (_err, { postId }, context) => {
      rollbackDetailAndLists(queryClient, postId, context)
    },
    onSettled: (_data, _error, { postId }) => {
      queryClient.invalidateQueries({ queryKey: inboxKeys.detail(postId) })
    },
  })
}

// ============================================================================
// PostTag Mutations
// ============================================================================

export function useUpdatePostTags() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ postId, tagIds }: UpdateTagsInput) =>
      updatePostTagsFn({ data: { id: postId, tagIds: tagIds as PostTagId[] } }),
    onMutate: async ({ postId, tagIds, allTags }) => {
      await queryClient.cancelQueries({ queryKey: inboxKeys.detail(postId) })
      await queryClient.cancelQueries({ queryKey: inboxKeys.lists() })

      const previousDetail = queryClient.getQueryData<PostDetails>(inboxKeys.detail(postId))
      const previousLists = queryClient.getQueriesData<InfiniteData<InboxPostListResult>>({
        queryKey: inboxKeys.lists(),
      })

      const tagIdSet = new Set(tagIds)
      const mappedTags = allTags
        .filter((t) => tagIdSet.has(t.id))
        .map((t) => ({ id: t.id, name: t.name, color: t.color }))

      if (previousDetail) {
        queryClient.setQueryData<PostDetails>(inboxKeys.detail(postId), {
          ...previousDetail,
          tags: mappedTags,
        })
      }
      updatePostInLists(queryClient, postId, (post) => ({ ...post, tags: mappedTags }))

      return { previousDetail, previousLists }
    },
    onError: (_err, { postId }, context) => {
      rollbackDetailAndLists(queryClient, postId, context)
    },
    onSettled: (_data, _error, { postId }) => {
      queryClient.invalidateQueries({ queryKey: inboxKeys.detail(postId) })
    },
  })
}

// ============================================================================
// Update Post Mutation (for edit dialog)
// ============================================================================

export function useUpdatePost() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      postId,
      title,
      content,
      contentJson,
    }: UpdatePostInput): Promise<UpdatePostResponse> =>
      updatePostFn({
        data: {
          id: postId,
          title,
          content,
          contentJson: contentJson as { type: 'doc'; content?: unknown[] },
        },
      }) as Promise<UpdatePostResponse>,
    onMutate: async ({ postId, title, content, contentJson, statusId }) => {
      await queryClient.cancelQueries({ queryKey: inboxKeys.detail(postId) })
      await queryClient.cancelQueries({ queryKey: inboxKeys.lists() })

      const previousDetail = queryClient.getQueryData<PostDetails>(inboxKeys.detail(postId))
      const previousLists = queryClient.getQueriesData<InfiniteData<InboxPostListResult>>({
        queryKey: inboxKeys.lists(),
      })

      if (previousDetail) {
        queryClient.setQueryData<PostDetails>(inboxKeys.detail(postId), {
          ...previousDetail,
          title,
          content,
          contentJson,
          statusId: statusId ?? previousDetail.statusId,
        })
      }
      updatePostInLists(queryClient, postId, (post) => ({
        ...post,
        title,
        content,
        statusId: statusId ?? post.statusId,
      }))

      return { previousDetail, previousLists }
    },
    onError: (_err, { postId }, context) => {
      rollbackDetailAndLists(queryClient, postId, context)
    },
    onSuccess: (data, { postId }) => {
      queryClient.setQueryData<PostDetails>(inboxKeys.detail(postId), (old) =>
        old
          ? {
              ...old,
              title: data.title,
              content: data.content,
              contentJson: data.contentJson,
              statusId: data.statusId,
            }
          : old
      )
    },
    onSettled: (_data, _error, { postId }) => {
      queryClient.invalidateQueries({ queryKey: inboxKeys.detail(postId) })
    },
  })
}

// ============================================================================
// Vote Post Mutation (for admin inbox)
// ============================================================================

export function useVotePost() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (postId: PostId): Promise<VotePostResponse> => toggleVoteFn({ data: { postId } }),
    onMutate: async (postId) => {
      await queryClient.cancelQueries({ queryKey: inboxKeys.detail(postId) })
      await queryClient.cancelQueries({ queryKey: inboxKeys.lists() })

      const previousDetail = queryClient.getQueryData<PostDetails>(inboxKeys.detail(postId))
      const previousLists = queryClient.getQueriesData<InfiniteData<InboxPostListResult>>({
        queryKey: inboxKeys.lists(),
      })

      const wasVoted = previousDetail?.hasVoted ?? false
      const voteDelta = wasVoted ? -1 : 1

      if (previousDetail) {
        queryClient.setQueryData<PostDetails>(inboxKeys.detail(postId), {
          ...previousDetail,
          hasVoted: !wasVoted,
          voteCount: previousDetail.voteCount + voteDelta,
        })
      }
      updatePostInLists(queryClient, postId, (post) => ({
        ...post,
        voteCount: post.voteCount + voteDelta,
      }))

      return { previousDetail, previousLists }
    },
    onError: (_err, postId, context) => {
      rollbackDetailAndLists(queryClient, postId, context)
    },
    onSuccess: (data, postId) => {
      queryClient.setQueryData<PostDetails>(inboxKeys.detail(postId), (old) =>
        old ? { ...old, voteCount: data.voteCount, hasVoted: data.voted } : old
      )
      updatePostInLists(queryClient, postId, (post) => ({ ...post, voteCount: data.voteCount }))
    },
  })
}

// ============================================================================
// Create Post Mutation (for admin create dialog)
// ============================================================================

export function useCreatePost() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: CreatePostInput & { authorPrincipalId?: string }) =>
      createPostFn({
        data: {
          title: input.title,
          content: input.content,
          contentJson: input.contentJson as { type: 'doc'; content?: unknown[] },
          boardId: input.boardId,
          statusId: input.statusId,
          tagIds: input.tagIds,
          authorPrincipalId: input.authorPrincipalId,
        },
      }),
    onSuccess: (result) => {
      // Register the author's auto-vote in the votedPosts cache
      queryClient.setQueryData<Set<string>>(votedPostsKeys.byWorkspace(), (old) => {
        const next = new Set(old || [])
        next.add(result.id)
        return next
      })
      queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })
      queryClient.invalidateQueries({ queryKey: roadmapPostsKeys.all })
      queryClient.invalidateQueries({ queryKey: adminQueries.boardsWithCounts().queryKey })
    },
  })
}

// ============================================================================
// Proxy Vote Mutation (admin votes on behalf of a user)
// ============================================================================

export function useProxyVote(postId: PostId) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (voterPrincipalId: PrincipalId) =>
      proxyVoteFn({ data: { postId, voterPrincipalId } }),
    onSuccess: (data) => {
      // Update detail cache vote count
      queryClient.setQueryData<PostDetails>(inboxKeys.detail(postId), (old) =>
        old ? { ...old, voteCount: data.voteCount } : old
      )
      // Update list caches
      updatePostInLists(queryClient, postId, (post) => ({
        ...post,
        voteCount: data.voteCount,
      }))
      // Refresh avatar stack
      queryClient.invalidateQueries({ queryKey: ['inbox', 'voters', postId] })
    },
  })
}

// ============================================================================
// Remove Vote Mutation (admin removes any user's vote)
// ============================================================================

export function useRemoveVote(postId: PostId) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (voterPrincipalId: PrincipalId) =>
      removeVoteFn({ data: { postId, voterPrincipalId } }),
    onSuccess: (data) => {
      queryClient.setQueryData<PostDetails>(inboxKeys.detail(postId), (old) =>
        old ? { ...old, voteCount: data.voteCount } : old
      )
      updatePostInLists(queryClient, postId, (post) => ({
        ...post,
        voteCount: data.voteCount,
      }))
      queryClient.invalidateQueries({ queryKey: ['inbox', 'voters', postId] })
    },
  })
}

// ============================================================================
// Delete Post Mutation (admin soft delete)
// ============================================================================

interface DeletePostInput {
  postId: PostId
  cascadeChoices?: Array<{
    linkId: string
    shouldArchive: boolean
  }>
}

export interface DeletePostResult {
  id: string
  cascadeResults?: Array<{
    linkId: string
    integrationType: string
    externalId: string
    success: boolean
    error?: string
  }>
}

export function useDeletePost() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ postId, cascadeChoices }: DeletePostInput): Promise<DeletePostResult> =>
      deletePostFn({ data: { id: postId, cascadeChoices } }),
    onSuccess: (_data, { postId }) => {
      removePostFromInboxLists(queryClient, postId)
      // Remove detail cache
      queryClient.removeQueries({ queryKey: inboxKeys.detail(postId) })
      // Invalidate lists and roadmap
      queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })
      queryClient.invalidateQueries({ queryKey: roadmapPostsKeys.all })
      queryClient.invalidateQueries({ queryKey: adminQueries.boardsWithCounts().queryKey })
    },
  })
}

// ============================================================================
// Restore Post Mutation (admin restore soft-deleted)
// ============================================================================

export function useRestorePost() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (postId: PostId) => restorePostFn({ data: { id: postId } }),
    onSuccess: (_data, postId) => {
      removePostFromInboxLists(queryClient, postId)
      // Remove detail cache
      queryClient.removeQueries({ queryKey: inboxKeys.detail(postId) })
      // Invalidate all lists and roadmap (restored posts may reappear in roadmaps)
      queryClient.invalidateQueries({ queryKey: inboxKeys.lists() })
      queryClient.invalidateQueries({ queryKey: roadmapPostsKeys.all })
      queryClient.invalidateQueries({ queryKey: adminQueries.boardsWithCounts().queryKey })
    },
  })
}

// ============================================================================
// Toggle Comments Lock Mutation
// ============================================================================

export function useToggleCommentsLock() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ postId, locked }: { postId: PostId; locked: boolean }) =>
      toggleCommentsLockFn({ data: { id: postId, locked } }),
    onMutate: async ({ postId, locked }) => {
      await queryClient.cancelQueries({ queryKey: inboxKeys.detail(postId) })
      const previous = queryClient.getQueryData<PostDetails>(inboxKeys.detail(postId))
      if (previous) {
        queryClient.setQueryData<PostDetails>(inboxKeys.detail(postId), {
          ...previous,
          isCommentsLocked: locked,
        })
      }
      return { previous }
    },
    onError: (_err, { postId }, context) => {
      if (context?.previous) {
        queryClient.setQueryData(inboxKeys.detail(postId), context.previous)
      }
    },
    onSettled: (_data, _error, { postId }) => {
      queryClient.invalidateQueries({ queryKey: inboxKeys.detail(postId) })
    },
  })
}

/**
 * A ship moment, for the one-time GitHub star prompt (see lib/client/ship-moment.ts,
 * whose event name this repeats). Dispatched inline so these mutations, which
 * portal pages load too, pull in no extra module.
 */
function announceShipMoment(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('quackback:ship-moment'))
}
