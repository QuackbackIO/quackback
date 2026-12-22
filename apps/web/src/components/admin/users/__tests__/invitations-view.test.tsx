// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { screen, cleanup, fireEvent } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'

const navigate = vi.fn()
const openDialog = vi.fn()
const listed: { invites: Array<Record<string, unknown>> } = { invites: [] }

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))
vi.mock('@/lib/server/functions/portal-invites', () => ({ getPortalInviteLinkFn: vi.fn() }))
vi.mock('../use-portal-invites', () => ({
  usePortalInvites: () => ({
    invites: listed.invites,
    isLoading: false,
    pendingCount: listed.invites.length,
    acceptedCount: 0,
    expiredCount: 0,
    canceledCount: 0,
    dialogOpen: false,
    openDialog,
    onOpenChange: vi.fn(),
    emailsInput: '',
    messageInput: '',
    emailError: null,
    batchResults: null,
    sendBusy: false,
    onEmailsChange: vi.fn(),
    onMessageChange: vi.fn(),
    onSend: vi.fn(),
    lastSentSummary: null,
    actionError: null,
    resendConfirm: false,
    handleRevoke: vi.fn(),
    handleResend: vi.fn(),
    revokingId: null,
    resendingId: null,
  }),
}))

const { InvitationsView } = await import('../invitations-view')

afterEach(() => {
  cleanup()
  listed.invites = []
  navigate.mockClear()
  openDialog.mockClear()
})

describe('<InvitationsView>', () => {
  it('uses the standard page header with a small Invite users action', () => {
    renderInEnglish(<InvitationsView status="pending" />)
    const header = document.querySelector('[data-page-header]')!
    expect(header.querySelector('h1')?.textContent).toBe('Invitations')
    const action = header.querySelector('button')!
    expect(action.textContent?.trim()).toBe('Invite users')
    expect(action.className).toContain('h-8')
  })

  it('switches status through line tabs, without count pills', () => {
    renderInEnglish(<InvitationsView status="pending" />)
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual(['Pending', 'Accepted', 'Expired', 'All'])
    expect(tabs[0].closest('[data-variant="line"]')).not.toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Accepted' }))
    expect(navigate).toHaveBeenCalled()
  })

  it('shows a compact empty state and keeps Invite users in the header only', () => {
    renderInEnglish(<InvitationsView status="all" />)
    expect(screen.getByRole('heading', { name: 'No invitations yet' })).toBeInTheDocument()
    const buttons = screen.getAllByRole('button', { name: 'Invite users' })
    expect(buttons).toHaveLength(1)
    fireEvent.click(buttons[0])
    expect(openDialog).toHaveBeenCalled()
    expect(document.querySelector('.border-dashed')).toBeNull()
  })

  it('lists a held invitation with the pending ones', () => {
    const row = (email: string, status: string) => ({
      id: 'invite_' + email,
      email,
      status,
      createdAt: '2026-05-20T10:00:00.000Z',
      lastSentAt: status === 'held' ? null : '2026-05-20T10:00:00.000Z',
    })
    listed.invites = [
      row('pending@example.com', 'pending'),
      row('held@example.com', 'held'),
      row('accepted@example.com', 'accepted'),
    ]
    renderInEnglish(<InvitationsView status="pending" />)
    expect(
      screen.getAllByRole('listitem').map((item) => item.querySelector('p')?.textContent)
    ).toEqual(['pending@example.com', 'held@example.com'])
    expect(screen.getByText('Held')).toBeInTheDocument()
    cleanup()

    renderInEnglish(<InvitationsView status="accepted" />)
    expect(screen.queryByText('held@example.com')).toBeNull()
  })
})
