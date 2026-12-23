// @vitest-environment happy-dom
/**
 * A change that lands between the thread load and the live stream opening
 * (here, a teammate closing the conversation) reaches the visitor without a
 * reopen: once the stream opens, the thread refetches and adopts what it
 * missed. A stream event that lands while that refetch is in flight is not
 * undone by the refetch's older snapshot.
 *
 * Real thread, real stream hook; only the EventSource and the RPCs are fakes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import type { ConversationId } from '@quackback/ids'

vi.mock('../ticket-header-card', () => ({
  TicketHeaderCard: ({ ticket }: { ticket: { label: string } }) => (
    <div data-testid="ticket-label">{ticket.label}</div>
  ),
}))
vi.mock('@/components/ui/rich-text-editor', () => ({
  RichTextEditor: ({
    onDocumentChange,
  }: {
    onDocumentChange: (doc: { json(): unknown }) => void
  }) => (
    <input
      data-testid="editor"
      onChange={(event) => {
        const text = event.target.value
        onDocumentChange({
          json: () => ({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
          }),
        })
      }}
    />
  ),
}))
vi.mock('@/components/conversation/thread', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/conversation/thread')>()
  return {
    ...actual,
    ThreadViewport: ({
      rows,
      renderRow,
    }: {
      rows: ConversationRow[]
      renderRow: (row: ConversationRow) => React.ReactNode
    }) => {
      const survey = rows.find((row) => row.type === 'csat')
      return (
        <div data-testid="thread-viewport">
          {rows.some((row) => row.type === 'load-older') && <span>Load older</span>}
          {survey && renderRow(survey)}
          {rows
            .filter(
              (r) =>
                r.type === 'assistant-stream' ||
                r.type === 'assistant-activity' ||
                (r.type === 'system' && r.message.systemEvent?.kind === 'assistant_handoff')
            )
            .map((row) => (
              <div key={row.key}>{renderRow(row)}</div>
            ))}
        </div>
      )
    },
    useThreadVirtualizer: () => ({ isAtEnd: () => true, scrollToEnd: () => {} }),
    useOlderMessages: () => ({ loadingOlder: false, loadOlder: () => {} }),
    useMarkReadOnIncoming: () => {},
  }
})
vi.mock('@/lib/server/functions/widget-capabilities', () => ({
  getWidgetCapabilitiesFn: vi.fn(async () => ({ chat: { mode: 'live', pollIntervalMs: 60_000 } })),
}))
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
}))

import { VisitorSurfaceRpcProvider, type VisitorSurfaceRpc } from '@/lib/client/visitor-surface-rpc'
import { HOST_SHOWN_MESSAGE } from '@/lib/client/hooks/use-host-shown'
import type { ConversationRow } from '../conversation-rows'
import { VisitorConversationThread } from '../visitor-conversation-thread'

class FakeEventSource {
  static instances: FakeEventSource[] = []
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  close = vi.fn()
  private listeners = new Map<string, Array<(e: { data: string }) => void>>()
  constructor(public url: string) {
    FakeEventSource.instances.push(this)
  }
  addEventListener(name: string, handler: (e: { data: string }) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), handler])
  }
  emit(name: string, data: unknown) {
    for (const handler of this.listeners.get(name) ?? []) handler({ data: JSON.stringify(data) })
  }
}

beforeEach(() => {
  FakeEventSource.instances = []
  vi.stubGlobal('EventSource', FakeEventSource as unknown as typeof EventSource)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const CONVERSATION_ID = 'conversation_01h00000000000000000000000' as ConversationId
const CLOSED_HINT = 'This conversation was closed. Reply to reopen it.'

const message = {
  id: 'conversation_msg_1',
  conversationId: CONVERSATION_ID,
  senderType: 'visitor',
  content: 'Hi! Is anyone there?',
  createdAt: '2026-11-19T10:00:00.000Z',
}

type Page = { messages: unknown[]; hasMore: boolean; status?: string; csatRating?: number | null }

function initialThread() {
  return {
    welcomeMessage: null,
    offlineMessage: null,
    teamName: 'Team',
    assistant: null,
    canEmailVisitor: false,
    linkedTicket: null as { label: string } | null,
    reopensOnReply: true,
    // Loaded while still open.
    conversation: { id: CONVERSATION_ID, status: 'open', csatRating: null },
    messages: [message] as unknown[],
    hasMore: false,
  }
}

function makeRpc(listConversationMessages: () => Promise<Page>) {
  return {
    getMyConversation: vi.fn(async () => initialThread()),
    listConversationMessages: vi.fn(listConversationMessages),
    mintConversationStreamToken: vi.fn(async () => ({ token: 'stream-token' })),
    sendConversationMessage: vi.fn(),
    sendConversationTyping: vi.fn(async () => ({})),
    submitCsat: vi.fn(),
    markConversationRead: vi.fn(async () => ({})),
    getConversationLinkedTicket: vi.fn(async (): Promise<{ label: string } | null> => null),
  }
}

function thread(
  rpc: ReturnType<typeof makeRpc>,
  client: QueryClient,
  id: ConversationId,
  sessionVersion = 0,
  initialDraft?: string
) {
  return (
    <QueryClientProvider client={client}>
      <IntlProvider locale="en" messages={{}} onError={() => {}}>
        <VisitorSurfaceRpcProvider value={rpc as unknown as VisitorSurfaceRpc}>
          <VisitorConversationThread
            conversationTarget={id}
            sessionVersion={sessionVersion}
            initialDraft={initialDraft}
            uploadFile={async () => {
              throw new Error('no uploads here')
            }}
            presence={{ agentsOnline: true, withinOfficeHours: null, nextOpenAt: null }}
          />
        </VisitorSurfaceRpcProvider>
      </IntlProvider>
    </QueryClientProvider>
  )
}

async function renderThread(rpc: ReturnType<typeof makeRpc>) {
  render(thread(rpc, new QueryClient(), CONVERSATION_ID))
  await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1))
  return FakeEventSource.instances[0]
}

describe('VisitorConversationThread catches up when the stream first opens', () => {
  it('ends the visible AI preview when a handoff has no final reply', async () => {
    const rpc = makeRpc(async () => ({ messages: [message], hasMore: false }))
    const stream = await renderThread(rpc)
    act(() => stream.onopen?.())
    const preview = 'I am checking your refund'
    act(() => {
      stream.emit('assistant_activity', {
        kind: 'assistant_activity',
        conversationId: CONVERSATION_ID,
        status: 'thinking',
      })
      stream.emit('assistant_delta', {
        kind: 'assistant_delta',
        conversationId: CONVERSATION_ID,
        text: preview,
      })
    })
    expect(await screen.findByText(preview)).toBeInTheDocument()
    act(() =>
      stream.emit('message', {
        kind: 'message',
        conversationId: CONVERSATION_ID,
        message: {
          ...message,
          id: 'notice',
          senderType: 'system',
          content: '',
          systemEvent: { kind: 'assistant_handoff' },
        },
      })
    )
    expect(await screen.findByText('Connecting you to the team')).toBeInTheDocument()
    expect(screen.queryByText(preview)).not.toBeInTheDocument()
    expect(screen.queryByText(/Thinking/)).not.toBeInTheDocument()
  })

  it.each(['reply', 'handoff', 'unchanged', 'new turn', 'new turn during retry'])(
    'checks the active preview on a reconnect with %s',
    async (mode) => {
      let resolve!: (page: Page) => void
      const rpc = makeRpc(
        () =>
          new Promise<Page>((r) => {
            resolve = r
          })
      )
      const stream = await renderThread(rpc)
      const preview = 'I am checking your refund'
      const newer = 'Here are your receipts'
      const show = (text: string) =>
        stream.emit('assistant_delta', {
          kind: 'assistant_delta',
          conversationId: CONVERSATION_ID,
          text,
        })
      act(() => show(preview))
      expect(await screen.findByText(preview)).toBeInTheDocument()
      act(() => stream.onopen?.())
      await waitFor(() => expect(rpc.listConversationMessages).toHaveBeenCalledTimes(1))
      const last =
        mode === 'handoff'
          ? {
              ...message,
              id: 'handoff',
              senderType: 'system',
              systemEvent: { kind: 'assistant_handoff' },
              content: '',
            }
          : { ...message, id: 'public', senderType: 'agent', content: 'We issued the refund.' }
      const fresh = mode.startsWith('new turn')
      if (mode === 'new turn during retry') {
        act(() =>
          stream.emit('conversation', {
            kind: 'conversation',
            conversation: { id: CONVERSATION_ID, status: 'open', csatRating: null },
          })
        )
      }
      if (fresh) act(() => show(newer))
      if (mode === 'new turn during retry') {
        await act(async () => resolve({ messages: [message], hasMore: false }))
        await waitFor(() => expect(rpc.listConversationMessages).toHaveBeenCalledTimes(2))
      }
      await act(async () =>
        resolve({ messages: mode === 'unchanged' ? [message] : [message, last], hasMore: false })
      )
      if (fresh || mode === 'unchanged') {
        expect(await screen.findByText(fresh ? newer : preview)).toBeInTheDocument()
      } else {
        await waitFor(() => expect(screen.queryByText(preview)).not.toBeInTheDocument())
      }
    }
  )

  const stageMessage = (id: string, stageLabel: string) => ({
    ...message,
    id,
    senderType: 'system',
    content: '',
    systemEvent: { kind: 'ticket_status_changed', stageLabel },
  })

  it('reads the header when the stage change arrived in a catch-up page and only once for the same change', async () => {
    const update = stageMessage('progress', 'In progress')
    const rpc = makeRpc(async () => ({ messages: [message, update], hasMore: false }))
    rpc.getConversationLinkedTicket.mockResolvedValue({ label: 'In progress' })
    const stream = await renderThread(rpc)
    act(() => stream.onopen?.())
    expect(await screen.findByTestId('ticket-label')).toHaveTextContent('In progress')
    act(() => stream.onopen?.())
    await waitFor(() => expect(rpc.listConversationMessages).toHaveBeenCalledTimes(2))
    expect(rpc.getConversationLinkedTicket).toHaveBeenCalledTimes(1)
  })

  it('checks a stage the initial messages contain when the parallel header read missed it', async () => {
    const update = stageMessage('progress', 'In progress')
    const rpc = makeRpc(async () => ({ messages: [message, update], hasMore: false }))
    rpc.getMyConversation.mockResolvedValueOnce({
      ...initialThread(),
      linkedTicket: { label: 'Received' },
      messages: [message, update],
    })
    rpc.getConversationLinkedTicket.mockResolvedValue({ label: 'In progress' })
    const stream = await renderThread(rpc)
    expect(screen.getByTestId('ticket-label')).toHaveTextContent('Received')
    act(() => stream.onopen?.())
    await waitFor(() => expect(screen.getByTestId('ticket-label')).toHaveTextContent('In progress'))
  })

  it('discards a slow catch-up page from the previous thread before it reads a ticket', async () => {
    let answer: (page: Page) => void = () => {}
    const rpc = makeRpc(() => new Promise<Page>((resolve) => (answer = resolve)))
    const otherId = 'conversation_01h00000000000000000000001' as ConversationId
    const client = new QueryClient()
    const view = render(thread(rpc, client, CONVERSATION_ID))
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1))
    act(() => FakeEventSource.instances[0].onopen?.())
    await waitFor(() => expect(rpc.listConversationMessages).toHaveBeenCalledTimes(1))

    const original = initialThread()
    rpc.getMyConversation.mockResolvedValueOnce({
      ...original,
      conversation: { ...original.conversation, id: otherId },
      messages: [{ ...message, conversationId: otherId }],
      linkedTicket: { label: 'Second ticket' },
    })
    rpc.getConversationLinkedTicket.mockResolvedValue({ label: 'First ticket' })
    view.rerender(thread(rpc, client, otherId))
    expect(await screen.findByText('Second ticket')).toBeInTheDocument()
    await act(async () =>
      answer({ messages: [message, stageMessage('a', 'First ticket')], hasMore: false })
    )
    expect(screen.getByTestId('ticket-label')).toHaveTextContent('Second ticket')
    expect(rpc.getConversationLinkedTicket).not.toHaveBeenCalled()
  })

  it('keeps the new thread connected when a send on the previous thread settles late', async () => {
    const rpc = makeRpc(async () => ({ messages: [], hasMore: false, status: 'closed' }))
    const client = new QueryClient()
    const pending = Promise.withResolvers<unknown>()
    rpc.sendConversationMessage.mockReturnValueOnce(pending.promise)
    const view = render(thread(rpc, client, CONVERSATION_ID, 0, 'Still there?'))
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(rpc.sendConversationMessage).toHaveBeenCalledTimes(1))

    const otherId = 'conversation_01h00000000000000000000001' as ConversationId
    const original = initialThread()
    rpc.getMyConversation.mockResolvedValueOnce({
      ...original,
      conversation: { ...original.conversation, id: otherId },
      messages: [{ ...message, conversationId: otherId }],
      linkedTicket: { label: 'Second ticket' },
    })
    view.rerender(thread(rpc, client, otherId))
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2))
    await act(async () =>
      pending.resolve({
        conversation: original.conversation,
        message: { ...message, id: 'late', content: 'Still there?' },
      })
    )
    expect(FakeEventSource.instances).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    act(() => FakeEventSource.instances[1].onopen?.())
    expect(await screen.findByText(CLOSED_HINT)).toBeInTheDocument()
    expect(screen.getByTestId('ticket-label')).toHaveTextContent('Second ticket')
  })

  it('catches up a ticket event that raced a successful session reload on the same thread', async () => {
    const update = stageMessage('progress', 'In progress')
    const rpc = makeRpc(async () => ({ messages: [message, update], hasMore: false }))
    const client = new QueryClient()
    const view = render(thread(rpc, client, CONVERSATION_ID))
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1))
    const reload = Promise.withResolvers<ReturnType<typeof initialThread>>()
    rpc.getMyConversation.mockReturnValueOnce(reload.promise)
    const delayed = Promise.withResolvers<{ label: string }>()
    rpc.getConversationLinkedTicket
      .mockReturnValueOnce(delayed.promise)
      .mockResolvedValue({ label: 'Resolved' })
    view.rerender(thread(rpc, client, CONVERSATION_ID, 1))
    await waitFor(() => expect(rpc.getMyConversation).toHaveBeenCalledTimes(2))
    act(() =>
      FakeEventSource.instances[0].emit('message', {
        kind: 'message',
        conversationId: CONVERSATION_ID,
        message: update,
      })
    )
    expect(rpc.getConversationLinkedTicket).toHaveBeenCalledTimes(1)
    await act(async () =>
      reload.resolve({ ...initialThread(), linkedTicket: { label: 'Received' } })
    )
    await waitFor(() => expect(screen.getByTestId('ticket-label')).toHaveTextContent('Resolved'))
    await act(async () => delayed.resolve({ label: 'In progress' }))
    expect(screen.getByTestId('ticket-label')).toHaveTextContent('Resolved')
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('keeps catching up the open thread when the session reload fails', async () => {
    const update = stageMessage('progress', 'In progress')
    const rpc = makeRpc(async () => ({
      messages: [message, update],
      hasMore: false,
      status: 'closed',
    }))
    const client = new QueryClient()
    const view = render(thread(rpc, client, CONVERSATION_ID))
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1))
    rpc.getMyConversation.mockRejectedValueOnce(new Error('offline'))
    rpc.getConversationLinkedTicket.mockResolvedValue({ label: 'In progress' })
    view.rerender(thread(rpc, client, CONVERSATION_ID, 1))
    await waitFor(() => expect(rpc.getMyConversation).toHaveBeenCalledTimes(2))
    act(() => FakeEventSource.instances.at(-1)?.onopen?.())
    expect(await screen.findByText(CLOSED_HINT)).toBeInTheDocument()
    expect(await screen.findByTestId('ticket-label')).toHaveTextContent('In progress')
  })

  it('retries a missed stage after a failed header read on the next catch-up', async () => {
    const update = stageMessage('progress', 'In progress')
    const rpc = makeRpc(async () => ({ messages: [message, update], hasMore: false }))
    rpc.getConversationLinkedTicket
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ label: 'In progress' })
    const stream = await renderThread(rpc)
    act(() => stream.onopen?.())
    await waitFor(() => expect(rpc.getConversationLinkedTicket).toHaveBeenCalledTimes(1))
    act(() => stream.onopen?.())
    expect(await screen.findByTestId('ticket-label')).toHaveTextContent('In progress')
    expect(rpc.getConversationLinkedTicket).toHaveBeenCalledTimes(2)
  })

  it('never lets a late ticket read move the header back to an older stage', async () => {
    const older = Promise.withResolvers<{ label: string }>()
    const rpc = makeRpc(async () => ({ messages: [message], hasMore: false }))
    rpc.getConversationLinkedTicket
      .mockReturnValueOnce(older.promise)
      .mockResolvedValue({ label: 'Resolved' })
    const stream = await renderThread(rpc)
    const send = (id: string, stage: string) =>
      act(() =>
        stream.emit('message', {
          kind: 'message',
          conversationId: CONVERSATION_ID,
          message: stageMessage(id, stage),
        })
      )
    send('progress', 'In progress')
    await waitFor(() => expect(rpc.getConversationLinkedTicket).toHaveBeenCalledTimes(1))
    send('resolved', 'Resolved')
    expect(await screen.findByTestId('ticket-label')).toHaveTextContent('Resolved')
    await act(async () => older.resolve({ label: 'In progress' }))
    expect(screen.getByTestId('ticket-label')).toHaveTextContent('Resolved')
  })

  it('shows a close that happened before the stream opened', async () => {
    // The server's view by the time the stream opens: closed.
    const rpc = makeRpc(async () => ({ messages: [message], hasMore: false, status: 'closed' }))
    const stream = await renderThread(rpc)
    expect(screen.queryByText(CLOSED_HINT)).not.toBeInTheDocument()

    act(() => stream.onopen?.())

    expect(await screen.findByText(CLOSED_HINT)).toBeInTheDocument()
  })

  it('still catches up while the assistant streams (typing and progress frames undo nothing)', async () => {
    let answer: (page: Page) => void = () => {}
    const rpc = makeRpc(() => new Promise<Page>((resolve) => (answer = resolve)))
    const stream = await renderThread(rpc)
    act(() => stream.onopen?.())
    await waitFor(() => expect(rpc.listConversationMessages).toHaveBeenCalledTimes(1))

    act(() => {
      stream.emit('typing', { kind: 'typing', conversationId: CONVERSATION_ID, side: 'agent' })
      stream.emit('assistant_activity', {
        kind: 'assistant_activity',
        conversationId: CONVERSATION_ID,
        status: 'thinking',
      })
      stream.emit('assistant_delta', {
        kind: 'assistant_delta',
        conversationId: CONVERSATION_ID,
        text: 'Let me check',
      })
    })
    await act(async () => answer({ messages: [message], hasMore: false, status: 'closed' }))

    expect(await screen.findByText(CLOSED_HINT)).toBeInTheDocument()
    expect(rpc.listConversationMessages).toHaveBeenCalledTimes(1)
  })

  it('keeps the thread closed when a reply refusal overtakes an open read', async () => {
    let answer!: (page: Page) => void
    const rpc = makeRpc(() => new Promise<Page>((resolve) => (answer = resolve)))
    rpc.sendConversationMessage.mockRejectedValueOnce(
      Object.assign(new Error('Closed'), { code: 'CONVERSATION_CLOSED' })
    )
    const stream = await renderThread(rpc)
    fireEvent.change(await screen.findByTestId('editor'), { target: { value: 'Hello' } })
    act(() => stream.onopen?.())
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    const notice = 'This conversation is closed. Start a new one to message us.'
    expect(await screen.findByRole('alert')).toHaveTextContent(notice)

    const page = { messages: [message], hasMore: true }
    rpc.listConversationMessages.mockResolvedValue({ ...page, status: 'closed' })
    await act(async () => answer({ ...page, status: 'open' }))
    await screen.findByText('Load older')
    expect(screen.getByRole('alert')).toHaveTextContent(notice)
  })

  it('does not let an older refetch undo a stream event that landed while it was in flight', async () => {
    let answer: (page: Page) => void = () => {}
    const pages: Page[] = []
    const rpc = makeRpc(() => {
      // The first refetch hangs until the test answers it; later ones read
      // the server's current view.
      if (rpc.listConversationMessages.mock.calls.length === 1) {
        return new Promise<Page>((resolve) => (answer = resolve))
      }
      return Promise.resolve(pages.at(-1)!)
    })
    const stream = await renderThread(rpc)
    act(() => stream.onopen?.())
    await waitFor(() => expect(rpc.listConversationMessages).toHaveBeenCalledTimes(1))

    // A teammate closes the conversation: the stream says so live…
    act(() =>
      stream.emit('conversation', {
        kind: 'conversation',
        conversation: { id: CONVERSATION_ID, status: 'closed', csatRating: null },
      })
    )
    expect(await screen.findByText(CLOSED_HINT)).toBeInTheDocument()
    // …and the refetch, read before the close, answers afterwards.
    pages.push({ messages: [message], hasMore: false, status: 'closed' })
    await act(async () => answer({ messages: [message], hasMore: false, status: 'open' }))

    await waitFor(() => expect(rpc.listConversationMessages).toHaveBeenCalledTimes(2))
    expect(screen.getByText(CLOSED_HINT)).toBeInTheDocument()
  })
})

function hostShows(shown: boolean) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: HOST_SHOWN_MESSAGE, data: shown },
        source: window.parent,
      })
    )
  })
}

describe('VisitorConversationThread catches up when the host shows the frame again', () => {
  afterEach(() => hostShows(true))

  it('reads the thread again, so a reply the hidden stream missed appears', async () => {
    const rpc = makeRpc(async () => ({ messages: [message], hasMore: false }))
    await renderThread(rpc)
    expect(rpc.listConversationMessages).not.toHaveBeenCalled()

    hostShows(false)
    await new Promise((r) => setTimeout(r, 10))
    expect(rpc.listConversationMessages).not.toHaveBeenCalled()

    hostShows(true)
    await waitFor(() => expect(rpc.listConversationMessages).toHaveBeenCalledTimes(1))
  })
})

describe('A satisfaction rating during thread catch-up', () => {
  const closed: Page = { messages: [message], hasMore: false, status: 'closed', csatRating: null }

  async function closedThread() {
    let read!: (page: Page) => void
    let save!: (result: { ok: true } | { ok: false; code: 'CSAT_CONVERSATION_OPEN' }) => void
    let fail!: (error: Error) => void
    const rpc = makeRpc(() => new Promise<Page>((resolve) => (read = resolve)))
    rpc.submitCsat.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          save = resolve
          fail = reject
        })
    )
    const stream = await renderThread(rpc)
    act(() =>
      stream.emit('conversation', {
        kind: 'conversation',
        conversation: { id: CONVERSATION_ID, status: 'closed', csatRating: null },
      })
    )
    const great = await screen.findByRole('button', { name: 'Great' })
    return {
      rpc,
      startRead: () => act(() => stream.onopen?.()),
      rate: () => fireEvent.click(great),
      answer: (page: Page) => act(async () => read(page)),
      saved: () => act(async () => save({ ok: true })),
      refused: () => act(async () => save({ ok: false, code: 'CSAT_CONVERSATION_OPEN' })),
      failed: () => act(async () => fail(new Error('rating failed'))),
    }
  }

  it.each(['read first', 'rating first'])(
    'keeps the comment focused on a stale read (%s)',
    async (order) => {
      const thread = await closedThread()
      if (order === 'read first') thread.startRead()
      thread.rate()
      const input = await screen.findByRole('textbox', { name: 'Add a comment (optional)' })
      input.focus()
      fireEvent.change(input, { target: { value: 'Great support' } })
      if (order === 'rating first') {
        thread.startRead()
        await thread.saved()
      }
      // Wait for the query update to render before checking the very same input.
      await thread.answer({ ...closed, hasMore: true })
      await screen.findByText('Load older')
      expect(input).toBeInTheDocument()
      expect(input).toHaveFocus()
      expect(input).toHaveValue('Great support')
      if (order === 'read first') await thread.saved()
      thread.rpc.submitCsat.mockResolvedValueOnce({ ok: true })
      fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }))
      expect(thread.rpc.submitCsat).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: { conversationId: CONVERSATION_ID, rating: 5, comment: 'Great support' },
        })
      )
    }
  )

  it('adopts a fresh unrated snapshot after a settled write', async () => {
    const thread = await closedThread()
    thread.rate()
    await screen.findByRole('textbox', { name: 'Add a comment (optional)' })
    await thread.saved()
    thread.startRead()
    await thread.answer(closed)
    expect(await screen.findByRole('button', { name: 'Great' })).toBeInTheDocument()
  })

  it('offers a retry when the rating fails', async () => {
    const thread = await closedThread()
    thread.rate()
    await screen.findByRole('textbox', { name: 'Add a comment (optional)' })
    await thread.failed()
    expect(await screen.findByRole('button', { name: 'Great' })).toBeInTheDocument()
  })

  it('keeps the thread open when a rating refusal overtakes a closed read', async () => {
    const thread = await closedThread()
    thread.startRead()
    thread.rate()
    await screen.findByRole('textbox', { name: 'Add a comment (optional)' })
    await thread.refused()
    await waitFor(() => expect(screen.queryByText(CLOSED_HINT)).toBeNull())

    thread.rpc.listConversationMessages.mockResolvedValue({
      ...closed,
      status: 'open',
      hasMore: true,
    })
    await thread.answer({ ...closed, hasMore: true })
    await screen.findByText('Load older')
    expect(screen.queryByRole('button', { name: 'Great' })).toBeNull()
    expect(screen.queryByText(CLOSED_HINT)).toBeNull()
  })

  it('still accepts a reopen while a rating is in flight', async () => {
    const thread = await closedThread()
    thread.startRead()
    thread.rate()
    const input = await screen.findByRole('textbox', { name: 'Add a comment (optional)' })
    await thread.answer({ ...closed, status: 'open' })
    await waitFor(() => expect(input).not.toBeInTheDocument())
    await thread.saved()
    expect(screen.queryByRole('button', { name: 'Great' })).toBeNull()
  })
})
