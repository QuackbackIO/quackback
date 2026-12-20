// @vitest-environment happy-dom
/**
 * <CustomerContextPanel> in the admin post view: renders the post's reporter
 * snapshot ("When posted") beside the author's current custom attributes ("Now").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

afterEach(cleanup)

vi.mock('@/lib/server/functions/admin', () => ({
  getPortalUserFn: vi.fn().mockResolvedValue(null),
}))
vi.mock('@/lib/server/functions/user-attributes', () => ({
  listUserAttributesFn: vi.fn().mockResolvedValue([]),
}))
vi.mock('@/lib/server/functions/customer-context', () => ({
  getCustomerContextFn: vi.fn().mockResolvedValue([]),
}))
vi.mock('@/lib/client/queries/customer-context', () => ({
  customerContextQuery: (email: string) => ({
    queryKey: ['customer-context', email],
    queryFn: async () => [],
  }),
}))

const routeContextState: { principal: undefined; permissions: string[] | undefined } = {
  principal: undefined,
  permissions: undefined,
}
vi.mock('@tanstack/react-router', () => ({
  useRouteContext: (opts?: { select?: (context: typeof routeContextState) => unknown }) =>
    opts?.select ? opts.select(routeContextState) : routeContextState,
}))

import { getPortalUserFn } from '@/lib/server/functions/admin'
import { listUserAttributesFn } from '@/lib/server/functions/user-attributes'
import { CustomerContextPanel } from '../customer-context-panel'

function renderPanel(props: {
  email?: string | null
  principalId?: string | null
  reporterSnapshot?: Record<string, string> | null
}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <IntlProvider locale="en">
      <QueryClientProvider client={client}>
        <CustomerContextPanel
          email={props.email ?? null}
          principalId={props.principalId}
          reporterSnapshot={props.reporterSnapshot}
        />
      </QueryClientProvider>
    </IntlProvider>
  )
}

describe('<CustomerContextPanel> snapshot taken when posting', () => {
  beforeEach(() => {
    vi.mocked(getPortalUserFn).mockClear().mockResolvedValue(null)
    vi.mocked(listUserAttributesFn).mockClear().mockResolvedValue([])
  })
  afterEach(() => {
    routeContextState.permissions = undefined
  })

  it('shows "When posted" from the reporter snapshot next to the current values', async () => {
    routeContextState.permissions = ['people.view', 'user_attribute.view']
    vi.mocked(getPortalUserFn).mockResolvedValue({
      metadata: JSON.stringify({ ipc_station: 'PC-12' }),
    } as never)
    vi.mocked(listUserAttributesFn).mockResolvedValue([
      { id: 'user_attr_2', key: 'ipc_station', label: 'PC', type: 'string' },
    ] as never)

    renderPanel({ principalId: 'principal_author', reporterSnapshot: { ipc_station: 'PC-07' } })

    expect(await screen.findByText('PC-12')).toBeInTheDocument()
    expect(screen.getByText('When posted')).toBeInTheDocument()
    expect(screen.getByText('PC-07')).toBeInTheDocument()
    expect(screen.getByText('Now')).toBeInTheDocument()
  })

  it('shows the snapshot even when the author profile is not readable', async () => {
    routeContextState.permissions = []

    renderPanel({ principalId: 'principal_author', reporterSnapshot: { ipc_station: 'PC-07' } })

    expect(await screen.findByText('PC-07')).toBeInTheDocument()
    expect(screen.getByText('ipc_station')).toBeInTheDocument()
    expect(screen.queryByText('Now')).not.toBeInTheDocument()
  })
})
