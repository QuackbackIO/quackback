// @vitest-environment happy-dom
/**
 * A teammate's status change from the portal post page holds its followers'
 * notice: the toast offers Undo (a held move back, which takes the hold over
 * so followers hear nothing) and Don't notify (cancels the held notice by its
 * token).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PostId, PostStatusId } from '@quackback/ids'
import { PortalPermissionsProvider } from '@/lib/client/hooks/use-portal-permissions'
import { PERMISSIONS } from '@/lib/shared/permissions'

const calls = vi.hoisted(() => ({
  refuseUndo: false,
  change: [] as Array<Record<string, unknown>>,
  cancel: [] as Array<Record<string, unknown>>,
}))
vi.mock('@/lib/server/functions/posts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/posts')>()),
  changePostStatusFn: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    calls.change.push(data)
    if (data.undo && calls.refuseUndo) {
      throw Object.assign(new Error('This post has moved on since'), { code: 'STATUS_MOVED_ON' })
    }
    return {
      id: data.id,
      statusId: data.statusId,
      enteredComplete: false,
      newStatus: 'Planned',
      heldNotice: data.holdNotice
        ? { token: 'tok-1', followers: 2, notifyAt: new Date().toISOString() }
        : null,
    }
  }),
}))
vi.mock('@/lib/server/functions/post-status-hold', () => ({
  cancelHeldStatusNoticeFn: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    calls.cancel.push(data)
    return { cancelled: true }
  }),
}))

interface ToastOpts {
  description?: string
  action?: { label: string; onClick: () => void }
  cancel?: { label: string; onClick: () => void }
}
const toasts = vi.hoisted(() => [] as Array<{ message: string; opts?: ToastOpts }>)
const errors = vi.hoisted(() => [] as string[])
vi.mock('sonner', () => {
  const toast = Object.assign(
    (message: string, opts?: ToastOpts) => {
      toasts.push({ message, opts })
    },
    { error: (message: string) => errors.push(message), success: vi.fn(), dismiss: vi.fn() }
  )
  return { toast }
})

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
}))

const { usePortalTeamPostActions } = await import('../portal-team-post-actions')

const POST = 'post_aaaaaaaaaaaaaaaaaaaaaaaaaa' as PostId
const OPEN = 'post_status_aaaaaaaaaaaaaaaaaaaaaaaaaa' as PostStatusId
const PLANNED = 'post_status_bbbbbbbbbbbbbbbbbbbbbbbbbb' as PostStatusId

function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderHook(
    () =>
      usePortalTeamPostActions({
        postId: POST,
        post: { id: POST, statusId: OPEN } as never,
        boardSlug: 'ideas',
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <IntlProvider locale="en" messages={{}}>
            <PortalPermissionsProvider permissionKeys={[PERMISSIONS.POST_SET_STATUS]}>
              {children}
            </PortalPermissionsProvider>
          </IntlProvider>
        </QueryClientProvider>
      ),
    }
  )
}

describe('portal team status change', () => {
  beforeEach(() => {
    calls.change.length = 0
    calls.cancel.length = 0
    calls.refuseUndo = false
    toasts.length = 0
    errors.length = 0
  })

  it('holds the notice and says how many followers will be told', async () => {
    const { result } = render()
    await act(() => result.current.onStatusChange!(PLANNED))
    await vi.waitFor(() => expect(toasts).toHaveLength(1))

    expect(calls.change).toEqual([{ id: POST, statusId: PLANNED, holdNotice: true }])
    const [shown] = toasts
    expect(shown.message).toBe('Status updated')
    expect(shown.opts?.description).toBe('2 followers will be notified in 30 seconds.')
    expect(shown.opts?.action?.label).toBe('Undo')
    expect(shown.opts?.cancel?.label).toBe("Don't notify")
  })

  it('Undo is a held move back, which takes the hold over', async () => {
    const { result } = render()
    await act(() => result.current.onStatusChange!(PLANNED))
    await vi.waitFor(() => expect(toasts).toHaveLength(1))
    await act(async () => {
      toasts[0].opts!.action!.onClick()
      await vi.waitFor(() => expect(calls.change).toHaveLength(2))
    })

    // It names the status it expects the post to have and the move's notice.
    expect(calls.change[1]).toEqual({
      id: POST,
      statusId: OPEN,
      holdNotice: true,
      undo: { expectedStatusId: PLANNED, token: 'tok-1' },
    })
  })

  it('an Undo the server refuses says the post has moved on', async () => {
    calls.refuseUndo = true
    const { result } = render()
    await act(() => result.current.onStatusChange!(PLANNED))
    await vi.waitFor(() => expect(toasts).toHaveLength(1))
    await act(async () => {
      toasts[0].opts!.action!.onClick()
      await vi.waitFor(() => expect(errors).toEqual(['This post has moved on since']))
    })
  })

  it("Don't notify cancels the held notice by its token", async () => {
    const { result } = render()
    await act(() => result.current.onStatusChange!(PLANNED))
    await vi.waitFor(() => expect(toasts).toHaveLength(1))
    await act(async () => {
      toasts[0].opts!.cancel!.onClick()
      await vi.waitFor(() => expect(calls.cancel).toHaveLength(1))
    })

    expect(calls.cancel).toEqual([{ id: POST, token: 'tok-1' }])
    expect(calls.change).toHaveLength(1)
  })
})
