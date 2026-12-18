// @vitest-environment happy-dom
/**
 * The Status admin shows a role what it can use and nothing else. Its reads
 * are gated on status_page.publish (overview, incidents, templates) or
 * status_page.manage (monitors, subscribers), so a view the role can't read
 * says so instead of sitting on a skeleton while its reads 403, and the nav
 * offers only views the role can open, without fetching counts it can't read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

let permissions: string[] = []
let search: { view?: string; incident?: string } = {}
let pathname = '/admin/status'
let outlet: React.ReactNode = null
let incidentDetail: { kind: string } | undefined
const queries: Array<{ queryKey: unknown[]; enabled?: boolean }> = []

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useLocation: ({ select }: { select: (l: { pathname: string }) => unknown }) =>
    select({ pathname }),
  Outlet: () => <>{outlet}</>,
  useRouteContext: ({ select }: { select: (context: unknown) => unknown }) =>
    select({ permissions }),
}))
vi.mock('@/routes/admin/status', () => ({
  Route: { fullPath: '/admin/status', useSearch: () => search },
}))
vi.mock('@tanstack/react-query', () => ({
  useQuery: (opts: { queryKey: unknown[]; enabled?: boolean }) => {
    queries.push(opts)
    return { data: opts.queryKey[1] === 'detail' ? incidentDetail : undefined }
  },
}))
vi.mock('@/lib/server/functions/status', () => ({ listStatusIncidentsAdminFn: vi.fn() }))
vi.mock('@/lib/client/queries/status', () => ({
  statusKeys: { incidentList: (p: unknown) => ['status', 'incidents', 'list', p] },
  statusComponentQueries: { list: () => ({ queryKey: ['status', 'components'] }) },
  statusSubscriberQueries: { counts: () => ({ queryKey: ['status', 'subscribers', 'counts'] }) },
  statusDowntimeQueries: { badge: () => ({ queryKey: ['status', 'incidents', 'badge'] }) },
  statusIncidentQueries: { detail: (id: string) => ({ queryKey: ['status', 'detail', id] }) },
}))
vi.mock('../status-overview-view', () => ({ StatusOverviewView: () => <p>overview view</p> }))
vi.mock('../incidents/incidents-view', () => ({ IncidentsView: () => <p>incidents view</p> }))
vi.mock('../status-templates-view', () => ({ StatusTemplatesView: () => <p>templates view</p> }))
vi.mock('../status-subscribers-view', () => ({
  StatusSubscribersView: () => <p>subscribers view</p>,
}))

import { IntlProvider } from 'react-intl'
import { StatusAdmin, StatusAdminViews } from '../status-admin'

const renderAdmin = () =>
  render(
    <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
      <StatusAdmin />
    </IntlProvider>
  )

const PUBLISH = 'status_page.publish'
const MANAGE = 'status_page.manage'

function nav() {
  return screen.getAllByRole('button').map((b) => b.textContent)
}

beforeEach(() => {
  permissions = []
  search = {}
  pathname = '/admin/status'
  outlet = <StatusAdminViews />
  queries.length = 0
  incidentDetail = undefined
})
afterEach(cleanup)

describe('Status admin access', () => {
  it('shows a role with neither status permission a no-access page, and reads nothing', () => {
    // e.g. a role holding only status.view, the post-status taxonomy permission.
    permissions = ['status.view']
    search = { incident: 'status_incident_01h455vb4pex5vsknk084sn02q' }
    renderAdmin()

    expect(screen.getByText("You don't have access to the status page")).toBeTruthy()
    expect(screen.queryByText('overview view')).toBeNull()
    expect(queries).toEqual([])
  })

  it('offers a publisher the incident views and templates, but not monitors or subscribers', () => {
    permissions = [PUBLISH]
    renderAdmin()

    expect(screen.getByText('overview view')).toBeTruthy()
    const items = nav()
    expect(items).toEqual(
      expect.arrayContaining(['Overview', 'Incidents', 'Maintenance', 'Templates'])
    )
    expect(items.some((t) => t?.startsWith('Monitors'))).toBe(false)
    expect(items.some((t) => t?.startsWith('Subscribers'))).toBe(false)
    // The manage-only counts are never requested.
    const manageReads = queries.filter((q) =>
      ['components', 'subscribers'].includes(String(q.queryKey[1]))
    )
    expect(manageReads.length).toBeGreaterThan(0)
    expect(manageReads.every((q) => q.enabled === false)).toBe(true)
  })

  it('shows a publisher a no-access state for a manage-only view, not the view', () => {
    permissions = [PUBLISH]
    search = { view: 'subscribers' }
    renderAdmin()

    expect(screen.getByText("You don't have access to this")).toBeTruthy()
    expect(screen.getByText(/status_page\.manage/)).toBeTruthy()
    expect(screen.queryByText('subscribers view')).toBeNull()
  })

  it('opens a role that can only manage the page on its monitors, without incident reads', () => {
    permissions = [MANAGE]
    // The index route sends this role to the Monitors page.
    pathname = '/admin/status/monitors'
    outlet = <p>monitors view</p>
    renderAdmin()

    expect(screen.getByText('monitors view')).toBeTruthy()
    const items = nav()
    expect(items.some((t) => t?.startsWith('Monitors'))).toBe(true)
    expect(items.some((t) => t?.startsWith('Overview'))).toBe(false)
    expect(items.some((t) => t?.startsWith('Templates'))).toBe(false)
    const incidentReads = queries.filter((q) => String(q.queryKey[1]) === 'incidents')
    expect(incidentReads.every((q) => q.enabled === false)).toBe(true)
  })

  it('shows everything to a role with both', () => {
    permissions = [PUBLISH, MANAGE]
    search = { view: 'subscribers' }
    renderAdmin()

    expect(screen.getByText('subscribers view')).toBeTruthy()
    // Off the incident pages there is no incident whose kind the nav needs.
    const reads = queries.filter((q) => q.queryKey[1] !== 'detail')
    expect(reads.every((q) => q.enabled !== false)).toBe(true)
  })

  it('marks Maintenance on the page of a maintenance occurrence, else Incidents', () => {
    const marked = () => document.querySelector('[data-active]')?.textContent?.replace(/\d+$/, '')
    permissions = [PUBLISH, MANAGE]
    pathname = '/admin/status/incidents/status_incident_01h455vb4pex5vsknk084sn02q'
    outlet = <p>incident page</p>

    incidentDetail = { kind: 'maintenance' }
    renderAdmin()
    expect(marked()).toBe('Maintenance')
    cleanup()

    incidentDetail = { kind: 'incident' }
    renderAdmin()
    expect(marked()).toBe('Incidents')
  })
})
