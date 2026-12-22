// @vitest-environment happy-dom
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PrincipalId, TicketId } from '@quackback/ids'

// ticketQueries imports the whole ticket fn module; stub it so no server code loads.
const mocks = vi.hoisted(() => ({
  assign: true,
  roster: true,
  save: vi.fn(),
  eligible: vi.fn(),
  error: vi.fn(),
  members: vi.fn(() => ({
    data: [
      { id: 'principal_1', name: 'Dana Ivers' },
      { id: 'principal_2', name: 'Cole Chen' },
      { id: 'principal_3', name: 'Dev Ortiz' },
    ],
  })),
}))
vi.mock('@/lib/server/functions/tickets', () => ({
  listEligibleTicketWatcherIdsFn: mocks.eligible,
}))
vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: (key: string) =>
    key === 'ticket.assign' ? mocks.assign : key === 'member.view' && mocks.roster,
}))
vi.mock('@/lib/client/error-notice', () => ({ toastError: mocks.error }))
vi.mock('@/lib/client/mutations/inbox', () => {
  const idle = () => ({ mutate: vi.fn(), isPending: false })
  return {
    useSetTicketStatus: idle,
    useAssignTicket: idle,
    useSetTicketPriority: idle,
    useWatchTicket: idle,
    useUnwatchTicket: idle,
    useMuteTicket: idle,
    useUnmuteTicket: idle,
    useAdminAddTicketWatcher: () => ({ mutate: mocks.save, isPending: false }),
    useAdminRemoveTicketWatcher: idle,
  }
})
vi.mock('@/lib/client/hooks/use-team-members', () => ({
  useAdminTeamMembers: mocks.members,
}))

import { TicketWatchControl } from '../ticket-controls'
import { ticketKeys } from '@/lib/client/queries/inbox'

const TICKET = 'ticket_1' as TicketId

function watcher(id: string, displayName: string) {
  return {
    principalId: id as PrincipalId,
    reason: 'manual' as const,
    mutedUntil: null,
    displayName,
    avatarUrl: null,
    role: 'member',
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.assign = true
  mocks.roster = true
  mocks.eligible.mockResolvedValue(['principal_1', 'principal_3'])
})
afterEach(cleanup)

function openPanel(name = 'Manage watchers') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(ticketKeys.watch(TICKET), { watching: true, mutedUntil: null })
  qc.setQueryData(ticketKeys.watchers(TICKET), [watcher('principal_1', 'Dana Ivers')])
  render(
    <QueryClientProvider client={qc}>
      <TicketWatchControl ticketId={TICKET} />
    </QueryClientProvider>
  )
  expect(mocks.eligible).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name }))
}

describe('ticket watcher permissions', () => {
  it('only offers eligible teammates and refreshes the choices on a stale selection', async () => {
    const failure = { code: 'INVALID_WATCHER' }
    mocks.save.mockImplementationOnce((_, callbacks) => callbacks.onError(failure))
    mocks.eligible
      .mockResolvedValueOnce(['principal_1', 'principal_3'])
      .mockResolvedValue(['principal_1'])
    openPanel()
    const picker = await screen.findByRole('combobox', { name: 'Add watcher' })
    expect(mocks.eligible).toHaveBeenCalledWith({ data: { ticketId: TICKET } })
    fireEvent.click(picker)
    const option = await screen.findByRole('option', { name: /Dev Ortiz/ })
    expect(screen.queryByRole('option', { name: /Dana Ivers|Cole Chen/ })).toBeNull()
    fireEvent.click(option)
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(failure, 'Failed to add watcher'))
    expect(mocks.save).toHaveBeenCalledWith(
      { ticketId: TICKET, principalId: 'principal_3' },
      expect.anything()
    )
    await screen.findByText('No more teammates')
    expect(mocks.eligible).toHaveBeenCalledTimes(2)
  })
  it('can retry a failed candidate lookup', async () => {
    mocks.eligible.mockRejectedValueOnce(new Error('offline'))
    openPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    await screen.findByRole('combobox', { name: 'Add watcher' })
    expect(mocks.eligible).toHaveBeenCalledTimes(2)
  })
  it.each([
    [false, true],
    [true, false],
  ])(
    'does not request candidate data without assign and member view (assign %s, member view %s)',
    async (assign, roster) => {
      mocks.assign = assign
      mocks.roster = roster
      openPanel(assign ? 'Manage watchers' : 'Watchers')
      await screen.findByText('Dana Ivers')
      expect(mocks.eligible).not.toHaveBeenCalled()
      expect(mocks.members).not.toHaveBeenCalled()
      expect(screen.queryByRole('combobox')).toBeNull()
      expect(!!screen.queryByRole('button', { name: 'Remove watcher' })).toBe(assign)
    }
  )
})

describe('TicketWatchControl watcher stack', () => {
  it('sets the avatars side by side so no avatar covers the initials of another', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(ticketKeys.watch(TICKET), { watching: true, mutedUntil: null })
    qc.setQueryData(ticketKeys.watchers(TICKET), [
      watcher('principal_1', 'Dana Ivers'),
      watcher('principal_2', 'Cole Chen'),
      watcher('principal_3', 'Dev Ortiz'),
    ])
    render(
      <QueryClientProvider client={qc}>
        <TicketWatchControl ticketId={TICKET} />
      </QueryClientProvider>
    )

    const stack = screen.getByRole('button', { name: 'Manage watchers' })
    expect([...stack.children].map((a) => a.textContent)).toEqual(['DI', 'CC', 'DO'])
    // Any negative spacing lets each 24px avatar (and its ring) paint over the
    // second letter of the one before it, so the stack must not overlap.
    expect(stack.className).not.toMatch(/(^|\s)-space-x-/)
  })
})
