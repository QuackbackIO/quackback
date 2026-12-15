// @vitest-environment happy-dom
/**
 * The customer's own view of a thread (portal, widget, ticket views) shows a
 * text-only email as the characters that were sent, the same as the inbox.
 * The thread has to tell each bubble that the message arrived by email.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import type { ReactNode } from 'react'
import type { ConversationId } from '@quackback/ids'

vi.mock('@/components/ui/rich-text-editor', () => ({
  RichTextEditor: () => <div data-testid="editor" />,
}))
// The real viewport draws only the rows its virtualizer has measured, and the
// test DOM has no layout. Every row is drawn here, through the thread's own
// row renderer.
vi.mock('@/components/conversation/thread', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/conversation/thread')>()
  return {
    ...actual,
    ThreadViewport: ({
      rows,
      renderRow,
    }: {
      rows: Array<{ key: string }>
      renderRow: (row: { key: string }) => ReactNode
    }) => (
      <div data-testid="thread-viewport">
        {rows.map((row) => (
          <div key={row.key}>{renderRow(row)}</div>
        ))}
      </div>
    ),
    useThreadVirtualizer: () => ({ isAtEnd: () => true, scrollToEnd: () => {} }),
    useOlderMessages: () => ({ loadingOlder: false, loadOlder: () => {} }),
    useMarkReadOnIncoming: () => {},
  }
})
vi.mock('@/lib/client/hooks/use-conversation-stream', () => ({ useConversationStream: () => {} }))
vi.mock('@/lib/server/functions/widget-capabilities', () => ({
  getWidgetCapabilitiesFn: vi.fn(async () => ({ chat: { mode: 'poll', pollIntervalMs: 60_000 } })),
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
  getMyTicketSharingFn: vi.fn(),
  listMyTicketColleaguesFn: vi.fn(),
  shareMyTicketFn: vi.fn(),
  removeMyTicketShareFn: vi.fn(),
}))

import { VisitorSurfaceRpcProvider, type VisitorSurfaceRpc } from '@/lib/client/visitor-surface-rpc'
import { VisitorConversationThread } from '../visitor-conversation-thread'

afterEach(cleanup)

const CONVERSATION_ID = 'conversation_01h00000000000000000000000' as ConversationId

function visitorMessage(id: string, viaEmail: boolean) {
  return {
    id,
    conversationId: CONVERSATION_ID,
    ticketId: null,
    senderType: 'visitor',
    content: 'a *b*',
    contentJson: null,
    createdAt: '2026-11-19T10:00:00.000Z',
    editedAt: null,
    author: null,
    attachments: [],
    citations: [],
    isAssistant: false,
    isInternal: false,
    viaEmail,
    systemEvent: null,
    block: null,
    blockReply: null,
  }
}

async function renderThread(messages: unknown[]) {
  const rpc = {
    getMyConversation: vi.fn(async () => ({
      welcomeMessage: null,
      offlineMessage: null,
      teamName: 'Team',
      assistant: null,
      canEmailVisitor: false,
      reopensOnReply: true,
      linkedTicket: null,
      conversation: { id: CONVERSATION_ID, status: 'open', visitorLastReadAt: null },
      messages,
      hasMore: false,
    })),
    sendConversationMessage: vi.fn(),
    sendConversationTyping: vi.fn(async () => ({})),
    listConversationMessages: vi.fn(),
    mintConversationStreamToken: vi.fn(),
    submitCsat: vi.fn(),
    markConversationRead: vi.fn(async () => ({})),
    getConversationLinkedTicket: vi.fn(),
  }
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <IntlProvider locale="en" messages={{}} onError={() => {}}>
        <VisitorSurfaceRpcProvider value={rpc as unknown as VisitorSurfaceRpc}>
          <VisitorConversationThread
            conversationTarget={CONVERSATION_ID}
            uploadFile={vi.fn()}
            presence={{ agentsOnline: true, withinOfficeHours: null, nextOpenAt: null }}
          />
        </VisitorSurfaceRpcProvider>
      </IntlProvider>
    </QueryClientProvider>
  )
  await screen.findByTestId('editor')
  const bubble = (id: string) =>
    container.querySelector(`[data-message-id="${id}"]`) as HTMLElement | null
  await vi.waitFor(() => expect(bubble((messages[0] as { id: string }).id)).not.toBeNull())
  return bubble
}

describe('a text-only email in the visitor thread', () => {
  it('is shown as the characters that were sent', async () => {
    const bubble = await renderThread([visitorMessage('conversation_msg_1', true)])
    const email = bubble('conversation_msg_1')!
    expect(email.querySelector('[data-plain-text-message]')?.textContent).toBe('a *b*')
    expect(email.querySelector('em')).toBeNull()
  })

  it('leaves a message typed in the thread as Markdown', async () => {
    const bubble = await renderThread([visitorMessage('conversation_msg_2', false)])
    const typed = bubble('conversation_msg_2')!
    expect(typed.querySelector('[data-plain-text-message]')).toBeNull()
    expect(typed.querySelector('em')?.textContent).toBe('b')
  })
})
