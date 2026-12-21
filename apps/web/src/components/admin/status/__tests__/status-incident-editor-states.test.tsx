// @vitest-environment happy-dom
/**
 * The incident page must not spin forever: a failed detail load shows an
 * error with a retry, and an incident that no longer exists (the detail fn
 * returns null) shows "not found". So does a link whose id isn't an incident
 * id at all, rather than an empty page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'

let detail: { data: unknown; isLoading: boolean; isError: boolean; isFetching: boolean }
const refetch = vi.fn()

const wide = true
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: (opts: { queryKey: string[] }) =>
    opts.queryKey.includes('choices') ? { data: undefined } : { ...detail, refetch },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
  useHydrated: () => true,
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))
vi.mock('@/lib/client/queries/status-links', () => ({
  statusLinkQueries: { incident: (id: string) => ({ queryKey: ['links', id] }) },
  statusLinkKeys: { incident: (id: string) => ['links', id] },
}))
// Wide enough for the details column, where these tests edit them.
vi.mock('@/lib/client/hooks/use-media-query', () => ({ useMediaQuery: () => wide }))
vi.mock('../incidents/linked-conversations', () => ({ LinkedConversations: () => null }))
vi.mock('../status-access', () => ({
  useStatusAccess: () => ({ canPublish: true, canManage: true }),
  StatusNoAccess: () => null,
}))
vi.mock('@/lib/client/queries/status', () => ({
  statusIncidentQueries: { detail: (id: string) => ({ queryKey: ['status', 'detail', id] }) },
  statusComponentQueries: { choices: () => ({ queryKey: ['status', 'components', 'choices'] }) },
  statusDowntimeQueries: { report: (id: string) => ({ queryKey: ['status', 'report', id] }) },
  statusKeys: { components: () => ['status', 'components'] },
}))
vi.mock('@/lib/client/mutations/status', () => ({
  useUpdateStatusIncident: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePostStatusIncidentUpdate: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteStatusIncident: () => ({ mutate: vi.fn(), isPending: false }),
}))

import { IncidentPage } from '../incidents/incident-page'

const INCIDENT_ID = 'status_incident_01h455vb4pex5vsknk084sn02q'

beforeEach(() => {
  refetch.mockReset()
})
afterEach(cleanup)

describe('incident page load states', () => {
  it('shows an error with a retry when the detail fails to load', () => {
    detail = { data: undefined, isLoading: false, isError: true, isFetching: false }
    renderInEnglish(<IncidentPage incidentId={INCIDENT_ID} />)

    expect(screen.getAllByText("Couldn't load this incident").length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('shows not found when the incident no longer exists', () => {
    detail = { data: null, isLoading: false, isError: false, isFetching: false }
    renderInEnglish(<IncidentPage incidentId={INCIDENT_ID} />)

    expect(screen.getByText('This incident does not exist')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('shows not found, not a spinner, for a link whose id is not an incident id', () => {
    detail = { data: undefined, isLoading: true, isError: false, isFetching: true }
    renderInEnglish(<IncidentPage incidentId="not-an-id" />)

    expect(screen.getByText('This incident does not exist')).toBeInTheDocument()
  })
})
