// @vitest-environment happy-dom
/**
 * GH #464 (same class): toggling a comment reaction can be a first-time
 * visitor's first write, so the widget must establish a session before
 * calling the reaction server fn — which requireAuth()s — or the request goes
 * out with no Bearer and is rejected silently.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import type { PostCommentId } from '@quackback/ids'
import type { PublicCommentView } from '@/lib/client/queries/portal-detail'

const session = { token: null as string | null, version: 0 }
const calls: string[] = []

const ensureSessionThen = vi.fn(async (cb: () => void | Promise<void>) => {
  calls.push('ensureSession')
  if (!session.token) {
    session.token = 'anon-minted'
    session.version += 1
  }
  await cb()
})

vi.mock('../widget-auth-provider', () => ({
  useWidgetAuth: () => ({ ensureSessionThen, getSessionVersion: () => session.version }),
}))
vi.mock('@/lib/client/widget-auth', () => ({
  getWidgetAuthHeaders: () => (session.token ? { Authorization: `Bearer ${session.token}` } : {}),
}))

const addReactionFn = vi.fn(async () => {
  calls.push('addReaction')
  return { added: true, reactions: [{ emoji: '👍', count: 2, hasReacted: true, reactors: [] }] }
})
vi.mock('@/lib/server/functions/widget/comments', () => ({
  widgetAddReactionFn: (...args: unknown[]) => addReactionFn(...(args as [])),
  widgetRemoveReactionFn: vi.fn(),
}))
vi.mock('@/components/ui/rich-text-editor', () => ({ RichTextEditor: () => null }))
vi.mock('@/components/public/comment-content', () => ({
  CommentContent: ({ content }: { content: string }) => <p>{content}</p>,
}))

import { widgetQueryKeys } from '@/lib/client/hooks/use-widget-vote'
import { WidgetCommentList } from '../widget-comment-list'

let queryClient: QueryClient
function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en" messages={{}}>
        {children}
      </IntlProvider>
    </QueryClientProvider>
  )
}

const comment: PublicCommentView = {
  id: 'pcm_1' as PostCommentId,
  content: 'Nice idea',
  contentJson: null,
  authorName: 'Ada',
  principalId: 'prn_ada',
  createdAt: '2026-07-30T10:00:00Z',
  deletedAt: null,
  isRemovedByTeam: false,
  parentId: null,
  isTeamMember: false,
  isEdited: false,
  avatarUrl: null,
  replies: [],
  reactions: [{ emoji: '👍', count: 1, hasReacted: false, reactors: [] }],
}

describe('WidgetCommentList — reaction session guard (GH #464)', () => {
  beforeEach(() => {
    session.token = null
    session.version = 0
    calls.length = 0
    ensureSessionThen.mockClear()
    addReactionFn.mockClear()
    queryClient = new QueryClient()
  })

  it('mints a session before firing the reaction and sends the Bearer', async () => {
    render(<WidgetCommentList postId="post_1" comments={[comment]} pinnedCommentId={null} />, {
      wrapper,
    })

    fireEvent.click(screen.getByTestId('reaction-badge'))

    await waitFor(() => expect(addReactionFn).toHaveBeenCalledTimes(1))
    expect(calls).toEqual(['ensureSession', 'addReaction'])
    expect(addReactionFn).toHaveBeenCalledWith({
      data: { commentId: 'pcm_1', emoji: '👍' },
      headers: { Authorization: 'Bearer anon-minted' },
    })
    // Server result replaces the optimistic state.
    await waitFor(() => expect(screen.getByTestId('reaction-badge').textContent).toContain('2'))
  })

  it('refetches the post detail when the reaction minted the session (re-key race)', async () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    render(<WidgetCommentList postId="post_1" comments={[comment]} pinnedCommentId={null} />, {
      wrapper,
    })

    fireEvent.click(screen.getByTestId('reaction-badge'))

    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['widget', 'post', 'post_1'] })
    )
  })

  it.each([false, true])(
    'keeps a saved reaction when an older read arrives last (returning visitor = %s)',
    async (returning) => {
      if (returning) {
        session.token = 'anon-existing'
        session.version = 1
      }
      const key = widgetQueryKeys.postDetail.byId('post_1', 1)
      const early = Promise.withResolvers<PublicCommentView>()
      const saved = {
        ...comment,
        reactions: [{ emoji: '👍', count: 2, hasReacted: true, reactors: [] }],
      }
      const read = vi
        .fn<() => Promise<PublicCommentView>>()
        .mockReturnValueOnce(early.promise)
        .mockResolvedValue(saved)
      // The first write changes the detail key. The old discussion stays
      // visible, and another reaction can arrive while the read is pending.
      function Thread() {
        const { data } = useQuery<PublicCommentView>({
          queryKey: key,
          queryFn: read,
          placeholderData: comment,
          staleTime: 30_000,
        })
        return (
          <WidgetCommentList postId="post_1" comments={[data ?? comment]} pinnedCommentId={null} />
        )
      }
      render(<Thread />, { wrapper })
      const chip = screen.getByTestId('reaction-badge')
      expect(read).toHaveBeenCalledTimes(1)
      fireEvent.click(chip)
      await waitFor(() => expect(chip.getAttribute('aria-pressed')).toBe('true'))

      await act(async () => early.resolve({ ...comment, reactions: [...comment.reactions] }))
      await waitFor(() => expect(queryClient.getQueryData(key)).toEqual(saved))
      expect(chip.getAttribute('aria-pressed')).toBe('true')
      expect(chip.textContent).toContain('2')
      expect(addReactionFn).toHaveBeenCalledTimes(1)
    }
  )

  it('shows the saved choice immediately when a cached post is reopened', async () => {
    session.token = 'anon-existing'
    const key = widgetQueryKeys.postDetail.byId('post_1', 0)
    const other = widgetQueryKeys.postDetail.byId('post_1', 1)
    const root = {
      ...comment,
      id: 'pcm_root' as PostCommentId,
      reactions: [],
      replies: [{ ...comment, parentId: 'pcm_root' as PostCommentId }],
    }
    const page = { comments: [root], commentsNextCursor: 'more', commentsHasMore: true }
    queryClient.setQueryData(key, page, { updatedAt: 12345 })
    queryClient.setQueryData(other, page)
    function cachedThread() {
      const saved = queryClient.getQueryData<typeof page>(key)
      return render(
        <WidgetCommentList
          postId="post_1"
          comments={saved?.comments ?? []}
          pinnedCommentId={null}
        />,
        { wrapper }
      )
    }
    const first = cachedThread()
    fireEvent.click(screen.getByTestId('reaction-badge'))
    await waitFor(() =>
      expect(screen.getByTestId('reaction-badge').getAttribute('aria-pressed')).toBe('true')
    )
    first.unmount()
    cachedThread()
    const reopened = screen.getByTestId('reaction-badge')
    expect(reopened.textContent).toContain('2')
    expect(reopened.getAttribute('aria-pressed')).toBe('true')
    expect(queryClient.getQueryState(key)?.dataUpdatedAt).toBe(12345)
    expect(queryClient.getQueryData(key)).toMatchObject({
      commentsNextCursor: 'more',
      commentsHasMore: true,
    })
    expect(queryClient.getQueryData(other)).toEqual(page)
    expect(addReactionFn).toHaveBeenCalledTimes(1)
  })

  it.each(['invalidated', 'refreshing'])(
    'preserves a %s discussion until it refreshes',
    async (state) => {
      session.token = 'anon-existing'
      const key = widgetQueryKeys.postDetail.byId('post_1', 0)
      const page = { comments: [comment] }
      queryClient.setQueryData(key, page)
      const pending = Promise.withResolvers<typeof page>()
      if (state === 'invalidated') {
        await queryClient.invalidateQueries({ queryKey: key })
      }
      const refresh =
        state === 'refreshing'
          ? queryClient.fetchQuery({ queryKey: key, queryFn: () => pending.promise })
          : undefined
      try {
        render(<WidgetCommentList postId="post_1" comments={[comment]} pinnedCommentId={null} />, {
          wrapper,
        })
        fireEvent.click(screen.getByTestId('reaction-badge'))
        await waitFor(() =>
          expect(screen.getByTestId('reaction-badge').getAttribute('aria-pressed')).toBe('true')
        )
        expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true)
        expect(queryClient.getQueryData(key)).toEqual(page)
      } finally {
        pending.resolve(page)
        await refresh
      }
    }
  )

  it('does not refetch when the current visitor has no pending detail read', async () => {
    session.token = 'anon-existing'
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    render(<WidgetCommentList postId="post_1" comments={[comment]} pinnedCommentId={null} />, {
      wrapper,
    })

    fireEvent.click(screen.getByTestId('reaction-badge'))

    await waitFor(() => expect(addReactionFn).toHaveBeenCalledTimes(1))
    expect(addReactionFn).toHaveBeenCalledWith({
      data: { commentId: 'pcm_1', emoji: '👍' },
      headers: { Authorization: 'Bearer anon-existing' },
    })
    await waitFor(() => expect(screen.getByTestId('reaction-badge').textContent).toContain('2'))
    expect(invalidate).not.toHaveBeenCalled()
  })
})
