// @vitest-environment happy-dom
/**
 * <AgentConversationThread> capability wiring (UNIFIED-INBOX-SPEC.md §2.5,
 * M4): the same container drives a conversation and a ticket, gated by the
 * `ThreadCapabilities` derived from `item.kind`/a ticket's `type`. These tests
 * pin the three load-bearing behaviors the fold introduced:
 *
 *  - a back_office/tracker ticket is note-only (no Reply/Note toggle, forced
 *    note mode) — `capabilities.reply` false;
 *  - a customer ticket keeps both Reply and Note tabs — `capabilities.reply`
 *    true.
 *
 * Heavy children (controls, dialogs, the rich editor, the virtualized
 * viewport) are stubbed — this test is about capability wiring, not those
 * components' own behavior, and several of them fire unconditional queries
 * that would otherwise hit real server functions.
 */
import { createRef } from 'react'
import { describe, expect, it, vi, afterEach } from 'vitest'
import {
  act,
  render as rtlRender,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

function render(node: React.ReactNode) {
  return rtlRender(
    <IntlProvider locale="en" messages={{}}>
      {node}
    </IntlProvider>
  )
}
import type { TicketDTO } from '@/lib/server/domains/tickets'
import type { ConversationDTO, AgentConversationMessageDTO } from '@/lib/shared/conversation/types'
import type { LinkedTicketSummary } from '@/lib/shared/inbox/items'

afterEach(cleanup)

// The composer seams the typing tests drive: the stub editor publishes the
// latest onChange it was handed, the typing sender is one spy for every
// render, and the AI-actions stub counts how often the thread re-rendered.
const composerProbe = vi.hoisted(() => ({
  onChange: null as null | ((json: unknown, html: string, markdown: string) => void),
  sendTyping: (() => {}) as () => void,
  threadRenders: 0,
  markRead: null as null | { readThrough?: string | null; onMarked?: () => void },
}))

// Holds the thread request open, and records what asked for the reads that
// ride with it in the meantime.
const threadProbe = vi.hoisted(() => ({
  gate: null as null | Promise<void>,
  /** When set, the conversation thread read fails with this error. */
  fail: null as null | Error,
  linkFetches: 0,
  translationEnabled: [] as boolean[],
  overAllowanceNotice: null as string | null,
  panelOnChanged: [] as unknown[],
  remeasure: () => {},
  /** Fields the mocked thread read lays over the default conversation. */
  conversation: {} as Partial<ConversationDTO>,
}))

const routeContextState = {
  session: { user: { name: 'Agent Smith' } },
  settings: { featureFlags: {} },
  // The admin shell's resolved permissions, read by usePermissions (B24 gates
  // the linked-ticket affordances on these). Default = both ticket
  // permissions; individual tests narrow it.
  permissions: ['ticket.view', 'ticket.set_status'] as string[],
}
vi.mock('@tanstack/react-router', () => ({
  useRouteContext: (opts?: { select?: (context: typeof routeContextState) => unknown }) =>
    opts?.select ? opts.select(routeContextState) : routeContextState,
}))

// The virtualized viewport + its supporting hooks are replaced with a plain
// list render — this test asserts on rendered rows, not scroll/virtualization.
// The virtualizer stub keeps the real one's habit of re-rendering whatever
// calls it (measurements and scrolling do), triggered by `remeasure`.
vi.mock('../thread', async () => {
  const { useState } = await import('react')
  return {
    ThreadViewport: ({
      rows,
      renderRow,
    }: {
      rows: { key: string }[]
      renderRow: (r: unknown) => unknown
    }) => (
      <div data-testid="thread-viewport">
        {rows.map((r) => (
          <div key={r.key}>{renderRow(r) as React.ReactNode}</div>
        ))}
      </div>
    ),
    useThreadVirtualizer: () => {
      const [, setMeasured] = useState(0)
      threadProbe.remeasure = () => setMeasured((n) => n + 1)
      return {
        getTotalSize: () => 0,
        getVirtualItems: () => [],
        scrollToIndex: vi.fn(),
        scrollToEnd: vi.fn(),
        isAtEnd: () => true,
        measureElement: () => {},
      }
    },
    useOlderMessages: () => ({ loadingOlder: false, loadOlder: vi.fn() }),
    useMarkReadOnIncoming: (args: { readThrough?: string | null; onMarked?: () => void }) => {
      composerProbe.markRead = args
    },
    useTypingSender: () => composerProbe.sendTyping,
  }
})

vi.mock('../message-bubble', () => ({
  AgentMessageBubble: ({ message }: { message: AgentConversationMessageDTO }) => (
    <div data-testid={`bubble-${message.id}`}>{message.content}</div>
  ),
  UnreadDivider: () => <div data-testid="unread-divider" />,
}))

vi.mock('../macro-picker', () => ({
  MacroPicker: ({ open }: { open?: boolean }) => (
    <div data-testid="macro-picker" data-open={open ? 'true' : 'false'} />
  ),
}))
vi.mock('../composer-ai-actions', () => ({
  ComposerAiActions: ({ activeMode }: { activeMode: string }) => {
    composerProbe.threadRenders++
    return <div data-testid="composer-ai-actions" data-active-mode={activeMode} />
  },
}))
// Renders of the header's triage controls and tags row, by name.
const headerRenders = vi.hoisted(() => ({ counts: {} as Record<string, number> }))
const countRender = (name: string) => {
  headerRenders.counts[name] = (headerRenders.counts[name] ?? 0) + 1
}
vi.mock('@/components/admin/conversation/priority-control', () => ({
  PriorityControl: () => {
    countRender('priority')
    return <span data-testid="priority-control" />
  },
}))
vi.mock('@/components/admin/conversation/assignee-control', () => ({
  AssigneeControl: () => {
    countRender('assignee')
    return null
  },
}))
vi.mock('@/components/admin/conversation/channel-badge', () => ({ ChannelBadge: () => null }))
vi.mock('@/components/admin/conversation/sla-chip', () => ({ SlaChip: () => null }))
vi.mock('@/components/admin/conversation/conversation-tags-editor', () => ({
  ConversationTagsEditor: () => {
    countRender('tags')
    return null
  },
}))
vi.mock('@/components/admin/conversation/status-control', () => ({
  StatusControl: ({ status, endReason }: { status: string; endReason?: string | null }) => {
    countRender('status')
    return (
      <span data-testid="status-control" data-status={status} data-end-reason={endReason ?? ''} />
    )
  },
}))
// The detail panel renders whenever the thread does, so it doubles as the
// thread's render counter. The editor stub hands out its latest onChange.
const composer = vi.hoisted(() => ({
  threadRenders: 0,
  onChange: null as ((json: unknown, html: string, markdown: string) => void) | null,
}))
vi.mock('@/components/admin/inbox/inbox-detail-panel', () => ({
  InboxDetailPanel: ({
    openCopilotToken,
    onChanged,
    visible,
  }: {
    openCopilotToken?: number
    onChanged?: () => void
    visible?: boolean
  }) => {
    threadProbe.panelOnChanged.push(onChanged)
    composer.threadRenders++
    return (
      <div
        data-testid="inbox-detail-panel"
        data-open-copilot-token={openCopilotToken}
        data-visible={String(visible)}
      />
    )
  },
}))
vi.mock('@/components/admin/inbox/create-ticket-dialog', () => ({
  CreateTicketDialog: () => null,
}))
vi.mock('@/components/admin/conversation/convert-to-post-dialog', () => ({
  ConvertToPostDialog: () => null,
}))
vi.mock('@/components/admin/conversation/end-conversation-dialog', () => ({
  EndConversationDialog: () => null,
}))
vi.mock('@/components/admin/conversation/share-post-dialog', () => ({
  SharePostDialog: () => null,
}))
vi.mock('@/components/admin/conversation/required-attributes-dialog', () => ({
  RequiredAttributesDialog: () => null,
}))
vi.mock('@/components/admin/users/block-person-control', () => ({
  usePersonBlockStatus: () => ({ blocked: false, isLoading: false }),
}))
vi.mock('@/components/shared/confirm-dialog', () => ({ ConfirmDialog: () => null }))
vi.mock('@/components/admin/conversation/export-transcript-button', () => ({
  downloadTranscriptFile: vi.fn(),
}))
vi.mock('@/components/ui/datetime-picker', () => ({ DateTimePicker: () => null }))
vi.mock('@/components/admin/inbox/ticket-chips', () => ({
  TicketTypeBadge: ({ type }: { type: string }) => (
    <span data-testid="ticket-type-badge">{type}</span>
  ),
  TicketStageChip: () => null,
  TicketStatusChip: ({ status }: { status: { name: string } }) => (
    <span data-testid="ticket-status-chip">{status.name}</span>
  ),
}))
vi.mock('@/components/admin/inbox/ticket-controls', () => ({
  TicketStatusControl: () => <div data-testid="ticket-status-control" />,
  TicketAssigneeControl: () => <div data-testid="ticket-assignee-control" />,
  TicketPriorityControl: () => <div data-testid="ticket-priority-control" />,
}))
// The editor stub keeps the real `editorRef` contract: whichever instance is
// mounted publishes a focus handle, so the composer-focus tests below assert
// against real DOM focus rather than a spy.
vi.mock('@/components/ui/rich-text-editor', async () => {
  const { useImperativeHandle, useRef } = await import('react')
  return {
    RichTextEditor: ({
      placeholder,
      editorRef,
      onDocumentChange,
      mentionItem,
    }: {
      placeholder?: string
      mentionItem?: { kind: string; id: string }
      editorRef?: React.RefObject<{ focus: () => void; clear?: () => void } | null>
      onDocumentChange?: (document: { json(): unknown; html(): string; markdown(): string }) => void
    }) => {
      // The tests type as (json, html, markdown); the composer reads a document.
      const onChange = onDocumentChange
        ? (json: unknown, html: string, markdown: string) =>
            onDocumentChange({ json: () => json, html: () => html, markdown: () => markdown })
        : null
      composerProbe.onChange = onChange
      const areaRef = useRef<HTMLTextAreaElement>(null)
      composer.onChange = onChange
      useImperativeHandle(editorRef, () => ({
        focus: () => areaRef.current?.focus(),
        clear: () => {},
      }))
      return (
        <textarea
          ref={areaRef}
          data-testid="editor"
          data-mention-item={mentionItem ? `${mentionItem.kind}:${mentionItem.id}` : undefined}
          placeholder={placeholder}
          readOnly
        />
      )
    },
  }
})
vi.mock('@/components/shared/composer-attachment-tray', () => ({
  ComposerAttachmentTray: () => null,
}))
vi.mock('@/components/shared/link-preview-card', () => ({ LinkPreviews: () => null }))
vi.mock('@/components/shared/typing-dots', () => ({ TypingDots: () => null }))
vi.mock('@/components/shared/emoji-picker', () => ({
  EmojiPicker: () => <div data-testid="emoji-picker" />,
}))
vi.mock('@/components/shared/spinner', () => ({ Spinner: () => <div data-testid="spinner" /> }))
vi.mock('@/components/shared/empty-state', () => ({
  EmptyState: ({ title }: { title: string }) => <div data-testid="empty-state">{title}</div>,
}))
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }))

vi.mock('@/lib/client/hooks/use-inbox-translation', () => ({
  useInboxTranslation: ({ enabledFlag }: { enabledFlag: boolean }) => {
    threadProbe.translationEnabled.push(enabledFlag)
    return {
      translationFor: () => undefined,
      showSuggestionBanner: false,
      enabled: false,
      togglePending: false,
      toggleEnabled: vi.fn(),
      dismissSuggestion: vi.fn(),
      activateFromSuggestion: vi.fn(),
      detectedLanguageLabel: '',
      overAllowanceNotice: threadProbe.overAllowanceNotice,
    }
  },
}))
vi.mock('@/lib/client/hooks/use-copilot-insert', () => ({ useCopilotInsert: () => vi.fn() }))
vi.mock('@/lib/client/hooks/use-file-upload', () => ({
  useAgentFileUpload: () => ({ upload: vi.fn() }),
}))
const addFiles = vi.fn()
/** Files staged in the composer tray; tests stage some per render. */
const staged = vi.hoisted(() => ({ items: [] as unknown[] }))
const toastSpy = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), toastSpy) }))
vi.mock('@/lib/client/hooks/use-conversation-composer-attachments', () => ({
  useConversationComposerAttachments: () => ({
    items: staged.items,
    attachments: [],
    addFiles,
    remove: vi.fn(),
    retry: vi.fn(),
    clear: vi.fn(),
    restore: vi.fn(),
    uploading: false,
    hasErrors: false,
  }),
}))

vi.mock('@/lib/server/functions/conversation', () => ({
  sendAgentMessageFn: vi.fn(),
  addConversationNoteFn: vi.fn(),
  deleteConversationMessageFn: vi.fn(),
  addMessageReactionFn: vi.fn(),
  removeMessageReactionFn: vi.fn(),
  setMessageFlagFn: vi.fn(),
  markConversationUnreadFromMessageFn: vi.fn(),
  exportConversationTranscriptFn: vi.fn(),
  snoozeConversationFn: vi.fn(),
  setConversationStatusFn: vi.fn(),
}))
vi.mock('@/lib/server/functions/sla', () => ({ removeConversationSlaFn: vi.fn() }))
vi.mock('@/lib/server/functions/blocking', () => ({
  blockPersonFn: vi.fn(),
  unblockPersonFn: vi.fn(),
}))

const {
  mockTicket,
  mockTicketThread,
  mockTicketVariants,
  mockTicketLink,
  mockTicketStatuses,
  mockProvenanceCount,
  mockTrackerLinks,
} = vi.hoisted(() => {
  const mockTicket = {
    id: 'ticket_1',
    number: 1,
    reference: '#1',
    type: 'customer',
    ticketType: null,
    title: 'Cannot log in',
    status: { id: 'ticket_status_1', name: 'Open', color: '#22c55e', category: 'open' },
    stage: { slot: null, label: null },
    priority: 'none',
    requester: null,
    assignee: { principalId: null, displayName: null, teamId: null, teamName: null },
    company: null,
    firstResponseAt: null,
    dueAt: null,
    resolvedAt: null,
    sla: null,
    createdAt: '2026-07-03T00:00:00.000Z',
    updatedAt: '2026-07-03T00:00:00.000Z',
    reopenedCount: 0,
    customAttributes: {},
    lastMessagePreview: 'Help please',
    lastMessageAt: '2026-07-03T00:00:00.000Z',
  } as TicketDTO
  const mockTicketThread = {
    hasMore: false,
    messages: [
      {
        id: 'conversation_msg_1',
        conversationId: null,
        ticketId: 'ticket_1',
        senderType: 'visitor',
        content: 'Help please',
        createdAt: '2026-07-03T00:00:00.000Z',
        author: null,
        attachments: [],
        citations: [],
        isAssistant: false,
        isInternal: false,
        contentJson: null,
        viaEmail: false,
        systemEvent: null,
        reactions: [],
        flaggedAt: null,
        postSuggestion: null,
        translatedFrom: null,
      },
    ],
  }
  // Per-id ticket-detail overrides for tests that need a variant (e.g. a
  // closed-category status) to survive the mount refetch — seeding the query
  // cache alone gets overwritten by the mocked queryFn's canonical row.
  const mockTicketVariants: Record<string, Partial<TicketDTO>> = {}
  // The linked-ticket summary the conversationTicketLink queryFn hands back
  // (null = no linked ticket) and the status catalogue the statuses queryFn
  // serves — object refs so individual tests can flip them per render.
  const mockTicketLink: { value: LinkedTicketSummary | null } = { value: null }
  const mockTicketStatuses: {
    value: { id: string; slug: string; category: string; isDefault: boolean }[]
  } = { value: [] }
  // How many conversations the open ticket was opened from — decides whether
  // the composer offers to share a note at all.
  const mockProvenanceCount = { value: 0 }
  // A tracker's links: the tickets the viewer can see, and a count of the rest.
  const mockTrackerLinks = { value: { linked: [] as unknown[], hiddenCount: 0 } }
  return {
    mockTrackerLinks,
    mockTicket,
    mockTicketThread,
    mockTicketVariants,
    mockTicketLink,
    mockTicketStatuses,
    mockProvenanceCount,
  }
})

vi.mock('@/lib/server/functions/tickets', () => ({
  sendTicketMessageFn: vi.fn(),
  addTicketNoteFn: vi.fn(),
  listTicketMessagesFn: vi.fn().mockResolvedValue(mockTicketThread),
  markTicketUnreadFromMessageFn: vi.fn(),
  markTicketReadFn: vi.fn().mockResolvedValue({ ok: true }),
  getTicketFn: vi.fn().mockResolvedValue(mockTicket),
  setTicketStatusFn: vi.fn(),
  exportTicketTranscriptFn: vi.fn(),
}))
vi.mock('@/lib/client/queries/inbox', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client/queries/inbox')>()),
  inboxQueries: {
    ticketThread: (id: string) => ({
      queryKey: ['ticket-thread', id],
      queryFn: () => Promise.resolve(mockTicketThread),
    }),
    ticketDetail: (id: string) => ({
      queryKey: ['ticket-detail', id],
      queryFn: () => Promise.resolve({ ...mockTicket, ...(mockTicketVariants[id] ?? {}), id }),
    }),
    conversationTicketLink: (id: string) => ({
      queryKey: ['conversation-ticket-link', id],
      queryFn: () => {
        threadProbe.linkFetches++
        return Promise.resolve(mockTicketLink.value)
      },
    }),
  },
  ticketQueries: {
    statuses: () => ({
      queryKey: ['ticket-statuses'],
      queryFn: () => Promise.resolve(mockTicketStatuses.value),
    }),
    provenanceConversations: (id: string) => ({
      queryKey: ['ticket-provenance-conversations', id],
      queryFn: () => Promise.resolve({ count: mockProvenanceCount.value }),
    }),
    links: (id: string) => ({
      queryKey: ['ticket-links', id],
      queryFn: () =>
        Promise.resolve({
          tracker: null,
          trackerHidden: false,
          linked: mockTrackerLinks.value.linked,
          hiddenCount: mockTrackerLinks.value.hiddenCount,
        }),
    }),
  },
}))
vi.mock('@/lib/client/queries/conversation-inbox', () => ({
  conversationInboxQueries: {
    thread: (id: string) => ({
      queryKey: ['conv-thread', id],
      queryFn: async () => {
        if (threadProbe.gate) await threadProbe.gate
        if (threadProbe.fail) throw threadProbe.fail
        return {
          hasMore: false,
          conversation: makeConversation({
            id: id as ConversationDTO['id'],
            ...threadProbe.conversation,
          }),
          messages: [] as AgentConversationMessageDTO[],
        }
      },
    }),
  },
}))

import { AgentConversationThread } from '../agent-conversation-thread'
import type { ThreadComposerHandle } from '../agent-conversation-thread'
import { setConversationStatusFn } from '@/lib/server/functions/conversation'
import { sendTicketMessageFn, setTicketStatusFn } from '@/lib/server/functions/tickets'

afterEach(() => {
  staged.items = []
  threadProbe.fail = null
  threadProbe.conversation = {}
  mockTrackerLinks.value = { linked: [], hiddenCount: 0 }
  mockTicketLink.value = null
  mockTicketStatuses.value = []
  mockProvenanceCount.value = 0
  routeContextState.permissions = ['ticket.view', 'ticket.set_status']
  vi.clearAllMocks()
})

function makeConversation(overrides: Partial<ConversationDTO> = {}): ConversationDTO {
  return {
    id: 'conversation_1' as ConversationDTO['id'],
    status: 'open',
    priority: 'none',
    channel: 'messenger',
    subject: null,
    lastMessagePreview: null,
    lastMessageAt: '2026-07-01T00:00:00.000Z',
    createdAt: '2026-07-01T00:00:00.000Z',
    visitor: { principalId: 'principal_visitor', displayName: 'Vic Visitor', avatarUrl: null },
    assignedAgent: null,
    unreadCount: 0,
    visitorLastReadAt: null,
    agentLastReadAt: null,
    csatRating: null,
    visitorEmail: 'vic@example.com',
    resolvedAt: null,
    snoozedUntil: null,
    assignedTeamId: null,
    endReason: null,
    endNote: null,
    spamReason: null,
    tags: [],
    sla: null,
    customAttributes: {},
    translation: null,
    ...overrides,
  }
}

function renderThread(
  item: { kind: 'conversation' | 'ticket'; id: string },
  extra: { detailPanelShown?: boolean; replyFirst?: boolean } = {}
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <AgentConversationThread
        item={item as never}
        targetMessageId={null}
        onChanged={vi.fn()}
        onBack={vi.fn()}
        onSelectItem={vi.fn()}
        onOpenPost={vi.fn()}
        isVisitorTyping={false}
        isOtherAgentTyping={false}
        {...extra}
      />
    </QueryClientProvider>
  )
}

describe('AgentConversationThread — ticket capability wiring', () => {
  it('a back_office/tracker ticket is note-only: no Reply/Note toggle', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['ticket-detail', 'ticket_tracker'], {
      ...mockTicket,
      id: 'ticket_tracker',
      type: 'tracker',
    })
    client.setQueryData(['ticket-thread', 'ticket_tracker'], mockTicketThread)
    render(
      <QueryClientProvider client={client}>
        <AgentConversationThread
          item={{ kind: 'ticket', id: 'ticket_tracker' } as never}
          targetMessageId={null}
          onChanged={vi.fn()}
          onBack={vi.fn()}
          onSelectItem={vi.fn()}
          onOpenPost={vi.fn()}
          isVisitorTyping={false}
          isOtherAgentTyping={false}
        />
      </QueryClientProvider>
    )
    const editor = await screen.findByTestId('editor')
    expect(editor).toHaveAttribute('placeholder', 'Add an internal note for your team…')
    // Ticket notes store no mentions, but the picker still marks who cannot
    // see this ticket.
    expect(editor).toHaveAttribute('data-mention-item', 'ticket:ticket_tracker')
    expect(screen.queryByText('Reply')).not.toBeInTheDocument()
    expect(screen.queryByText('Note')).not.toBeInTheDocument()
  })

  it('a customer ticket keeps both Reply and Note modes', async () => {
    // Repoint the ticket-detail queryFn for this one render via a fresh client
    // seeded with the customer variant.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['ticket-detail', 'ticket_2'], {
      ...mockTicket,
      id: 'ticket_2',
      type: 'customer',
    })
    client.setQueryData(['ticket-thread', 'ticket_2'], mockTicketThread)
    render(
      <QueryClientProvider client={client}>
        <AgentConversationThread
          item={{ kind: 'ticket', id: 'ticket_2' } as never}
          targetMessageId={null}
          onChanged={vi.fn()}
          onBack={vi.fn()}
          onSelectItem={vi.fn()}
          onOpenPost={vi.fn()}
          isVisitorTyping={false}
          isOtherAgentTyping={false}
        />
      </QueryClientProvider>
    )
    const trigger = await screen.findByRole('button', { name: /^Reply( to Vic Visitor)?$/ })
    fireEvent.click(trigger)
    expect(await screen.findByRole('menuitemradio', { name: 'Note' })).toBeInTheDocument()
  })

  it('offers no share control on a back-office ticket opened from nothing', async () => {
    mockTicketVariants['ticket_bo_solo'] = { type: 'back_office' }
    mockProvenanceCount.value = 0
    renderThread({ kind: 'ticket', id: 'ticket_bo_solo' })

    await screen.findByTestId('editor')
    // Nothing to share to, so the choice is never put in front of the agent.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /share with conversation/i })).toBeNull()
    )
  })

  it('starts a back-office note unshared and only shares it when asked', async () => {
    mockTicketVariants['ticket_bo_linked'] = { type: 'back_office' }
    mockProvenanceCount.value = 1
    renderThread({ kind: 'ticket', id: 'ticket_bo_linked' })

    const share = await screen.findByRole('button', { name: /share with conversation/i })
    // Ticket-only is where every note starts: the control is an unpressed
    // offer, not a mode the composer is already in.
    expect(share).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(share)
    expect(share).toHaveAttribute('aria-pressed', 'true')
  })

  it('an empty back-office ticket says there are no notes, not to message a requester', async () => {
    mockTicketVariants['ticket_bo_empty'] = { type: 'back_office' }
    mockProvenanceCount.value = 0
    const saved = mockTicketThread.messages
    mockTicketThread.messages = []
    try {
      renderThread({ kind: 'ticket', id: 'ticket_bo_empty' })
      expect(await screen.findByText('No notes yet')).toBeInTheDocument()
      expect(screen.queryByText(/requester/i)).toBeNull()
    } finally {
      mockTicketThread.messages = saved
    }
  })

  it('an empty customer ticket still invites the first message to the requester', async () => {
    const saved = mockTicketThread.messages
    mockTicketThread.messages = []
    try {
      renderThread({ kind: 'ticket', id: 'ticket_1' })
      expect(
        await screen.findByText('No replies yet. Send the first message to the requester.')
      ).toBeInTheDocument()
    } finally {
      mockTicketThread.messages = saved
    }
  })

  it('renders the ticket header controls + type badge', async () => {
    renderThread({ kind: 'ticket', id: 'ticket_1' })
    expect(await screen.findByTestId('ticket-type-badge')).toHaveTextContent('customer')
    expect(screen.getByTestId('ticket-status-control')).toBeInTheDocument()
    expect(screen.getByTestId('ticket-assignee-control')).toBeInTheDocument()
    expect(screen.getByTestId('ticket-priority-control')).toBeInTheDocument()
  })
})

describe('AgentConversationThread — tracker Reply all mode', () => {
  function renderTracker(composerRef?: React.RefObject<ThreadComposerHandle | null>) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['ticket-detail', 'ticket_tracker'], {
      ...mockTicket,
      id: 'ticket_tracker',
      type: 'tracker',
    })
    client.setQueryData(['ticket-thread', 'ticket_tracker'], mockTicketThread)
    mockTicketVariants.ticket_tracker = { type: 'tracker' }
    return render(
      <QueryClientProvider client={client}>
        <AgentConversationThread
          item={{ kind: 'ticket', id: 'ticket_tracker' } as never}
          targetMessageId={null}
          onChanged={vi.fn()}
          onBack={vi.fn()}
          onSelectItem={vi.fn()}
          onOpenPost={vi.fn()}
          isVisitorTyping={false}
          isOtherAgentTyping={false}
          composerRef={composerRef}
        />
      </QueryClientProvider>
    )
  }

  async function chooseReplyAll() {
    fireEvent.click(await screen.findByRole('button', { name: 'Internal note' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Reply all' }))
    await waitFor(() =>
      expect(screen.getByTestId('editor')).not.toHaveAttribute(
        'placeholder',
        'Add an internal note for your team…'
      )
    )
  }

  afterEach(() => {
    delete mockTicketVariants.ticket_tracker
  })

  it('offers Note (the default) and Reply all to a teammate who may reply', async () => {
    routeContextState.permissions = ['ticket.view', 'ticket.reply']
    renderTracker()
    const editor = await screen.findByTestId('editor')
    expect(editor).toHaveAttribute('placeholder', 'Add an internal note for your team…')
    fireEvent.click(await screen.findByRole('button', { name: 'Internal note' }))
    expect(await screen.findByRole('menuitemradio', { name: 'Reply all' })).toBeInTheDocument()
    expect(screen.getByRole('menuitemradio', { name: 'Note' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitemradio', { name: 'Reply' })).not.toBeInTheDocument()
  })

  it('keeps a tracker note-only for a teammate without ticket.reply', async () => {
    routeContextState.permissions = ['ticket.view', 'ticket.note']
    renderTracker()
    await screen.findByTestId('editor')
    expect(screen.queryByRole('button', { name: 'Internal note' })).not.toBeInTheDocument()
  })

  it('asks for a reply to every linked ticket, not to a requester the tracker lacks', async () => {
    routeContextState.permissions = ['ticket.view', 'ticket.reply']
    renderTracker()
    await chooseReplyAll()
    expect(screen.getByTestId('editor')).toHaveAttribute(
      'placeholder',
      "Reply to every linked ticket's requester…"
    )
  })

  it('has no attach button in Reply all mode, and keeps it for a note', async () => {
    routeContextState.permissions = ['ticket.view', 'ticket.reply']
    renderTracker()
    expect(await screen.findByRole('button', { name: 'Attach files' })).toBeInTheDocument()
    await chooseReplyAll()
    expect(screen.queryByRole('button', { name: 'Attach files' })).not.toBeInTheDocument()
  })

  it('says how many linked tickets the reply reaches and how many you cannot access', async () => {
    routeContextState.permissions = ['ticket.view', 'ticket.reply']
    mockTrackerLinks.value = { linked: [{ id: 'ticket_a' }], hiddenCount: 2 }
    renderTracker()
    await chooseReplyAll()
    expect(
      await screen.findByText("3 linked tickets · includes 2 you can't access")
    ).toBeInTheDocument()
  })

  it('shows no count line when every linked ticket is visible', async () => {
    routeContextState.permissions = ['ticket.view', 'ticket.reply']
    mockTrackerLinks.value = { linked: [{ id: 'ticket_a' }], hiddenCount: 0 }
    renderTracker()
    await chooseReplyAll()
    expect(screen.queryByText(/you can't access/)).not.toBeInTheDocument()
  })

  it('the reply shortcut keeps Note and says why when files are staged', async () => {
    routeContextState.permissions = ['ticket.view', 'ticket.reply']
    staged.items = [{ id: 'f1', name: 'acme.png', status: 'done' }]
    const composerRef = createRef<ThreadComposerHandle>()
    renderTracker(composerRef)
    await screen.findByRole('button', { name: 'Internal note' })
    act(() => composerRef.current?.focusComposer('reply'))
    expect(toastSpy.error).toHaveBeenCalledWith(
      "Reply all can't include files. Remove them to switch."
    )
    expect(screen.getByTestId('editor')).toHaveAttribute(
      'placeholder',
      'Add an internal note for your team…'
    )
  })

  it('keeps Note and says why when files are staged and Reply all is chosen', async () => {
    routeContextState.permissions = ['ticket.view', 'ticket.reply']
    staged.items = [{ id: 'f1', name: 'acme.png', status: 'done' }]
    renderTracker()
    fireEvent.click(await screen.findByRole('button', { name: 'Internal note' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Reply all' }))
    expect(toastSpy.error).toHaveBeenCalledWith(
      "Reply all can't include files. Remove them to switch."
    )
    expect(screen.getByTestId('editor')).toHaveAttribute(
      'placeholder',
      'Add an internal note for your team…'
    )
  })

  it('stages no pasted file in Reply all mode, and says why', async () => {
    routeContextState.permissions = ['ticket.view', 'ticket.reply']
    renderTracker()
    await chooseReplyAll()
    const file = new File(['x'], 'acme.png', { type: 'image/png' })
    const box = document.querySelector('[data-inbox-composer]') as HTMLElement
    fireEvent.paste(box, { clipboardData: { files: [file] } })
    expect(addFiles).not.toHaveBeenCalled()
    expect(toastSpy.error).toHaveBeenCalledWith("Reply all can't include files.")
  })

  it('sends a Reply all as a reply-all on the tracker', async () => {
    routeContextState.permissions = ['ticket.view', 'ticket.reply']
    vi.mocked(sendTicketMessageFn).mockResolvedValue({
      message: mockTicketThread.messages[0],
    } as never)
    renderTracker()
    await chooseReplyAll()
    await waitFor(() => expect(composerProbe.onChange).not.toBeNull())
    act(() =>
      composerProbe.onChange?.(
        {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fixed' }] }],
        },
        '<p>Fixed</p>',
        'Fixed'
      )
    )
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() =>
      expect(sendTicketMessageFn).toHaveBeenCalledWith({
        data: expect.objectContaining({ ticketId: 'ticket_tracker', replyAll: true }),
      })
    )
  })
})

describe('AgentConversationThread — conversation kind unaffected', () => {
  it('still renders the conversation detail panel and the Reply/Note switcher', async () => {
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    const trigger = await screen.findByRole('button', { name: /^Reply( to Vic Visitor)?$/ })
    fireEvent.click(trigger)
    expect(await screen.findByRole('menuitemradio', { name: 'Note' })).toBeInTheDocument()
    expect(screen.getByTestId('inbox-detail-panel')).toBeInTheDocument()
    expect(screen.getByTestId('composer-ai-actions')).toHaveAttribute('data-active-mode', 'reply')
  })
})

describe('AgentConversationThread — a conversation the server answers NotFound for', () => {
  it('shows "Conversation not found" with no Close and no reply box', async () => {
    threadProbe.fail = Object.assign(new Error('Conversation not found'), {
      code: 'CONVERSATION_NOT_FOUND',
      statusCode: 404,
    })
    renderThread({ kind: 'conversation', id: 'conversation_hidden' })
    expect(await screen.findByTestId('empty-state')).toHaveTextContent('Conversation not found')
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /^Reply( to Vic Visitor)?$/ })
    ).not.toBeInTheDocument()
  })

  it('does not show the not-found state for any other failure', async () => {
    threadProbe.fail = Object.assign(new Error('Something went wrong on our side.'), {
      reference: 'ABCD-1234',
    })
    renderThread({ kind: 'conversation', id: 'conversation_broken' })
    // Wait for the read to settle, then check the pane did not claim NotFound.
    await screen.findByRole('button', { name: /^Reply( to Vic Visitor)?$/ })
    expect(screen.queryByText('Conversation not found')).not.toBeInTheDocument()
  })
})

describe('AgentConversationThread: reply first (the Try Messenger sheet)', () => {
  it('keeps Close filled and the send button an icon in the inbox', async () => {
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    expect((await screen.findByRole('button', { name: 'Close' })).className).toContain('bg-primary')
    expect(screen.getByRole('button', { name: 'Send reply' }).textContent).toBe('')
  })

  it('makes the reply the primary action and quiets Close', async () => {
    renderThread({ kind: 'conversation', id: 'conversation_1' }, { replyFirst: true })
    const close = await screen.findByRole('button', { name: 'Close' })
    expect(close.className).not.toContain('bg-primary')
    const send = screen.getByRole('button', { name: 'Send reply' })
    expect(send.textContent).toBe('Send')
    expect(send.className).toContain('bg-primary')
  })
})

describe('AgentConversationThread: details toggle below the inline panel width', () => {
  it('offers a Details button that opens the details content in a sheet', async () => {
    renderThread({ kind: 'conversation', id: 'conversation_1' }, { detailPanelShown: false })
    const toggle = await screen.findByRole('button', { name: 'Details' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(toggle)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByTestId('inbox-detail-panel')).toHaveAttribute('data-visible', 'true')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('has no Details button where the panel is inline', async () => {
    renderThread({ kind: 'conversation', id: 'conversation_1' }, { detailPanelShown: true })
    await screen.findByRole('button', { name: 'Snooze' })
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull()
  })
})

/** A minimal, valid `AgentConversationMessageDTO` — every field the type
 *  requires, only `id`/`senderType` varied per test. */
function makeMessage(
  overrides: Partial<AgentConversationMessageDTO> = {}
): AgentConversationMessageDTO {
  return {
    id: 'conversation_msg_1' as AgentConversationMessageDTO['id'],
    conversationId: 'conversation_suggest' as ConversationDTO['id'],
    ticketId: null,
    senderType: 'visitor',
    content: 'It is still broken',
    createdAt: '2026-07-09T00:00:00.000Z',
    author: null,
    attachments: [],
    citations: [],
    isAssistant: false,
    isInternal: false,
    contentJson: null,
    viaEmail: false,
    systemEvent: null,
    reactions: [],
    flaggedAt: null,
    postSuggestion: null,
    translatedFrom: null,
    ...overrides,
  } as AgentConversationMessageDTO
}

describe('AgentConversationThread — openCopilotToken forwarding', () => {
  it("the route's openCopilotToken reaches the detail panel UNTOUCHED", async () => {
    // The route owns the one open-Copilot signal; this component forwards it
    // verbatim (no local counter merged in), so the panel's 0-sentinel
    // semantics read the route's real token.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['conv-thread', 'conversation_suggest'], {
      hasMore: false,
      conversation: makeConversation({ id: 'conversation_suggest' as ConversationDTO['id'] }),
      messages: [makeMessage({ id: 'conversation_msg_1' as never, senderType: 'visitor' })],
    })
    render(
      <QueryClientProvider client={client}>
        <AgentConversationThread
          item={{ kind: 'conversation', id: 'conversation_suggest' } as never}
          targetMessageId={null}
          onChanged={vi.fn()}
          onBack={vi.fn()}
          onSelectItem={vi.fn()}
          onOpenPost={vi.fn()}
          isVisitorTyping={false}
          isOtherAgentTyping={false}
          openCopilotToken={7}
        />
      </QueryClientProvider>
    )
    expect(await screen.findByTestId('inbox-detail-panel')).toHaveAttribute(
      'data-open-copilot-token',
      '7'
    )
  })
})

describe('AgentConversationThread — close with a linked ticket', () => {
  const openLink: LinkedTicketSummary = {
    id: 'ticket_9' as LinkedTicketSummary['id'],
    number: 1042,
    title: 'Billing issue',
    statusName: 'Open',
    statusCategory: 'open',
    ticketTypeId: null,
  }

  it('a plain close (no linked ticket) skips the confirm and closes directly', async () => {
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }))
    await waitFor(() => expect(setConversationStatusFn).toHaveBeenCalled())
    expect(screen.queryByText(/is still open/)).not.toBeInTheDocument()
    expect(setTicketStatusFn).not.toHaveBeenCalled()
  })

  it('closing with an OPEN linked ticket asks first; "Close conversation only" leaves the ticket alone', async () => {
    mockTicketLink.value = openLink
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }))
    expect(await screen.findByText('Ticket #1042 is still open')).toBeInTheDocument()
    // Nothing has happened yet — the guard held the close.
    expect(setConversationStatusFn).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Close conversation only' }))
    await waitFor(() => expect(setConversationStatusFn).toHaveBeenCalled())
    expect(setTicketStatusFn).not.toHaveBeenCalled()
  })

  it('"Resolve ticket and close" stamps the resolved status on the linked ticket, then closes', async () => {
    mockTicketLink.value = openLink
    // A closed-category default that ISN'T 'resolved' proves the resolve
    // picks the 'resolved' slug over resolveDefaultClosedStatusId's default.
    mockTicketStatuses.value = [
      { id: 'ticket_status_new', slug: 'new', category: 'open', isDefault: true },
      { id: 'ticket_status_wont_do', slug: 'wont_do', category: 'closed', isDefault: true },
      { id: 'ticket_status_resolved', slug: 'resolved', category: 'closed', isDefault: false },
    ]
    // useSetTicketStatus seeds the detail cache with the fn's return value.
    vi.mocked(setTicketStatusFn).mockResolvedValue({
      ...mockTicket,
      id: 'ticket_9',
    } as TicketDTO)
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }))
    expect(await screen.findByText('Ticket #1042 is still open')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Resolve ticket and close' }))
    await waitFor(() => expect(setConversationStatusFn).toHaveBeenCalled())
    expect(setTicketStatusFn).toHaveBeenCalledWith({
      data: { ticketId: 'ticket_9', statusId: 'ticket_status_resolved' },
    })
  })

  it('a closed-category linked ticket skips the confirm entirely', async () => {
    mockTicketLink.value = { ...openLink, statusName: 'Resolved', statusCategory: 'closed' }
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }))
    await waitFor(() => expect(setConversationStatusFn).toHaveBeenCalled())
    expect(screen.queryByText(/is still open/)).not.toBeInTheDocument()
    expect(setTicketStatusFn).not.toHaveBeenCalled()
  })
})

describe('AgentConversationThread — B24 ticket-permission gating', () => {
  const openLink: LinkedTicketSummary = {
    id: 'ticket_9' as LinkedTicketSummary['id'],
    number: 1042,
    title: 'Billing issue',
    statusName: 'Open',
    statusCategory: 'open',
    ticketTypeId: null,
  }

  it('a view-only agent (no ticket.set_status) gets the inert status chip, not the dropdown', async () => {
    routeContextState.permissions = ['ticket.view']
    renderThread({ kind: 'ticket', id: 'ticket_1' })
    expect(await screen.findByTestId('ticket-status-chip')).toBeInTheDocument()
    expect(screen.queryByTestId('ticket-status-control')).not.toBeInTheDocument()
  })

  it('an agent without ticket.view sees no linked-ticket pill on a conversation (the 403-bound detail fetch stays disabled)', async () => {
    routeContextState.permissions = []
    mockTicketLink.value = openLink
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    // The thread itself renders fine — only the ticket affordance is gone.
    await screen.findByRole('button', { name: /^Reply( to Vic Visitor)?$/ })
    expect(screen.queryByTestId('ticket-status-control')).not.toBeInTheDocument()
    expect(screen.queryByTestId('ticket-status-chip')).not.toBeInTheDocument()
  })

  it('the close confirm hides "Resolve ticket and close" without ticket.set_status', async () => {
    routeContextState.permissions = ['ticket.view']
    mockTicketLink.value = openLink
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }))
    expect(await screen.findByText('Ticket #1042 is still open')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Resolve ticket and close' })
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close conversation only' }))
    await waitFor(() => expect(setConversationStatusFn).toHaveBeenCalled())
    expect(setTicketStatusFn).not.toHaveBeenCalled()
  })
})

describe('AgentConversationThread — composer focus handle', () => {
  function renderWithHandle(item: { kind: 'conversation' | 'ticket'; id: string }) {
    const composerRef = createRef<ThreadComposerHandle>()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <AgentConversationThread
          item={item as never}
          targetMessageId={null}
          onChanged={vi.fn()}
          onBack={vi.fn()}
          onSelectItem={vi.fn()}
          onOpenPost={vi.fn()}
          isVisitorTyping={false}
          isOtherAgentTyping={false}
          composerRef={composerRef}
        />
      </QueryClientProvider>
    )
    return composerRef
  }

  it('focusComposer("note") switches the thread into note mode and focuses the note editor', async () => {
    const composerRef = renderWithHandle({ kind: 'conversation', id: 'conversation_1' })
    const reply = await screen.findByTestId('editor')
    expect(reply).toHaveAttribute('placeholder', 'Type your reply…')

    act(() => composerRef.current?.focusComposer('note'))

    // The note editor replaces the reply editor in the same commit; the focus
    // lands on the newly mounted one, not the unmounted reply editor.
    const note = screen.getByTestId('editor')
    expect(note).toHaveAttribute('placeholder', 'Add an internal note for your team…')
    expect(document.activeElement).toBe(note)
    expect(screen.getByRole('button', { name: 'Add note' })).toHaveTextContent('Add note')
  })

  it('the note editor checks mentions against the open conversation; the reply editor does not', async () => {
    const composerRef = renderWithHandle({ kind: 'conversation', id: 'conversation_1' })
    const reply = await screen.findByTestId('editor')
    expect(reply).not.toHaveAttribute('data-mention-item')

    act(() => composerRef.current?.focusComposer('note'))

    expect(screen.getByTestId('editor')).toHaveAttribute(
      'data-mention-item',
      'conversation:conversation_1'
    )
  })

  it('marks the composer box so the inbox Escape binding can find it from the editor', async () => {
    const composerRef = renderWithHandle({ kind: 'conversation', id: 'conversation_1' })
    const editor = await screen.findByTestId('editor')
    expect(editor.closest('[data-inbox-composer]')).not.toBeNull()

    // The marker follows the note composer too — the modes share one box.
    act(() => composerRef.current?.focusComposer('note'))
    expect(screen.getByTestId('editor').closest('[data-inbox-composer]')).not.toBeNull()
  })

  // The editor inside is borderless, so the box is the only place focus shows.
  // Both modes keep a cue, and it is neutral: never the brand or note amber.
  it('shows a neutral focus cue on the composer box in reply and note mode', async () => {
    const composerRef = renderWithHandle({ kind: 'conversation', id: 'conversation_1' })
    const focusClasses = () =>
      (screen.getByTestId('editor').closest('[data-inbox-composer]') as HTMLElement).className
        .split(/\s+/)
        .filter((c) => c.startsWith('focus-within:'))

    await screen.findByTestId('editor')
    expect(focusClasses().some((c) => c.includes('-ring'))).toBe(true)

    act(() => composerRef.current?.focusComposer('note'))
    expect(focusClasses().some((c) => c.includes('-ring'))).toBe(true)
    expect(focusClasses().some((c) => /amber|primary/.test(c))).toBe(false)
  })

  it('pasting an image on the composer stages the attachment tray, not an inline node', async () => {
    renderWithHandle({ kind: 'conversation', id: 'conversation_1' })
    const editor = await screen.findByTestId('editor')
    const box = editor.closest('[data-inbox-composer]')
    expect(box).not.toBeNull()
    const file = new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: 'image/png' })
    fireEvent.paste(box as HTMLElement, {
      clipboardData: { files: [file], items: [] },
    })
    expect(addFiles).toHaveBeenCalledWith([file])
  })

  it('focusComposer("reply") focuses the reply editor already showing, leaving the mode alone', async () => {
    const composerRef = renderWithHandle({ kind: 'conversation', id: 'conversation_1' })
    await screen.findByTestId('editor')

    act(() => composerRef.current?.focusComposer('reply'))

    const editor = screen.getByTestId('editor')
    expect(editor).toHaveAttribute('placeholder', 'Type your reply…')
    expect(document.activeElement).toBe(editor)
  })

  it('a note-only ticket coerces focusComposer("reply") onto the note composer', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['ticket-detail', 'ticket_tracker'], {
      ...mockTicket,
      id: 'ticket_tracker',
      type: 'tracker',
    })
    client.setQueryData(['ticket-thread', 'ticket_tracker'], mockTicketThread)
    const composerRef = createRef<ThreadComposerHandle>()
    render(
      <QueryClientProvider client={client}>
        <AgentConversationThread
          item={{ kind: 'ticket', id: 'ticket_tracker' } as never}
          targetMessageId={null}
          onChanged={vi.fn()}
          onBack={vi.fn()}
          onSelectItem={vi.fn()}
          onOpenPost={vi.fn()}
          isVisitorTyping={false}
          isOtherAgentTyping={false}
          composerRef={composerRef}
        />
      </QueryClientProvider>
    )
    await screen.findByTestId('editor')

    act(() => composerRef.current?.focusComposer('reply'))

    const editor = screen.getByTestId('editor')
    expect(editor).toHaveAttribute('placeholder', 'Add an internal note for your team…')
    expect(document.activeElement).toBe(editor)
    expect(screen.getByRole('button', { name: 'Add note' })).toHaveTextContent('Add note')
  })

  it('openMacros() opens the macro picker on the open conversation', async () => {
    const composerRef = renderWithHandle({ kind: 'conversation', id: 'conversation_1' })
    const picker = await screen.findByTestId('macro-picker')
    expect(picker).toHaveAttribute('data-open', 'false')

    act(() => composerRef.current?.openMacros())

    expect(screen.getByTestId('macro-picker')).toHaveAttribute('data-open', 'true')
  })

  it('openMacros() from note mode returns the thread to reply and opens the picker', async () => {
    const composerRef = renderWithHandle({ kind: 'conversation', id: 'conversation_1' })
    await screen.findByTestId('editor')
    act(() => composerRef.current?.focusComposer('note'))
    expect(screen.queryByTestId('macro-picker')).not.toBeInTheDocument()

    act(() => composerRef.current?.openMacros())

    expect(screen.getByTestId('editor')).toHaveAttribute('placeholder', 'Type your reply…')
    expect(screen.getByTestId('macro-picker')).toHaveAttribute('data-open', 'true')
  })

  it('openMacros() is a no-op on a note-only ticket (no picker renders there)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['ticket-detail', 'ticket_tracker'], {
      ...mockTicket,
      id: 'ticket_tracker',
      type: 'tracker',
    })
    client.setQueryData(['ticket-thread', 'ticket_tracker'], mockTicketThread)
    const composerRef = createRef<ThreadComposerHandle>()
    render(
      <QueryClientProvider client={client}>
        <AgentConversationThread
          item={{ kind: 'ticket', id: 'ticket_tracker' } as never}
          targetMessageId={null}
          onChanged={vi.fn()}
          onBack={vi.fn()}
          onSelectItem={vi.fn()}
          onOpenPost={vi.fn()}
          isVisitorTyping={false}
          isOtherAgentTyping={false}
          composerRef={composerRef}
        />
      </QueryClientProvider>
    )
    await screen.findByTestId('editor')

    act(() => composerRef.current?.openMacros())

    expect(screen.queryByTestId('macro-picker')).not.toBeInTheDocument()
  })
})

describe('AgentConversationThread: typing signal', () => {
  const blankDoc = { type: 'doc', content: [{ type: 'paragraph' }] }
  const docWith = (text: string) => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  })

  it('an update that leaves the blank composer blank neither signals typing nor re-renders', async () => {
    const sendTyping = vi.fn()
    composerProbe.sendTyping = sendTyping
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    await screen.findByTestId('editor')
    await waitFor(() => expect(composerProbe.onChange).not.toBeNull())
    const rendersBefore = composerProbe.threadRenders

    // What an editor reports when it mounts or toggles editable on an empty doc.
    act(() => composerProbe.onChange?.(blankDoc, '<p></p>', ''))

    expect(sendTyping).not.toHaveBeenCalled()
    expect(composerProbe.threadRenders).toBe(rendersBefore)
  })

  it('typing into the reply composer still signals typing', async () => {
    const sendTyping = vi.fn()
    composerProbe.sendTyping = sendTyping
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    await screen.findByTestId('editor')
    await waitFor(() => expect(composerProbe.onChange).not.toBeNull())

    act(() => composerProbe.onChange?.(docWith('H'), '<p>H</p>', 'H'))

    expect(sendTyping).toHaveBeenCalledTimes(1)
  })

  it('shows the other draft inline and jumps back to it', async () => {
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    const trigger = await screen.findByRole('button', { name: 'Reply to Vic Visitor' })
    await waitFor(() => expect(composerProbe.onChange).not.toBeNull())
    act(() => composerProbe.onChange?.(docWith('Hi'), '<p>Hi</p>', 'Hi'))
    fireEvent.click(trigger)
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Note' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Reply draft' }))
    expect(await screen.findByRole('button', { name: 'Send reply' })).not.toBeDisabled()
    expect(screen.queryByText('Note draft')).toBeNull()
  })

  it('clearing a typed reply back to blank updates the draft', async () => {
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    await screen.findByTestId('editor')
    await waitFor(() => expect(composerProbe.onChange).not.toBeNull())
    const send = () => screen.getByRole('button', { name: 'Send reply' })

    act(() => composerProbe.onChange?.(docWith('Hi'), '<p>Hi</p>', 'Hi'))
    expect(send()).not.toBeDisabled()
    act(() => composerProbe.onChange?.(blankDoc, '<p></p>', ''))
    expect(send()).toBeDisabled()
  })
})

describe('AgentConversationThread: marking read', () => {
  it("reads through the conversation's own agent watermark", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['conv-thread', 'conversation_read'], {
      hasMore: false,
      conversation: makeConversation({
        id: 'conversation_read' as ConversationDTO['id'],
        agentLastReadAt: '2026-07-02T10:00:00.000Z',
      }),
      messages: [makeMessage({ conversationId: 'conversation_read' as never })],
    })
    render(
      <QueryClientProvider client={client}>
        <AgentConversationThread
          item={{ kind: 'conversation', id: 'conversation_read' } as never}
          targetMessageId={null}
          onChanged={vi.fn()}
          onBack={vi.fn()}
          onSelectItem={vi.fn()}
          onOpenPost={vi.fn()}
          isVisitorTyping={false}
          isOtherAgentTyping={false}
        />
      </QueryClientProvider>
    )
    await screen.findByTestId('editor')
    expect(composerProbe.markRead?.readThrough).toBe('2026-07-02T10:00:00.000Z')
  })

  it('clears the row in the cached inbox lists after a read instead of refreshing the inbox', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const listKey = ['admin', 'inbox', 'conversations', 'view:mine', 'open', 'all', '']
    client.setQueryData(listKey, {
      conversations: [
        makeConversation({ id: 'conversation_read' as ConversationDTO['id'], unreadCount: 3 }),
      ],
      hasMore: false,
      nextCursor: null,
    })
    const onChanged = vi.fn()
    render(
      <QueryClientProvider client={client}>
        <AgentConversationThread
          item={{ kind: 'conversation', id: 'conversation_read' } as never}
          targetMessageId={null}
          onChanged={onChanged}
          onBack={vi.fn()}
          onSelectItem={vi.fn()}
          onOpenPost={vi.fn()}
          isVisitorTyping={false}
          isOtherAgentTyping={false}
        />
      </QueryClientProvider>
    )
    await screen.findByTestId('editor')

    act(() => composerProbe.markRead?.onMarked?.())

    expect(onChanged).not.toHaveBeenCalled()
    const list = client.getQueryData<{ conversations: ConversationDTO[] }>(listKey)
    expect(list?.conversations[0].unreadCount).toBe(0)
  })
})

describe('AgentConversationThread: reads that ride with the thread', () => {
  it('asks for the ticket link and the translation preference only once the thread has loaded', async () => {
    let open!: () => void
    threadProbe.gate = new Promise<void>((resolve) => (open = resolve))
    threadProbe.linkFetches = 0
    threadProbe.translationEnabled = []
    renderThread({ kind: 'conversation', id: 'conversation_gated' })

    // The thread request loads both and seeds them, so while it is in
    // flight neither asks on its own.
    await new Promise((r) => setTimeout(r, 20))
    expect(threadProbe.linkFetches).toBe(0)
    expect(threadProbe.translationEnabled.length).toBeGreaterThan(0)
    expect(threadProbe.translationEnabled.every((on) => !on)).toBe(true)

    act(() => open())
    await screen.findByTestId('editor')
    expect(threadProbe.translationEnabled.at(-1)).toBe(true)
    threadProbe.gate = null
  })
})

describe('AgentConversationThread: inbox translation past the AI allowance', () => {
  it('shows the notice above the composer, and nothing when there is none', async () => {
    threadProbe.overAllowanceNotice =
      'AI usage for this period is used up. Translation keeps working. Upgrade your plan for more.'
    renderThread({ kind: 'conversation', id: 'conversation_over_allowance' })
    expect(
      await screen.findByText(
        'AI usage for this period is used up. Translation keeps working. Upgrade your plan for more.'
      )
    ).toBeTruthy()
    cleanup()

    threadProbe.overAllowanceNotice = null
    renderThread({ kind: 'conversation', id: 'conversation_within_allowance' })
    await screen.findByTestId('editor')
    expect(screen.queryByText(/AI usage/)).toBeNull()
  })
})

describe('AgentConversationThread: stable props for memoized children', () => {
  it('hands the detail panel the same refresh handler across thread re-renders', async () => {
    threadProbe.panelOnChanged = []
    renderThread({ kind: 'conversation', id: 'conversation_stable' })
    await screen.findByTestId('inbox-detail-panel')
    await waitFor(() => expect(composerProbe.onChange).not.toBeNull())
    const rendersBefore = threadProbe.panelOnChanged.length

    // The first character re-renders the thread: the reply becomes sendable.
    act(() =>
      composerProbe.onChange?.(
        { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }] },
        '<p>Hi</p>',
        'Hi'
      )
    )

    expect(threadProbe.panelOnChanged.length).toBeGreaterThan(rendersBefore)
    expect(new Set(threadProbe.panelOnChanged.slice(rendersBefore - 1)).size).toBe(1)
  })
})

describe('AgentConversationThread: virtualizer re-renders', () => {
  it('re-renders the message list, not the rest of the thread, when the list is measured', async () => {
    renderThread({ kind: 'conversation', id: 'conversation_measured' })
    await screen.findByTestId('thread-viewport')
    await waitFor(() => expect(composerProbe.onChange).not.toBeNull())
    const rendersBefore = composerProbe.threadRenders

    act(() => threadProbe.remeasure())
    act(() => threadProbe.remeasure())

    expect(composerProbe.threadRenders).toBe(rendersBefore)
  })
})

describe('AgentConversationThread: triage controls beside the detail panel', () => {
  it('leaves the header copies out where the detail panel shows them', async () => {
    renderThread({ kind: 'conversation', id: 'conversation_wide' }, { detailPanelShown: true })
    const panel = await screen.findByTestId('inbox-detail-panel')

    expect(screen.queryByTestId('priority-control')).not.toBeInTheDocument()
    expect(panel).toHaveAttribute('data-visible', 'true')
  })

  it('keeps them in the header where the detail panel does not show', async () => {
    renderThread({ kind: 'conversation', id: 'conversation_narrow' })
    const panel = await screen.findByTestId('inbox-detail-panel')

    expect(screen.getByTestId('priority-control')).toBeInTheDocument()
    expect(panel).toHaveAttribute('data-visible', 'false')
  })
})

describe('AgentConversationThread: a spam-ended thread below the inline panel width', () => {
  it("hands the header's status control the spam marker, so it offers restore", async () => {
    threadProbe.conversation = { status: 'closed', endReason: 'spam', spamReason: 'burst_rate' }
    renderThread({ kind: 'conversation', id: 'conversation_spam' }, { detailPanelShown: false })
    const control = await screen.findByTestId('status-control')
    await waitFor(() => expect(control).toHaveAttribute('data-status', 'closed'))
    expect(control).toHaveAttribute('data-end-reason', 'spam')
  })
})

describe('AgentConversationThread composer typing', () => {
  const doc = (text: string) => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  })
  /** Feed the composer one character at a time, as the editor does. */
  const type = (from: string, to: string) => {
    for (let i = from.length + 1; i <= to.length; i++) {
      act(() => composer.onChange!(doc(to.slice(0, i)), '', to.slice(0, i)))
    }
  }

  it('re-renders the thread when the reply becomes sendable, not per keystroke', async () => {
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    await screen.findByTestId('inbox-detail-panel')
    const send = screen.getByRole('button', { name: 'Send reply' })
    expect(send).toBeDisabled()

    type('', 'H')
    expect(send).toBeEnabled()

    composer.threadRenders = 0
    type('H', 'Hello there')
    expect(composer.threadRenders).toBe(0)
  })

  it('keeps the header controls out of the render the first character causes', async () => {
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    await screen.findByTestId('inbox-detail-panel')
    expect(Object.keys(headerRenders.counts).sort()).toEqual([
      'assignee',
      'priority',
      'status',
      'tags',
    ])
    const before = { ...headerRenders.counts }
    composer.threadRenders = 0

    type('', 'H')

    // The thread did re-render (the reply became sendable) ...
    expect(composer.threadRenders).toBeGreaterThan(0)
    // ... and the header controls did not.
    expect(headerRenders.counts).toEqual(before)
  })

  it('sends the reply as typed and empties the composer', async () => {
    const { sendAgentMessageFn } = await import('@/lib/server/functions/conversation')
    vi.mocked(sendAgentMessageFn).mockResolvedValue({} as never)
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    await screen.findByTestId('inbox-detail-panel')

    type('', 'Hello there')
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))

    await waitFor(() => expect(sendAgentMessageFn).toHaveBeenCalledTimes(1))
    expect(vi.mocked(sendAgentMessageFn).mock.calls[0]![0]).toMatchObject({
      data: { content: 'Hello there', contentJson: doc('Hello there') },
    })
    expect(screen.getByRole('button', { name: 'Send reply' })).toBeDisabled()
  })

  it('repeats the attempt id when a failed reply is sent again, and renews it after a success', async () => {
    const { sendAgentMessageFn } = await import('@/lib/server/functions/conversation')
    const send = vi.mocked(sendAgentMessageFn)
    send.mockReset()
    // The reply was stored, but the answer never arrived.
    send.mockRejectedValueOnce(new Error('Failed to fetch'))
    send.mockResolvedValue({} as never)
    renderThread({ kind: 'conversation', id: 'conversation_1' })
    await screen.findByTestId('inbox-detail-panel')
    const attemptOf = (call: number) =>
      (send.mock.calls[call]![0] as { data: { attemptId?: string } }).data.attemptId

    type('', 'Hello there')
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(toastSpy.error).toHaveBeenCalledWith('Failed to send message'))
    // The draft is back in the composer: Send sends it again.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send reply' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    expect(send.mock.calls[1]![0]).toMatchObject({ data: { content: 'Hello there' } })
    expect(attemptOf(0)).toMatch(/^[0-9a-f-]{36}$/)
    expect(attemptOf(1)).toBe(attemptOf(0))

    // The same words sent after a confirmed send are a new reply.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send reply' })).toBeDisabled())
    type('', 'Hello there')
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3))
    expect(attemptOf(2)).not.toBe(attemptOf(0))
  })
})
