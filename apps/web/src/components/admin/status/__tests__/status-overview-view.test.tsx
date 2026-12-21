// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

let overview: unknown
let overviewQuery: Record<string, unknown> = {}
const refetch = vi.fn()
let permissions: string[] = []
const downtimeAction = vi.fn()
const invalidateQueries = vi.fn()

vi.mock('@tanstack/react-query', async () => {
  const React = await import('react')
  return {
    useQuery: () => ({ data: overview, isLoading: false, refetch, ...overviewQuery }),
    useQueryClient: () => ({ invalidateQueries }),
    // Enough of useMutation for one-click actions: run, then report.
    useMutation: (options: {
      mutationFn: (input: unknown) => Promise<unknown>
      onSuccess?: (result: unknown, input: unknown) => void
      onSettled?: () => void
    }) => {
      const [isPending, setPending] = React.useState(false)
      return {
        isPending,
        mutate: (input: unknown) => {
          setPending(true)
          void options.mutationFn(input).then((result) => {
            options.onSuccess?.(result, input)
            options.onSettled?.()
            setPending(false)
          })
        },
      }
    },
  }
})
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useRouteContext: ({ select }: { select: (context: unknown) => unknown }) =>
    select({ permissions }),
  Link: ({
    children,
    to,
    params,
    ...rest
  }: {
    children: React.ReactNode
    to: string
    params?: Record<string, string>
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...rest} href={to.replace('$monitorId', params?.monitorId ?? '')}>
      {children}
    </a>
  ),
}))
vi.mock('@/routes/admin/status', () => ({
  Route: { fullPath: '/admin/status', useSearch: () => ({}) },
}))
vi.mock('@/lib/client/queries/status', () => ({
  statusKeys: { all: ['status'] },
  statusOverviewQueries: { get: () => ({ queryKey: ['overview'] }) },
}))
vi.mock('@/lib/client/mutations/status', () => ({
  useStartStatusMaintenanceNow: () => ({ mutate: vi.fn(), isPending: false }),
  // The Overview's Post, Snooze and Not an outage are the shared ones.
  useStatusDowntimeAction: () => ({
    mutateAsync: (input: unknown) => downtimeAction(input),
    isPending: false,
  }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('../status-report-incident-dialog', () => ({
  ReportIncidentDialog: ({ variant }: { variant?: string }) => (
    <button data-variant={variant ?? 'default'}>Report incident</button>
  ),
}))
vi.mock('../maintenance/schedule-maintenance-button', () => ({
  ScheduleMaintenanceButton: () => <button>Schedule maintenance</button>,
}))

import { IntlProvider } from 'react-intl'
import { StatusOverviewView } from '../status-overview-view'

const renderOverview = () =>
  render(
    <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
      <StatusOverviewView />
    </IntlProvider>
  )

const MIN = 60_000
const ago = (min: number) => new Date(Date.now() - min * MIN).toISOString()
const ahead = (min: number) => new Date(Date.now() + min * MIN).toISOString()

const monitor = (id: string, name: string, state: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  status: 'operational',
  state,
  since: ago(60),
  rootCause: null,
  ...extra,
})

function makeOverview(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    topLevelStatus: 'operational',
    monitors: [
      monitor('c1', 'Website', 'up'),
      monitor('c2', 'API', 'up'),
      monitor('c3', 'Support desk', 'manual', { since: null }),
    ],
    decisions: [],
    activeIncidents: [],
    liveMaintenance: [],
    upcomingMaintenance: [],
    recentIncidents: [],
    uptime30d: 99.5,
    uptimeDays: [
      { date: '2026-11-30', uptimePct: 100 },
      { date: '2026-12-01', uptimePct: 99 },
    ],
    ...overrides,
  }
}

function outage(decision: Record<string, unknown> = {}) {
  return makeOverview({
    monitors: [
      monitor('c0', 'Checkout API health', 'down', {
        since: ago(5),
        rootCause: 'HTTP 503',
      }),
      monitor('c1', 'Website', 'up'),
      monitor('c2', 'API', 'up'),
      monitor('c3', 'Support desk', 'manual', { since: null }),
    ],
    decisions: [
      {
        downtimeId: 'dt1',
        componentId: 'c0',
        name: 'Checkout API health',
        monitors: [],
        startedAt: ago(5),
        postAt: ahead(5),
        postBlockedReason: null,
        rootCause: 'HTTP 503',
        recipients: 1284,
        preview: {
          title: 'Checkout API is unavailable',
          body: 'We are seeing errors on Checkout API.',
          impact: 'critical',
          serviceName: 'Checkout API',
          reopens: false,
        },
        ...decision,
      },
    ],
  })
}

describe('<StatusOverviewView>', () => {
  beforeEach(() => {
    overview = makeOverview()
    overviewQuery = {}
    refetch.mockReset()
    downtimeAction.mockReset().mockResolvedValue({ ok: true, incidentId: 'i1', emailed: true })
    invalidateQueries.mockReset()
    permissions = ['status_page.publish', 'status_page.manage']
  })

  it('renders the standard page header with one primary action', () => {
    const { container } = renderOverview()
    expect(container.querySelector('[data-page-header] h1')?.textContent).toBe('Overview')
    const header = container.querySelector('[data-page-header]') as HTMLElement
    expect(header.textContent).toContain('Schedule maintenance')
    expect(header.textContent).toContain('Report incident')
    // Settings is an icon; the public page link lives with what visitors see.
    expect(header.textContent).not.toContain('Settings')
    expect(header.textContent).not.toContain('View public page')
    expect(within(header).getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe(
      '/admin/settings/status'
    )
  })

  it('links the public page from the Visitors card', () => {
    const { container } = renderOverview()
    const card = container.querySelector('[data-overview-summary]') as HTMLElement
    expect(
      within(card)
        .getByRole('link', { name: /View public page/ })
        .getAttribute('href')
    ).toBe('/status')
    expect(screen.getAllByRole('link', { name: /View public page/ })).toHaveLength(1)
  })

  describe('on a calm day', () => {
    it('says what visitors see, then the monitors behind it, quietly', () => {
      const { container } = renderOverview()
      const summary = container.querySelector('[data-overview-summary]') as HTMLElement
      expect(summary.hasAttribute('data-calm')).toBe(true)
      expect(within(summary).getByText('Visitors currently see')).toBeTruthy()
      expect(within(summary).getByRole('heading').textContent).toBe('All systems operational')
      // Counts read mid-line in lower case, with no tail on a calm day.
      expect(summary.querySelector('[data-overview-monitors]')?.textContent).toBe(
        'All 2 checked monitors up · 1 manual'
      )
      expect(summary.textContent).not.toContain('nothing needs a decision')
    })

    it('shows no decision, no Post and no monitors card', () => {
      const { container } = renderOverview()
      expect(container.querySelector('[data-decision-card]')).toBeNull()
      expect(screen.queryByRole('button', { name: /^Post/ })).toBeNull()
      expect(screen.queryByText('Monitors')).toBeNull()
      expect(screen.getByRole('button', { name: 'Report incident' }).dataset.variant).toBe(
        'default'
      )
    })

    it('shows uptime over 30 days and recent incidents in plain text', () => {
      overview = makeOverview({
        recentIncidents: [
          { id: 'i9', title: 'Search indexing delayed', startedAt: ago(90), resolvedAt: ago(60) },
        ],
      })
      const { container } = renderOverview()
      const uptime = container.querySelector('[data-overview-uptime]') as HTMLElement
      // Uptime sits in the Visitors card.
      expect(uptime.closest('[data-overview-summary]')).toBeTruthy()
      expect(uptime.textContent).toContain('Uptime, last 30 days')
      expect(uptime.textContent).toContain('99.50%')
      const recent = container.querySelector('[data-overview-recent]') as HTMLElement
      expect(within(recent).getByRole('button', { name: 'View all' })).toBeTruthy()
      expect(within(recent).getByText('Search indexing delayed')).toBeTruthy()
      expect(within(recent).getByText(/Resolved/)).toBeTruthy()
    })

    it('lists a Down monitor that was already posted, with its root cause', () => {
      overview = makeOverview({
        topLevelStatus: 'major_outage',
        monitors: [
          monitor('c0', 'Checkout API health', 'down', {
            since: ago(12),
            rootCause: 'HTTP 503',
          }),
          monitor('c1', 'Website', 'up'),
        ],
      })
      const { container } = renderOverview()
      const summary = container.querySelector('[data-overview-summary]') as HTMLElement
      expect(summary.hasAttribute('data-calm')).toBe(false)
      expect(summary.querySelector('[data-overview-monitors]')?.textContent).toBe(
        '1 monitor down · 1 up'
      )
      expect(within(summary).getByRole('heading').textContent).toBe('Major system outage')
      const row = container.querySelector('[data-problem-monitor]') as HTMLElement
      expect(row.textContent).toContain('Checkout API health')
      expect(row.textContent).toContain('HTTP 503')
      expect(row.textContent).toContain('Down 12 min')
    })

    it('says what visitors see when there are only Manual services', () => {
      overview = makeOverview({ monitors: [monitor('c3', 'Support desk', 'manual')] })
      const { container } = renderOverview()
      const summary = container.querySelector('[data-overview-summary]') as HTMLElement
      expect(within(summary).getByText('Visitors currently see')).toBeTruthy()
      expect(within(summary).getByRole('heading').textContent).toBe('All systems operational')
      expect(summary.querySelector('[data-overview-monitors]')?.textContent).toBe('1 manual')
    })
  })

  describe('during an outage', () => {
    it('opens on the decision: Friendly name, duration, root cause and the deadline', () => {
      overview = outage()
      const { container } = renderOverview()
      const card = container.querySelector('[data-decision-card]') as HTMLElement
      // Said once: Not posted, not also Needs a decision.
      expect(within(card).queryByText('Needs a decision')).toBeNull()
      const heading = within(card).getByRole('heading')
      expect(heading.textContent).toBe('Checkout API health is down')
      // The Friendly name reads in its own direction inside the sentence.
      expect(heading.querySelector('.written')?.textContent).toBe('Checkout API health')
      // The sentence is one flex item, so the heading's gap does not widen its space.
      expect(heading.lastElementChild?.textContent).toBe('Checkout API health is down')
      expect(card.textContent).toMatch(/Down 5 min, since [^·]+ · HTTP 503 · Not posted/)
      // A stored cause that is not one of ours shows as written.
      expect([...card.querySelectorAll('.written')].map((e) => e.textContent)).toContain('HTTP 503')
      expect(card.textContent).toMatch(/Posts in 5 min, at [^,]+, unless someone acts\./)
    })

    it('says why a blocked decision will not post, instead of promising a deadline', () => {
      overview = outage({ postAt: ago(1), postBlockedReason: 'never_up' })
      const { container } = renderOverview()
      const card = container.querySelector('[data-decision-card]') as HTMLElement
      expect(card.textContent).toContain('It will not post by itself.')
      expect(card.textContent).not.toContain('unless someone acts')
    })

    it('shows what visitors see now beside what they see after Post', () => {
      overview = outage()
      const { container } = renderOverview()
      const now = container.querySelector('[data-visitors-see]') as HTMLElement
      expect(now.textContent).toContain('All systems operational')
      expect(now.textContent).toContain('Checkout API shows Operational until you post.')
      const after = container.querySelector('[data-after-post]') as HTMLElement
      expect(after.textContent).toContain('Checkout API is unavailable')
      expect(after.textContent).toContain('We are seeing errors on Checkout API.')
      expect(after.textContent).toContain('Critical impact')
      expect(after.textContent).toMatch(/Checkout API · since [^·]+ UTC/)
      // The public title only shows in the preview; the team reads the Friendly name.
      expect(screen.getByText('Checkout API is unavailable').closest('[data-after-post]')).toBe(
        after
      )
    })

    it('names who Post emails, and Post is the only gold button', () => {
      overview = outage()
      renderOverview()
      expect(screen.getByRole('button', { name: 'Post and email 1,284' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Report incident' }).dataset.variant).toBe(
        'outline'
      )
    })

    it('says just Post when nobody would be emailed', () => {
      overview = outage({ recipients: 0 })
      renderOverview()
      expect(screen.getByRole('button', { name: 'Post' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: /email/ })).toBeNull()
    })

    it('posts in one click, emailing subscribers', async () => {
      overview = outage()
      renderOverview()
      fireEvent.click(screen.getByRole('button', { name: 'Post and email 1,284' }))
      await waitFor(() =>
        expect(downtimeAction).toHaveBeenCalledWith({
          action: 'post',
          id: 'dt1',
          notifySubscribers: true,
        })
      )
    })

    it('shows a refusal under the buttons, as on Incidents', async () => {
      overview = outage()
      downtimeAction.mockResolvedValue({
        ok: false,
        code: 'ALREADY_POSTED',
        message: 'Already posted',
        postedAt: new Date().toISOString(),
      })
      const { container } = renderOverview()
      fireEvent.click(screen.getByRole('button', { name: 'Post and email 1,284' }))
      const card = container.querySelector('[data-decision-card]') as HTMLElement
      await waitFor(() => expect(within(card).getByRole('alert').textContent).toMatch(/posted/i))
    })

    it('snoozes to the time the button names, and dismisses as Not an outage', async () => {
      overview = outage()
      renderOverview()
      const snooze = screen.getByRole('button', { name: /^Snooze until \d/ })
      fireEvent.click(snooze)
      await waitFor(() => expect(downtimeAction).toHaveBeenCalledTimes(1))
      const input = downtimeAction.mock.calls[0][0] as { action: string; id: string; until: Date }
      expect(input).toMatchObject({ action: 'snooze', id: 'dt1' })
      expect(input.until.getMinutes() % 15).toBe(0)
      expect(input.until.getTime() - Date.now()).toBeGreaterThan(20 * MIN)
      // Another time is one click away, as on Incidents.
      expect(screen.getByRole('button', { name: 'Snooze until another time' })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Not an outage' }))
      await waitFor(() =>
        expect(downtimeAction).toHaveBeenLastCalledWith({ action: 'dismiss', id: 'dt1' })
      )
    })

    it('lists problems first and folds healthy monitors into one row', () => {
      overview = outage()
      const { container } = renderOverview()
      const card = screen.getByText('Monitors').closest('section') as HTMLElement
      const problem = container.querySelector('[data-problem-monitor]') as HTMLElement
      expect(problem.textContent).toContain('Checkout API health')
      expect(problem.textContent).toContain('Down 5 min')
      expect(within(problem).getByRole('link').getAttribute('href')).toBe(
        '/admin/status/monitors/c0'
      )
      expect(within(card).queryByText('Website')).toBeNull()
      fireEvent.click(within(card).getByRole('button', { name: /2 up · 1 manual/ }))
      expect(within(card).getByText('Website')).toBeTruthy()
      expect(within(card).getByRole('link', { name: /All monitors/ })).toBeTruthy()
    })

    it('does not link monitors for a role that cannot open them', () => {
      permissions = ['status_page.publish']
      overview = outage()
      const { container } = renderOverview()
      const problem = container.querySelector('[data-problem-monitor]') as HTMLElement
      expect(within(problem).queryByRole('link')).toBeNull()
      expect(screen.queryByRole('link', { name: /All monitors/ })).toBeNull()
    })

    it('keeps other incidents and the next window quietly on the side', () => {
      overview = {
        ...(outage() as Record<string, unknown>),
        upcomingMaintenance: [
          {
            id: 'm2',
            kind: 'maintenance',
            title: 'Weekly database patching',
            status: 'scheduled',
            impact: 'maintenance',
            scheduledStartAt: ahead(600),
            scheduledEndAt: ahead(630),
            autoStart: true,
            autoComplete: true,
            startedAt: ahead(600),
            affectedComponents: [],
            updates: [],
          },
        ],
      }
      renderOverview()
      const also = screen.getByText('Also on the status page').closest('section') as HTMLElement
      expect(within(also).getByText('Weekly database patching')).toBeTruthy()
      expect(within(also).queryByRole('button', { name: 'Start now' })).toBeNull()
      // The public page stays one click away during an outage.
      expect(
        within(also)
          .getByRole('link', { name: /View public page/ })
          .getAttribute('href')
      ).toBe('/status')
    })
  })

  it('shows a running window as live, and only windows still ahead as upcoming', () => {
    const window = (id: string, title: string, status: string) => ({
      id,
      kind: 'maintenance',
      title,
      status,
      impact: 'maintenance',
      scheduledStartAt: '2026-10-12T14:00:00.000Z',
      scheduledEndAt: '2026-10-12T16:00:00.000Z',
      autoStart: true,
      autoComplete: true,
      startedAt: '2026-10-12T13:00:00.000Z',
      affectedComponents: [
        { componentId: 'c1', name: 'Website' },
        { componentId: 'c2', name: 'API' },
      ],
      updates: [{ id: `${id}-u`, body: 'Under way.', createdAt: '2026-10-12T13:00:00.000Z' }],
    })
    overview = makeOverview({
      liveMaintenance: [window('m1', 'Database failover', 'in_progress')],
      upcomingMaintenance: [window('m2', 'Network upgrade', 'scheduled')],
    })
    const { container } = renderOverview()

    const live = screen.getByText('Maintenance in progress').closest('section') as HTMLElement
    expect(within(live).getByText('Database failover')).toBeTruthy()
    expect(within(live).getByText('In progress')).toBeTruthy()
    // Post update is there, but not gold: Report incident is the one primary.
    expect(within(live).getByRole('button', { name: 'Post update' }).className).toMatch(/border/)
    expect(live.querySelector('[data-affected-services]')?.textContent).toBe('Website, API')
    expect(within(live).queryByText('Network upgrade')).toBeNull()

    const upcoming = container.querySelector('[data-overview-upcoming]') as HTMLElement
    expect(within(upcoming).getByText('Network upgrade')).toBeTruthy()
    expect(within(upcoming).queryByText('Database failover')).toBeNull()
    expect(within(upcoming).getByRole('button', { name: 'Start now' })).toBeTruthy()
  })

  it('shows no maintenance or incident cards when nothing is open', () => {
    renderOverview()
    expect(screen.queryByText('Maintenance in progress')).toBeNull()
    expect(screen.queryByText('Upcoming maintenance')).toBeNull()
    expect(screen.queryByText('Open incidents')).toBeNull()
  })

  it('offers a publisher only what it can do: no settings, and no adding services', () => {
    permissions = ['status_page.publish']
    overview = makeOverview({ monitors: [] })
    const { container } = renderOverview()

    const header = container.querySelector('[data-page-header]') as HTMLElement
    expect(header.textContent).toContain('Report incident')
    expect(header.textContent).toContain('Schedule maintenance')
    expect(screen.queryByRole('link', { name: 'Settings' })).toBeNull()
    expect(screen.getByText('No services yet')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add a service' })).toBeNull()
  })

  it('says the overview failed to load, with a retry, instead of an endless skeleton', () => {
    overview = undefined
    overviewQuery = { isError: true, isFetching: false }
    renderOverview()

    expect(screen.getByText("Couldn't load the overview")).toBeTruthy()
    // The public page stays one click away while the overview cannot be read.
    expect(screen.getByRole('link', { name: /View public page/ }).getAttribute('href')).toBe(
      '/status'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('keeps the public page link while the overview loads', () => {
    overview = undefined
    overviewQuery = { isLoading: true }
    renderOverview()
    expect(screen.getByRole('link', { name: /View public page/ }).getAttribute('href')).toBe(
      '/status'
    )
  })

  it('offers to add the first service, without a paragraph', () => {
    overview = makeOverview({ monitors: [] })
    renderOverview()
    expect(screen.getByText('No services yet')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add a service' })).toBeTruthy()
    expect(screen.queryByText(/Add the systems you want/)).toBeNull()
  })
})
