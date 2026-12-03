// @vitest-environment happy-dom
/**
 * The roadmap drag's toast closes on Add comment only once the dialog opened;
 * when it could not (the notice already went out, or the hold could not be
 * paused) the toast stays, with Don't notify and Undo still there.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const dismissed = vi.hoisted(() => [] as string[])
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    dismiss: (id: string) => dismissed.push(id),
    custom: vi.fn(),
  }),
}))

const { HeldStatusToast } = await import('../held-status-toast')

function show(onAddComment: () => Promise<boolean>) {
  render(
    <HeldStatusToast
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
