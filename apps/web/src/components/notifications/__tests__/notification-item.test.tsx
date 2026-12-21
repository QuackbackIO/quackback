// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import fr from '@/locales/fr.json'
import { downAlert } from '@/lib/shared/__tests__/monitor-alert-fixtures'
import type { SerializedNotification } from '@/lib/client/hooks/use-notifications-queries'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <a className={className}>{children}</a>
  ),
}))

import { NotificationItem } from '../notification-item'

afterEach(cleanup)

function monitorAlertRow(): SerializedNotification {
  return {
    id: 'notification_01kbqf0000000000000000000a',
    type: 'status_monitor_alert',
    title: 'Down: Checkout API health',
    body: 'stored body',
    actorName: null,
    actorAvatarUrl: null,
    readAt: null,
    createdAt: '2026-12-01T09:42:00.000Z',
    params: { monitorAlert: downAlert({ neverUp: true, postAt: null }) },
  } as unknown as SerializedNotification
}

describe('NotificationItem', () => {
  it('words a monitor alert in the reader’s language once its wording loads', async () => {
    render(
      <IntlProvider locale="fr" defaultLocale="en" messages={fr} timeZone="UTC">
        <NotificationItem notification={monitorAlertRow()} />
      </IntlProvider>
    )
    expect(
      await screen.findByText('Non publié. En panne depuis sa configuration ; vérifiez ses paramètres')
    ).toBeTruthy()
    expect(screen.queryByText('stored body')).toBeNull()
  })
})
