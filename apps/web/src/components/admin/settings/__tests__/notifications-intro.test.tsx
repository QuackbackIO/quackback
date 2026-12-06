// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

let permissions: string[] = []
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  usePermissions: () => new Set(permissions),
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    search,
    children,
  }: {
    to: string
    search?: Record<string, string>
    children: React.ReactNode
  }) => <a href={`${to}${search ? `?${new URLSearchParams(search)}` : ''}`}>{children}</a>,
}))
vi.mock('@/lib/server/functions/user', () => ({
  getNotificationPreferencesFn: vi.fn(),
  updateNotificationPreferencesFn: vi.fn(),
}))

const { NotificationsIntro } = await import('../notifications-intro')
const { NotificationMatrixForm } = await import('@/components/settings/notification-matrix-form')

afterEach(() => {
  cleanup()
  permissions = []
})

const preferences = {
  emailStatusChange: true,
  emailNewComment: true,
  emailMuted: false,
  matrix: {},
}

describe('NotificationsIntro', () => {
  it('says these are the teammate own notifications', () => {
    renderInEnglish(<NotificationsIntro />)
    expect(screen.getByTestId('notifications-intro').textContent).toContain(
      'These are your own notifications.'
    )
  })

  it('points a teammate who can open Settings › Email at the Emails tab', () => {
    permissions = ['settings.manage']
    renderInEnglish(<NotificationsIntro />)
    const link = screen.getByRole('link', { name: 'Settings › Email' })
    expect(link.getAttribute('href')).toBe('/admin/settings/email?tab=emails')
    expect(screen.getByTestId('notifications-intro').textContent).toContain(
      'To stop an email for everyone, go to Settings › Email.'
    )
  })

  it('opens to a module owner too', () => {
    permissions = ['changelog.manage']
    renderInEnglish(<NotificationsIntro />)
    expect(screen.getByRole('link', { name: 'Settings › Email' })).toBeTruthy()
  })

  it('shows no link to a teammate who cannot open the Email page', () => {
    permissions = ['feedback.view']
    renderInEnglish(<NotificationsIntro />)
    expect(screen.queryByRole('link')).toBeNull()
  })
})

describe('the portal preferences form', () => {
  it('shows neither the admin intro nor the Settings › Email link', () => {
    permissions = ['settings.manage']
    renderInEnglish(
      <QueryClientProvider client={new QueryClient()}>
        <IntlProvider locale="en" defaultLocale="en">
          <NotificationMatrixForm surface="portal" initialPreferences={preferences} />
        </IntlProvider>
      </QueryClientProvider>
    )
    expect(screen.queryByTestId('notifications-intro')).toBeNull()
    expect(screen.queryByText(/Settings › Email/)).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
  })
})
