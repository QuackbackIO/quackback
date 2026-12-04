// @vitest-environment happy-dom
/**
 * Home header: no teammate facepile. Identified visitors keep a profile
 * avatar; anonymous visitors get neither.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

const authState: {
  user: { name: string; email: string; avatarUrl: string | null } | null
  isIdentified: boolean
} = { user: null, isIdentified: false }

vi.mock('../widget-auth-provider', () => ({
  useWidgetAuth: () => ({
    user: authState.user,
    isIdentified: authState.isIdentified,
    hmacRequired: false,
    canPortalHandoff: true,
    closeWidget: vi.fn(),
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
vi.mock('@/components/shared/user-stats', () => ({
  UserStatsBar: () => null,
}))

import { WidgetShell } from '../widget-shell'

function wrap(ui: ReactNode) {
  return <IntlProvider locale="en">{ui}</IntlProvider>
}

function renderHome() {
  return render(
    wrap(
      <WidgetShell
        orgSlug="acme"
        activeTab="home"
        onTabChange={() => {}}
        enabledTabs={{ feedback: true, messages: true }}
      >
        home
      </WidgetShell>
    )
  )
}

describe('WidgetShell header', () => {
  beforeEach(() => {
    authState.user = null
    authState.isIdentified = false
  })

  it('keeps the identified visitor profile avatar and does not render a teammate cluster', () => {
    authState.user = {
      name: 'Ada Example',
      email: 'ada@example.com',
      avatarUrl: 'https://example.com/ada.png',
    }
    authState.isIdentified = true
    renderHome()

    expect(screen.getByRole('button', { name: 'User menu' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close feedback widget' })).toBeTruthy()
    expect(screen.getByText('AE')).toBeTruthy()
    // The removed Home teammate cluster used overlapping size-7 avatars.
    expect(document.querySelectorAll('.size-7').length).toBe(0)
  })

  it('has no profile avatar and no teammate cluster for an anonymous visitor', () => {
    renderHome()

    expect(screen.queryByRole('button', { name: 'User menu' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Close feedback widget' })).toBeTruthy()
    expect(document.querySelectorAll('.size-7').length).toBe(0)
  })

  it('stacks the header above the body so the user menu opens over the content', () => {
    authState.user = { name: 'Ada Example', email: 'ada@example.com', avatarUrl: null }
    authState.isIdentified = true
    renderHome()

    const zOf = (el: Element | null) => {
      const m = el?.className.match(/(?:^|\s)z-(\d+)(?:\s|$)/)
      return m ? Number(m[1]) : 0
    }
    const menuButton = screen.getByRole('button', { name: 'User menu' })
    // The header row is the nearest ancestor that sets a z-index.
    let header: Element | null = menuButton.parentElement
    while (header && !zOf(header)) header = header.parentElement
    const body = screen.getByText('home')

    expect(zOf(header)).toBeGreaterThan(zOf(body))
  })
})

describe('WidgetShell edges', () => {
  it('keeps the header clear of the status bar, from the host page or its own', () => {
    const { container } = renderHome()
    const spacer = (container.firstElementChild as HTMLElement).querySelector('[aria-hidden]')
    expect(spacer?.classList).toContain(
      'h-[max(env(safe-area-inset-top,0px),var(--qb-safe-top,0px))]'
    )
  })

  it('keeps the header, content and tab bar clear of a side cutout', () => {
    const { container } = renderHome()
    const shell = container.firstElementChild as HTMLElement
    expect(shell.classList).toContain(
      'pl-[max(env(safe-area-inset-left,0px),var(--qb-safe-left,0px))]'
    )
    expect(shell.classList).toContain(
      'pr-[max(env(safe-area-inset-right,0px),var(--qb-safe-right,0px))]'
    )
  })
})
