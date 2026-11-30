// @vitest-environment happy-dom
/**
 * The Change status dialog every admin status change goes through (the post
 * modal's status picker, the roadmap modal's, and the inbox bulk bar). It reads
 * how many people a change would email when it opens (one batched request),
 * ticks "Notify N followers" on every open, and sends the comment and the
 * notify choice with each post's change. The server functions are faked at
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
const bulkChangePostStatusFn = vi.fn()
const statusEmailFollowerSummaryFn = vi.fn()
vi.mock('@/lib/server/functions/posts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/posts')>()),
  changePostStatusFn: (...args: unknown[]) => changePostStatusFn(...args),
  statusEmailFollowerSummaryFn: (...args: unknown[]) => statusEmailFollowerSummaryFn(...args),
}))

vi.mock('@/lib/server/functions/post-status-bulk', () => ({
  bulkChangePostStatusFn: (...args: unknown[]) => bulkChangePostStatusFn(...args),
}))

const { ChangeStatusDialog } = await import('../change-status-dialog')

// The content's chunk, transformed once up front so the first test's lazy
// load does not race its own timeout on a busy machine.
beforeAll(async () => {
  await import('../change-status-dialog-content')
}, 60_000)

const OPEN = 'post_status_open' as PostStatusId
const PLANNED = 'post_status_planned' as PostStatusId
const PROGRESS = 'post_status_progress' as PostStatusId
const COMPLETE = 'post_status_complete' as PostStatusId

const STATUSES = [
  { id: OPEN, name: 'Open', slug: 'open', color: '#6b7280' },
  { id: PLANNED, name: 'Planned', slug: 'planned', color: '#3b82f6' },
  { id: PROGRESS, name: 'In Progress', slug: 'in_progress', color: '#f59e0b' },
  { id: COMPLETE, name: 'Complete', slug: 'complete', color: '#22c55e' },
] as unknown as PostStatusEntity[]

type DialogPost = { id: PostId; title: string; statusId: PostStatusId | null }

const P1: DialogPost = { id: 'post_p1' as PostId, title: 'Dark mode', statusId: PLANNED }
const P2: DialogPost = { id: 'post_p2' as PostId, title: 'Export to CSV', statusId: OPEN }
const P3: DialogPost = { id: 'post_p3' as PostId, title: 'SSO login', statusId: PLANNED }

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
  bulkChangePostStatusFn.mockImplementation(async ({ data }: { data: { postIds: string[] } }) => ({
    succeeded: data.postIds,
    failed: [],
  }))
})

function ui(props: {
  open: boolean
  posts: DialogPost[]
  statusId: PostStatusId
  onOpenChange?: (open: boolean) => void
  onDone?: (summary: unknown) => void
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
    await show(ui({ open: true, posts: [P1], statusId: PROGRESS, client: newClient() }))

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
    const { rerender } = await show(ui({ open: true, posts: [P1], statusId: PROGRESS, client }))

    const box = await screen.findByRole('checkbox', { name: 'Notify 2 followers' })
    await userEvent.click(box)
    expect(box).not.toBeChecked()

    rerender(ui({ open: false, posts: [P1], statusId: PROGRESS, client }))
    rerender(ui({ open: true, posts: [P1], statusId: PROGRESS, client }))

    expect(await screen.findByRole('checkbox', { name: 'Notify 2 followers' })).toBeChecked()
    // The count is read again on each open, never from an earlier answer.
    expect(statusEmailFollowerSummaryFn).toHaveBeenCalledTimes(2)
  })

  it('with no followers hides the checkbox and says so quietly', async () => {
    await show(ui({ open: true, posts: [P1], statusId: PROGRESS, client: newClient() }))

    expect(await screen.findByText('No followers to notify')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('unticked with a comment still posts the comment, and tells nobody', async () => {
    followers[P1.id] = people(P1.id, 4)
    const onOpenChange = vi.fn()
    await show(
      ui({ open: true, posts: [P1], statusId: PROGRESS, onOpenChange, client: newClient() })
    )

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
    await show(ui({ open: true, posts: [P1], statusId: PROGRESS, client: newClient() }))

    expect(await screen.findByRole('checkbox', { name: 'Notify 1 follower' })).toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: 'Change status' }))

    await waitFor(() => expect(changePostStatusFn).toHaveBeenCalledTimes(1))
    expect(changePostStatusFn).toHaveBeenCalledWith({
      data: { id: P1.id, statusId: PROGRESS, notifySubscribers: true },
    })
  })

  it('Enter in the comment adds a line and does not change the status', async () => {
    followers[P1.id] = people(P1.id, 1)
    await show(ui({ open: true, posts: [P1], statusId: PROGRESS, client: newClient() }))

    const comment = screen.getByLabelText('Comment (optional)')
    await userEvent.type(comment, 'First line{Enter}Second line')
    expect(comment).toHaveValue('First line\nSecond line')
    expect(changePostStatusFn).not.toHaveBeenCalled()
  })

  it('Escape from the comment cancels without changing anything', async () => {
    followers[P1.id] = people(P1.id, 1)
    const onOpenChange = vi.fn()
    await show(
      ui({ open: true, posts: [P1], statusId: PROGRESS, onOpenChange, client: newClient() })
    )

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
    await show(
      ui({ open: true, posts: [P1], statusId: PROGRESS, onOpenChange, client: newClient() })
    )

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
    const { rerender } = await show(ui({ open: true, posts: [P1], statusId: PROGRESS, client }))
    await screen.findByRole('checkbox', { name: 'Notify 1 follower' })

    // The change moves the post's status in the cache before the dialog has gone.
    rerender(ui({ open: true, posts: [{ ...P1, statusId: PROGRESS }], statusId: PROGRESS, client }))
    expect(within(theDialog()).getByText('Planned')).toBeInTheDocument()
    expect(within(theDialog()).getByRole('button', { name: 'Change status' })).toBeEnabled()
  })

  it('Cancel closes without changing anything', async () => {
    followers[P1.id] = people(P1.id, 1)
    const onOpenChange = vi.fn()
    await show(
      ui({ open: true, posts: [P1], statusId: PROGRESS, onOpenChange, client: newClient() })
    )

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(changePostStatusFn).not.toHaveBeenCalled()
  })
})

describe('ChangeStatusDialog, many posts', () => {
  it('names the count, says the statuses are mixed, and counts each person once', async () => {
    // Ann follows posts 1 and 3: five emails, four people.
    followers[P1.id] = ['ann', 'bo']
    followers[P3.id] = ['ann', 'cy', 'di']
    await show(ui({ open: true, posts: [P1, P2, P3], statusId: COMPLETE, client: newClient() }))

    const dialog = theDialog()
    expect(
      within(dialog).getByRole('heading', { name: 'Change status of 3 posts' })
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Mixed statuses')).toBeInTheDocument()
    expect(within(dialog).getByText('Complete')).toBeInTheDocument()
    expect(
      await within(dialog).findByRole('checkbox', { name: 'Notify 4 followers' })
    ).toBeChecked()
    expect(within(dialog).getByText(/one email .* per post they follow/i)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Change 3 posts' })).toBeInTheDocument()
    // One request for the whole selection.
    expect(statusEmailFollowerSummaryFn).toHaveBeenCalledTimes(1)
    expect(statusEmailFollowerSummaryFn).toHaveBeenCalledWith({
      data: { postIds: [P1.id, P2.id, P3.id] },
    })
  })

  it('shows the one shared status when every post has it', async () => {
    followers[P1.id] = people(P1.id, 1)
    followers[P3.id] = people(P3.id, 1)
    await show(ui({ open: true, posts: [P1, P3], statusId: COMPLETE, client: newClient() }))

    expect(await screen.findByRole('checkbox', { name: 'Notify 2 followers' })).toBeChecked()
    expect(screen.queryByText('Mixed statuses')).toBeNull()
    expect(within(theDialog()).getByText('Planned')).toBeInTheDocument()
  })

  it('adds the one comment to each post, with the notify choice', async () => {
    for (const p of [P1, P2, P3]) followers[p.id] = people(p.id, 1)
    const onDone = vi.fn()
    await show(
      ui({ open: true, posts: [P1, P2, P3], statusId: COMPLETE, onDone, client: newClient() })
    )

    await userEvent.type(screen.getByLabelText('Comment (optional)'), 'Shipped in 2.4')
    await screen.findByRole('checkbox', { name: 'Notify 3 followers' })
    await userEvent.click(screen.getByRole('button', { name: 'Change 3 posts' }))

    // One request for the whole selection, never one per post.
    await waitFor(() => expect(bulkChangePostStatusFn).toHaveBeenCalledTimes(1))
    expect(bulkChangePostStatusFn).toHaveBeenCalledWith({
      data: {
        postIds: [P1.id, P2.id, P3.id],
        statusId: COMPLETE,
        comment: 'Shipped in 2.4',
        notifySubscribers: true,
      },
    })
    expect(changePostStatusFn).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith({ succeeded: [P1.id, P2.id, P3.id], failed: [] })
    )
  })

  it('leaves out posts that already have the new status, from the change and the count', async () => {
    followers[P1.id] = people(P1.id, 2)
    followers[P2.id] = people(P2.id, 3)
    await show(ui({ open: true, posts: [P1, P2], statusId: PLANNED, client: newClient() }))

    // P1 is already Planned: one post changes and only its followers count.
    expect(await screen.findByRole('checkbox', { name: 'Notify 3 followers' })).toBeChecked()
    expect(screen.getByText('1 post is already Planned and stays as it is.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Change 1 post' }))

    await waitFor(() => expect(bulkChangePostStatusFn).toHaveBeenCalledTimes(1))
    expect(bulkChangePostStatusFn).toHaveBeenCalledWith({
      data: { postIds: [P2.id], statusId: PLANNED, notifySubscribers: true },
    })
    expect(statusEmailFollowerSummaryFn).toHaveBeenCalledWith({ data: { postIds: [P2.id] } })
  })

  it('reports which posts failed and keeps the rest changed', async () => {
    for (const p of [P1, P2, P3]) followers[p.id] = people(p.id, 1)
    bulkChangePostStatusFn.mockResolvedValue({
      succeeded: [P1.id, P3.id],
      failed: [{ id: P2.id, reason: 'This post was deleted' }],
    })
    const onOpenChange = vi.fn()
    const onDone = vi.fn()
    const client = newClient()
    const { rerender } = await show(
      ui({ open: true, posts: [P1, P2, P3], statusId: COMPLETE, onOpenChange, onDone, client })
    )

    await screen.findByRole('checkbox', { name: 'Notify 3 followers' })
    await userEvent.click(screen.getByRole('button', { name: 'Change 3 posts' }))

    const dialog = theDialog()
    expect(
      await within(dialog).findByText('Changed 2 of 3 posts. Not changed:')
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Export to CSV')).toBeInTheDocument()
    expect(within(dialog).getByText('This post was deleted')).toBeInTheDocument()
    expect(within(dialog).queryByText('Dark mode')).toBeNull()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    expect(onDone).toHaveBeenCalledWith({
      succeeded: [P1.id, P3.id],
      failed: [{ id: P2.id, reason: 'This post was deleted' }],
    })

    // The inbox drops the changed posts from its selection; the report stays as it was.
    rerender(ui({ open: true, posts: [P2], statusId: COMPLETE, onOpenChange, onDone, client }))
    expect(within(theDialog()).getByText('Changed 2 of 3 posts. Not changed:')).toBeInTheDocument()

    await userEvent.click(within(theDialog()).getByRole('button', { name: 'Close' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('refuses more posts than one change covers, without asking for a count', async () => {
    const many = Array.from({ length: 201 }, (_, i) => ({
      id: `post_m${i}` as PostId,
      title: `Post ${i}`,
      statusId: OPEN,
    }))
    await show(ui({ open: true, posts: many, statusId: COMPLETE, client: newClient() }))

    expect(within(theDialog()).getByText('Select up to 200 posts')).toBeInTheDocument()
    expect(within(theDialog()).getByRole('button', { name: 'Change 201 posts' })).toBeDisabled()
    expect(statusEmailFollowerSummaryFn).not.toHaveBeenCalled()
  })

  it('shows a refused count and does not change anything', async () => {
    statusEmailFollowerSummaryFn.mockRejectedValue(new Error('Select up to 200 posts'))
    await show(ui({ open: true, posts: [P1, P2], statusId: COMPLETE, client: newClient() }))

    expect(await within(theDialog()).findByRole('alert')).toHaveTextContent(
      'Select up to 200 posts'
    )
    const confirm = within(theDialog()).getByRole('button', { name: 'Change 2 posts' })
    expect(confirm).toBeDisabled()
    await userEvent.click(confirm)
    expect(changePostStatusFn).not.toHaveBeenCalled()
    expect(bulkChangePostStatusFn).not.toHaveBeenCalled()
  })

  it('shows the change is running and cannot be dismissed until it ends', async () => {
    for (const p of [P1, P2, P3]) followers[p.id] = people(p.id, 1)
    let finish: () => void = () => {}
    bulkChangePostStatusFn.mockImplementation(
      ({ data }: { data: { postIds: string[] } }) =>
        new Promise((resolve) => (finish = () => resolve({ succeeded: data.postIds, failed: [] })))
    )
    const onOpenChange = vi.fn()
    await show(
      ui({ open: true, posts: [P1, P2, P3], statusId: COMPLETE, onOpenChange, client: newClient() })
    )

    await screen.findByRole('checkbox', { name: 'Notify 3 followers' })
    await userEvent.click(screen.getByRole('button', { name: 'Change 3 posts' }))

    const running = await screen.findByRole('button', { name: 'Changing 3 posts…' })
    expect(running).toBeDisabled()
    expect(running).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByLabelText('Comment (optional)')).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    expect(onOpenChange).not.toHaveBeenCalled()

    finish()
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('a refused request reports every post as not changed', async () => {
    for (const p of [P1, P2]) followers[p.id] = people(p.id, 1)
    bulkChangePostStatusFn.mockRejectedValue(
      Object.assign(new Error('Status with ID x not found'), {
        code: 'STATUS_NOT_FOUND',
        statusCode: 404,
      })
    )
    const onDone = vi.fn()
    await show(ui({ open: true, posts: [P1, P2], statusId: COMPLETE, onDone, client: newClient() }))

    await screen.findByRole('checkbox', { name: 'Notify 2 followers' })
    await userEvent.click(screen.getByRole('button', { name: 'Change 2 posts' }))

    expect(await screen.findByText('Changed 0 of 2 posts. Not changed:')).toBeInTheDocument()
    expect(onDone).toHaveBeenCalledWith({
      succeeded: [],
      failed: [
        { id: P1.id, reason: 'Status with ID x not found' },
        { id: P2.id, reason: 'Status with ID x not found' },
      ],
    })
  })
  it('a lost answer says the change may have gone through, refreshes the list, and offers no retry', async () => {
    for (const p of [P1, P2]) followers[p.id] = people(p.id, 1)
    bulkChangePostStatusFn.mockRejectedValue(new TypeError('Failed to fetch'))
    const onDone = vi.fn()
    const client = newClient()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    await show(ui({ open: true, posts: [P1, P2], statusId: COMPLETE, onDone, client }))

    await screen.findByRole('checkbox', { name: 'Notify 2 followers' })
    await userEvent.click(screen.getByRole('button', { name: 'Change 2 posts' }))

    expect(await screen.findByText(/Couldn't confirm the change/)).toBeInTheDocument()
    expect(screen.queryByText(/Not changed/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Change 2 posts' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument()
    expect(onDone).not.toHaveBeenCalled()
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['inbox', 'list'] }))
  })
})

describe('ChangeStatusDialog, "Notify" unticked with a mention', () => {
  const HINT = 'People you mention still get an email.'

  it('says mentioned people still get an email, only while "Notify" is unticked', async () => {
    followers[P1.id] = people(P1.id, 2)
    await show(ui({ open: true, posts: [P1], statusId: PROGRESS, client: newClient() }))

    await userEvent.type(screen.getByLabelText('Comment (optional)'), 'Thanks @Dana for the spec')
    const box = await screen.findByRole('checkbox', { name: 'Notify 2 followers' })
    expect(screen.queryByText(HINT)).toBeNull()

    await userEvent.click(box)
    expect(screen.getByText(HINT)).toBeInTheDocument()

    await userEvent.click(box)
    expect(screen.queryByText(HINT)).toBeNull()
  })

  it('stays quiet for a comment without a mention, or with only an email address', async () => {
    followers[P1.id] = people(P1.id, 2)
    await show(ui({ open: true, posts: [P1], statusId: PROGRESS, client: newClient() }))

    await userEvent.click(await screen.findByRole('checkbox', { name: 'Notify 2 followers' }))
    await userEvent.type(
      screen.getByLabelText('Comment (optional)'),
      'Write to help@acme.test for access'
    )
    expect(screen.queryByText(HINT)).toBeNull()
  })
})
