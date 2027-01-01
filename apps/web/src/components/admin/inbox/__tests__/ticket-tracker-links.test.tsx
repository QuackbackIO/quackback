// @vitest-environment happy-dom
/**
 * The ticket panel's tracker choice: a GitHub connection syncing several
 * repositories offers each one, and creating an issue goes to the repository
 * picked (by its scope). A tracker that mirrors comments offers a sync while
 * an issue is linked, and reports what it queued.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderInEnglish } from '@/test/english-intl'
import type { TicketId } from '@quackback/ids'
import { TicketTrackerLinks } from '@/components/admin/inbox/ticket-tracker-links'

const fixture = vi.hoisted(() => ({
  create: vi.fn().mockResolvedValue({ state: 'queued' }),
  sync: vi.fn(),
  toastMessage: vi.fn(),
  canSync: false,
  links: [] as unknown[],
}))
vi.mock('@/lib/client/hooks/use-permission', () => ({ usePermission: () => true }))
vi.mock('@/lib/server/functions/tickets', () => ({
  createTicketIssueFn: fixture.create,
  syncTicketIntegrationsFn: fixture.sync,
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), message: fixture.toastMessage } }))
const tracker = (destination: string, scope: string) => ({
  integrationType: 'github',
  name: 'GitHub',
  destination,
  scope,
  canCreate: true,
  canLink: true,
  canSync: fixture.canSync,
})
vi.mock('@/lib/client/queries/inbox', () => ({
  ticketKeys: { externalLinks: (id: string) => ['links', id] },
  ticketQueries: {
    links: (id: string) => ({
      queryKey: ['context', id],
      queryFn: async () => ({ hasExternalTrackers: true }),
    }),
    externalLinks: (id: string) => ({
      queryKey: ['links', id],
      queryFn: async () => ({
        links: fixture.links,
        trackers: [tracker('acme/app', 'scope-app'), tracker('acme/api', 'scope-api')],
      }),
    }),
  },
}))
// The dialog is a lazy chunk. Load it first, so a busy machine's import time
// does not count against the one second each query waits.
beforeAll(async () => {
  await import('@/components/admin/linked-items/linked-item-dialog')
}, 60_000)
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  fixture.canSync = false
  fixture.links = []
})

const linked = {
  id: 'ticket_external_link_1',
  integrationType: 'github',
  externalId: '7',
  externalDisplayId: 'acme/app#7',
  externalUrl: 'https://github.com/acme/app/issues/7',
  remoteTitle: 'Retries fail',
  remoteState: 'Open',
}

function show() {
  renderInEnglish(
    <QueryClientProvider client={new QueryClient()}>
      <TicketTrackerLinks
        ticketId={'ticket_1' as TicketId}
        title="Ticket subject"
        onChanged={() => {}}
      />
    </QueryClientProvider>
  )
}

it('offers each repository and creates the issue in the one picked', async () => {
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'Create or link issue' }))
  expect(await screen.findByRole('button', { name: 'acme/app' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'acme/api' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Create issue' }))
  await waitFor(() =>
    expect(fixture.create).toHaveBeenCalledWith({
      data: {
        integrationType: 'github',
        ticketId: 'ticket_1',
        title: 'Ticket subject',
        scope: 'scope-api',
      },
    })
  )
})

it('syncs the ticket with its linked issues and says what was queued', async () => {
  fixture.canSync = true
  fixture.links = [linked]
  fixture.sync.mockResolvedValue({ inbound: 2, outbound: 1 })
  show()
  fireEvent.click(await screen.findByRole('button', { name: /Sync with GitHub/ }))
  await waitFor(() => expect(fixture.sync).toHaveBeenCalledWith({ data: { ticketId: 'ticket_1' } }))
  await waitFor(() =>
    expect(fixture.toastMessage).toHaveBeenCalledWith('Sync with GitHub queued', {
      description: 'Comments to bring in: 2. Replies to post: 1.',
    })
  )
})

it('offers no sync without a linked issue', async () => {
  fixture.canSync = true
  show()
  await screen.findByRole('button', { name: 'Create or link issue' })
  expect(screen.queryByRole('button', { name: /Sync with/ })).toBeNull()
})

it('offers no sync for a tracker that does not mirror comments', async () => {
  fixture.links = [linked]
  show()
  await screen.findByRole('link')
  expect(screen.queryByRole('button', { name: /Sync with/ })).toBeNull()
})
