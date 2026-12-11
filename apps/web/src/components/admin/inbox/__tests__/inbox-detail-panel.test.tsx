// @vitest-environment happy-dom
/**
 * <InboxDetailPanel> tab host (COPILOT-SIDEBAR-UX.md B.1; unified inbox §2.7):
 * the Copilot tab only renders when the viewer holds `copilot.use`. Without
 * that permission, there is no Tabs wrapper at all — the panel renders the
 * exact same Details content as before Copilot existed.
 *
 * Heavy child controls (tags/attributes/priority/assignee/status/company)
 * are stubbed: this test is about the tab host, not those controls, and
 * several of them fire unconditional queries that would otherwise hit real
 * server functions.
 */
import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ConversationDTO } from '@/lib/shared/conversation/types'
import type { TicketDTO } from '@/lib/server/domains/tickets'
import type { FeatureFlags } from '@/lib/shared/types/settings'

afterEach(cleanup)

vi.mock('@/components/admin/conversation/priority-control', () => ({
  PriorityControl: () => null,
}))
vi.mock('@/components/admin/conversation/assignee-control', () => ({
  AssigneeControl: () => null,
}))
vi.mock('@/components/admin/conversation/conversation-tags-editor', () => ({
  ConversationTagsEditor: () => null,
}))
vi.mock('@/components/admin/conversation/conversation-attributes-editor', () => ({
  ConversationAttributesEditor: () => null,
}))
vi.mock('@/components/admin/conversation/status-control', () => ({ StatusControl: () => null }))
vi.mock('@/components/admin/conversation/company-card', () => ({ CompanyCard: () => null }))
vi.mock('@/components/admin/inbox/ticket-chips', () => ({
  TicketTypeBadge: () => null,
  TicketStageChip: () => null,
}))
vi.mock('@/components/admin/inbox/ticket-controls', () => ({
  TicketStatusControl: () => null,
  TicketAssigneeControl: () => null,
  TicketPriorityControl: () => null,
  TicketWatchControl: () => null,
}))
vi.mock('@/components/admin/inbox/ticket-links', () => ({ TicketLinks: () => null }))
vi.mock('@/components/admin/inbox/ticket-due-control', () => ({
  TicketDueControl: () => null,
  TicketDueChip: () => null,
}))
vi.mock('@/components/admin/users/block-person-control', () => ({
  usePersonBlockStatus: () => ({ blocked: false, isLoading: false }),
}))
vi.mock('@/lib/server/functions/conversation', () => ({
  listConversationsForUserFn: vi.fn().mockResolvedValue({ conversations: [], hasMore: false }),
  getConversationAssistantActivityFn: vi.fn().mockResolvedValue(null),
}))
const filesHoisted = vi.hoisted(() => ({
  listConversationFilesFn: vi.fn().mockResolvedValue([]),
  openViewer: vi.fn(),
}))
vi.mock('@/lib/server/functions/conversation-files', () => ({
  listConversationFilesFn: filesHoisted.listConversationFilesFn,
}))
vi.mock('@/components/shared/files/file-viewer-context', () => ({
  useFileViewer: () => ({ open: filesHoisted.openViewer }),
}))
const watchHoisted = vi.hoisted(() => ({ getTicketWatchStatusFn: vi.fn() }))
vi.mock('@/lib/server/functions/tickets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/tickets')>()),
  getTicketWatchStatusFn: watchHoisted.getTicketWatchStatusFn,
}))
vi.mock('@/lib/server/functions/admin', () => ({
  getPortalUserFn: vi.fn().mockResolvedValue(null),
}))
vi.mock('@/components/admin/conversation/copilot-panel', () => ({
  // Renders a bare textarea wired to `askInputRef` so the openCopilotToken
  // focus tests can observe the host-driven focus move.
  CopilotPanel: ({
    item,
    askInputRef,
  }: {
    item: { kind: string; id: string }
    askInputRef?: React.Ref<HTMLTextAreaElement>
  }) => (
    <div data-testid="copilot-panel-stub">
      <textarea ref={askInputRef} data-testid="copilot-ask-stub" />
      copilot for {item.kind}:{item.id}
    </div>
  ),
}))

const routeContextState: {
  settings: { featureFlags?: FeatureFlags } | undefined
  principal: { role: string } | undefined
  permissions: string[] | undefined
} = {
  settings: undefined,
  principal: undefined,
  permissions: undefined,
}

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  useRouteContext: (opts?: { select?: (context: typeof routeContextState) => unknown }) =>
    opts?.select ? opts.select(routeContextState) : routeContextState,
}))

import { getPortalUserFn } from '@/lib/server/functions/admin'
import { InboxDetailPanel } from '../inbox-detail-panel'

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

// Whether the viewport shows the panel, as the inbox route reads it.
let panelShown = false

function renderPanel(
  conversation: ConversationDTO = makeConversation(),
  extra: {
    ticket?: TicketDTO | null
    openCopilotToken?: number
    issuePeople?: { principalId: string; displayName: string; avatarUrl: string | null }[]
    pairHidden?: boolean
  } = {}
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (props: {
    openCopilotToken?: number
    ticket?: TicketDTO | null
    pairHidden?: boolean
  }) => (
    <IntlProvider locale="en-US" messages={{}}>
      <QueryClientProvider client={client}>
        <InboxDetailPanel
          item={{ kind: 'conversation', id: conversation.id }}
          conversation={conversation}
          onChanged={vi.fn()}
          onSelectItem={vi.fn()}
          onTrackAsFeedback={vi.fn()}
          onCreateTicket={vi.fn()}
          onInsertFromCopilot={vi.fn()}
          visible={panelShown}
          {...props}
        />
      </QueryClientProvider>
    </IntlProvider>
  )
  const result = render(ui(extra))
  return {
    ...result,
    rerenderWith: (props: {
      openCopilotToken?: number
      issuePeople?: { principalId: string; displayName: string; avatarUrl: string | null }[]
    }) => result.rerender(ui(props)),
  }
}

describe('<InboxDetailPanel> tab host', () => {
  it('renders Tabs with a Copilot tab when the viewer holds copilot.use', () => {
    routeContextState.principal = { role: 'admin' } // admin -> owner preset -> has copilot.use

    renderPanel()

    expect(screen.getByRole('tablist')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Details' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /copilot/i })).toBeInTheDocument()
  })

  it('renders no Copilot tab when the viewer lacks copilot.use', () => {
    routeContextState.principal = undefined // no principal -> resolvePermission is false

    renderPanel()

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /copilot/i })).not.toBeInTheDocument()
    expect(screen.getByText('Properties')).toBeInTheDocument()
  })

  it('keeps Details mounted (not unmounted) once the Copilot tab is switched to', () => {
    routeContextState.principal = { role: 'admin' }

    renderPanel()

    fireEvent.click(screen.getByRole('tab', { name: /copilot/i }))

    // Both stay in the DOM (forceMount + CSS-hide) — Details content is still present.
    expect(screen.getByText('Properties')).toBeInTheDocument()
    expect(screen.getByTestId('copilot-panel-stub')).toBeInTheDocument()
  })

  it('keeps the Details viewport height-constrained so its ScrollArea can overflow', () => {
    routeContextState.principal = { role: 'admin' }

    const { container } = renderPanel()
    const aside = screen.getByRole('complementary', { name: 'Item details' })
    const detailsTab = container.querySelector('[data-slot="tabs-content"]:not([data-hidden])')

    expect(aside).toHaveClass('h-full', 'min-h-0', 'overflow-hidden')
    expect(detailsTab).toHaveClass('flex', 'min-h-0', 'overflow-hidden')
    expect(detailsTab?.querySelector('[data-slot="scroll-area"]')).toHaveClass('min-h-0', 'flex-1')
  })
})

describe('<InboxDetailPanel> openCopilotToken ping (the Ask Copilot shortcut)', () => {
  function enableCopilot() {
    routeContextState.principal = { role: 'admin' }
  }

  it('a token bump switches from Details to the Copilot tab and focuses the ask input', async () => {
    enableCopilot()
    const { rerenderWith } = renderPanel(makeConversation(), { openCopilotToken: 0 })
    expect(screen.getByRole('tab', { name: 'Details' })).toHaveAttribute('data-active')

    rerenderWith({ openCopilotToken: 1 })

    expect(screen.getByRole('tab', { name: /copilot/i })).toHaveAttribute('data-active')
    // Focus lands after the rAF that waits for the tab content to un-hide.
    await waitFor(() => expect(screen.getByTestId('copilot-ask-stub')).toHaveFocus())
  })

  it('a zero token at mount (no pending bump) does not steal focus', () => {
    enableCopilot()
    renderPanel(makeConversation(), { openCopilotToken: 0 })

    expect(screen.getByRole('tab', { name: 'Details' })).toHaveAttribute('data-active')
    expect(screen.getByTestId('copilot-ask-stub')).not.toHaveFocus()
  })

  it('a nonzero token at mount fires — the bump landed while the panel was still loading', async () => {
    // The inbox route resets the token to 0 whenever the selected item
    // changes, so a nonzero value at mount can only mean `q` was pressed for
    // THIS item during its load window (the panel wasn't mounted yet to see
    // the bump) — honor it on mount instead of swallowing it.
    enableCopilot()
    renderPanel(makeConversation(), { openCopilotToken: 5 })

    expect(screen.getByRole('tab', { name: /copilot/i })).toHaveAttribute('data-active')
    await waitFor(() => expect(screen.getByTestId('copilot-ask-stub')).toHaveFocus())
  })

  it('the route-side reset back to 0 does not re-open Copilot', async () => {
    enableCopilot()
    const { rerenderWith } = renderPanel(makeConversation(), { openCopilotToken: 0 })
    rerenderWith({ openCopilotToken: 1 })
    await waitFor(() => expect(screen.getByTestId('copilot-ask-stub')).toHaveFocus())

    // Back to Details, then the route resets the token (selection changed).
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }))
    rerenderWith({ openCopilotToken: 0 })

    expect(screen.getByRole('tab', { name: 'Details' })).toHaveAttribute('data-active')
  })

  it('tabs stay user-switchable after a token bump (controlled Tabs round-trip)', async () => {
    enableCopilot()
    const { rerenderWith } = renderPanel(makeConversation(), { openCopilotToken: 0 })
    rerenderWith({ openCopilotToken: 1 })
    await waitFor(() => expect(screen.getByTestId('copilot-ask-stub')).toHaveFocus())

    fireEvent.click(screen.getByRole('tab', { name: 'Details' }))

    expect(screen.getByRole('tab', { name: 'Details' })).toHaveAttribute('data-active')
  })

  it('a token bump is a clean no-op when the Copilot tab is unavailable (no copilot.use)', () => {
    routeContextState.principal = undefined
    const { rerenderWith } = renderPanel(makeConversation(), { openCopilotToken: 0 })

    rerenderWith({ openCopilotToken: 1 })

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
    expect(screen.getByText('Properties')).toBeInTheDocument()
  })
})

describe('<InboxDetailPanel> GitHub issue people', () => {
  it('lists distinct people on a GitHub issue', () => {
    routeContextState.principal = undefined
    renderPanel(
      makeConversation({
        channel: 'github',
        visitorEmail: null,
        customAttributes: { githubUrl: 'https://github.com/acme/api/issues/201' },
      }),
      {
        issuePeople: [
          { principalId: 'p1', displayName: 'jane', avatarUrl: null },
          { principalId: 'p2', displayName: 'bob', avatarUrl: null },
        ],
      }
    )
    expect(screen.getByText('On this issue')).toBeInTheDocument()
    expect(screen.getByText('jane')).toBeInTheDocument()
    expect(screen.getByText('bob')).toBeInTheDocument()
  })

  it('hides the people list when the thread is not GitHub', () => {
    routeContextState.principal = undefined
    renderPanel(makeConversation(), {
      issuePeople: [{ principalId: 'p1', displayName: 'jane', avatarUrl: null }],
    })
    expect(screen.queryByText('On this issue')).not.toBeInTheDocument()
  })
})

describe('<InboxDetailPanel> contact name', () => {
  beforeEach(() => {
    routeContextState.permissions = ['conversation.view', 'people.view']
  })
  afterEach(() => {
    vi.mocked(getPortalUserFn).mockResolvedValue(null)
    routeContextState.permissions = undefined
    panelShown = false
  })

  function showPanel() {
    panelShown = true
  }

  it('shows the account name instead of the generic public name', async () => {
    routeContextState.principal = undefined
    showPanel()
    vi.mocked(getPortalUserFn).mockResolvedValue({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      emailVerified: true,
      segments: [],
      postCount: 0,
      commentCount: 0,
      voteCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    } as never)

    renderPanel(
      makeConversation({
        visitor: {
          principalId: 'principal_visitor',
          displayName: 'Quiet Otter',
          avatarUrl: null,
        },
      })
    )

    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument()
    expect(screen.getByText('ada@example.com')).toBeInTheDocument()
    expect(screen.getByText('Posts')).toBeInTheDocument()
    expect(screen.getByText('Comments')).toBeInTheDocument()
    expect(screen.queryByText('Quiet Otter')).not.toBeInTheDocument()
  })

  it('does not replace the public name on the card when the account name is still the stock anonymous label', async () => {
    routeContextState.principal = undefined
    showPanel()
    vi.mocked(getPortalUserFn).mockResolvedValue({
      name: 'Anonymous',
      email: 'ada@example.com',
      emailVerified: false,
      segments: [],
      postCount: 1,
      commentCount: 2,
      voteCount: 3,
      createdAt: '2026-01-01T00:00:00.000Z',
    } as never)

    renderPanel(
      makeConversation({
        visitor: {
          principalId: 'principal_visitor',
          displayName: 'Quiet Otter',
          avatarUrl: null,
        },
      })
    )

    expect(await screen.findByText('Quiet Otter')).toBeInTheDocument()
    expect(screen.queryByText('Anonymous')).not.toBeInTheDocument()
  })
  it('keeps the public name and email without asking for the profile when the viewer lacks people.view', async () => {
    routeContextState.principal = undefined
    routeContextState.permissions = ['conversation.view', 'conversation.reply']
    showPanel()
    vi.mocked(getPortalUserFn).mockClear()

    renderPanel(
      makeConversation({
        visitor: { principalId: 'principal_visitor', displayName: 'Quiet Otter', avatarUrl: null },
      })
    )

    expect(await screen.findByText('Quiet Otter')).toBeInTheDocument()
    expect(screen.getByText('vic@example.com')).toBeInTheDocument()
    expect(getPortalUserFn).not.toHaveBeenCalled()
  })
})

describe('<InboxDetailPanel> Files section', () => {
  afterEach(() => {
    panelShown = false
    filesHoisted.listConversationFilesFn.mockReset().mockResolvedValue([])
    filesHoisted.openViewer.mockClear()
  })

  it('renders no section at all for a conversation with no files', async () => {
    routeContextState.principal = undefined
    panelShown = true

    renderPanel()

    await waitFor(() => expect(filesHoisted.listConversationFilesFn).toHaveBeenCalled())
    expect(screen.queryByText('Files')).not.toBeInTheDocument()
  })

  it('lists files newest first with a right-aligned count, and opens the viewer at the clicked row', async () => {
    routeContextState.principal = undefined
    panelShown = true
    filesHoisted.listConversationFilesFn.mockResolvedValue([
      {
        attachment: {
          url: '/f/b.pdf',
          name: 'b.pdf',
          contentType: 'application/pdf',
          size: 10,
          family: 'pdf',
        },
        messageId: 'm2',
        senderName: 'Dana',
        sentAt: '2026-01-01T01:00:00.000Z',
      },
      {
        attachment: {
          url: '/f/a.pdf',
          name: 'a.pdf',
          contentType: 'application/pdf',
          size: 10,
          family: 'pdf',
        },
        messageId: 'm1',
        senderName: 'Dana',
        sentAt: '2026-01-01T00:00:00.000Z',
      },
    ])

    renderPanel()

    expect(await screen.findByText('Files')).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()
    expect(screen.getAllByText(/\.pdf$/).map((el) => el.textContent)).toEqual(['b.pdf', 'a.pdf'])

    fireEvent.click(screen.getByRole('button', { name: 'Open b.pdf, PDF, 10 B' }))
    expect(filesHoisted.openViewer).toHaveBeenCalledTimes(1)
    const [files, index] = filesHoisted.openViewer.mock.calls[0] as [{ name: string }[], number]
    expect(files.map((f) => f.name)).toEqual(['b.pdf', 'a.pdf'])
    expect(index).toBe(0)
  })
})

describe('<InboxDetailPanel> linked ticket watchers', () => {
  const linkedTicket = {
    id: 'ticket_1',
    number: 7,
    reference: '#7',
    type: 'customer',
    ticketType: null,
    title: 'Refund not received',
    status: { id: 'ticket_status_1', name: 'Open', color: '#10b981', category: 'open' },
    stage: { slot: 'received', label: 'Received' },
    priority: 'none',
    requester: null,
    assignee: { principalId: null, displayName: null, teamId: null, teamName: null },
    company: null,
    firstResponseAt: null,
    dueAt: null,
    resolvedAt: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    reopenedCount: 0,
  } as unknown as TicketDTO

  it('shows the watch control on the linked ticket card of a conversation row', async () => {
    watchHoisted.getTicketWatchStatusFn.mockResolvedValue({
      watching: false,
      reason: null,
      mutedUntil: null,
    })
    renderPanel(makeConversation(), { ticket: linkedTicket })
    expect(await screen.findByText('Watchers')).toBeTruthy()
  })

  it('leaves the row out when the linked ticket is hidden from the viewer', async () => {
    watchHoisted.getTicketWatchStatusFn.mockRejectedValue(new Error('Ticket not found'))
    renderPanel(makeConversation(), { ticket: linkedTicket })
    await waitFor(() => expect(watchHoisted.getTicketWatchStatusFn).toHaveBeenCalled())
    expect(screen.queryByText('Watchers')).toBeNull()
  })
})

describe('<InboxDetailPanel> paired ticket the viewer cannot open', () => {
  afterEach(() => {
    routeContextState.settings = undefined
  })

  it('shows one muted line instead of Create ticket', () => {
    routeContextState.settings = { featureFlags: { supportTickets: true } as FeatureFlags }
    renderPanel(makeConversation(), { pairHidden: true })
    expect(screen.getByText("Linked ticket you can't open")).toBeTruthy()
    expect(screen.queryByText('Create ticket')).toBeNull()
  })

  it('the rating shows the face and word picked, the score, and the comment', () => {
    renderPanel(makeConversation({ status: 'closed', csatRating: 2, csatComment: 'Took too long' }))
    expect(screen.getByText('Bad')).toBeTruthy()
    expect(screen.getByText('🙁')).toBeTruthy()
    expect(screen.getByText('2/5')).toBeTruthy()
    expect(screen.getByText('Took too long')).toBeTruthy()
  })

  it('offers Create ticket for a conversation with no ticket', () => {
    routeContextState.settings = { featureFlags: { supportTickets: true } as FeatureFlags }
    renderPanel(makeConversation())
    expect(screen.getByText('Create ticket')).toBeTruthy()
    expect(screen.queryByText("Linked ticket you can't open")).toBeNull()
  })
})
