// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderInEnglish } from '@/test/english-intl'
import type { TicketId } from '@quackback/ids'
import { TicketTrackerLinks } from '@/components/admin/inbox/ticket-tracker-links'

const fixture = vi.hoisted(() => ({
  canAssign: false,
  hasTrackers: true,
  externalRead: vi.fn(),
  create: vi.fn().mockResolvedValue({ state: 'queued' }),
}))
vi.mock('@/lib/client/hooks/use-permission', () => ({ usePermission: () => fixture.canAssign }))
vi.mock('@/lib/server/functions/tickets', () => ({ createTicketIssueFn: fixture.create }))
vi.mock('@/lib/client/queries/inbox', () => ({
  ticketKeys: { externalLinks: (id: string) => ['links', id] },
  ticketQueries: {
    links: (id: string) => ({
      queryKey: ['context', id],
      queryFn: async () => ({ hasExternalTrackers: fixture.hasTrackers }),
    }),
    externalLinks: (id: string) => ({
      queryKey: ['links', id],
      queryFn: async () => {
        fixture.externalRead()
        return {
          links: [
            {
              id: 'link',
              integrationType: 'github',
              externalId: '9',
              externalDisplayId: 'qb/web#9',
              externalUrl: 'https://github.com/qb/web/issues/9',
              remoteTitle: 'Resolve retries',
              remoteState: 'Open',
            },
          ],
          trackers: [
            {
              integrationType: 'github',
              scope: 'current',
              name: 'GitHub',
              destination: 'qb/web',
              canCreate: true,
              canLink: true,
            },
          ],
        }
      },
    }),
  },
}))
// A cold import can otherwise consume the role query's timeout while the
// tracker list or its dialog is still suspended.
beforeAll(async () => {
  await Promise.all([import('../linked-items'), import('../linked-item-dialog')])
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})
function show(canAssign: boolean, hasTrackers = true) {
  fixture.hasTrackers = hasTrackers
  const client = new QueryClient()
  fixture.canAssign = canAssign
  renderInEnglish(
    <QueryClientProvider client={client}>
      <TicketTrackerLinks
        ticketId={'ticket_1' as TicketId}
        title="Ticket subject"
        onChanged={() => {}}
      />
    </QueryClientProvider>
  )
  return client
}
it('skips the additional request when there are no trackers or outstanding links', async () => {
  const client = show(true, false)
  await waitFor(() => expect(client.isFetching()).toBe(0))
  expect(fixture.externalRead).not.toHaveBeenCalled()
  expect(screen.queryByRole('button')).toBeNull()
})
it('renders ticket rows without exposing link controls to a viewer', async () => {
  show(false)
  expect((await screen.findByRole('link')).textContent).toContain('Resolve retries')
  expect(screen.queryByRole('button')).toBeNull()
})
it('prefills the ticket subject for teammates who may assign', async () => {
  show(true)
  fireEvent.click(await screen.findByRole('button', { name: 'Create or link issue' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Create issue' }))
  await waitFor(() =>
    expect(fixture.create).toHaveBeenCalledWith({
      data: {
        integrationType: 'github',
        ticketId: 'ticket_1',
        title: 'Ticket subject',
        scope: 'current',
      },
    })
  )
})
