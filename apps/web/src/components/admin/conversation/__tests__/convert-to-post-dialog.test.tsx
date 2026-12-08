// @vitest-environment happy-dom
/**
 * The convert-to-post dialog is mounted, closed, beside every open
 * conversation. Its board picker loads the boards when the dialog opens,
 * not while it sits closed. It offers the conversation's files, unticked,
 * and sends only the ones ticked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import type { ConversationId } from '@quackback/ids'

afterEach(cleanup)

const fetchBoardsFn = vi.fn()
vi.mock('@/lib/server/functions/boards', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/boards')>()),
  fetchBoardsFn: (...args: unknown[]) => fetchBoardsFn(...args),
}))
vi.mock('@/lib/server/functions/public-posts', () => ({ findSimilarPostsFn: vi.fn() }))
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
    expect(await screen.findByText('Ideas')).toBeInTheDocument()
  })
})
