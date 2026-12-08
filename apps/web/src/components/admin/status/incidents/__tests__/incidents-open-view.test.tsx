// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

const listParams: unknown[] = []
let notPostedItems: unknown[] = []
let openItems: unknown[] = []
let loading = false

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: loading ? undefined : { items: notPostedItems }, isLoading: loading }),
  useInfiniteQuery: () => ({
    data: loading ? undefined : { pages: [{ items: openItems, nextCursor: null }] },
    isLoading: loading,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({
    children,
    params,
    search,
    to,
  }: {
    children: React.ReactNode
    params?: Record<string, string>
    search?: Record<string, string>
    to: string
  }) => (
    <a
      href={
        to.replace('$incidentId', params?.incidentId ?? '') +
        (search?.incident ? `?incident=${search.incident}` : '')
      }
    >
      {children}
    </a>
  ),
}))
vi.mock('@/routes/admin/status', () => ({
  Route: { fullPath: '/admin/status', useSearch: () => ({ view: 'open' }) },
}))
vi.mock('@/lib/client/queries/status', () => ({
  statusDowntimeQueries: { notPosted: () => ({ queryKey: ['not-posted'] }) },
  statusIncidentQueries: {
    list: (params: unknown) => {
      listParams.push(params)
      return { queryKey: ['list', params] }
    },
  },
}))
vi.mock('@/lib/client/mutations/status', () => ({
  useDeleteStatusIncident: () => ({ mutate: vi.fn(), isPending: false }),
  useStatusDowntimeAction: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock('@/lib/client/hooks/use-infinite-scroll', () => ({ useInfiniteScroll: () => null }))

import { IncidentsOpenView } from '../incidents-open-view'

const MIN = 60_000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

function notPosted(id: string, monitorName: string) {
  return {
    id,
    componentId: 'status_component_1',
    monitorName,
    publicName: null,
    monitorDeleted: false,
    state: 'not_posted',
    startedAt: ago(5 * MIN),
    confirmedAt: ago(4 * MIN),
    endedAt: null,
    endReason: null,
    rootCause: 'HTTP 503',
    postAt: new Date(Date.now() + 4 * MIN).toISOString(),
    postBlockedReason: null,
    snoozedUntil: null,
    snoozedByName: null,
    dismissedAt: null,
    dismissedByName: null,
    incidentId: null,
    group: null,
    publishMode: 'auto',
    downStatus: 'major_outage',
    subscriberCount: 0,
  }
}

function openIncident(id: string, title: string) {
  return {
    id,
    title,
    status: 'identified',
    impact: 'minor',
    startedAt: ago(12 * MIN),
    resolvedAt: null,
    affectedComponents: [{ componentId: 'c', name: 'Search', componentStatus: 'degraded' }],
    updates: [{ id: 'u', body: 'Looking', createdAt: ago(10 * MIN) }],
  }
}

function renderView(search?: string) {
  return render(
    <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
      <IncidentsOpenView search={search} />
    </IntlProvider>
  )
}

describe('IncidentsOpenView', () => {
  afterEach(() => {
    cleanup()
    listParams.length = 0
    notPostedItems = []
    openItems = []
    loading = false
  })

  it('is one quiet line when nothing is open', () => {
    renderView()
    const card = document.querySelector('[data-open-incidents]')!
    expect(card.textContent).toBe('No open incidents')
    expect(card.querySelectorAll('h3')).toHaveLength(0)
  })

  it('does not say nothing is open while it loads', () => {
    loading = true
    renderView()
    expect(screen.queryByText('No open incidents')).toBeNull()
  })

  it('shows what needs a decision, with its actions on the row, then what is open', () => {
    notPostedItems = [notPosted('status_downtime_1', 'Email delivery')]
    openItems = [openIncident('status_incident_1', 'Search results delayed')]
    renderView()
    const decision = document.querySelector('[data-needs-decision]')!
    expect(decision.textContent).toContain('Needs a decision')
    const row = decision.querySelector('[data-not-posted-row]')!
    expect(row.querySelector('h3')!.textContent).toBe('Email delivery is down')
    expect(row.textContent).toMatch(/Posts in .+, at .+, unless someone acts\./)
    expect(row.textContent).toContain('Not an outage')
    const open = document.querySelector('[data-open-section]')!
    expect(open.textContent).toContain('Open')
    const openRow = open.querySelector('[data-open-row]')!
    expect(openRow.querySelector('h3')!.textContent).toBe('Search results delayed')
    expect(openRow.textContent).toContain('Search · Minor impact · 1 update')
    expect(openRow.querySelector('button[aria-label="Actions"]')).toBeTruthy()
    // Titles are links, so keyboard users can open them.
    expect(openRow.querySelector('h3 a')?.getAttribute('href')).toBe(
      '/admin/status?incident=status_incident_1'
    )
    expect(row.querySelector('h3 a')?.getAttribute('href')).toBe(
      '/admin/status/incidents/status_downtime_1'
    )
  })

  it('sorts open incidents newest first, or by impact', async () => {
    openItems = [
      { ...openIncident('status_incident_1', 'Minor one'), impact: 'minor' },
      { ...openIncident('status_incident_2', 'Critical one'), impact: 'critical' },
    ]
    renderView()
    const titles = () =>
      [...document.querySelectorAll('[data-open-row] h3')].map((h) => h.textContent)
    expect(titles()).toEqual(['Minor one', 'Critical one'])
    fireEvent.click(screen.getByRole('button', { name: /Newest/ }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Impact' }))
    expect(titles()).toEqual(['Critical one', 'Minor one'])
  })

  it('filters both sections with the page search', () => {
    notPostedItems = [
      notPosted('status_downtime_1', 'Email delivery'),
      notPosted('status_downtime_2', 'Checkout API'),
    ]
    renderView('checkout')
    expect(listParams.at(-1)).toMatchObject({ state: 'active', search: 'checkout' })
    const rows = document.querySelectorAll('[data-not-posted-row]')
    expect(rows).toHaveLength(1)
    expect(rows[0].textContent).toContain('Checkout API is down')
  })
})
