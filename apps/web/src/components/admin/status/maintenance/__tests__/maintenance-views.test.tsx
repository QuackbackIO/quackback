// @vitest-environment happy-dom
/**
 * The Maintenance list and window editor: the quiet In progress line, each
 * upcoming window's when, length, repeat, reach and whether visitors see it,
 * past windows folded to one row, and the editor's next occurrence, preview
 * and save.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

const queryData = new Map<string, unknown>()
const createMutate = vi.fn()
const updateMutate = vi.fn()
const navigate = vi.fn()

vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data: queryData.get(JSON.stringify(options.queryKey)),
    isLoading: false,
  }),
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useHydrated: () => true,
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}))
vi.mock('@/lib/client/queries/status', () => ({
  statusMaintenanceQueries: {
    list: () => ({ queryKey: ['mw'] }),
    detail: (id: string) => ({ queryKey: ['mw', id] }),
  },
  statusComponentQueries: { choices: () => ({ queryKey: ['choices'] }) },
}))
vi.mock('@/lib/client/mutations/status', () => ({
  useCreateStatusMaintenanceWindow: () => ({ mutateAsync: createMutate, isPending: false }),
  useUpdateStatusMaintenanceWindow: () => ({ mutateAsync: updateMutate, isPending: false }),
  useSetStatusMaintenanceWindowPaused: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteStatusMaintenanceWindow: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock('../../status-access', () => ({
  useStatusAccess: () => ({ canPublish: true, canManage: true }),
  StatusNoAccess: () => <p>no access</p>,
}))

import { MaintenanceListView } from '../maintenance-list-view'
import { MaintenanceWindowPage } from '../maintenance-window-editor'

const MONITORS = [
  { id: 'status_component_a', name: 'Checkout API health', publicName: 'Checkout API', url: null },
  { id: 'status_component_b', name: 'Public API', publicName: null, url: 'https://example.com' },
  { id: 'status_component_c', name: 'Payment webhooks', publicName: 'Payments', url: null },
]

function windowView(overrides: Record<string, unknown> = {}) {
  return {
    id: 'status_window_1',
    title: 'Weekly database patching',
    message: 'Checkout may be slow for a few minutes.',
    componentIds: MONITORS.map((m) => m.id),
    monitors: MONITORS.map(({ id, name, publicName }) => ({ id, name, publicName })),
    postOnStatusPage: true,
    startsOn: '2026-12-06',
    startTime: '02:00',
    timezone: 'UTC',
    durationMinutes: 30,
    repeat: 'weekly',
    repeatDays: [0],
    pausedAt: null,
    occurrenceStartAt: new Date('2026-12-06T02:00:00Z'),
    occurrenceEndAt: new Date('2026-12-06T02:30:00Z'),
    lastEndedAt: null,
    incidentId: 'status_incident_1',
    announcedAt: new Date('2026-12-01T00:00:00Z'),
    state: 'upcoming',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  }
}

function renderIntl(node: React.ReactNode) {
  return render(
    <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
      {node}
    </IntlProvider>
  )
}

const realTz = process.env.TZ
beforeEach(() => {
  process.env.TZ = 'UTC'
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-02T10:00:00Z'))
  queryData.clear()
  queryData.set(JSON.stringify(['choices']), { groups: [], ungrouped: MONITORS })
  createMutate.mockReset().mockResolvedValue({})
  updateMutate.mockReset().mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  process.env.TZ = realTz
})

describe('<MaintenanceListView>', () => {
  it('says nothing is in progress, lists upcoming windows and folds the past', () => {
    queryData.set(JSON.stringify(['mw']), {
      windows: [
        windowView(),
        windowView({
          id: 'status_window_2',
          title: 'Payment provider migration',
          postOnStatusPage: false,
          repeat: 'none',
          repeatDays: [],
          durationMinutes: 120,
          componentIds: ['status_component_a', 'status_component_b'],
          monitors: MONITORS.slice(0, 2),
        }),
        windowView({
          id: 'status_window_3',
          title: 'Old window',
          state: 'past',
          occurrenceStartAt: null,
          occurrenceEndAt: null,
          lastEndedAt: new Date('2026-11-29T02:30:00Z'),
        }),
      ],
      unowned: [],
    })
    renderIntl(<MaintenanceListView />)

    expect(screen.getByText('None right now. Monitors are checking as normal.')).toBeTruthy()
    expect(screen.getByText('02:00 UTC · 30 min · Repeats every Sunday · 3 monitors')).toBeTruthy()
    expect(screen.getByText('02:00 UTC · 2 h · One-off · 2 monitors')).toBeTruthy()
    expect(screen.getByText('Posted on status page')).toBeTruthy()
    expect(screen.getByText('Not on status page · silences checks and alerts only')).toBeTruthy()
    // Past windows are one folded row until opened.
    expect(screen.queryByText('Old window')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Past/ }))
    expect(screen.getByText('Old window')).toBeTruthy()
  })
})

describe('<MaintenanceListView> past row', () => {
  it('formats Last ran in the timezone of the window that ran last', () => {
    // 23:30 UTC on Sat 28 Nov is already Sun 29 Nov in Auckland.
    queryData.set(JSON.stringify(['mw']), {
      windows: [
        windowView({
          id: 'status_window_4',
          state: 'past',
          timezone: 'UTC',
          occurrenceStartAt: null,
          occurrenceEndAt: null,
          lastEndedAt: new Date('2026-11-20T10:00:00Z'),
        }),
        windowView({
          id: 'status_window_5',
          state: 'past',
          timezone: 'Pacific/Auckland',
          occurrenceStartAt: null,
          occurrenceEndAt: null,
          lastEndedAt: new Date('2026-11-28T23:30:00Z'),
        }),
      ],
      unowned: [],
    })
    renderIntl(<MaintenanceListView />)
    expect(screen.getByText('Last ran Sun, Nov 29')).toBeTruthy()
  })
})

describe('<MaintenanceWindowPage>', () => {
  it('spells out the next occurrence and previews what visitors read', () => {
    queryData.set(JSON.stringify(['mw', 'status_window_1']), windowView())
    renderIntl(<MaintenanceWindowPage windowId="status_window_1" />)

    expect(screen.getByText('Next: Sun, Dec 6, 02:00 to 02:30 UTC')).toBeTruthy()
    expect(screen.getByText(', then every Sunday')).toBeTruthy()
    expect(screen.getByText('Affects: Checkout API, Public API, Payments')).toBeTruthy()
    // The name the workspace wrote reads in its own direction inside the sentence.
    const shownAs = screen.getByText(
      (_, el) => el?.tagName === 'P' && el.textContent === 'Shown as Checkout API'
    )
    expect(shownAs.querySelector('.written')?.textContent).toBe('Checkout API')
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy()
  })

  it('turning posting off hides the message and preview', () => {
    queryData.set(JSON.stringify(['mw', 'status_window_1']), windowView())
    renderIntl(<MaintenanceWindowPage windowId="status_window_1" />)
    fireEvent.click(screen.getByRole('switch', { name: 'Post on status page' }))
    expect(screen.queryByLabelText('Message to visitors')).toBeNull()
    expect(
      screen.getByText('Not shown to visitors. The window only silences checks and alerts.')
    ).toBeTruthy()
  })

  it('saves a new window, and asks for what is missing first', async () => {
    renderIntl(<MaintenanceWindowPage windowId={null} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(screen.getByText('Add a title')).toBeTruthy()
    expect(
      screen.getByText('Add a message to visitors, or turn off Post on status page')
    ).toBeTruthy()
    expect(screen.getByText('Add at least one monitor')).toBeTruthy()
    expect(createMutate).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Patching' } })
    fireEvent.change(screen.getByLabelText('Message to visitors'), {
      target: { value: 'Slow for a bit.' },
    })
    fireEvent.change(screen.getByLabelText('Add monitors by name or URL'), {
      target: { value: 'example.com' },
    })
    fireEvent.click(screen.getByRole('option', { name: /Public API/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(createMutate).toHaveBeenCalledTimes(1))
    expect(createMutate).toHaveBeenCalledWith({
      title: 'Patching',
      message: 'Slow for a bit.',
      componentIds: ['status_component_b'],
      postOnStatusPage: true,
      startsOn: '2026-12-03',
      startTime: '02:00',
      timezone: 'UTC',
      durationMinutes: 30,
      repeat: 'none',
      repeatDays: [],
    })
  })
})
