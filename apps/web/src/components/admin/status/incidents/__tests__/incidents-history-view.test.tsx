// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

const historyParams: unknown[] = []
let items: unknown[] = []
let hasNextPage = false
const fetchNextPage = vi.fn()

vi.mock('@tanstack/react-query', () => ({
  useInfiniteQuery: () => ({
    data: { pages: [{ items, nextCursor: null, hasMore: false }] },
    isLoading: false,
    hasNextPage,
    isFetchingNextPage: false,
    fetchNextPage,
  }),
  useQuery: () => ({ data: { items: [], notPostedLast7d: 6 } }),
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({
    children,
    params,
    to,
  }: {
    children: React.ReactNode
    params?: Record<string, string>
    to: string
  }) => <a href={to.replace('$incidentId', params?.incidentId ?? '')}>{children}</a>,
}))
vi.mock('@/lib/client/queries/status', () => ({
  statusDowntimeQueries: {
    history: (params: unknown) => {
      historyParams.push(params)
      return { queryKey: ['history', params] }
    },
    notPosted: () => ({ queryKey: ['not-posted'] }),
  },
}))
vi.mock('@/lib/client/mutations/status', () => ({
  useStatusDowntimeAction: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock('@/lib/client/hooks/use-infinite-scroll', () => ({ useInfiniteScroll: () => null }))

import { IncidentsHistoryView } from '../incidents-history-view'

const MIN = 60_000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

function notPosted(id: string, over: Record<string, unknown> = {}) {
  return {
    type: 'downtime',
    sortAt: ago(60 * MIN),
    downtime: {
      id,
      componentId: 'status_component_1',
      monitorName: 'Checkout API health',
      publicName: 'Checkout API',
      monitorDeleted: false,
      state: 'not_posted',
      startedAt: ago(60 * MIN),
      confirmedAt: ago(59 * MIN),
      endedAt: ago(43 * MIN),
      endReason: 'recovered',
      rootCause: 'HTTP 503',
      postAt: null,
      postBlockedReason: null,
      snoozedUntil: null,
      snoozedByName: null,
      dismissedAt: null,
      dismissedByName: null,
      incidentId: null,
      ...over,
    },
  }
}

function posted(id: string, title: string) {
  return {
    type: 'incident',
    sortAt: ago(30 * 86_400_000),
    incident: {
      id,
      title,
      status: 'resolved',
      impact: 'critical',
      startedAt: ago(30 * 86_400_000),
      resolvedAt: ago(30 * 86_400_000 - 18 * MIN),
      affectedComponents: [
        { componentId: 'c', name: 'Checkout API', componentStatus: 'major_outage' },
      ],
      updates: [],
    },
  }
}

function renderView(search?: string) {
  return render(
    <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
      <IncidentsHistoryView search={search} />
    </IntlProvider>
  )
}

describe('IncidentsHistoryView', () => {
  afterEach(() => {
    cleanup()
    historyParams.length = 0
    hasNextPage = false
    fetchNextPage.mockReset()
  })

  it('says how each Not posted incident ended and offers the right action', () => {
    items = [
      notPosted('status_downtime_1', {
        snoozedByName: 'Marco',
        snoozedUntil: ago(50 * MIN),
      }),
      notPosted('status_downtime_2', {
        state: 'dismissed',
        dismissedByName: 'Dana',
        sortAt: ago(70 * MIN),
      }),
      posted('status_incident_1', 'Checkout API is unavailable'),
    ]
    renderView()
    const rows = document.querySelectorAll('[data-history-row]')
    expect(rows).toHaveLength(3)
    expect(rows[0].textContent).toContain('Checkout API health was down')
    expect(rows[0].textContent).toContain('17 min')
    expect(rows[0].textContent).toContain('recovered on its own')
    expect(rows[0].textContent).toContain('snoozed by Marco until')
    expect(rows[0].textContent).toContain('Post as past incident')
    expect(rows[1].textContent).toContain('dismissed by Dana')
    // Names inside the sentences read in their own direction.
    const written = (row: Element) =>
      [...row.querySelectorAll('.written')].map((e) => e.textContent)
    expect(written(rows[0])).toEqual(expect.arrayContaining(['Checkout API health', 'Marco']))
    expect(written(rows[1])).toContain('Dana')
    expect(rows[1].textContent).not.toContain('Post as past incident')
    expect(rows[1].textContent).toContain('Undo dismissal')
    expect(rows[2].textContent).toContain('Checkout API is unavailable')
    expect(rows[2].textContent).toContain('lasted 18 min')
    // The title is the link to the report (keyboard users reach it); there is no separate Report link.
    const links = rows[2].querySelectorAll('a')
    expect(links).toHaveLength(1)
    expect(links[0].getAttribute('href')).toBe('/admin/status/incidents/status_incident_1')
    expect(links[0].closest('h3')).toBeTruthy()
    expect(rows[2].querySelector('button')).toBeNull()
    expect(rows[0].querySelector('h3 a')?.getAttribute('href')).toBe(
      '/admin/status/incidents/status_downtime_1'
    )
    expect(screen.getByText('Last 7 days')).toBeTruthy()
    expect(screen.getByText('Earlier')).toBeTruthy()
  })

  it('counts the last 7 days on the Not posted filter, not in a line of its own', () => {
    items = []
    renderView()
    expect(screen.getByRole('button', { name: 'Not posted 6' })).toBeTruthy()
    expect(screen.queryByText(/not posted in the last 7 days/)).toBeNull()
  })

  it('leaves incidents still open to the card above', () => {
    const open = posted('status_incident_2', 'Search is slow')
    open.incident.resolvedAt = null as unknown as string
    open.incident.status = 'identified'
    items = [open, posted('status_incident_1', 'Checkout API is unavailable')]
    renderView()
    const rows = document.querySelectorAll('[data-history-row]')
    expect(rows).toHaveLength(1)
    expect(rows[0].textContent).toContain('Checkout API is unavailable')
  })

  it('keeps loading, not saying it is empty, while a page held only open incidents', () => {
    const open = posted('status_incident_2', 'Search is slow')
    open.incident.resolvedAt = null as unknown as string
    items = [open]
    hasNextPage = true
    renderView()
    expect(screen.queryByText('No incidents yet.')).toBeNull()
    expect(fetchNextPage).toHaveBeenCalled()
  })

  it('searches with the page search and says when nothing matches', () => {
    items = []
    renderView('checkout')
    expect(historyParams.at(-1)).toMatchObject({ search: 'checkout' })
    expect(screen.getByText('No incidents match your search')).toBeTruthy()
  })

  it('filters by All, Posted and Not posted', () => {
    items = []
    renderView()
    expect(historyParams.at(-1)).toMatchObject({ filter: 'all' })
    fireEvent.click(screen.getByRole('button', { name: 'Posted' }))
    expect(historyParams.at(-1)).toMatchObject({ filter: 'posted' })
    fireEvent.click(screen.getByRole('button', { name: /^Not posted/ }))
    expect(historyParams.at(-1)).toMatchObject({ filter: 'not_posted' })
    expect(screen.getByText('No incidents yet.')).toBeTruthy()
  })

  it('folds Not posted rows beyond three into one row with Show', () => {
    items = ['a', 'b', 'c', 'd', 'e'].map((id, i) =>
      notPosted(`status_downtime_${id}`, { sortAt: ago((10 + i) * MIN) })
    )
    renderView()
    expect(document.querySelectorAll('[data-history-row]')).toHaveLength(3)
    expect(screen.getByText(/2 more not posted/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(document.querySelectorAll('[data-history-row]')).toHaveLength(5)
  })
})
