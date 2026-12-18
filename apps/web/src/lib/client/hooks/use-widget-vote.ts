/**
 * Widget-specific vote hook that injects Bearer auth headers.
 *
 * The portal's usePostVote uses toggleVoteFn which relies on session cookies.
 * In the widget iframe (cross-origin), cookies can't be set, so we inject
 * Authorization: Bearer headers via the server function's headers option.
 */

import { useRef } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  widgetToggleVoteFn,
  widgetGetVotedPostsFn,
  widgetFetchPublicPostDetailFn,
} from '@/lib/server/functions/widget/posts'
import { getWidgetAuthHeaders, hasWidgetToken } from '@/lib/client/widget-auth'
import { throwIfPortalAccessRefusal } from '@/lib/shared/widget/portal-access-refusal'
import { sendToHost } from '@/lib/client/widget-bridge'
import { voteCountKeys } from './use-post-vote'
import type { PostId } from '@quackback/ids'

/** Initial sessionVersion before any identify() call */
export const INITIAL_SESSION_VERSION = 0

/**
 * The sessionVersion the widget starts on: one past the anonymous baseline
 * when it adopts the visitor's portal session before its first render. The
 * widget Home loader seeds the viewer's votes under this same version.
 */
export function startingSessionVersion(portalSessionAdopted: boolean): number {
  return INITIAL_SESSION_VERSION + (portalSessionAdopted ? 1 : 0)
}

// Query keys for widget queries
export const widgetQueryKeys = {
  // An optimistic count belongs to the visitor who made that choice.
  voteCount: {
    byId: (postId: PostId, version: number) => [...voteCountKeys.byPost(postId), version] as const,
  },
  votedPosts: {
    all: ['widget', 'votedPosts'] as const,
    bySession: (version: number) => ['widget', 'votedPosts', version] as const,
  },
  postDetail: {
    all: ['widget', 'post'] as const,
    byId: (postId: string, version: number) => ['widget', 'post', postId, version] as const,
  },
  articleDetail: {
    all: ['widget', 'article'] as const,
    byRef: (ref: string, version: number, locale: string) =>
      ['widget', 'article', ref, locale, version] as const,
  },
  changelogDetail: {
    all: ['widget', 'changelog'] as const,
    byId: (entryId: string, version: number, locale: string) =>
      ['widget', 'changelog', entryId, locale, version] as const,
  },
  changelogList: {
    all: ['widget', 'changelogs'] as const,
    bySession: (version: number, locale: string) =>
      ['widget', 'changelogs', locale, version] as const,
  },
  changelogLabels: {
    bySession: (version: number) => ['widget', 'changelogLabels', version] as const,
  },
  statusBanner: {
    bySession: (version: number) => ['widget', 'statusBanner', version] as const,
  },
  popularPosts: {
    list: (boardSlug: string | null, version: number) =>
      ['widget', 'posts', 'popular', 'top', boardSlug ?? 'all', version] as const,
  },
  popularSearch: {
    query: (q: string, boardSlug: string | null, version: number) =>
      ['widget', 'search', 'popular', q, boardSlug ?? 'all', version] as const,
  },
  helpCategories: {
    bySession: (version: number, locale: string) =>
      ['widget', 'help', 'categories', locale, version] as const,
  },
  helpCategoryArticles: {
    byCategory: (categoryId: string, version: number, locale: string) =>
      ['widget', 'help', 'category-articles', categoryId, locale, version] as const,
  },
}

/** True when the last key slot is this session (popular search dim-hold). */
export function widgetQueryKeySameSession(
  actual: readonly unknown[] | undefined,
  sessionVersion: number
): boolean {
  return !!actual && actual[actual.length - 1] === sessionVersion
}

/** True when `actual` is the same factory key (avoids placeholder index coupling). */
export function widgetQueryKeyEquals(
  expected: readonly unknown[],
  actual: readonly unknown[] | undefined
): boolean {
  return (
    !!actual && actual.length === expected.length && widgetQueryKeyPrefixEquals(expected, actual)
  )
}

/** True when `actual` starts with `prefix` — same entity, any trailing key slots. */
export function widgetQueryKeyPrefixEquals(
  prefix: readonly unknown[],
  actual: readonly unknown[] | undefined
): boolean {
  return !!actual && prefix.every((part, i) => actual[i] === part)
}

interface UseWidgetVoteOptions {
  postId: PostId
  voteCount: number
  /** Session version from WidgetAuthProvider — triggers refetch after identify */
  sessionVersion?: number
  enabled?: boolean
}

export function useWidgetVote({
  postId,
  voteCount,
  sessionVersion = 0,
  enabled = true,
}: UseWidgetVoteOptions) {
  const queryClient = useQueryClient()
  // Ref tracks latest sessionVersion so mutation callbacks always write to the
  // current cache key, even if ensureSession() bumped the version mid-render.
  const sessionVersionRef = useRef(sessionVersion)
  sessionVersionRef.current = sessionVersion

  const { data: cachedVoteCount } = useQuery({
    queryKey: widgetQueryKeys.voteCount.byId(postId, sessionVersion),
    queryFn: () => voteCount,
    ...(enabled && { initialData: voteCount }),
    staleTime: Infinity,
    enabled,
  })

  // Include sessionVersion in the key so this refetches after identify.
  // Don't fetch until a token exists — avoids caching an empty set pre-auth.
  const hasToken = hasWidgetToken()
  const { data: votedPosts } = useQuery<Set<string>>({
    queryKey: widgetQueryKeys.votedPosts.bySession(sessionVersion),
    queryFn: async () => {
      const headers = getWidgetAuthHeaders()
      if (!headers.Authorization) return new Set<string>()
      const result = await widgetGetVotedPostsFn({ headers })
      return new Set(result.votedPostIds)
    },
    staleTime: 5 * 60 * 1000,
    enabled: enabled && hasToken,
  })

  const hasVoted = votedPosts?.has(postId) ?? false

  function setVote(id: PostId, voted: boolean, count: number) {
    const key = widgetQueryKeys.votedPosts.bySession(sessionVersionRef.current)
    queryClient.setQueryData<number>(
      widgetQueryKeys.voteCount.byId(id, sessionVersionRef.current),
      count
    )
    queryClient.setQueryData<Set<string>>(key, (old) => {
      const next = new Set(old)
      if (voted) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const voteMutation = useMutation({
    mutationFn: async ({
      id,
      desiredVoted,
    }: {
      id: PostId
      desiredVoted: boolean
      previousCount: number
    }) =>
      throwIfPortalAccessRefusal(
        await widgetToggleVoteFn({
          data: { postId: id, desiredVoted },
          headers: getWidgetAuthHeaders(),
        })
      ),
    onMutate: ({ id, desiredVoted, previousCount }) => {
      // An anonymous first vote can mint a session just before this click.
      const voter = getWidgetAuthHeaders().Authorization
      setVote(id, desiredVoted, Math.max(0, previousCount + (desiredVoted ? 1 : -1)))
      return { sameVoter: () => getWidgetAuthHeaders().Authorization === voter }
    },
    onError: async (error, { id, desiredVoted, previousCount }, context) => {
      if (!context?.sameVoter()) return
      // A block can land between clicks in two tabs. The refusal still stands.
      // Read the visible post and the viewer's votes to reconcile stale buttons.
      if ((error as { code?: unknown } | null)?.code === 'BLOCKED') {
        const headers = getWidgetAuthHeaders()
        const snapshot = await Promise.all([
          widgetGetVotedPostsFn({ headers }),
          widgetFetchPublicPostDetailFn({ data: { postId: id, commentsLimit: 1 }, headers }),
        ]).catch(() => null)
        if (!context.sameVoter()) return
        if (snapshot?.[1]) {
          setVote(id, snapshot[0].votedPostIds.includes(id), snapshot[1].voteCount)
          return
        }
      }
      setVote(id, !desiredVoted, previousCount)
    },
    onSuccess: (data, { id }, context) => {
      if (!context?.sameVoter()) return
      setVote(id, data.voted, data.voteCount)
      sendToHost({
        type: 'quackback:event',
        name: 'vote',
        payload: { postId: id, voted: data.voted, voteCount: data.voteCount },
      })
    },
  })

  function handleVote(e?: React.MouseEvent): void {
    if (e) {
      e.preventDefault()
      e.stopPropagation()
    }

    voteMutation.mutate({
      id: postId,
      desiredVoted: !hasVoted,
      previousCount: cachedVoteCount ?? voteCount,
    })
  }

  return {
    voteCount: cachedVoteCount ?? voteCount,
    hasVoted,
    isPending: voteMutation.isPending,
    handleVote,
  }
}
