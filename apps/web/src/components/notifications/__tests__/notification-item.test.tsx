// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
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
      await screen.findByText(
        'Non publié. En panne depuis sa configuration ; vérifiez ses paramètres'
      )
    ).toBeTruthy()
    expect(screen.queryByText('stored body')).toBeNull()
  })
})

it('renders unknown types with stored text and links workflow alerts to the inbox', async () => {
  const { getNotificationTarget } = await import('../notification-target')
  const row = {
    ...monitorAlertRow(),
    type: 'workflow_notification',
    title: 'Follow up',
    body: '<strong>Tomorrow</strong>',
    conversationId: 'conversation_1',
    workflowId: 'workflow_1',
  } as SerializedNotification
  render(
    <IntlProvider locale="en">
      <NotificationItem
        notification={{ ...row, type: 'future' as SerializedNotification['type'] }}
      />
    </IntlProvider>
  )
  expect(screen.getByText(row.body!)).toBeTruthy()
  expect(getNotificationTarget(row)).toEqual({
    to: '/admin/inbox',
    search: { i: 'conversation_1' },
  })
})

it('offers a mute directly on a workflow bell', async () => {
  const row = {
    ...monitorAlertRow(),
    type: 'workflow_notification',
    title: 'Follow up',
    conversationId: 'conversation_1',
    workflowId: 'workflow_1',
  } as SerializedNotification
  render(
    <QueryClientProvider client={new QueryClient()}>
      <IntlProvider locale="en">
        <NotificationItem notification={row} />
      </IntlProvider>
    </QueryClientProvider>
  )
  expect(await screen.findByRole('button', { name: 'Mute workflow' })).toBeTruthy()
})
