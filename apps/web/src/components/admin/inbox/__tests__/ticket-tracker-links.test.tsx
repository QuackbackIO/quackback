// @vitest-environment happy-dom
/**
 * The ticket panel's tracker choice: a GitHub connection syncing several
 * repositories offers each one, and creating an issue goes to the repository
 * picked (by its scope).
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderInEnglish } from '@/test/english-intl'
import type { TicketId } from '@quackback/ids'
import { TicketTrackerLinks } from '@/components/admin/inbox/ticket-tracker-links'

const create = vi.hoisted(() => vi.fn().mockResolvedValue({ state: 'queued' }))
vi.mock('@/lib/client/hooks/use-permission', () => ({ usePermission: () => true }))
vi.mock('@/lib/server/functions/tickets', () => ({ createTicketIssueFn: create }))
const tracker = (destination: string, scope: string) => ({
  integrationType: 'github',
  name: 'GitHub',
  destination,
  scope,
  canCreate: true,
  canLink: true,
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
        links: [],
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
})

it('offers each repository and creates the issue in the one picked', async () => {
  renderInEnglish(
    <QueryClientProvider client={new QueryClient()}>
      <TicketTrackerLinks
        ticketId={'ticket_1' as TicketId}
        title="Ticket subject"
        onChanged={() => {}}
      />
    </QueryClientProvider>
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Create or link issue' }))
  expect(await screen.findByRole('button', { name: 'acme/app' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'acme/api' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Create issue' }))
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith({
      data: {
        integrationType: 'github',
        ticketId: 'ticket_1',
        title: 'Ticket subject',
        scope: 'scope-api',
      },
    })
  )
})
