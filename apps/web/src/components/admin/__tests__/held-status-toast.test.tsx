// @vitest-environment happy-dom
/**
 * The roadmap drag's toast closes on Add comment only once the dialog opened;
 * when it could not (the notice already went out, or the hold could not be
 * paused) the toast stays, with Don't notify and Undo still there.
 */
import type { ReactElement } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createIntl } from 'react-intl'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderInEnglish } from '@/test/english-intl'

const dismissed = vi.hoisted(() => [] as string[])
const custom = vi.hoisted(() => [] as Array<() => ReactElement>)
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    dismiss: (id: string) => dismissed.push(id),
    custom: (body: () => ReactElement) => custom.push(body),
  }),
}))

const { HeldStatusToast, showHeldStatusToast } = await import('../held-status-toast')

function show(onAddComment: () => Promise<boolean>, notifyAt?: string) {
  renderInEnglish(
    <HeldStatusToast
      notifyAt={notifyAt}
      toastId="held-status-post_1"
      postId="post_1"
      statusName="In Progress"
      followers={2}
      onAddComment={onAddComment}
      onDontNotify={async () => true}
      onUndo={() => undefined}
    />
  )
}

beforeEach(() => {
  dismissed.length = 0
  custom.length = 0
})

describe('the drag toast in the page language', () => {
  it("reads in the page's language although the Toaster sits outside the admin IntlProvider", () => {
    const intl = createIntl({
      locale: 'de',
      messages: { 'admin.roadmap.heldStatus.addComment': 'Kommentar hinzufügen' },
    })
    showHeldStatusToast({
      intl,
      postId: 'post_1',
      statusName: 'In Progress',
      followers: 2,
      onAddComment: async () => true,
      onDontNotify: async () => true,
    })
    const [toastBody] = custom
    if (!toastBody) throw new Error('no toast shown')
    // Rendered with no provider around it, as the root Toaster renders it.
    render(toastBody())
    expect(screen.getByRole('button', { name: 'Kommentar hinzufügen' })).toBeInTheDocument()
  })
})

describe('the drag toast and Add comment', () => {
  it('closes once the dialog opened', async () => {
    show(async () => true)
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
    await waitFor(() => expect(dismissed).toEqual(['held-status-post_1']))
  })

  it("stays, with Don't notify and Undo, when the dialog could not open", async () => {
    const onAddComment = vi.fn(async () => false)
    show(onAddComment)
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
    await waitFor(() => expect(onAddComment).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(dismissed).toEqual([])
    expect(screen.getByRole('button', { name: "Don't notify" })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
  })
})

it('counts down from the server deadline and stops at the end of the hold', () => {
  vi.useFakeTimers()
  try {
    show(async () => true, new Date(Date.now() + 12000).toISOString())
    expect(screen.getByText(/in 12 seconds/)).toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(10000)
    })
    expect(screen.getByText(/in 2 seconds/)).toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(screen.getByText('Notification hold ended.')).toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})
