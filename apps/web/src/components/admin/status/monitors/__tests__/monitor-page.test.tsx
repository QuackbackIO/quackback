// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

let component: Record<string, unknown>
let detail: Record<string, unknown>
let failed = false
const retry = vi.fn()

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ setQueryData: vi.fn(), invalidateQueries: vi.fn() }),
  useQuery: (opts: { queryKey: string[] }) => ({
    data:
      opts.queryKey[0] === 'components'
        ? { groups: [], ungrouped: [component], planHidden: null }
        : opts.queryKey[0] === 'detail'
          ? detail
          : undefined,
    isLoading: false,
    isError: opts.queryKey[0] === 'detail' && failed,
    dataUpdatedAt: detail ? Date.now() : 0,
    refetch: retry,
  }),
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}))
vi.mock('@/lib/client/queries/status', () => ({
  statusComponentQueries: { list: () => ({ queryKey: ['components'] }) },
  statusMonitorQueries: { detail: () => ({ queryKey: ['detail'] }) },
}))
vi.mock('@/lib/client/mutations/status', () => {
  const m = () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false })
  return {
    useRotateHeartbeatPingUrl: m,
    useRotateInboundWebhookUrl: m,
    useSetStatusMonitorPaused: m,
    useTestStatusMonitorNow: m,
  }
})
vi.mock('../../status-access', () => ({
  useStatusAccess: () => ({ canManage: true, canPublish: true }),
  StatusNoAccess: () => null,
}))
vi.mock('../monitor-alert-recipients', () => ({
  useAlertTeammates: () => [],
  alertRecipientsSummary: () => '',
}))

import { MonitorPage } from '../monitor-page'

function setUp(visibility: 'everyone' | 'hidden') {
  failed = false
  component = {
    id: 'm1',
    groupId: null,
    name: 'Billing alerts',
    description: null,
    status: 'major_outage',
    position: 0,
    showUptime: true,
    segmentIds: [],
    checkType: 'inbound',
    visibility,
    publicName: null,
    pausedAt: null,
    intervalSeconds: null,
    publishMode: 'confirm_first',
    downStatus: 'major_outage',
    escalationMinutes: 10,
    checkConfig: null,
    graceSeconds: null,
    inboundAlert: null,
    alertRecipients: null,
  }
  detail = {
    health: {
      componentId: 'm1',
      state: 'down',
      since: new Date(Date.now() - 5 * 60_000).toISOString(),
      lastCheckedAt: null,
      lastLatencyMs: null,
      lastError: null,
      lastPingAt: null,
      lastAlertAt: null,
      openDowntime: {
        id: 'dt1',
        startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        state: 'not_posted',
        postAt: null,
        postBlockedReason: null,
        snoozedUntil: null,
        incidentId: null,
        rootCause: null,
      },
      uptime24h: 1,
      hours24h: Array(24).fill(false),
    },
    uptime: { d1: 1, d7: 1, d30: 1 },
    avgLatency24h: null,
    downtimes: [],
    locations: null,
    maskedPingUrl: null,
    maskedWebhookUrl: null,
  }
}

const renderPage = () =>
  render(
    <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
      <MonitorPage monitorId="m1" />
    </IntlProvider>
  )

/** The incident line's box: the element that carries the rounded border. */
const incidentBox = () => screen.getByText('Incident not posted.').closest('.rounded-lg')

afterEach(cleanup)

describe('MonitorPage incident line', () => {
  it('shows both certificate warning thresholds on a Polish monitor page', async () => {
    const { default: messages } = await import('@/locales/pl.json')
    setUp('everyone')
    component.checkType = 'port'
    component.intervalSeconds = 300
    detail.series = []
    component.checkConfig = {
      host: 'example.org',
      port: 443,
      tls: true,
      certExpiryWarnDays: [14, 3],
    }

    render(
      <IntlProvider locale="pl" defaultLocale="en" messages={messages}>
        <MonitorPage monitorId="m1" />
      </IntlProvider>
    )

    expect(screen.queryByText(/NaN/)).toBeNull()
    expect(screen.getByText(/14 i 3/)).toBeTruthy()
  })

  it('a visible monitor with an unposted incident: amber box and Review incident', () => {
    setUp('everyone')
    renderPage()
    expect(incidentBox()?.className).toContain('border-warning/40')
    expect(screen.getByText('Review incident')).toBeTruthy()
  })

  it('a hidden monitor with an unposted incident: neutral box and no Open incident', () => {
    setUp('hidden')
    renderPage()
    expect(incidentBox()?.className).toContain('border-border/60')
    expect(incidentBox()?.className).not.toContain('border-warning/40')
    expect(screen.queryByText('Review incident')).toBeNull()
    expect(screen.queryByText('Open incident')).toBeNull()
  })
})

it('guides a new webhook to its first event without a latency tile', () => {
  setUp('everyone')
  detail.health = { ...(detail.health as object), state: 'pending', openDowntime: null }
  renderPage()
  expect(screen.getByText(/waiting for the first matching webhook/i)).toBeTruthy()
  expect(screen.queryByText('Uptime, 24h')).toBeNull()
  expect(screen.queryByText('Avg response, 24h')).toBeNull()
})

it('shows a failed read with a retry and keeps not found for a successful empty read', () => {
  setUp('everyone')
  failed = true
  detail = null as unknown as Record<string, unknown>
  renderPage()
  expect(screen.getByRole('alert').textContent).toContain('Could not load monitor data.')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(retry).toHaveBeenCalledTimes(1)
  cleanup()
  failed = false
  renderPage()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('This monitor does not exist')).toBeTruthy()
})
it('explains a pending heartbeat, without empty metrics or the wrong incident action', () => {
  setUp('hidden')
  component.checkType = 'heartbeat'
  detail.health = { ...(detail.health as object), state: 'pending', openDowntime: null }
  const { container } = renderPage()
  expect(screen.getByText(/Waiting for the first ping/)).toBeTruthy()
  expect(container.querySelector('[data-monitor-measurements]')).toBeNull()
  expect(screen.queryByText('Review incident')).toBeNull()
})
it('distinguishes the observed failure from what the service shows visitors', () => {
  setUp('everyone')
  component.publicName = 'Payments'
  component.status = 'operational'
  const { container } = renderPage()
  const audience = container.querySelector('[data-monitor-audience]')
  expect(audience?.textContent).toContain('Shown as Payments')
  expect(audience?.textContent).toContain('Operational')
  expect(container.querySelector('[data-monitor-state="down"]')).toBeTruthy()
})
