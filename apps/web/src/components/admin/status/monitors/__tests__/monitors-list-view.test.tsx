// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import de from '@/locales/de.json'

let components: unknown
let health: unknown
let permissions: string[] = []

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ setQueryData: vi.fn(), invalidateQueries: vi.fn() }),
  useQuery: (opts: { queryKey: string[] }) => ({
    data: opts.queryKey[0] === 'components' ? components : health,
    isLoading: false,
  }),
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useRouteContext: ({ select }: { select: (context: unknown) => unknown }) =>
    select({ permissions }),
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}))
vi.mock('@/lib/client/queries/status', () => ({
  statusComponentQueries: { list: () => ({ queryKey: ['components'] }) },
  statusMonitorQueries: { health: () => ({ queryKey: ['health'] }) },
}))
vi.mock('@/lib/client/mutations/status', () => {
  const m = () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false })
  return {
    useDeleteStatusComponent: m,
    useDeleteStatusGroup: m,
    useReorderStatusComponents: m,
    useReorderStatusGroups: m,
    useSetStatusComponentStatus: m,
    useSetStatusMonitorPaused: m,
    useUpdateStatusComponent: m,
    useCreateStatusGroup: m,
    useUpdateStatusGroup: m,
  }
})

import { MonitorsListView } from '../monitors-list-view'
import { COMPONENT_STATUS_COLORS } from '../../status-admin-colors'

function c(id: string, name: string, over: Record<string, unknown> = {}) {
  return {
    id,
    groupId: null,
    name,
    description: null,
    status: 'operational',
    position: 0,
    showUptime: true,
    segmentIds: [],
    checkType: 'http',
    visibility: 'everyone',
    publicName: null,
    pausedAt: null,
    intervalSeconds: 60,
    publishMode: 'confirm_first',
    downStatus: 'major_outage',
    escalationMinutes: 10,
    checkConfig: { url: 'https://example.com', secretHeaderNames: [] },
    graceSeconds: null,
    ...over,
  }
}

function h(id: string, state: string, over: Record<string, unknown> = {}) {
  return {
    componentId: id,
    state,
    since: new Date(Date.now() - 5 * 60_000).toISOString(),
    lastCheckedAt: null,
    lastLatencyMs: 120,
    lastError: null,
    lastPingAt: null,
    openDowntime: null,
    uptime24h: 1,
    hours24h: Array(24).fill(false),
    ...over,
  }
}

const renderList = () =>
  render(
    <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
      <MonitorsListView />
    </IntlProvider>
  )

beforeEach(() => {
  permissions = ['status_page.manage']
  components = {
    groups: [
      { id: 'g1', name: 'Core', components: [c('a', 'API'), c('w', 'Website')] },
      { id: 'g2', name: 'Checkout', components: [c('p', 'Payments'), c('k', 'Checkout API')] },
    ],
    ungrouped: [
      c('d', 'Support desk', { checkType: 'manual' }),
      c('s', 'Staging', { pausedAt: new Date().toISOString(), visibility: 'hidden' }),
    ],
    planHidden: null,
  }
  health = {
    monitors: [
      h('a', 'up'),
      h('w', 'up'),
      h('p', 'up'),
      h('k', 'down', {
        openDowntime: {
          id: 'dt',
          startedAt: new Date().toISOString(),
          state: 'not_posted',
          postAt: new Date(Date.now() + 5 * 60_000).toISOString(),
          postBlockedReason: null,
          snoozedUntil: null,
          rootCause: 'HTTP 503',
          incidentId: null,
        },
      }),
      h('s', 'paused'),
    ],
    limits: { maxMonitors: 10, usedMonitors: 5, minIntervalSeconds: 60, maxLocations: 1 },
    locationLabel: null,
    locations: [],
    upgrade: null,
  }
})
afterEach(cleanup)

describe('<MonitorsListView>', () => {
  it('counts Up, Down, Paused and Manual', () => {
    const { container } = renderList()
    expect(container.querySelector('[data-monitor-counts]')?.textContent).toBe(
      '3 Up1 Down1 Paused1 Manual'
    )
  })

  it("words a down checked monitor's stored cause in the teammate's language", () => {
    health = {
      ...(health as object),
      monitors: [h('a', 'down', { lastError: 'Timed out' }), h('w', 'up')],
    }
    const { container } = render(
      <IntlProvider locale="de" defaultLocale="en" messages={de} onError={() => {}}>
        <MonitorsListView />
      </IntlProvider>
    )
    const row = container.querySelector('[data-monitor-row="API"]') as HTMLElement
    expect(row.textContent).toContain(de['admin.status.monitors.cause.timeout'])
    expect(row.textContent).not.toContain('Timed out')
  })

  it('pins the Down monitor above the table with its posting deadline', () => {
    const { container } = renderList()
    const pinned = container.querySelector('[data-pinned-monitor]') as HTMLElement
    expect(within(pinned).getByText('Checkout API')).toBeTruthy()
    expect(pinned.textContent).toContain('Incident not posted.')
    expect(pinned.textContent).toMatch(/Posts in \d min, at .+, unless someone acts\./)
    // Not repeated in the table.
    const rows = Array.from(container.querySelectorAll('[data-monitor-row]')).map((r) =>
      r.getAttribute('data-monitor-row')
    )
    expect(rows.filter((r) => r === 'Checkout API')).toHaveLength(1)
  })

  it('says why a blocked incident will not post, instead of promising a deadline', () => {
    const [, , , k] = (health as { monitors: Array<Record<string, unknown>> }).monitors
    k.openDowntime = {
      ...(k.openDowntime as object),
      postAt: new Date(Date.now() - 60_000).toISOString(),
      postBlockedReason: 'never_up',
    }
    const { container } = renderList()
    const pinned = container.querySelector('[data-pinned-monitor]') as HTMLElement
    expect(pinned.textContent).toContain('It will not post by itself.')
    expect(pinned.textContent).not.toContain('unless someone acts')
  })

  it('shows a dismissed incident as dismissed, with no deadline', () => {
    const [, , , k] = (health as { monitors: Array<Record<string, unknown>> }).monitors
    k.openDowntime = { ...(k.openDowntime as object), state: 'dismissed' }
    const { container } = renderList()
    const pinned = container.querySelector('[data-pinned-monitor]') as HTMLElement
    expect(pinned.textContent).toContain('Dismissed as Not an outage.')
    expect(pinned.textContent).not.toContain('Incident not posted.')
    expect(pinned.textContent).not.toContain('unless someone acts')
  })

  it('offers no incident to open for a hidden monitor that never posts', () => {
    const { container: shown } = renderList()
    expect(
      within(shown.querySelector('[data-pinned-monitor]') as HTMLElement).queryByText(
        'Open incident'
      )
    ).toBeTruthy()
    cleanup()
    const groups = (components as { groups: Array<{ components: Array<Record<string, unknown>> }> })
      .groups
    groups[1].components[1] = { ...groups[1].components[1], visibility: 'hidden' }
    const { container } = renderList()
    const pinned = container.querySelector('[data-pinned-monitor]') as HTMLElement
    expect(pinned.textContent).toContain('Incident not posted.')
    expect(within(pinned).queryByText('Open incident')).toBeNull()
  })

  it('still opens the posted incident of a monitor hidden afterwards', () => {
    const groups = (components as { groups: Array<{ components: Array<Record<string, unknown>> }> })
      .groups
    groups[1].components[1] = { ...groups[1].components[1], visibility: 'hidden' }
    const [, , , k] = (health as { monitors: Array<Record<string, unknown>> }).monitors
    k.openDowntime = { ...(k.openDowntime as object), state: 'posted', incidentId: 'inc' }
    const { container } = renderList()
    const pinned = container.querySelector('[data-pinned-monitor]') as HTMLElement
    expect(within(pinned).queryByText('Open incident')).toBeTruthy()
  })

  it('keeps the page order and folds the healthy group', () => {
    const { container } = renderList()
    const groups = Array.from(container.querySelectorAll('[data-monitor-group]')).map((g) =>
      g.getAttribute('data-monitor-group')
    )
    expect(groups).toEqual(['Core', 'Checkout', ''])
    const rows = () =>
      Array.from(container.querySelectorAll('[data-monitor-row]')).map((r) =>
        r.getAttribute('data-monitor-row')
      )
    expect(rows()).not.toContain('API')
    const core = container.querySelector('[data-monitor-group="Core"]') as HTMLElement
    // Name, a muted count, the rollup and, folded, the group's uptime.
    expect(core.textContent).toBe('Core2all up100%')
    const checkout = container.querySelector('[data-monitor-group="Checkout"]') as HTMLElement
    expect(checkout.textContent).toContain('1 down, pinned above')
    expect(checkout.textContent).not.toContain('all up')

    fireEvent.click(screen.getByText('Core'))
    expect(rows()).toContain('API')
  })

  it('shows a manual monitor with its public status as a picker, and its type after the name', () => {
    const { container } = renderList()
    const desk = container.querySelector('[data-monitor-row="Support desk"]') as HTMLElement
    const status = desk.querySelector('[data-status-cell]') as HTMLElement
    expect(within(status).getByRole('button', { name: 'Operational' })).toBeTruthy()
    const name = desk.querySelector('[data-name-cell]') as HTMLElement
    expect(name.textContent).toBe('Support deskManual (no check)')
  })

  it('shows Paused, for how long and Resume in the Status cell, and Hidden after the name', () => {
    components = {
      ...(components as object),
      ungrouped: [
        c('s', 'Staging', {
          pausedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
          visibility: 'hidden',
        }),
      ],
    }
    const { container } = renderList()
    const staging = container.querySelector('[data-monitor-row="Staging"]') as HTMLElement
    const status = staging.querySelector('[data-status-cell]') as HTMLElement
    expect(status.textContent).toContain('Paused3 d')
    expect(within(status).getAllByRole('button', { name: 'Resume' })).toHaveLength(1)
    const name = staging.querySelector('[data-name-cell]') as HTMLElement
    expect(name.textContent).toContain('Hidden')
  })

  it('shows "Shown as" after the name of a monitor with a public name', () => {
    components = {
      ...(components as object),
      ungrouped: [c('d', 'Support desk', { checkType: 'manual', publicName: 'Help' })],
    }
    const { container } = renderList()
    // Its only monitor is healthy, so the section starts folded.
    fireEvent.click(screen.getByText('Not in a group'))
    const desk = container.querySelector('[data-monitor-row="Support desk"]') as HTMLElement
    expect((desk.querySelector('[data-name-cell]') as HTMLElement).textContent).toContain(
      'Shown as Help'
    )
  })

  it('leaves out Response and Uptime when every monitor is manual', () => {
    components = {
      groups: [{ id: 'g1', name: 'Core', components: [c('a', 'API', { checkType: 'manual' })] }],
      ungrouped: [c('d', 'Support desk', { checkType: 'manual' })],
      planHidden: null,
    }
    renderList()
    expect(screen.getByText('Status')).toBeTruthy()
    expect(screen.queryByText('Response, 24h')).toBeNull()
    expect(screen.queryByText('Uptime, 24h')).toBeNull()
  })

  it('keeps Response and Uptime, with an empty mark for a manual row, when some monitor is checked', () => {
    const { container } = renderList()
    // Searched down to the manual monitor, the columns still follow every monitor.
    fireEvent.change(screen.getByPlaceholderText('Search monitors…'), {
      target: { value: 'support' },
    })
    expect(screen.getByText('Response, 24h')).toBeTruthy()
    expect(screen.getByText('Uptime, 24h')).toBeTruthy()
    const desk = container.querySelector('[data-monitor-row="Support desk"]') as HTMLElement
    expect(desk.querySelector('[data-response-cell] [data-empty-cell]')).toBeTruthy()
    expect(desk.querySelector('[data-uptime-cell] [data-empty-cell]')).toBeTruthy()
  })

  it('shows one menu per row', () => {
    const { container } = renderList()
    const desk = container.querySelector('[data-monitor-row="Support desk"]') as HTMLElement
    expect(within(desk).getAllByRole('button', { name: 'Monitor actions' })).toHaveLength(1)
  })

  it("colours a manual monitor's status dot with its real status colour", () => {
    components = {
      groups: [],
      ungrouped: [c('d', 'Support desk', { checkType: 'manual', status: 'major_outage' })],
      planHidden: null,
    }
    const { container } = renderList()
    const desk = container.querySelector('[data-monitor-row="Support desk"]') as HTMLElement
    const dot = desk.querySelector('button span.rounded-full') as HTMLElement
    expect(desk.textContent).toContain('Major outage')
    expect(dot.getAttribute('style')).toContain(COMPONENT_STATUS_COLORS.major_outage)
  })

  it("colours a manual monitor's status dot with its real status colour", () => {
    components = {
      groups: [],
      ungrouped: [c('d', 'Support desk', { checkType: 'manual', status: 'major_outage' })],
      planHidden: null,
    }
    const { container } = renderList()
    const desk = container.querySelector('[data-monitor-row="Support desk"]') as HTMLElement
    const dot = desk.querySelector('button span.rounded-full') as HTMLElement
    expect(desk.textContent).toContain('Major outage')
    expect(dot.getAttribute('style')).toContain(COMPONENT_STATUS_COLORS.major_outage)
  })

  it('unfolds nothing while searching, and shows only matches', () => {
    renderList()
    fireEvent.change(screen.getByPlaceholderText('Search monitors…'), { target: { value: 'web' } })
    expect(screen.getByText('Website')).toBeTruthy()
    expect(screen.queryByText('Payments')).toBeNull()
  })

  it('offers a drag handle on table rows and group headers, and none while searching', () => {
    const { container } = renderList()
    const handles = () => screen.queryAllByRole('button', { name: 'Drag to reorder' }).length
    // Payments (Checkout API is pinned and cannot be dragged), Support desk, Staging, and both group headers.
    expect(handles()).toBe(5)
    expect(
      (container.querySelector('[data-pinned-monitor]') as HTMLElement).querySelector(
        '[aria-label="Drag to reorder"]'
      )
    ).toBeNull()
    fireEvent.change(screen.getByPlaceholderText('Search monitors…'), { target: { value: 'a' } })
    expect(handles()).toBe(0)
  })

  it('shows the monitors left on the plan', () => {
    renderList()
    expect(screen.getByText('5 checked monitors left of 10 on your plan.')).toBeTruthy()
  })

  it('shows a no-access state to a role that cannot manage the page', () => {
    permissions = ['status_page.publish']
    renderList()
    expect(screen.getByText("You don't have access to this")).toBeTruthy()
  })
})
