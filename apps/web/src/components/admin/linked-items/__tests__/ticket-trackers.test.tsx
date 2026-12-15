// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderInEnglish } from '@/test/english-intl'
import type { TicketId } from '@quackback/ids'
import { TicketTrackerLinks } from '@/components/admin/inbox/ticket-tracker-links'

const fixture = vi.hoisted(() => ({
  canAssign: false,
  create: vi.fn().mockResolvedValue({ state: 'queued' }),
}))
vi.mock('@/lib/client/hooks/use-permission', () => ({ usePermission: () => fixture.canAssign }))
vi.mock('@/lib/server/functions/tickets', () => ({ createTicketIssueFn: fixture.create }))
vi.mock('@/lib/client/queries/inbox', () => ({
  ticketKeys: { externalLinks: (id: string) => ['links', id] },
  ticketQueries: {
    externalLinks: (id: string) => ({
      queryKey: ['links', id],
      queryFn: async () => ({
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
      }),
    }),
  },
}))
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})
function show(canAssign: boolean) {
  fixture.canAssign = canAssign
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
it('renders ticket rows without exposing link controls to a viewer', async () => {
  show(false)
  expect((await screen.findByRole('link')).textContent).toContain('Resolve retries')
  expect(screen.queryByRole('button')).toBeNull()
})
it('prefills the ticket subject for teammates who may assign', async () => {
  show(true)
  fireEvent.click(await screen.findByRole('button', { name: 'Create or link issue' }))
  fireEvent.click(screen.getByRole('button', { name: 'Create issue' }))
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
