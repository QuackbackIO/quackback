// @vitest-environment happy-dom
/**
 * Typing a message is the editor's work alone: a keystroke must not re-render
 * the visitor thread around the composer. The composer still sends exactly
 * what was typed, empties after a send, signals typing to the team and looks
 * up help articles for a first message. The editor is a stub that hands the
 * test its onDocumentChange; the thread viewport stub counts the thread's
 * renders. Reading the thread hands the read hook the visitor's own watermark
 * and refreshes the unread counts the read changed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import type { ConversationId } from '@quackback/ids'

interface EditorDocumentStub {
  json(): unknown
  html(): string
  markdown(): string
}

const probe = vi.hoisted(() => ({
  threadRenders: 0,
  poll: null as (() => Promise<void>) | null,
  editorMounts: 0,
  onDocumentChange: null as ((document: EditorDocumentStub) => void) | null,
  onSubmit: null as (() => void) | null,
  editorValue: undefined as unknown,
  previewed: [] as string[],
  markRead: null as null | { readThrough?: string | null; onMarked?: () => void },
}))

vi.mock('@/components/ui/rich-text-editor', async () => {
  const { useEffect } = await import('react')
  return {
    RichTextEditor: ({
      onDocumentChange,
      onSubmit,
      value,
    }: {
      onDocumentChange?: (document: EditorDocumentStub) => void
      onSubmit?: () => void
      value?: unknown
    }) => {
      probe.onDocumentChange = onDocumentChange ?? null
      probe.editorValue = value
      probe.onSubmit = onSubmit ?? null
      useEffect(() => {
        probe.editorMounts++
      }, [])
      return <div data-testid="editor" />
    },
  }
})

vi.mock('@/components/conversation/thread', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/conversation/thread')>()
  return {
    ...actual,
    ThreadViewport: () => {
      probe.threadRenders++
      return <div data-testid="thread-viewport" />
    },
    useThreadVirtualizer: () => ({ isAtEnd: () => true, scrollToEnd: () => {} }),
    useOlderMessages: () => ({ loadingOlder: false, loadOlder: () => {} }),
    useMarkReadOnIncoming: (args: { readThrough?: string | null; onMarked?: () => void }) => {
      probe.markRead = args
    },
  }
})

vi.mock('@/lib/client/hooks/use-conversation-stream', () => ({
  useConversationStream: ({ enabled, poll }: { enabled: boolean; poll: () => Promise<void> }) => {
    probe.poll = enabled ? poll : null
  },
}))
vi.mock('@/lib/server/functions/widget-capabilities', () => ({
  getWidgetCapabilitiesFn: vi.fn(async () => ({ chat: { mode: 'poll', pollIntervalMs: 60_000 } })),
}))
// The portal's default RPC; every call in these tests goes to the one the test provides.
vi.mock('@/lib/server/functions/conversation', () => ({
  getMyConversationFn: vi.fn(),
  sendConversationMessageFn: vi.fn(),
  listConversationMessagesFn: vi.fn(),
  mintConversationStreamTokenFn: vi.fn(),
  submitCsatFn: vi.fn(),
  markConversationReadFn: vi.fn(),
  sendConversationTypingFn: vi.fn(),
}))
vi.mock('@/lib/server/functions/tickets', () => ({
  getConversationLinkedTicketFn: vi.fn(),
  createMyTicketFn: vi.fn(),
  getMyTicketStageLabelsFn: vi.fn(),
  getMyTicketFormFn: vi.fn(),
  getMyTicketWatchStatusFn: vi.fn(),
  watchMyTicketFn: vi.fn(),
  unwatchMyTicketFn: vi.fn(),
  getMyTicketSharingFn: vi.fn(),
  listMyTicketColleaguesFn: vi.fn(),
  shareMyTicketFn: vi.fn(),
  removeMyTicketShareFn: vi.fn(),
}))
vi.mock('@/components/shared/link-preview-card', () => ({
  LinkPreviews: ({ content }: { content: string }) => {
    probe.previewed.push(content)
    return null
  },
}))

import { VisitorSurfaceRpcProvider, type VisitorSurfaceRpc } from '@/lib/client/visitor-surface-rpc'
import { VisitorConversationThread } from '../visitor-conversation-thread'
import { conversationKeys } from '@/lib/client/queries/conversation-keys'

afterEach(() => {
  cleanup()
  probe.threadRenders = 0
  probe.editorMounts = 0
  probe.onDocumentChange = null
  probe.previewed = []
  probe.markRead = null
  probe.poll = null
})

const CONVERSATION_ID = 'conversation_01h00000000000000000000000' as ConversationId
const VISITOR_READ_AT = '2026-07-02T10:00:00.000Z'

function doc(text: string) {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }
}

/** An edited document whose composer reads only the JSON; the other formats
 *  walk the whole document, which a keystroke here must not pay for. */
function edited(text: string): EditorDocumentStub {
  const unread = () => {
    throw new Error('the composer reads only the JSON')
  }
  return { json: () => doc(text), html: unread, markdown: unread }
}

/** Feed the composer one character at a time, as the editor does. */
function type(from: string, to: string) {
  for (let i = from.length + 1; i <= to.length; i++) {
    act(() => probe.onDocumentChange!(edited(to.slice(0, i))))
  }
}

function makeRpc(existing: boolean) {
  return {
    getMyConversation: vi.fn(async () => ({
      welcomeMessage: 'Hi there',
      offlineMessage: null,
      teamName: 'Team',
      assistant: null,
      canEmailVisitor: false,
      linkedTicket: null,
      conversation: existing
        ? { id: CONVERSATION_ID, status: 'open', visitorLastReadAt: VISITOR_READ_AT }
        : null,
      messages: [],
      hasMore: false,
    })),
    sendConversationMessage: vi.fn(async () => ({
      conversation: { id: CONVERSATION_ID, status: 'open' },
      message: {
        id: 'message_1',
        senderType: 'visitor',
        content: 'Hello there',
        createdAt: new Date().toISOString(),
      },
    })),
    sendConversationTyping: vi.fn(async () => ({})),
    listConversationMessages: vi.fn(),
    mintConversationStreamToken: vi.fn(),
    submitCsat: vi.fn(),
    markConversationRead: vi.fn(async () => ({})),
    getConversationLinkedTicket: vi.fn(),
  }
}

async function renderThread({
  existing = false,
  rpc = makeRpc(existing),
  implicit = false,
  helpSearch,
  linkPreviews = false,
  initialDraft,
  queryClient = new QueryClient(),
}: {
  queryClient?: QueryClient
  existing?: boolean
  rpc?: ReturnType<typeof makeRpc>
  implicit?: boolean
  helpSearch?: (q: string) => Promise<Array<{ slug: string; title: string }>>
  linkPreviews?: boolean
  initialDraft?: string
} = {}) {
  render(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en" messages={{}} onError={() => {}}>
        <VisitorSurfaceRpcProvider value={rpc as unknown as VisitorSurfaceRpc}>
          <VisitorConversationThread
            conversationTarget={implicit ? undefined : existing ? CONVERSATION_ID : 'new'}
            uploadFile={async (file) => ({
              fileId: 'file_1',
              url: 'https://example.com/a.png',
              name: file.name,
              contentType: file.type,
              size: file.size,
              family: 'image',
            })}
            presence={{ agentsOnline: true, withinOfficeHours: null, nextOpenAt: null }}
            linkPreviews={linkPreviews}
            helpSearch={helpSearch ? { search: helpSearch, onSelect: () => {} } : undefined}
            initialDraft={initialDraft}
          />
        </VisitorSurfaceRpcProvider>
      </IntlProvider>
    </QueryClientProvider>
  )
  await screen.findByTestId('editor')
  await waitFor(() => expect(rpc.getMyConversation).toHaveBeenCalled())
  return rpc
}

const sendButton = () => screen.getByRole('button', { name: 'Send' })

describe('VisitorConversationThread composer', () => {
  it('starts with an initial draft that sends as typed and then clears', async () => {
    const rpc = await renderThread({ initialDraft: 'Hi! Is anyone there?' })
    expect(probe.editorValue).toEqual(doc('Hi! Is anyone there?'))
    expect(sendButton()).toBeEnabled()
    fireEvent.click(sendButton())
    await waitFor(() =>
      expect(rpc.sendConversationMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ content: 'Hi! Is anyone there?' }),
        })
      )
    )
    await waitFor(() => expect(probe.editorValue).toBeUndefined())
  })

  it.each([false, true])(
    'keeps a reply until the thread loads, including Enter (implicit %s)',
    async (implicit) => {
      const rpc = makeRpc(true)
      const pending = Promise.withResolvers<void>()
      const read = rpc.getMyConversation.getMockImplementation()!
      rpc.getMyConversation.mockReturnValueOnce(pending.promise.then(read))
      await renderThread({ existing: true, rpc, implicit })
      type('', 'Hello')
      expect(sendButton()).toBeDisabled()
      await act(async () => probe.onSubmit!())
      expect(rpc.sendConversationMessage).not.toHaveBeenCalled()
      await act(async () => pending.resolve())
      expect(sendButton()).toBeEnabled()
      fireEvent.click(sendButton())
      await waitFor(() => expect(rpc.sendConversationMessage).toHaveBeenCalledTimes(1))
      expect(rpc.sendConversationMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ conversationId: CONVERSATION_ID, content: 'Hello' }),
        })
      )
    }
  )

  it('preserves a draft across a failed read and retries the read before sending', async () => {
    const rpc = makeRpc(true)
    rpc.getMyConversation.mockRejectedValueOnce(new Error('offline'))
    await renderThread({ existing: true, rpc })
    const retry = await screen.findByRole('button', { name: 'Try again' })
    type('', 'Hello')
    expect(sendButton()).toBeDisabled()
    await act(async () => probe.onSubmit!())
    expect(rpc.sendConversationMessage).not.toHaveBeenCalled()
    fireEvent.click(retry)
    await waitFor(() => expect(sendButton()).toBeEnabled())
    expect(rpc.getMyConversation).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    act(() => probe.onSubmit!())
    await waitFor(() => expect(rpc.sendConversationMessage).toHaveBeenCalledTimes(1))
    expect(rpc.sendConversationMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ conversationId: CONVERSATION_ID, content: 'Hello' }),
      })
    )
  })

  it('still starts a new thread before the greeting loads', async () => {
    const rpc = makeRpc(false)
    rpc.getMyConversation.mockReturnValueOnce(new Promise(() => {}))
    await renderThread({ rpc })
    type('', 'Hi')
    fireEvent.click(sendButton())
    await waitFor(() => expect(rpc.sendConversationMessage).toHaveBeenCalledTimes(1))
    expect(rpc.sendConversationMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ conversationId: undefined, content: 'Hi' }),
      })
    )
  })

  it('does not re-render the thread per keystroke', async () => {
    await renderThread()
    expect(sendButton()).toBeDisabled()

    type('', 'H')
    expect(sendButton()).toBeEnabled()

    probe.threadRenders = 0
    type('H', 'Hello there')
    expect(probe.threadRenders).toBe(0)
  })

  it('sends the message as typed and empties the composer', async () => {
    const rpc = await renderThread()
    type('', 'Hello there')

    fireEvent.click(sendButton())

    await waitFor(() => expect(rpc.sendConversationMessage).toHaveBeenCalledTimes(1))
    expect(rpc.sendConversationMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ content: 'Hello there', contentJson: doc('Hello there') }),
      })
    )
    // The editor remounts empty, and there is nothing left to send.
    await waitFor(() => expect(probe.editorMounts).toBe(2))
    expect(sendButton()).toBeDisabled()
  })

  it('keeps a confirmed reply when an older poll finishes after the send', async () => {
    const queryClient = new QueryClient()
    const key = conversationKeys.visitorThread(CONVERSATION_ID)
    const rpc = await renderThread({ existing: true, queryClient })
    await waitFor(() => expect(probe.poll).toBeTypeOf('function'))

    let answer!: (page: unknown) => void
    rpc.listConversationMessages.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve))
    )
    const poll = probe.poll!()
    expect(rpc.listConversationMessages).toHaveBeenCalledTimes(1)

    type('', 'Hello there')
    fireEvent.click(sendButton())
    await waitFor(() => expect(probe.editorValue).toBeUndefined())
    const { message } = await rpc.sendConversationMessage.mock.results[0]!.value
    const ids = () =>
      queryClient.getQueryData<{ messages: { id: string }[] }>(key)?.messages.map((m) => m.id)
    expect(ids()).toEqual([message.id])

    // The stale response must trigger a new read. It can also discover an
    // agent message that arrived between the poll and the send.
    const incoming = { ...message, id: 'message_2', senderType: 'agent', content: 'Hi' }
    rpc.listConversationMessages.mockResolvedValue({
      status: 'open',
      messages: [incoming, message],
      hasMore: false,
    })
    await act(async () => {
      answer({ status: 'open', messages: [], hasMore: false })
      await poll
    })
    expect(ids()).toEqual([incoming.id, message.id])
    expect(rpc.listConversationMessages).toHaveBeenCalledTimes(2)
  })

  it('sends on Enter what was typed last', async () => {
    const rpc = await renderThread()
    type('', 'Hi')
    act(() => probe.onSubmit!())
    await waitFor(() => expect(rpc.sendConversationMessage).toHaveBeenCalledTimes(1))
    expect(rpc.sendConversationMessage).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ content: 'Hi' }) })
    )
  })

  it('tells the team the visitor is typing', async () => {
    const rpc = await renderThread({ existing: true })
    type('', 'Hello')
    expect(rpc.sendConversationTyping).toHaveBeenCalledTimes(1)
    expect(rpc.sendConversationTyping).toHaveBeenCalledWith(
      expect.objectContaining({ data: { conversationId: CONVERSATION_ID } })
    )
  })

  it('suggests help articles for what the first message says', async () => {
    const search = vi.fn(async () => [{ slug: 'reset-password', title: 'Reset your password' }])
    await renderThread({ helpSearch: search })
    type('', 'pa')
    type('pa', 'password')

    expect(await screen.findByText('Reset your password')).toBeTruthy()
    expect(search).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledWith('password', expect.anything())
  })

  it('tells the visitor to wait when a send is rate limited, and keeps the draft', async () => {
    const rpc = await renderThread()
    // The shape the browser receives (typed-error-serialization.ts): a plain
    // Error carrying the refusal's code and the seconds to wait.
    rpc.sendConversationMessage.mockRejectedValueOnce(
      Object.assign(new Error('You are sending messages too quickly. Please wait a moment.'), {
        code: 'RATE_LIMITED',
        statusCode: 429,
        retryAfter: 20,
      })
    )
    type('', 'Hello there')
    fireEvent.click(sendButton())

    expect(
      await screen.findByText("You're sending messages too quickly. Wait a moment, then try again.")
    ).toBeTruthy()
    // The draft stays for the retry.
    expect(probe.editorMounts).toBe(1)
    expect(sendButton()).toBeEnabled()

    // The next send that goes through clears the notice.
    fireEvent.click(sendButton())
    await waitFor(() => expect(rpc.sendConversationMessage).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(
        screen.queryByText("You're sending messages too quickly. Wait a moment, then try again.")
      ).toBeNull()
    )
  })

  it('says nothing about waiting when a send fails for another reason', async () => {
    const rpc = await renderThread()
    rpc.sendConversationMessage.mockRejectedValueOnce(
      Object.assign(new Error('Conversation not found'), {
        code: 'CONVERSATION_NOT_FOUND',
        statusCode: 404,
      })
    )
    type('', 'Hello there')
    fireEvent.click(sendButton())
    await waitFor(() => expect(rpc.sendConversationMessage).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(sendButton()).toBeEnabled())
    expect(screen.queryByText(/sending messages too quickly/)).toBeNull()
  })

  it('previews links once typing pauses', async () => {
    await renderThread({ linkPreviews: true })
    type('', 'see https://example.com')
    await waitFor(() => expect(probe.previewed.at(-1)).toBe('see https://example.com'))
  })
})

describe('VisitorConversationThread reading', () => {
  it("passes the visitor's own read watermark to the read hook", async () => {
    await renderThread({ existing: true })
    await waitFor(() => expect(probe.markRead?.readThrough).toBe(VISITOR_READ_AT))
  })

  it('refreshes the unread lists and badges once the thread is marked read', async () => {
    const queryClient = new QueryClient()
    const list = conversationKeys.widgetConversationList(0)
    const badge = conversationKeys.widgetMessengerUnread(0)
    queryClient.setQueryData(list, { conversations: [] })
    queryClient.setQueryData(badge, { total: 1 })
    await renderThread({ existing: true, queryClient })
    act(() => probe.markRead?.onMarked?.())
    expect(queryClient.getQueryState(list)?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(badge)?.isInvalidated).toBe(true)
  })
})
