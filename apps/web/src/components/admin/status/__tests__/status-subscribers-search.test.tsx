// @vitest-environment happy-dom
/**
 * The search box narrows every tab, not only the subscribers list.
 */
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'

const follows = [
  {
    id: 'f1',
    principalId: 'p_ada',
    displayName: 'Ada',
    email: 'ada@example.com',
    incidentTitle: 'API errors',
    source: 'self_serve',
    createdAt: new Date().toISOString(),
  },
  {
    id: 'f2',
    principalId: 'p_bo',
    displayName: 'Bo',
    email: 'bo@example.com',
    incidentTitle: 'Slow checkout',
    source: 'self_serve',
    createdAt: new Date().toISOString(),
  },
]
const requests = [
  {
    id: 'r1',
    email: 'cy@example.com',
    scope: 'page',
    incidentTitle: null,
    componentCount: 0,
    createdAt: new Date().toISOString(),
  },
  {
    id: 'r2',
    email: 'di@example.com',
    scope: 'page',
    incidentTitle: null,
    componentCount: 0,
    createdAt: new Date().toISOString(),
  },
]

vi.mock('@tanstack/react-query', () => ({
  useQuery: (opts: { queryKey: string[] }) => ({
    data: opts.queryKey.includes('follows')
      ? follows
      : opts.queryKey.includes('requests')
        ? requests
        : undefined,
    isLoading: false,
  }),
  useInfiniteQuery: () => ({
    data: { pages: [{ items: [] }] },
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    isLoading: false,
  }),
}))
vi.mock('@/lib/client/queries/status', () => ({
  statusSubscriberQueries: {
    counts: () => ({ queryKey: ['counts'] }),
    list: () => ({ queryKey: ['list'] }),
    follows: () => ({ queryKey: ['follows'] }),
    requests: () => ({ queryKey: ['requests'] }),
  },
}))
vi.mock('@/lib/client/mutations/status', () => ({
  useAddStatusSubscriber: () => ({ mutate: vi.fn(), isPending: false }),
  useImportStatusSubscribers: () => ({ mutate: vi.fn(), isPending: false }),
  useRemoveStatusSubscriber: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRemoveStatusSubscriptionRequest: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock('@/lib/server/functions/status', () => ({ exportStatusSubscribersAdminFn: vi.fn() }))
vi.mock('@/lib/client/hooks/use-infinite-scroll', () => ({ useInfiniteScroll: () => vi.fn() }))

const { StatusSubscribersView } = await import('../status-subscribers-view')

afterEach(cleanup)

const SEARCH = 'Search subscribers…'

function openTab(name: string) {
  fireEvent.click(screen.getByRole('tab', { name }))
}

describe('StatusSubscribersView search across tabs', () => {
  it('filters the Following an incident tab by name, email and incident', () => {
    renderInEnglish(<StatusSubscribersView />)
    openTab('Following an incident')
    expect(screen.getByText('Ada')).toBeInTheDocument()
    expect(screen.getByText('Bo')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText(SEARCH), { target: { value: 'checkout' } })
    expect(screen.queryByText('Ada')).toBeNull()
    expect(screen.getByText('Bo')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText(SEARCH), { target: { value: 'nobody' } })
    expect(screen.getByText('No subscribers match your search')).toBeInTheDocument()
  })

  it('filters the Awaiting confirmation tab by email', () => {
    renderInEnglish(<StatusSubscribersView />)
    openTab('Awaiting confirmation')
    expect(screen.getByText('cy@example.com')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText(SEARCH), { target: { value: 'di@' } })
    expect(screen.queryByText('cy@example.com')).toBeNull()
    expect(screen.getByText('di@example.com')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText(SEARCH), { target: { value: 'nobody' } })
    expect(screen.getByText('No subscribers match your search')).toBeInTheDocument()
  })
})
