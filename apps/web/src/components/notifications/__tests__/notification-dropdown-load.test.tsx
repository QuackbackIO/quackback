// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NotificationBell } from '../notification-bell'

const loads = vi.hoisted(() => [] as string[])
vi.mock('@/lib/client/hooks/use-notifications-queries', () => ({
  useUnreadCount: () => ({ data: 2 }),
}))
vi.mock('../notification-dropdown', () => {
  loads.push('list')
  return {
    NotificationDropdown: ({ onClose }: { onClose: () => void }) => (
      <button onClick={onClose}>Open notification</button>
    ),
  }
})

afterEach(cleanup)

it('shows unread counts without loading the list until the bell opens', async () => {
  render(
    <IntlProvider locale="en" defaultLocale="en">
      <TooltipProvider>
        <NotificationBell />
      </TooltipProvider>
    </IntlProvider>
  )
  const bell = screen.getByRole('button', { name: 'Notifications (2 unread)' })
  expect(loads).toHaveLength(0)
  await act(async () => {
    fireEvent.click(bell)
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Open notification' }))
  expect(loads).toEqual(['list'])
  expect(bell).toHaveAttribute('aria-expanded', 'false')
})

it('contains an interrupted list import and tries a fresh import on demand', async () => {
  vi.doMock('../notification-dropdown', () => {
    throw new Error('Failed to fetch dynamically imported module')
  })
  try {
    render(
      <IntlProvider locale="en" defaultLocale="en">
        <TooltipProvider>
          <NotificationBell />
        </TooltipProvider>
      </IntlProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Notifications (2 unread)' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load')
    expect(screen.getByRole('link', { name: 'View all' })).toHaveAttribute('href', '/notifications')
    vi.doMock('../notification-dropdown', () => ({
      NotificationDropdown: () => <p>Notifications restored</p>,
    }))
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Notifications restored')).toBeVisible()
  } finally {
    vi.doUnmock('../notification-dropdown')
  }
})
