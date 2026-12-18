// @vitest-environment happy-dom
/**
 * The Maintenance list and window editor: one table with In progress,
 * Upcoming and Past sections and their counts, each window's when, length,
 * repeat and reach, "Not on status page" only on the exception, the row menu,
 * past windows folded, and the editor's next occurrence, preview and save.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

const queryData = new Map<string, unknown>()
const createMutate = vi.fn()
const updateMutate = vi.fn()
const navigate = vi.fn()
const pauseMutate = vi.fn()
const deleteMutate = vi.fn()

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
  useSetStatusMaintenanceWindowPaused: () => ({ mutate: pauseMutate, isPending: false }),
  useDeleteStatusMaintenanceWindow: () => ({ mutateAsync: deleteMutate, isPending: false }),
}))
// The row menu's portal needs pointer APIs happy-dom lacks: render its items inline.
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => (
    <div role="menu">{children}</div>
  ),
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuItem: ({
    children,
    onClick,
    asChild,
  }: {
    children: React.ReactNode
    onClick?: () => void
    asChild?: boolean
  }) =>
    asChild ? (
      <span role="menuitem">{children}</span>
    ) : (
      <button type="button" role="menuitem" onClick={onClick}>
        {children}
      </button>
    ),
}))
vi.mock('@/components/shared/confirm-dialog', () => ({
  ConfirmDialog: ({
    open,
    title,
    confirmLabel,
    onConfirm,
  }: {
    open: boolean
    title: string
    confirmLabel: string
    onConfirm: () => void
  }) =>
    open ? (
      <div role="dialog" aria-label={title}>
        <button type="button" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    ) : null,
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
  pauseMutate.mockReset()
  deleteMutate.mockReset().mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  process.env.TZ = realTz
})

function row(id: string) {
  return document.querySelector(`[data-maintenance-window="${id}"]`) as HTMLElement
}

function section(name: string) {
  return document.querySelector(`[data-maintenance-section="${name}"]`) as HTMLElement
}

describe('<MaintenanceListView>', () => {
  it('counts each section, lists upcoming windows and folds the past', () => {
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

    // Nothing running: the section says so with its count, not a sentence.
    expect(section('in-progress').textContent).toBe('In progress0')
    expect(section('upcoming').textContent).toBe('Upcoming2')
    expect(screen.getByRole('link', { name: 'Schedule maintenance' })).toBeTruthy()

    const weekly = row('status_window_1')
    expect(weekly.querySelector('[data-when-cell]')?.textContent).toBe('Sun, Dec 602:00 UTC')
    expect(within(weekly).getByRole('link', { name: 'Weekly database patching' })).toBeTruthy()
    expect(within(weekly).getByText('Repeats every Sunday')).toBeTruthy()
    expect(within(weekly).getByText('30 min')).toBeTruthy()
    expect(within(weekly).getByText('3')).toBeTruthy()
    // Posting is the normal case, so it says nothing.
    expect(within(weekly).queryByText('Not on status page')).toBeNull()

    const silent = row('status_window_2')
    expect(within(silent).getByText('Not on status page')).toBeTruthy()
    expect(within(silent).getByText('One-off')).toBeTruthy()
    expect(within(silent).getByText('2 h')).toBeTruthy()

    // Past windows are one folded section until opened.
    expect(screen.queryByText('Old window')).toBeNull()
    expect(section('past').textContent).toContain('Last ran Sun, Nov 29')
    fireEvent.click(within(section('past')).getByRole('button', { name: /Past/ }))
    expect(screen.getByText('Old window')).toBeTruthy()
  })

  it('opens a running window on its page, where its status is set, and leaves Edit', () => {
    queryData.set(JSON.stringify(['mw']), {
      windows: [
        windowView({ state: 'in_progress', incidentId: 'status_incident_1' }),
        // Nothing is posted for this one, so it has no page to open.
        windowView({
          id: 'status_window_2',
          title: 'Silent',
          state: 'in_progress',
          incidentId: null,
        }),
      ],
      unowned: [],
    })
    renderIntl(<MaintenanceListView />)
    const link = (id: string, name: string) => within(row(id)).getByRole('link', { name })
    expect(link('status_window_1', 'Weekly database patching').getAttribute('href')).toBe(
      '/admin/status/incidents/$incidentId'
    )
    expect(link('status_window_1', 'Edit').getAttribute('href')).toBe(
      '/admin/status/maintenance/$windowId'
    )
    expect(link('status_window_2', 'Silent').getAttribute('href')).toBe(
      '/admin/status/maintenance/$windowId'
    )
  })

  it('offers Edit, Pause and Delete on a window, and Edit only on an unowned incident', async () => {
    queryData.set(JSON.stringify(['mw']), {
      windows: [windowView()],
      unowned: [
        {
          incidentId: 'status_incident_9',
          title: 'Carrier maintenance',
          status: 'scheduled',
          scheduledStartAt: null,
          scheduledEndAt: null,
          monitorCount: 1,
        },
      ],
    })
    renderIntl(<MaintenanceListView />)

    const menu = within(row('status_window_1')).getByRole('menu')
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent)
    ).toEqual(['Edit', 'Pause', 'Delete'])
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Pause' }))
    expect(pauseMutate).toHaveBeenCalledWith(
      { id: 'status_window_1', paused: true },
      expect.anything()
    )

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Delete' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete this maintenance window?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(deleteMutate).toHaveBeenCalledWith('status_window_1'))

    // An incident no window owns keeps its one action, and a row with no date shows the empty cell.
    const unowned = document.querySelector(
      '[data-maintenance-incident="status_incident_9"]'
    ) as HTMLElement
    expect(
      within(within(unowned).getByRole('menu'))
        .getAllByRole('menuitem')
        .map((i) => i.textContent)
    ).toEqual(['Edit'])
    expect(unowned.querySelector('[data-when-cell] [data-empty-cell]')).toBeTruthy()
  })

  it('offers Resume on a paused window', () => {
    queryData.set(JSON.stringify(['mw']), {
      windows: [windowView({ state: 'paused', pausedAt: new Date('2026-12-01T00:00:00Z') })],
      unowned: [],
    })
    renderIntl(<MaintenanceListView />)
    const weekly = row('status_window_1')
    expect(within(weekly).getByText('Paused')).toBeTruthy()
    fireEvent.click(within(weekly).getByRole('menuitem', { name: 'Resume' }))
    expect(pauseMutate).toHaveBeenCalledWith(
      { id: 'status_window_1', paused: false },
      expect.anything()
    )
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

  it('puts the title first and takes a multi-line message', () => {
    queryData.set(JSON.stringify(['mw', 'status_window_1']), windowView())
    renderIntl(<MaintenanceWindowPage windowId="status_window_1" />)
    const fields = Array.from(document.querySelectorAll('input, textarea')).map((el) => el.id)
    expect(fields[0]).toBe('mw-title')
    expect(screen.getByLabelText('Message to visitors').tagName).toBe('TEXTAREA')
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy()
  })

  it('saves a new window, and asks for what is missing first', async () => {
    renderIntl(<MaintenanceWindowPage windowId={null} />)
    // A new window is created with the create action's one name.
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Schedule maintenance' }))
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
    fireEvent.click(screen.getByRole('button', { name: 'Schedule maintenance' }))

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
