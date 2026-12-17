/**
 * Portal post mutations
 *
 * Mutation hooks for public portal post operations (voting, creating, editing, deleting).
 */

import { useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import {
  toggleVoteFn,
  createPublicPostFn,
  userEditPostFn,
  userDeletePostFn,
} from '@/lib/server/functions/public-posts'
import {
  publicPostsKeys,
  votedPostsKeys,
  postPermissionsKeys,
} from '@/lib/client/hooks/use-portal-posts-query'
import { portalDetailQueries, type PublicPostDetailView } from '@/lib/client/queries/portal-detail'
import { adminQueries } from '@/lib/client/queries/admin'
import type { PublicPostListItem } from '@/lib/shared/types'
import type { PublicFeedbackFilters } from '@/lib/shared/types/filters'
import type { JSONContent } from '@tiptap/react'
import type { PostId, BoardId, PostStatusId } from '@quackback/ids'
import { throwIfAttachmentRefusal } from '@/lib/shared/files/attachment-refusal'

// ============================================================================
// Types
// ============================================================================

interface PublicPostListResult {
  items: PublicPostListItem[]
  total?: number
  hasMore: boolean
}

interface VoteResponse {
  voteCount: number
  voted: boolean
}

interface VoteMutationContext {
  previousLists: [readonly unknown[], InfiniteData<PublicPostListResult> | undefined][]
  previousVotedPosts: Set<string> | undefined
  previousDetail: PublicPostDetailView | undefined
  postId: PostId
}

interface CreatePostInput {
  boardId: BoardId
  title: string
  attemptId?: string
  content: string
  /** The details as a document; left out when there are none. */
  contentJson?: JSONContent
  /** Answers to the board's configured custom fields, keyed by field key. */
  customFields?: Record<string, unknown>
  /** Files to attach, by id. */
  attachments?: Array<{ fileId: string }>
}

interface UserEditPostInput {
  postId: PostId
  title: string
  content: string
  contentJson?: { type: 'doc'; content?: unknown[] }
  /** The post's whole set of files; left out leaves them alone. */
  attachments?: Array<{ fileId: string }>
}

interface UseUserEditPostOptions {
  onSuccess?: (post: unknown) => void
  onError?: (error: Error) => void
}

interface UseUserDeletePostOptions {
  onSuccess?: () => void
  onError?: (error: Error) => void
}

// ============================================================================
// Vote Mutation
// ============================================================================

export function useVoteMutation(options?: { getAuthHeaders?: () => Record<string, string> }) {
  const queryClient = useQueryClient()
  const { getAuthHeaders } = options ?? {}

  return useMutation({
    mutationFn: (postId: PostId): Promise<VoteResponse> =>
      toggleVoteFn({
        data: { postId },
        ...(getAuthHeaders ? { headers: getAuthHeaders() } : {}),
      }),
    onMutate: async (postId): Promise<VoteMutationContext> => {
      // Cancel outgoing queries
      await queryClient.cancelQueries({ queryKey: publicPostsKeys.lists() })
      await queryClient.cancelQueries({ queryKey: votedPostsKeys.byWorkspace() })

      // Snapshot previous state for rollback
      const previousLists = queryClient.getQueriesData<InfiniteData<PublicPostListResult>>({
        queryKey: publicPostsKeys.lists(),
      })
      const previousVotedPosts = queryClient.getQueryData<Set<string>>(votedPostsKeys.byWorkspace())
      const previousDetail = queryClient.getQueryData<PublicPostDetailView>(
        portalDetailQueries.postDetail(postId).queryKey
      )

      // Get current vote state to determine optimistic update
      const currentlyVoted = previousVotedPosts?.has(postId) ?? false
      const newVoted = !currentlyVoted

      // OPTIMISTIC: Update votedPosts cache (hasVoted state)
      queryClient.setQueryData<Set<string>>(votedPostsKeys.byWorkspace(), (old) => {
        const next = new Set(old || [])
        if (newVoted) {
          next.add(postId)
        } else {
          next.delete(postId)
        }
        return next
      })

      // OPTIMISTIC: Update voteCount in all list queries
      queryClient.setQueriesData<InfiniteData<PublicPostListResult>>(
        { queryKey: publicPostsKeys.lists() },
        (old) => {
          if (!old) return old
          return {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              items: page.items.map((post) =>
                post.id === postId
                  ? { ...post, voteCount: post.voteCount + (newVoted ? 1 : -1) }
                  : post
              ),
            })),
          }
        }
      )

      // OPTIMISTIC: Update voteCount in detail query (if cached)
      if (previousDetail) {
        queryClient.setQueryData<PublicPostDetailView>(
          portalDetailQueries.postDetail(postId).queryKey,
          (old) => (old ? { ...old, voteCount: old.voteCount + (newVoted ? 1 : -1) } : old)
        )
      }

      return { previousLists, previousVotedPosts, previousDetail, postId }
    },
    onError: (_err, _postId, context) => {
      if (!context) return
      const { postId, previousLists, previousDetail } = context
      const wasVoted = context.previousVotedPosts?.has(postId) ?? false
      const delta = wasVoted ? -1 : 1

      // Roll back only this vote. Other posts, edits and refetched counts
      // may have changed while the request was in flight.
      function restore<T extends { voteCount: number }>(current: T, before: number): T {
        return current.voteCount === before + delta ? { ...current, voteCount: before } : current
      }

      for (const [key, list] of previousLists) {
        const before = list?.pages.flatMap((page) => page.items).find((item) => item.id === postId)
        if (!before) continue
        queryClient.setQueryData<InfiniteData<PublicPostListResult>>(
          key,
          (old) =>
            old && {
              ...old,
              pages: old.pages.map((page) => ({
                ...page,
                items: page.items.map((item) =>
                  item.id === postId ? restore(item, before.voteCount) : item
                ),
              })),
            }
        )
      }
      queryClient.setQueryData<Set<string>>(votedPostsKeys.byWorkspace(), (current) => {
        if (!current || current.has(postId) === wasVoted) return current
        const next = new Set(current)
        if (wasVoted) next.add(postId)
        else next.delete(postId)
        return next
      })
      if (previousDetail) {
        queryClient.setQueryData<PublicPostDetailView>(
          portalDetailQueries.postDetail(postId).queryKey,
          (old) => old && restore(old, previousDetail.voteCount)
        )
      }
    },
    onSuccess: (data, postId) => {
      // Sync with server truth (corrects any optimistic drift)
      queryClient.setQueriesData<InfiniteData<PublicPostListResult>>(
        { queryKey: publicPostsKeys.lists() },
        (old) => {
          if (!old) return old
          return {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              items: page.items.map((post) =>
                post.id === postId ? { ...post, voteCount: data.voteCount } : post
              ),
            })),
          }
        }
      )

      queryClient.setQueryData<PublicPostDetailView>(
        portalDetailQueries.postDetail(postId).queryKey,
        (old) => (old ? { ...old, voteCount: data.voteCount } : old)
      )

      queryClient.setQueryData<Set<string>>(votedPostsKeys.byWorkspace(), (old) => {
        const next = new Set(old || [])
        if (data.voted) {
          next.add(postId)
        } else {
          next.delete(postId)
        }
        return next
      })

      // The Voted view no longer holds what it shows. The card stays where it
      // is, so an unvote can be taken back, and the view refreshes the next
      // time it's shown.
      void queryClient.invalidateQueries({
        queryKey: publicPostsKeys.lists(),
        predicate: (query) =>
          (query.queryKey[2] as PublicFeedbackFilters | undefined)?.view === 'voted',
        refetchType: 'none',
      })
    },
  })
}

// ============================================================================
// Create Post Mutation
// ============================================================================

export function useCreatePublicPost() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      attemptId,
      boardId,
      title,
      content,
      contentJson,
      customFields,
      attachments,
    }: CreatePostInput) =>
      throwIfAttachmentRefusal(
        await createPublicPostFn({
          data: {
            boardId,
            title,
            attemptId,
            content,
            contentJson: contentJson as { type: 'doc'; content?: unknown[] } | undefined,
            customFields,
            ...(attachments?.length ? { attachments } : {}),
          },
        })
      ),
    onSuccess: (newPost) => {
      // Add new post to the beginning of all list queries
      queryClient.setQueriesData<InfiniteData<PublicPostListResult>>(
        { queryKey: publicPostsKeys.lists() },
        (old) => {
          if (!old) return old

          // Create the new post item matching PublicPostListItem shape
          // Cast id as PostId since API returns TypeID format strings
          const newPostItem: PublicPostListItem = {
            id: newPost.id as PostId,
            title: newPost.title,
            content: newPost.content,
            statusId: newPost.statusId as PostStatusId | null,
            voteCount: newPost.voteCount,
            authorName: null, // Will be filled by server on refetch
            principalId: null,
            createdAt: new Date(newPost.createdAt),
            commentCount: 0,
            tags: [],
            board: { ...newPost.board, id: newPost.board.id as BoardId },
          }

          return {
            ...old,
            pages: old.pages.map((page, index) => {
              // Add to first page only
              if (index === 0) {
                return {
                  ...page,
                  items: [newPostItem, ...page.items],
                  total: page.total === undefined ? undefined : page.total + 1,
                }
              }
              return page
            }),
          }
        }
      )

      // Register the author's auto-vote in the votedPosts cache
      queryClient.setQueryData<Set<string>>(votedPostsKeys.byWorkspace(), (old) => {
        const next = new Set(old || [])
        next.add(newPost.id)
        return next
      })

      // Invalidate to get fresh data with all fields populated
      queryClient.invalidateQueries({ queryKey: publicPostsKeys.lists() })
      queryClient.invalidateQueries({ queryKey: adminQueries.boardsWithCounts().queryKey })
    },
  })
}

// ============================================================================
// User Edit Post Mutation
// ============================================================================

/**
 * Hook for a user to edit their own post.
 */
export function useUserEditPost({ onSuccess, onError }: UseUserEditPostOptions = {}) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (input: UserEditPostInput) =>
      throwIfAttachmentRefusal(await userEditPostFn({ data: input })),
    onSuccess: (data, variables) => {
      // Update post in all list queries
      queryClient.setQueriesData<InfiniteData<PublicPostListResult>>(
        { queryKey: publicPostsKeys.lists() },
        (old) => {
          if (!old) return old
          return {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              items: page.items.map((post) =>
                post.id === variables.postId
                  ? { ...post, title: variables.title, content: variables.content }
                  : post
              ),
            })),
          }
        }
      )
      // Update the detail query (if cached)
      queryClient.setQueryData<PublicPostDetailView>(
        portalDetailQueries.postDetail(variables.postId).queryKey,
        (old) => {
          if (!old) return old
          return {
            ...old,
            title: variables.title,
            content: variables.content,
            contentJson: variables.contentJson ?? old.contentJson,
            attachments: data.attachments,
          }
        }
      )
      // Invalidate permissions as they may have changed
      queryClient.invalidateQueries({ queryKey: postPermissionsKeys.detail(variables.postId) })
      onSuccess?.(data)
    },
    onError: (error: Error) => {
      onError?.(error)
    },
  })
}

// ============================================================================
// User Delete Post Mutation
// ============================================================================

/**
 * Hook for a user to soft-delete their own post.
 */
export function useUserDeletePost({ onSuccess, onError }: UseUserDeletePostOptions = {}) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (postId: PostId) => userDeletePostFn({ data: { postId } }),
    onSuccess: (_, postId) => {
      // Remove post from all list queries
      queryClient.setQueriesData<InfiniteData<PublicPostListResult>>(
        { queryKey: publicPostsKeys.lists() },
        (old) => {
          if (!old) return old
          return {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              items: page.items.filter((post) => post.id !== postId),
              total: page.total === undefined ? undefined : page.total - 1,
            })),
          }
        }
      )
      // Remove the detail query from cache
      queryClient.removeQueries({ queryKey: portalDetailQueries.postDetail(postId).queryKey })
      // Invalidate to get fresh data
      queryClient.invalidateQueries({ queryKey: publicPostsKeys.lists() })
      queryClient.invalidateQueries({ queryKey: adminQueries.boardsWithCounts().queryKey })
      onSuccess?.()
    },
    onError: (error: Error) => {
      onError?.(error)
    },
  })
}
