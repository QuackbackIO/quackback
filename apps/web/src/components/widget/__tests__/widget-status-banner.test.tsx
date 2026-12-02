// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'

const state = vi.hoisted(() => ({
  banner: null as unknown,
  isIdentified: false,
  sendToHost: vi.fn(),
}))

vi.mock('../widget-auth-provider', () => ({
  useWidgetAuth: () => ({
    sessionVersion: 0,
    isIdentified: state.isIdentified,
    canPortalHandoff: true,
  }),
}))
vi.mock('@/lib/client/widget-auth', () => ({
  getWidgetAuthHeaders: () => ({}),
  generateOneTimeToken: () => Promise.resolve('ott_1'),
}))
vi.mock('@/lib/client/widget-bridge', () => ({ sendToHost: state.sendToHost }))
vi.mock('@/lib/client/hooks/use-root-context', () => ({ useSectionLinks: () => null }))
vi.mock('@/lib/server/functions/widget/status', () => ({
  widgetGetStatusBannerFn: () => Promise.resolve(state.banner),
}))

import { WidgetStatusBanner } from '../widget-status-banner'

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={qc}>
      <IntlProvider locale="en" messages={{}} timeZone="UTC">
        {children}
      </IntlProvider>
    </QueryClientProvider>
  )
}

const majorIncident = {
  incident: {
    id: 'status_incident_1',
    kind: 'incident',
    title: 'Slow sign-in',
    impact: 'major',
    latestUpdate: 'A fix is rolling out',
    updatedAt: '2026-12-01T09:51:00.000Z',
  },
  moreCount: 0,
}

afterEach(() => {
  cleanup()
  state.banner = null
  state.isIdentified = false
  state.sendToHost.mockClear()
})

describe('WidgetStatusBanner', () => {
  it('shows the impact, title, latest update and when it was updated', async () => {
    state.banner = majorIncident
    render(<WidgetStatusBanner />, { wrapper })

    expect(await screen.findByText('Slow sign-in')).toBeTruthy()
    expect(screen.getByText('Major impact')).toBeTruthy()
    expect(screen.getByText('A fix is rolling out')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Service status' }).textContent).toContain(
      'Updated 09:51 UTC'
    )
    expect(screen.queryByText(/more/)).toBeNull()
  })

  it('counts the other active items', async () => {
    state.banner = { ...majorIncident, moreCount: 2 }
    render(<WidgetStatusBanner />, { wrapper })
    expect(await screen.findByText('+2 more')).toBeTruthy()
  })

  it('opens the incident on the status page', async () => {
    state.banner = majorIncident
    render(<WidgetStatusBanner />, { wrapper })
    fireEvent.click(await screen.findByRole('button', { name: /View status/ }))
    await vi.waitFor(() =>
      expect(state.sendToHost).toHaveBeenCalledWith({
        type: 'quackback:navigate',
        url: `${window.location.origin}/status/status_incident_1`,
      })
    )
  })

  it('signs an identified visitor in on the way to the incident', async () => {
    state.banner = majorIncident
    state.isIdentified = true
    render(<WidgetStatusBanner />, { wrapper })
    fireEvent.click(await screen.findByRole('button', { name: /View status/ }))
    await vi.waitFor(() => expect(state.sendToHost).toHaveBeenCalledTimes(1))
    const { url } = state.sendToHost.mock.calls[0][0] as { url: string }
    expect(url).toContain('ott_1')
    expect(decodeURIComponent(url)).toContain('/status/status_incident_1')
  })

  it('renders nothing when all is operational', async () => {
    state.banner = null
    const { container } = render(<WidgetStatusBanner />, { wrapper })
    // Let the query settle before asserting the empty render.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(container.innerHTML).toBe('')
  })
})
