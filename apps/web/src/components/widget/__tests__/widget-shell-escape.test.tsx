// @vitest-environment happy-dom
/**
 * Escape inside the widget: the first press inside a field only leaves the
 * field, and the next one closes the widget.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

const auth = vi.hoisted(() => ({
  closeWidget: vi.fn(),
  user: null as null | { name: string; email: string; avatarUrl: string | null },
}))

vi.mock('../widget-auth-provider', () => ({
  useWidgetAuth: () => ({
    user: auth.user,
    isIdentified: false,
    hmacRequired: false,
    canPortalHandoff: true,
    closeWidget: auth.closeWidget,
    sessionVersion: 1,
    identityResolved: true,
  }),
}))
vi.mock('../use-messenger-unread', () => ({
  useMessengerUnread: () => 0,
  useMessengerUnreadState: () => ({ total: 0, newestReplyId: null }),
  useRefreshSummaryOnUnreadChange: () => {},
}))
vi.mock('../reply-preview', () => ({
  useUnreadReplies: () => ({ ready: true, data: null }),
  useReplyPreviewAnnouncement: () => {},
}))
vi.mock('../use-changelog-unread', () => ({
  useChangelogUnread: () => ({
    unread: 0,
    announced: { count: 0, newest: null, more: false },
    markSeen: vi.fn(),
  }),
}))
vi.mock('../use-ticket-stage-badge', () => ({
  useTicketStageBadge: () => ({ unread: 0, hasTickets: false }),
}))
vi.mock('@/lib/client/widget-bridge', () => ({ sendToHost: vi.fn() }))
vi.mock('@/lib/client/widget-auth', () => ({
  getWidgetAuthHeaders: () => ({}),
  generateOneTimeToken: vi.fn(),
}))
vi.mock('@/components/shared/user-stats', () => ({ UserStatsBar: () => null }))

import { WidgetShell } from '../widget-shell'

function renderWithField() {
  render(
    <IntlProvider locale="en">
      <WidgetShell
        orgSlug="acme"
        activeTab="messages"
        onTabChange={() => {}}
        enabledTabs={{ messages: true }}
      >
        <textarea aria-label="Message" />
      </WidgetShell>
    </IntlProvider>
  )
  const field = screen.getByLabelText('Message')
  field.focus()
  return field
}

async function pressEscape(target: HTMLElement) {
  await act(async () => {
    fireEvent.keyDown(target, { key: 'Escape' })
    await Promise.resolve()
  })
}

beforeEach(() => {
  auth.closeWidget.mockReset()
  auth.user = null
})
afterEach(cleanup)

describe('WidgetShell Escape', () => {
  it('the first press in a field only leaves the field, the next closes', async () => {
    const field = renderWithField()
    await pressEscape(field)
    expect(auth.closeWidget).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(field)
    await pressEscape(document.body)
    expect(auth.closeWidget).toHaveBeenCalledTimes(1)
  })

  it('a press another control already handled does not close', async () => {
    const field = renderWithField()
    field.addEventListener('keydown', (event) => event.preventDefault())
    await pressEscape(field)
    expect(auth.closeWidget).not.toHaveBeenCalled()
  })

  it('Escape closes an open user menu and leaves the widget open', async () => {
    auth.user = { name: 'Ada', email: 'ada@example.com', avatarUrl: null }
    renderWithField()
    const button = screen.getByRole('button', { name: 'User menu' })
    expect(button.hasAttribute('aria-haspopup')).toBe(false)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    // A real key press runs microtasks after each listener, so the menu must
    // have claimed the key before the shell's document capture listener ends.
    let claimedInCapture: boolean | null = null
    const probe = (e: KeyboardEvent) => {
      claimedInCapture = e.defaultPrevented
    }
    document.addEventListener('keydown', probe, true)
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    const panelId = button.getAttribute('aria-controls') ?? ''
    expect(document.getElementById(panelId)).toBeTruthy()

    await pressEscape(button)
    document.removeEventListener('keydown', probe, true)
    expect(claimedInCapture).toBe(true)
    expect(document.getElementById(panelId)).toBeNull()
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(button)
    expect(auth.closeWidget).not.toHaveBeenCalled()

    await pressEscape(button)
    expect(auth.closeWidget).toHaveBeenCalledTimes(1)
  })

  it('the menu closes when focus moves outside it, so Escape reaches the next layer', async () => {
    auth.user = { name: 'Ada', email: 'ada@example.com', avatarUrl: null }
    const field = renderWithField()
    const button = screen.getByRole('button', { name: 'User menu' })
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')

    // Focus staying on the button or landing inside the menu keeps it open.
    fireEvent.focusIn(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')

    fireEvent.focusIn(field)
    expect(button.getAttribute('aria-expanded')).toBe('false')

    // The key now goes to whatever holds focus, not to the menu.
    let claimedBeforeTarget = false
    field.addEventListener('keydown', (e) => {
      claimedBeforeTarget = e.defaultPrevented
    })
    field.focus()
    await pressEscape(field)
    expect(claimedBeforeTarget).toBe(false)
  })
})
