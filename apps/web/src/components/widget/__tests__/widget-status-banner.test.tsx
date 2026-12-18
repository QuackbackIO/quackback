// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { installInMemoryLocalStorage } from '@/test/local-storage'

const state = vi.hoisted(() => ({
  banner: null as unknown,
  isIdentified: false,
  identityResolved: true,
  sendToHost: vi.fn(),
}))

vi.mock('../widget-auth-provider', () => ({
  useWidgetAuth: () => ({
    sessionVersion: 0,
    isIdentified: state.isIdentified,
    canPortalHandoff: true,
    user: null,
    identityResolved: state.identityResolved,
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

import {
  BANNER_IMPACT_LABEL,
  BANNER_IMPACT_STYLE,
  WidgetStatusBanner,
} from '../widget-status-banner'
import { IMPACT_LABEL, IMPACT_STYLE } from '@/components/portal/status/status-colors'

installInMemoryLocalStorage()

let queryClient: QueryClient

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en" messages={{}} timeZone="UTC">
        {children}
      </IntlProvider>
    </QueryClientProvider>
  )
}

const item = (id: string, impact: string, updatedAt = '2026-12-01T09:51:00.000Z') => ({
  id,
  kind: 'incident',
  title: `Title ${id}`,
  impact,
  latestUpdate: `Update ${id}`,
  updatedAt,
})

const majorIncident = {
  items: [
    {
      ...item('status_incident_1', 'major'),
      title: 'Slow sign-in',
      latestUpdate: 'A fix is rolling out',
    },
  ],
}

/** Let the query settle before asserting an empty render. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
  queryClient.clear()
  state.banner = null
  state.isIdentified = false
  state.identityResolved = true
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

  it('leads with the first item and counts the others', async () => {
    state.banner = { items: [item('a', 'critical'), item('b', 'major'), item('c', 'minor')] }
    render(<WidgetStatusBanner />, { wrapper })
    expect(await screen.findByText('Title a')).toBeTruthy()
    expect(screen.getByText('+2 more')).toBeTruthy()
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
    await settle()
    expect(container.innerHTML).toBe('')
  })

  describe('dismissing', () => {
    it('shows the next item, with the rest counted, after the lead is dismissed', async () => {
      state.banner = { items: [item('a', 'critical'), item('b', 'major'), item('c', 'minor')] }
      render(<WidgetStatusBanner />, { wrapper })
      fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))
      expect(await screen.findByText('Title b')).toBeTruthy()
      expect(screen.queryByText('Title a')).toBeNull()
      expect(screen.getByText('+1 more')).toBeTruthy()
    })

    it('renders nothing once every item is dismissed', async () => {
      state.banner = { items: [item('a', 'major')] }
      const { container } = render(<WidgetStatusBanner />, { wrapper })
      fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))
      await settle()
      expect(container.innerHTML).toBe('')
    })

    it('stays dismissed on the next visit, and returns when the item gets a new update', async () => {
      state.banner = { items: [item('a', 'major')] }
      const first = render(<WidgetStatusBanner />, { wrapper })
      fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))
      first.unmount()

      queryClient.clear()
      const again = render(<WidgetStatusBanner />, { wrapper })
      await settle()
      expect(again.container.innerHTML).toBe('')
      again.unmount()

      queryClient.clear()
      state.banner = { items: [item('a', 'major', '2026-12-01T10:05:00.000Z')] }
      render(<WidgetStatusBanner />, { wrapper })
      expect(await screen.findByText('Title a')).toBeTruthy()
    })

    it('is not offered until the widget knows who the visitor is', async () => {
      state.banner = majorIncident
      state.identityResolved = false
      render(<WidgetStatusBanner />, { wrapper })
      expect(await screen.findByText('Slow sign-in')).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
    })
  })
})

describe('banner impact pills', () => {
  it('use the status page impact colours and labels', () => {
    expect(Object.keys(BANNER_IMPACT_STYLE).sort()).toEqual(Object.keys(IMPACT_STYLE).sort())
    for (const impact of Object.keys(IMPACT_STYLE) as (keyof typeof IMPACT_STYLE)[]) {
      expect(BANNER_IMPACT_STYLE[impact]).toEqual({
        text: IMPACT_STYLE[impact].text,
        soft: IMPACT_STYLE[impact].soft,
      })
      expect(BANNER_IMPACT_LABEL[impact]).toEqual(IMPACT_LABEL[impact])
    }
  })
})
