// @vitest-environment happy-dom
/**
 * "Add comment" on a roadmap drag's toast stops the held notice's clock
 * before the dialog opens, and releases it exactly when no comment replaces
 * it: confirmed without a comment, or closed without confirming.
 */
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PostId, PostStatusId } from '@quackback/ids'
import { EnglishIntl } from '@/test/english-intl'

const pauses = vi.hoisted(() => ({
  calls: [] as Array<{ id: string; token: string; paused: boolean }>,
  waiting: true,
  fail: false,
}))
vi.mock('@/lib/server/functions/post-status-hold', () => ({
  pauseHeldStatusNoticeFn: vi.fn(
    async ({ data }: { data: { id: string; token: string; paused: boolean } }) => {
      pauses.calls.push(data)
      if (pauses.fail) throw new Error('network down')
      return { waiting: pauses.waiting }
    }
  ),
}))
const shown = vi.hoisted(() => [] as string[])
vi.mock('sonner', () => ({
  toast: Object.assign((m: string) => shown.push(m), { error: (m: string) => shown.push(m) }),
}))
vi.mock('@/lib/client/error-notice', () => ({
  toastError: (_err: unknown, fallback: string) => shown.push(fallback),
}))

const { useHeldNoticeAddComment } = await import('../use-held-notice-add-comment')

const POST = { id: 'post_aaaaaaaaaaaaaaaaaaaaaaaaaa' as PostId, title: 'Idea', statusId: null }
const TO = 'post_status_bbbbbbbbbbbbbbbbbbbbbbbbbb' as PostStatusId

beforeEach(() => {
  pauses.calls.length = 0
  pauses.waiting = true
  pauses.fail = false
  shown.length = 0
})

async function opened() {
  const hook = renderHook(() => useHeldNoticeAddComment(), { wrapper: EnglishIntl })
  await act(() => hook.result.current.open(POST, TO, 'tok'))
  return hook
}

describe('Add comment on a held status change', () => {
  it('stops the clock before the dialog opens', async () => {
    const { result } = await opened()
    expect(pauses.calls).toEqual([{ id: POST.id, token: 'tok', paused: true }])
    expect(result.current.state?.open).toBe(true)
  })

  it('does not open when the notice has already gone out, and says so', async () => {
    pauses.waiting = false
    const { result } = await opened()
    expect(result.current.state).toBeNull()
    expect(shown).toEqual(['Followers have already been notified. Add your comment on the post.'])
  })

  it('does not open when the pause fails', async () => {
    pauses.fail = true
    const { result } = await opened()
    expect(result.current.state).toBeNull()
    expect(shown).toEqual(["Couldn't hold the notification. Try again."])
  })

  it('confirmed without a comment: the paused notice goes out now, once', async () => {
    const { result } = await opened()
    act(() => {
      result.current.onDone({ comment: false, notifySubscribers: true })
      result.current.onOpenChange(false)
    })
    await vi.waitFor(() =>
      expect(pauses.calls.slice(1)).toEqual([{ id: POST.id, token: 'tok', paused: false }])
    )
  })

  it('confirmed with a comment: nothing is released (the comment replaced the notice)', async () => {
    const { result } = await opened()
    act(() => {
      result.current.onDone({ comment: true, notifySubscribers: true })
      result.current.onOpenChange(false)
    })
    // Give a stray release time to land before saying there was none.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(pauses.calls.slice(1)).toEqual([])
  })

  it('closed without confirming: the paused notice goes out now', async () => {
    const { result } = await opened()
    act(() => result.current.onOpenChange(false))
    await vi.waitFor(() =>
      expect(pauses.calls.slice(1)).toEqual([{ id: POST.id, token: 'tok', paused: false }])
    )
  })
})
