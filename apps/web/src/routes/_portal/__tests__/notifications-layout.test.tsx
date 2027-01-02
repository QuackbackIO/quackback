// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { Route as Notifications } from '../notifications'

vi.mock('@/lib/client/hooks/use-notifications-queries', () => ({
  useInfiniteNotifications: () => ({
    data: { pages: [{ notifications: [], unreadCount: 3 }] },
    isLoading: true,
  }),
}))
vi.mock('@/lib/client/mutations/notifications', () => ({
  useMarkNotificationAsRead: () => ({}),
  useMarkAllNotificationsAsRead: () => ({}),
  useArchiveNotification: () => ({}),
  useArchiveAllReadNotifications: () => ({}),
}))
vi.mock('@/components/notifications/notification-item', () => ({ NotificationItem: () => null }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('lets notification filters and actions wrap below the heading and onto separate lines', () => {
  vi.spyOn(Notifications, 'useNavigate').mockReturnValue(vi.fn())
  vi.spyOn(Notifications, 'useSearch').mockReturnValue({})
  const Page = Notifications.options.component!
  render(
    <IntlProvider locale="en">
      <Page />
    </IntlProvider>
  )

  const actions = screen.getByRole('tablist').closest('[data-slot="tabs"]')!.parentElement!
  expect(actions).toContainElement(screen.getByText('Read all'))
  expect(actions.parentElement).toHaveClass('flex-wrap')
  expect(actions).toHaveClass('flex-wrap', 'max-w-full')
})
