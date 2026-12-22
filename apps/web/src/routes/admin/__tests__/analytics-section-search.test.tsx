// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'

const hoisted = vi.hoisted(() => ({
  search: { current: {} as Record<string, unknown> },
  navigate: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useSearch: () => hoisted.search.current,
  }),
  useNavigate: () => hoisted.navigate,
  useSearch: () => hoisted.search.current,
  Link: ({ children }: { children: unknown }) => <a>{children as never}</a>,
}))
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  useWorkspaceSettings: () => ({ featureFlags: { feedback: true } }),
}))
vi.mock('@/lib/server/functions/analytics', () => ({
  getAnalyticsData: vi.fn(() => new Promise(() => {})),
}))
vi.mock('@/lib/server/functions/visitor-analytics', () => ({
  getVisitorAnalyticsData: vi.fn(() => new Promise(() => {})),
}))

const { Route } = await import('../analytics')
const { AnalyticsPage } = await import('@/components/admin/analytics/analytics-page')

afterEach(() => {
  cleanup()
  hoisted.navigate.mockReset()
})

describe('analytics section search param', () => {
  const validate = (
    Route as unknown as {
      options: { validateSearch: (raw: Record<string, unknown>) => { section?: string } }
    }
  ).options.validateSearch

  it('keeps a valid section and drops an invalid one', () => {
    expect(validate({ section: 'ai' }).section).toBe('ai')
    expect(validate({ section: 'support' }).section).toBe('support')
    expect(validate({ section: 'bogus' }).section).toBeUndefined()
    expect(validate({}).section).toBeUndefined()
  })
})

function renderPage(data?: unknown) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (data) queryClient.setQueryData(['analytics', '30d'], data)
  return render(
    <IntlProvider locale="en" messages={{}} onError={() => {}}>
      <QueryClientProvider client={queryClient}>
        <AnalyticsPage />
      </QueryClientProvider>
    </IntlProvider>
  )
}

describe('AnalyticsPage section from the URL', () => {
  it('opens the section named in the URL', () => {
    hoisted.search.current = { section: 'ai' }
    const { container } = renderPage()
    const active = container.querySelector('[data-side-pane] [data-active]')
    expect(active?.textContent).toBe('Quackback AI')
  })

  it.each([
    ['feedback', 'topPosts', 'topContributors', 'No posts in this period'],
    ['users', 'topContributors', 'topPosts', 'No contributor activity in this period'],
  ])('passes the right visibility flag to the %s ranking', (section, hidden, other, empty) => {
    hoisted.search.current = { section }
    const count = { total: 0, delta: null }
    const data = {
      summary: { posts: count, users: count },
      newLeads: count,
      activeUsers: 0,
      verifiedRate: 0,
      contributorCount: 0,
      topContributors: [],
      signupsBySource: [],
      followers: 0,
      resolutionRate: 0,
      medianResolutionDays: null,
      statusDistribution: [],
      boardBreakdown: [],
      topPosts: [],
    }
    const notice = 'You don’t have permission to view this list.'
    const first = renderPage({ ...data, redacted: [hidden] })
    expect(screen.getByText(notice)).toBeTruthy()
    expect(screen.queryByText(empty)).toBeNull()
    first.unmount()
    renderPage({ ...data, redacted: [other] })
    expect(screen.queryByText(notice)).toBeNull()
    expect(screen.getByText(empty)).toBeTruthy()
  })

  it('opens the overview when the URL names no section', () => {
    hoisted.search.current = {}
    const { container } = renderPage()
    expect(container.querySelector('[data-side-pane] [data-active]')?.textContent).toBe('Overview')
  })

  it('writes the picked section back to the URL', async () => {
    hoisted.search.current = {}
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Users' }))
    await waitFor(() => expect(hoisted.navigate).toHaveBeenCalled())
    const call = hoisted.navigate.mock.calls[0][0] as {
      search: (prev: Record<string, unknown>) => Record<string, unknown>
    }
    expect(call.search({})).toEqual({ section: 'users' })
  })
})
