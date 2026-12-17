// @vitest-environment happy-dom
/**
 * A vote leaves the card where it is in every feed, and marks the Voted view
 * stale so it shows what the viewer voted on the next time it's shown.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { PostId } from '@quackback/ids'
import { portalDetailQueries } from '@/lib/client/queries/portal-detail'
import { toggleVoteFn } from '@/lib/server/functions/public-posts'
import { publicPostsKeys, votedPostsKeys } from '@/lib/client/hooks/use-portal-posts-query'

vi.mock('@/lib/server/functions/public-posts', () => ({
  toggleVoteFn: vi.fn(async () => ({ voted: false, voteCount: 2 })),
  createPublicPostFn: vi.fn(),
  userEditPostFn: vi.fn(),
  userDeletePostFn: vi.fn(),
}))

const { useVoteMutation } = await import('../portal-posts')

const POST = 'post_aaaaaaaaaaaaaaaaaaaaaaaaaa' as PostId

function feed() {
  return {
    pages: [{ items: [{ id: POST, voteCount: 3 }], total: 1, hasMore: false }],
    pageParams: [1],
  }
}

describe('useVoteMutation', () => {
  it('rolls back only the refused post, preserving newer votes and list edits', async () => {
    const other = 'post_bbbbbbbbbbbbbbbbbbbbbbbbbb' as PostId
    const client = new QueryClient()
    const key = publicPostsKeys.list({})
    const votes = votedPostsKeys.byWorkspace()
    client.setQueryData(key, feed())
    // This fixture exercises only the fields updated while the vote is pending.
    const detail: readonly unknown[] = portalDetailQueries.postDetail(POST).queryKey
    client.setQueryData(detail, { id: POST, title: 'Before', voteCount: 3 })

    client.setQueryData(votes, new Set<string>())
    const { result } = renderHook(() => useVoteMutation(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    })
    let refuse!: (reason: Error) => void
    vi.mocked(toggleVoteFn).mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject
        })
    )
    const attempt = result.current.mutateAsync(POST)
    await waitFor(() => expect(client.getQueryData(votes)).toEqual(new Set([POST])))
    client.setQueryData(votes, new Set([POST, other]))
    const changed = feed()
    changed.pages[0]!.items = [
      { id: POST, voteCount: 4 },
      { id: other, voteCount: 7 },
    ]
    client.setQueryData(key, changed)
    client.setQueryData(detail, { id: POST, title: 'Edited elsewhere', voteCount: 4 })
    refuse(new Error('refused'))
    await expect(attempt).rejects.toThrow('refused')
    expect(client.getQueryData(votes)).toEqual(new Set([other]))
    expect(client.getQueryData(detail)).toEqual({
      id: POST,
      title: 'Edited elsewhere',
      voteCount: 3,
    })
    expect(client.getQueryData<ReturnType<typeof feed>>(key)!.pages[0]!.items).toEqual([
      { id: POST, voteCount: 3 },
      { id: other, voteCount: 7 },
    ])
    client.clear()
  })

  it('restores a refused withdrawal without resurrecting removed rows or losing newer counts', async () => {
    const client = new QueryClient()
    const key = publicPostsKeys.list({})
    const votes = votedPostsKeys.byWorkspace()
    const removed = publicPostsKeys.list({ view: 'voted' })
    client.setQueryData(key, feed())
    client.setQueryData(removed, feed())
    client.setQueryData(votes, new Set([POST]))
    const { result } = renderHook(() => useVoteMutation(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    })
    let refuse!: (reason: Error) => void
    vi.mocked(toggleVoteFn).mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject
        })
    )
    const attempt = result.current.mutateAsync(POST)
    await waitFor(() => expect(client.getQueryData(votes)).toEqual(new Set()))
    const refreshed = feed()
    refreshed.pages[0]!.items[0]!.voteCount = 8
    client.setQueryData(key, refreshed)
    client.removeQueries({ queryKey: removed, exact: true })
    refuse(new Error('refused'))
    await expect(attempt).rejects.toThrow('refused')
    expect(client.getQueryData(votes)).toEqual(new Set([POST]))
    expect(client.getQueryData(key)).toEqual(refreshed)
    expect(client.getQueryData(removed)).toBeUndefined()
    client.clear()
  })

  it('keeps the card and marks only the Voted view stale', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    const votedKey = publicPostsKeys.list({ view: 'voted' })
    const allKey = publicPostsKeys.list({})
    client.setQueryData(votedKey, feed())
    client.setQueryData(allKey, feed())

    const { result } = renderHook(() => useVoteMutation(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    })
    await act(() => result.current.mutateAsync(POST))

    expect(client.getQueryState(votedKey)?.isInvalidated).toBe(true)
    expect(client.getQueryState(allKey)?.isInvalidated).toBe(false)
    const voted = client.getQueryData<ReturnType<typeof feed>>(votedKey)
    expect(voted?.pages[0]?.items).toEqual([{ id: POST, voteCount: 2 }])
  })
})
