// @vitest-environment happy-dom
/**
 * The convert-to-post dialog is mounted, closed, beside every open
 * conversation. Its board picker loads the boards when the dialog opens,
 * not while it sits closed. It offers the conversation's files, unticked,
 * and sends only the ones ticked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import type { ConversationId } from '@quackback/ids'

afterEach(cleanup)

const fetchBoardsFn = vi.fn()
vi.mock('@/lib/server/functions/boards', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/boards')>()),
  fetchBoardsFn: (...args: unknown[]) => fetchBoardsFn(...args),
}))
const findSimilarPostsFn = vi.fn()
vi.mock('@/lib/server/functions/public-posts', () => ({
  findSimilarPostsFn: (...args: unknown[]) => findSimilarPostsFn(...args),
}))
const listConversationFilesForPostFn = vi.fn()
const createPostFromConversationFn = vi.fn()
vi.mock('@/lib/server/functions/conversation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/conversation')>()),
  listConversationFilesForPostFn: (...args: unknown[]) => listConversationFilesForPostFn(...args),
  createPostFromConversationFn: (...args: unknown[]) => createPostFromConversationFn(...args),
}))

const { ConvertToPostDialog } = await import('../convert-to-post-dialog')

const CONVERSATION = 'conversation_01h00000000000000000000000' as ConversationId
const BOARD = {
  id: 'board_01h00000000000000000000000',
  name: 'Ideas',
  slug: 'ideas',
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-01T00:00:00.000Z',
}

function dialog(client: QueryClient, open: boolean) {
  return (
    <QueryClientProvider client={client}>
      <IntlProvider locale="en">
        <ConvertToPostDialog
          conversationId={CONVERSATION}
          defaultTitle="Dark mode"
          defaultContent="Please add dark mode"
          open={open}
          onOpenChange={vi.fn()}
        />
      </IntlProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  listConversationFilesForPostFn.mockResolvedValue([])
  findSimilarPostsFn.mockResolvedValue([])
  createPostFromConversationFn.mockResolvedValue({
    postId: 'post_01h00000000000000000000000',
    created: true,
    boardSlug: 'ideas',
  })
})

const FILES = [
  { fileId: 'file_01h00000000000000000000001', name: 'crash.log', size: 2048, family: 'text' },
  { fileId: 'file_01h00000000000000000000002', name: 'screen.png', size: 1024, family: 'image' },
]

async function submit() {
  const track = screen.getByRole('button', { name: 'Track as feedback' })
  await waitFor(() => expect(track).toBeEnabled())
  fireEvent.click(track)
  await waitFor(() => expect(createPostFromConversationFn).toHaveBeenCalledTimes(1))
  return createPostFromConversationFn.mock.calls[0]![0].data as { fileIds?: string[] }
}

describe('ConvertToPostDialog', () => {
  it('lists the conversation files unticked and sends none by default', async () => {
    fetchBoardsFn.mockResolvedValue([BOARD])
    listConversationFilesForPostFn.mockResolvedValue(FILES)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(dialog(client, true))

    expect(await screen.findByText('crash.log')).toBeInTheDocument()
    expect(screen.getByText('screen.png')).toBeInTheDocument()
    expect(screen.getByText('2 KB')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /crash\.log/ })).toHaveAttribute(
      'aria-checked',
      'false'
    )
    expect(screen.getByRole('checkbox', { name: /screen\.png/ })).toHaveAttribute(
      'aria-checked',
      'false'
    )
    expect(listConversationFilesForPostFn).toHaveBeenCalledWith({
      data: { conversationId: CONVERSATION },
    })
    expect((await submit()).fileIds).toEqual([])
  })

  it('sends the files ticked', async () => {
    fetchBoardsFn.mockResolvedValue([BOARD])
    listConversationFilesForPostFn.mockResolvedValue(FILES)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(dialog(client, true))

    // The file's name is its tick's label.
    fireEvent.click(await screen.findByText('screen.png'))
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: /screen\.png/ })).toHaveAttribute(
        'aria-checked',
        'true'
      )
    )
    expect((await submit()).fileIds).toEqual([FILES[1]!.fileId])
  })

  it('sends only ticked files the conversation still offers', async () => {
    fetchBoardsFn.mockResolvedValue([BOARD])
    listConversationFilesForPostFn.mockResolvedValue(FILES)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(dialog(client, true))

    fireEvent.click(await screen.findByText('crash.log'))
    fireEvent.click(screen.getByText('screen.png'))
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: /screen\.png/ })).toHaveAttribute(
        'aria-checked',
        'true'
      )
    )
    // The message holding screen.png was deleted; the list is fetched again.
    act(() => {
      client.setQueryData(['admin', 'inbox', 'convertFiles', CONVERSATION], [FILES[0]])
    })
    await waitFor(() => expect(screen.queryByText('screen.png')).toBeNull())
    expect((await submit()).fileIds).toEqual([FILES[0]!.fileId])
  })

  it('stops further ticks at the cap', async () => {
    fetchBoardsFn.mockResolvedValue([BOARD])
    const many = Array.from({ length: 11 }, (_, i) => ({
      fileId: `file_01h0000000000000000000${String(i).padStart(4, '0')}`,
      name: `f${i}.txt`,
      size: 10,
      family: 'text',
    }))
    listConversationFilesForPostFn.mockResolvedValue(many)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(dialog(client, true))

    await screen.findByText('f0.txt')
    for (let i = 0; i < 10; i++) {
      fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(`f${i}\\.txt`) }))
    }
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: /f9\.txt/ })).toHaveAttribute(
        'aria-checked',
        'true'
      )
    )
    const last = screen.getByRole('checkbox', { name: /f10\.txt/ })
    expect(last).toBeDisabled()
    // A ticked one can still be unticked, which frees a place.
    fireEvent.click(screen.getByRole('checkbox', { name: /f0\.txt/ }))
    await waitFor(() => expect(last).toBeEnabled())
  })

  it('says files go only on a new post beside the upvote choices', async () => {
    fetchBoardsFn.mockResolvedValue([BOARD])
    listConversationFilesForPostFn.mockResolvedValue(FILES)
    findSimilarPostsFn.mockResolvedValue([
      { id: 'post_01h00000000000000000000009', title: 'Dark theme', voteCount: 3 },
    ])
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(dialog(client, true))

    expect(await screen.findByText('Dark theme')).toBeInTheDocument()
    expect(screen.queryByText('Files are added only to a new post.')).toBeNull()
    fireEvent.click(screen.getByText('crash.log'))
    expect(await screen.findByText('Files are added only to a new post.')).toBeInTheDocument()
  })

  it('shows no file section for a conversation without files', async () => {
    fetchBoardsFn.mockResolvedValue([BOARD])
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(dialog(client, true))
    await waitFor(() => expect(listConversationFilesForPostFn).toHaveBeenCalled())
    expect(await screen.findByRole('button', { name: 'Track as feedback' })).toBeInTheDocument()
    expect(screen.queryByText('Add files to the post')).toBeNull()
    expect(screen.queryAllByRole('checkbox')).toEqual([])
  })

  it('loads the boards when it opens, not while it is closed', async () => {
    fetchBoardsFn.mockResolvedValue([BOARD])
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { rerender } = render(dialog(client, false))

    await new Promise((r) => setTimeout(r, 20))
    expect(fetchBoardsFn).not.toHaveBeenCalled()

    rerender(dialog(client, true))

    await waitFor(() => expect(fetchBoardsFn).toHaveBeenCalledTimes(1))
    // The board's name shows in the picker's trigger once the list loads. Base
    // UI's Select can also render the chosen value outside the trigger (it
    // did in CI), so the name is looked for inside the trigger only.
    expect(await within(screen.getByRole('combobox')).findByText('Ideas')).toBeInTheDocument()
  })
})
