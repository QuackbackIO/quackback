// @vitest-environment happy-dom
/**
 * The Support pane: titled like its rail entry, no search box (search lives in
 * the list column), Quackback AI activity listed with the conversations, and no
 * filler sentence under an empty Saved views section.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { InboxNavItem } from '@/lib/client/conversation/inbox-scope'

afterEach(cleanup)

vi.mock('@tanstack/react-router', () => ({
  useRouteContext: ({ select }: { select: (context: unknown) => unknown }) =>
    select({
      session: {},
      settings: { featureFlags: { supportInbox: true, supportTickets: true } },
    }),
}))

const empty = () => Promise.resolve([])
vi.mock('@/lib/server/functions/conversation-tags', () => ({
  fetchConversationTagsWithCountsFn: empty,
}))
vi.mock('@/lib/server/functions/conversation-segments', () => ({
  fetchInboxSegmentsWithCountsFn: empty,
}))
const views = vi.hoisted(() => ({
  listConversationViewsFn: vi.fn(
    async () => [] as { id: string; name: string; isPinned: boolean }[]
  ),
  pinConversationViewFn: vi.fn(),
  unpinConversationViewFn: vi.fn(),
  deleteConversationViewFn: vi.fn(),
}))
const notice = vi.hoisted(() => vi.fn())
vi.mock('@/lib/client/error-notice', () => ({ toastError: notice }))
vi.mock('@/lib/server/functions/conversation-views', () => views)
vi.mock('@/lib/server/functions/inbox', () => ({
  fetchInboxCountsFn: () => new Promise<never>(() => {}),
  listInboxItemsFn: empty,
  getConversationTicketLinkFn: empty,
}))
vi.mock('@/lib/server/functions/teams', () => ({ listTeamsFn: empty }))

const { InboxNavSidebar } = await import('../inbox-nav-sidebar')

const NAV: InboxNavItem = { kind: 'view', view: 'all' }

function renderSidebar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <InboxNavSidebar nav={NAV} onSelect={vi.fn()} onCreateView={vi.fn()} />
    </QueryClientProvider>
  )
}

describe('InboxNavSidebar layout', () => {
  it.each([
    ['Pin', 'pinConversationViewFn', 'Failed to save view'],
    ['Unpin', 'unpinConversationViewFn', 'Failed to save view'],
    ['Delete', 'deleteConversationViewFn', 'Failed to delete view'],
  ] as const)('reports a failed %s and reloads the view list', async (action, method, message) => {
    const user = userEvent.setup()
    const error = new Error('View changed')
    notice.mockClear()
    views.listConversationViewsFn
      .mockClear()
      .mockResolvedValueOnce([{ id: 'view_1', name: 'Renewals', isPinned: action === 'Unpin' }])
    views[method].mockRejectedValueOnce(error)
    renderSidebar()
    await user.click(await screen.findByRole('button', { name: 'Manage view Renewals' }))
    await user.click(await screen.findByRole('menuitem', { name: action }))
    await waitFor(() => expect(notice).toHaveBeenCalledWith(error, message))
    expect(views[method]).toHaveBeenCalledWith({ data: { viewId: 'view_1' } })
    await waitFor(() => expect(views.listConversationViewsFn).toHaveBeenCalledTimes(2))
    expect(screen.queryByText('Renewals')).toBeNull()
  })

  it('is titled Support', () => {
    renderSidebar()
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Support')
    expect(screen.queryByText('Inbox')).toBeNull()
  })

  it('has no search box', () => {
    const { container } = renderSidebar()
    expect(container.querySelector('input')).toBeNull()
  })

  it('lists AI agent activity under Conversations, with no AI section', async () => {
    renderSidebar()
    expect(screen.queryByText('AI')).toBeNull()
    const quinn = screen.getByRole('button', { name: /AI agent activity/ })
    const conversations = screen.getByText('Conversations').closest('div.pb-4') as HTMLElement
    expect(within(conversations).getByRole('button', { name: /AI agent activity/ })).toBe(quinn)
  })

  it('shows no empty-state sentence under Saved views, only its add button', async () => {
    renderSidebar()
    expect(await screen.findByText('Saved views')).toBeTruthy()
    expect(screen.queryByText('No saved views yet')).toBeNull()
    expect(screen.getByRole('button', { name: 'New view' })).toBeTruthy()
  })
})
