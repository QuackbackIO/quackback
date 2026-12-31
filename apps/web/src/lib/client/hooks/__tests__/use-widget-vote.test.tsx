// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { PostId } from '@quackback/ids'
import { useWidgetVote, widgetQueryKeys } from '../use-widget-vote'

const { identity, submit, emit, votedIds, fetchDetail } = vi.hoisted(() => ({
  identity: { current: 'first' },
  submit: vi.fn(),
  emit: vi.fn(),
  votedIds: { current: [] as string[] },
  fetchDetail: vi.fn(),
}))
vi.mock('@/lib/client/widget-auth', () => ({
  hasWidgetToken: () => !!identity.current,
  getWidgetAuthHeaders: () => ({ Authorization: identity.current }),
}))
vi.mock('@/lib/server/functions/widget/posts', () => ({
  widgetGetVotedPostsFn: async () => ({ votedPostIds: votedIds.current }),
  widgetToggleVoteFn: submit,
  widgetFetchPublicPostDetailFn: fetchDetail,
}))
vi.mock('@/lib/client/widget-bridge', () => ({ sendToHost: emit }))

describe('widget vote settlement', () => {
  it.each(['logout', 'identify'])(
    'discards optimistic state after %s during a vote',
    async (change) => {
      const postId = 'post_aaaaaaaaaaaaaaaaaaaaaaaaaa' as PostId
      const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
      identity.current = 'first'
      emit.mockClear()
      let refuse!: (err: Error) => void
      submit.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            refuse = reject
          })
      )
      for (const version of [1, 2])
        client.setQueryData(widgetQueryKeys.votedPosts.bySession(version), new Set<string>())
      const { result, rerender, unmount } = renderHook(
        (version: number) => useWidgetVote({ postId, voteCount: 4, sessionVersion: version }),
        {
          initialProps: 1,
          wrapper: ({ children }) => (
            <QueryClientProvider client={client}>{children}</QueryClientProvider>
          ),
        }
      )
      try {
        act(() => result.current.handleVote())
        await waitFor(() => expect(result.current.voteCount).toBe(5))
        identity.current = change === 'logout' ? '' : 'second'
        rerender(2)
        await act(async () => refuse(new Error('Vote refused')))
        await waitFor(() => expect(result.current.isPending).toBe(false))
        expect(result.current.hasVoted).toBe(false)
        expect(result.current.voteCount).toBe(4)
        expect(emit).not.toHaveBeenCalled()
      } finally {
        unmount()
        client.clear()
      }
    }
  )

  it.each(['logout', 'identify'])('ignores a vote that succeeds after %s', async (change) => {
    const postId = 'post_aaaaaaaaaaaaaaaaaaaaaaaaaa' as PostId
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    identity.current = 'first'
    emit.mockClear()
    let accept!: (value: { voted: boolean; voteCount: number }) => void
    submit.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = resolve
        })
    )
    for (const version of [1, 2])
      client.setQueryData(widgetQueryKeys.votedPosts.bySession(version), new Set<string>())
    const { result, rerender, unmount } = renderHook(
      (version: number) => useWidgetVote({ postId, voteCount: 4, sessionVersion: version }),
      {
        initialProps: 1,
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      }
    )
    try {
      act(() => result.current.handleVote())
      await waitFor(() => expect(result.current.voteCount).toBe(5))
      identity.current = change === 'logout' ? '' : 'second'
      rerender(2)
      await act(async () => accept({ voted: true, voteCount: 5 }))
      await waitFor(() => expect(result.current.isPending).toBe(false))
      expect(result.current.hasVoted).toBe(false)
      expect(result.current.voteCount).toBe(4)
      expect(emit).not.toHaveBeenCalled()
    } finally {
      unmount()
      client.clear()
    }
  })

  it('shows the stored vote when a block refuses the click', async () => {
    const postId = 'post_aaaaaaaaaaaaaaaaaaaaaaaaaa' as PostId
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    identity.current = 'first'
    emit.mockClear()
    // Another tab voted before the block landed.
    votedIds.current = [postId]
    fetchDetail.mockResolvedValueOnce({ voteCount: 6 })
    submit.mockRejectedValueOnce(Object.assign(new Error('Blocked'), { code: 'BLOCKED' }))
    client.setQueryData(widgetQueryKeys.votedPosts.bySession(1), new Set<string>())
    const { result, unmount } = renderHook(
      () => useWidgetVote({ postId, voteCount: 4, sessionVersion: 1 }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      }
    )
    try {
      act(() => result.current.handleVote())
      await waitFor(() => expect(result.current.isPending).toBe(false))
      expect(result.current.hasVoted).toBe(true)
      expect(result.current.voteCount).toBe(6)
      expect(emit).not.toHaveBeenCalled()
    } finally {
      votedIds.current = []
      unmount()
      client.clear()
    }
  })
})
