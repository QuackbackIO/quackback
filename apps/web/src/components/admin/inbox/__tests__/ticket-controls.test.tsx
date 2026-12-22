// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TicketId } from '@quackback/ids'

// ticketQueries/mutations import the whole ticket fn module; stub it so no server code loads.
vi.mock('@/lib/server/functions/tickets', () => ({}))
vi.mock('@/lib/server/functions/admin', () => ({ fetchTeamMembers: vi.fn() }))
vi.mock('@/lib/client/hooks/use-permission', () => ({ usePermission: () => false }))

import { TicketWatchControl } from '../ticket-controls'
import { ticketKeys } from '@/lib/client/queries/inbox'

const TICKET = 'ticket_1' as TicketId

describe('TicketWatchControl', () => {
  afterEach(cleanup)

  // Managing watchers is covered in ticket-watchers.test.tsx.
  it('offers nothing to add for a teammate without ticket.assign when nobody watches', () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    })
    qc.setQueryData(ticketKeys.watch(TICKET), { watching: false, reason: null, mutedUntil: null })
    qc.setQueryData(ticketKeys.watchers(TICKET), [])
    render(
      <QueryClientProvider client={qc}>
        <TicketWatchControl ticketId={TICKET} />
      </QueryClientProvider>
    )
    expect(screen.queryByRole('button', { name: /watchers|add/i })).toBeNull()
  })
})
