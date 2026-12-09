// @vitest-environment happy-dom
/**
 * The Change status dialog every admin status change goes through (the post
 * modal's status picker, the roadmap modal's, and a roadmap move's "Add
 * comment"). It reads how many people the change would email when it opens,
 * ticks "Notify N followers" on every open, and sends the comment and the
 * notify choice with the change. The server functions are faked at
 * the module boundary, so these tests see exactly what the dialog would send.
 * The dialog's content loads lazily, so each test waits for it.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import type { PostId, PostStatusId } from '@quackback/ids'
import type { PostStatusEntity } from '@/lib/shared/db-types'

afterEach(cleanup)

const changePostStatusFn = vi.fn()
const statusEmailFollowerSummaryFn = vi.fn()
vi.mock('@/lib/server/functions/posts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/posts')>()),
  changePostStatusFn: (...args: unknown[]) => changePostStatusFn(...args),
  statusEmailFollowerSummaryFn: (...args: unknown[]) => statusEmailFollowerSummaryFn(...args),
}))

const { ChangeStatusDialog } = await import('../change-status-dialog')

// The content's chunk, transformed once up front so the first test's lazy
// load does not race its own timeout on a busy machine.
beforeAll(async () => {
  await import('../change-status-dialog-content')
}, 60_000)

const PLANNED = 'post_status_planned' as PostStatusId
const PROGRESS = 'post_status_progress' as PostStatusId

const STATUSES = [
  { id: 'post_status_open', name: 'Open', slug: 'open', color: '#6b7280' },
  { id: PLANNED, name: 'Planned', slug: 'planned', color: '#3b82f6' },
  { id: PROGRESS, name: 'In Progress', slug: 'in_progress', color: '#f59e0b' },
  { id: 'post_status_complete', name: 'Complete', slug: 'complete', color: '#22c55e' },
] as unknown as PostStatusEntity[]

type DialogPost = { id: PostId; title: string; statusId: PostStatusId | null }

const P1: DialogPost = { id: 'post_p1' as PostId, title: 'Dark mode', statusId: PLANNED }

/** The people each post's status email would reach, as the server answers. */
let followers: Record<string, string[]>
/** n distinct people following one post. */
const people = (postId: string, n: number) => Array.from({ length: n }, (_, i) => `${postId}-${i}`)

beforeEach(() => {
  vi.clearAllMocks()
  followers = {}
  statusEmailFollowerSummaryFn.mockImplementation(
    async ({ data }: { data: { postIds: string[] } }) => {
      const all = data.postIds.flatMap((id) => followers[id] ?? [])
      return { people: new Set(all).size, emails: all.length }
    }
  )
  changePostStatusFn.mockResolvedValue({ enteredComplete: false })
})

function ui(props: {
  open: boolean
  post: DialogPost
  statusId: PostStatusId
  onOpenChange?: (open: boolean) => void
  onDone?: (sent: { comment: boolean; notifySubscribers: boolean }) => void
  client: QueryClient
}) {
  const { client, ...rest } = props
  return (
    <QueryClientProvider client={client}>
      <IntlProvider locale="en">
        <ChangeStatusDialog
          statuses={STATUSES}
          onOpenChange={props.onOpenChange ?? (() => {})}
          {...rest}
        />
      </IntlProvider>
    </QueryClientProvider>
  )
}

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

/** Render, then wait for the lazily loaded content. */
async function show(element: React.ReactElement) {
  const result = render(element)
  await screen.findByLabelText('Comment (optional)', undefined, { timeout: 15_000 })
  return result
}

function theDialog() {
  return screen.getByRole('dialog', { name: /change/i })
}

describe('ChangeStatusDialog, one post', () => {
  it('shows the move between the two statuses and asks the server for the follower count', async () => {
    followers[P1.id] = people(P1.id, 3)
    await show(ui({ open: true, post: P1, statusId: PROGRESS, client: newClient() }))

    const dialog = theDialog()
    expect(within(dialog).getByRole('heading', { name: 'Change status' })).toBeInTheDocument()
    expect(within(dialog).getByText('Planned')).toBeInTheDocument()
    expect(within(dialog).getByText('In Progress')).toBeInTheDocument()

    const box = await within(dialog).findByRole('checkbox', { name: 'Notify 3 followers' })
    expect(box).toBeChecked()
    expect(statusEmailFollowerSummaryFn).toHaveBeenCalledWith({ data: { postIds: [P1.id] } })
    expect(within(dialog).getByText('Posted on the post as your comment.')).toBeInTheDocument()
  })

  it('ticks "Notify" again every time it opens, even after it was unticked', async () => {
    followers[P1.id] = people(P1.id, 2)
    const client = newClient()
    const { rerender } = await show(ui({ open: true, post: P1, statusId: PROGRESS, client }))

    const box = await screen.findByRole('checkbox', { name: 'Notify 2 followers' })
    await userEvent.click(box)
    expect(box).not.toBeChecked()

    rerender(ui({ open: false, post: P1, statusId: PROGRESS, client }))
    rerender(ui({ open: true, post: P1, statusId: PROGRESS, client }))

    expect(await screen.findByRole('checkbox', { name: 'Notify 2 followers' })).toBeChecked()
    // The count is read again on each open, never from an earlier answer.
    expect(statusEmailFollowerSummaryFn).toHaveBeenCalledTimes(2)
  })

  it('with no followers hides the checkbox and says so quietly', async () => {
    await show(ui({ open: true, post: P1, statusId: PROGRESS, client: newClient() }))

    expect(await screen.findByText('No followers to notify')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('unticked with a comment still posts the comment, and tells nobody', async () => {
    followers[P1.id] = people(P1.id, 4)
    const onOpenChange = vi.fn()
    await show(ui({ open: true, post: P1, statusId: PROGRESS, onOpenChange, client: newClient() }))

    await userEvent.type(screen.getByLabelText('Comment (optional)'), 'Starting next sprint')
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Notify 4 followers' }))
    await userEvent.click(screen.getByRole('button', { name: 'Change status' }))

    await waitFor(() => expect(changePostStatusFn).toHaveBeenCalledTimes(1))
    expect(changePostStatusFn).toHaveBeenCalledWith({
      data: {
        id: P1.id,
        statusId: PROGRESS,
        comment: 'Starting next sprint',
        notifySubscribers: false,
      },
    })
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('ticked without a comment sends notify on and no comment', async () => {
    followers[P1.id] = people(P1.id, 1)
    await show(ui({ open: true, post: P1, statusId: PROGRESS, client: newClient() }))

    expect(await screen.findByRole('checkbox', { name: 'Notify 1 follower' })).toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: 'Change status' }))

    await waitFor(() => expect(changePostStatusFn).toHaveBeenCalledTimes(1))
    expect(changePostStatusFn).toHaveBeenCalledWith({
      data: { id: P1.id, statusId: PROGRESS, notifySubscribers: true },
    })
  })

  it('Enter in the comment adds a line and does not change the status', async () => {
    followers[P1.id] = people(P1.id, 1)
    await show(ui({ open: true, post: P1, statusId: PROGRESS, client: newClient() }))

    const comment = screen.getByLabelText('Comment (optional)')
    await userEvent.type(comment, 'First line{Enter}Second line')
    expect(comment).toHaveValue('First line\nSecond line')
    expect(changePostStatusFn).not.toHaveBeenCalled()
  })

  it('Escape from the comment cancels without changing anything', async () => {
    followers[P1.id] = people(P1.id, 1)
    const onOpenChange = vi.fn()
    await show(ui({ open: true, post: P1, statusId: PROGRESS, onOpenChange, client: newClient() }))

    await userEvent.type(screen.getByLabelText('Comment (optional)'), 'Half a thought')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(changePostStatusFn).not.toHaveBeenCalled()
  })

  it('cannot be dismissed while the change is in flight', async () => {
    followers[P1.id] = people(P1.id, 1)
    let finish: () => void = () => {}
    changePostStatusFn.mockImplementation(
      () => new Promise((resolve) => (finish = () => resolve({ enteredComplete: false })))
    )
    const onOpenChange = vi.fn()
    await show(ui({ open: true, post: P1, statusId: PROGRESS, onOpenChange, client: newClient() }))

    await userEvent.click(screen.getByRole('button', { name: 'Change status' }))
    await waitFor(() => expect(changePostStatusFn).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled())
    await userEvent.keyboard('{Escape}')
    expect(onOpenChange).not.toHaveBeenCalled()

    finish()
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('keeps showing the move it opened with while the change lands', async () => {
    followers[P1.id] = people(P1.id, 1)
    const client = newClient()
    const { rerender } = await show(ui({ open: true, post: P1, statusId: PROGRESS, client }))
    await screen.findByRole('checkbox', { name: 'Notify 1 follower' })

    // The change moves the post's status in the cache before the dialog has gone.
    rerender(ui({ open: true, post: { ...P1, statusId: PROGRESS }, statusId: PROGRESS, client }))
    expect(within(theDialog()).getByText('Planned')).toBeInTheDocument()
    expect(within(theDialog()).getByRole('button', { name: 'Change status' })).toBeEnabled()
  })

  it('Cancel closes without changing anything', async () => {
    followers[P1.id] = people(P1.id, 1)
    const onOpenChange = vi.fn()
    await show(ui({ open: true, post: P1, statusId: PROGRESS, onOpenChange, client: newClient() }))

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(changePostStatusFn).not.toHaveBeenCalled()
  })

  it('for a post already at the status asks no count and changes nothing', async () => {
    await show(ui({ open: true, post: P1, statusId: PLANNED, client: newClient() }))

    const confirm = within(theDialog()).getByRole('button', { name: 'Change status' })
    expect(confirm).toBeDisabled()
    expect(statusEmailFollowerSummaryFn).not.toHaveBeenCalled()
    expect(changePostStatusFn).not.toHaveBeenCalled()
  })

  it('shows a refused count and does not change anything', async () => {
    statusEmailFollowerSummaryFn.mockRejectedValue(new Error('Post not found'))
    await show(ui({ open: true, post: P1, statusId: PROGRESS, client: newClient() }))

    expect(await within(theDialog()).findByRole('alert')).toHaveTextContent('Post not found')
    const confirm = within(theDialog()).getByRole('button', { name: 'Change status' })
    expect(confirm).toBeDisabled()
    await userEvent.click(confirm)
    expect(changePostStatusFn).not.toHaveBeenCalled()
  })

  it('tells the caller what the change carried once it went through', async () => {
    followers[P1.id] = people(P1.id, 2)
    const onDone = vi.fn()
    await show(ui({ open: true, post: P1, statusId: PROGRESS, onDone, client: newClient() }))

    await userEvent.type(screen.getByLabelText('Comment (optional)'), 'Shipping soon')
    await userEvent.click(screen.getByRole('button', { name: 'Change status' }))

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith({ comment: true, notifySubscribers: true })
    )
  })

  it('keeps the dialog open with an error when the change fails', async () => {
    followers[P1.id] = people(P1.id, 1)
    changePostStatusFn.mockRejectedValue(new Error('boom'))
    const onOpenChange = vi.fn()
    const onDone = vi.fn()
    await show(
      ui({ open: true, post: P1, statusId: PROGRESS, onOpenChange, onDone, client: newClient() })
    )

    await screen.findByRole('checkbox', { name: 'Notify 1 follower' })
    await userEvent.click(screen.getByRole('button', { name: 'Change status' }))

    expect(await within(theDialog()).findByRole('alert')).toHaveTextContent(
      'Could not change the status. Try again.'
    )
    expect(onDone).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })
})
