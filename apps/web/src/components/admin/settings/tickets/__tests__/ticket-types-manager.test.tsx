// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import { Suspense } from 'react'
import { cleanup, render as renderBare, screen, within } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import de from '@/locales/de.json'
import { renderInEnglish as render } from '@/test/english-intl'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const TYPES = [
  {
    id: 'ticket_type_1',
    name: 'Question',
    slug: 'question',
    category: 'customer',
    icon: null,
    color: '#3b82f6',
    fields: [],
    archivedFields: [
      {
        key: 'day',
        label: 'Due day',
        type: 'date',
        required: true,
        visibleToCustomer: true,
        order: 0,
        archivedAt: '2030-01-01T00:00:00.000Z',
      },
    ],
    isDefault: true,
    position: 0,
    intakeVisible: true,
    archived: false,
    ticketCount: 4,
  },
  {
    id: 'ticket_type_2',
    name: 'Bug triage',
    slug: 'bug_triage',
    category: 'back_office',
    icon: null,
    color: '#ef4444',
    fields: [],
    isDefault: true,
    position: 0,
    intakeVisible: false,
    archived: false,
    ticketCount: 0,
  },
]

vi.mock('@/lib/server/functions/ticket-types', () => ({
  listTicketTypesFn: vi.fn(async () => TYPES),
  createTicketTypeFn: vi.fn(),
  updateTicketTypeFn: vi.fn(),
  archiveTicketTypeFn: vi.fn(),
  restoreTicketTypeFn: vi.fn(),
  ticketFieldUsageFn: vi.fn(),
}))
vi.mock('@/lib/server/functions/tickets', () => ({
  listTicketStatusesFn: vi.fn(),
  getTicketStageLabelsFn: vi.fn(),
}))

import { ticketKeys } from '@/lib/client/queries/inbox'
import { TicketTypesManager } from '../ticket-types-manager'
import { createTicketTypeFn, updateTicketTypeFn } from '@/lib/server/functions/ticket-types'

function renderManager(
  ui: ReactElement,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
) {
  return render(
    <QueryClientProvider client={client}>
      <Suspense fallback={null}>{ui}</Suspense>
    </QueryClientProvider>
  )
}

afterEach(cleanup)

describe('TicketTypesManager', () => {
  it('groups types under their category and does not repeat the category or Default on rows', async () => {
    renderManager(<TicketTypesManager creating={false} onCreatingChange={() => {}} />)
    const question = await screen.findByText('Question')
    const row = question.closest('[data-slot="settings-list-row"]') as HTMLElement
    expect(within(row).queryByText('Customer')).toBeNull()
    expect(within(row).queryByText('Default')).toBeNull()
    // The category appears once, as the group header.
    expect(screen.getAllByText('Back office')).toHaveLength(1)
    const bugRow = screen.getByText('Bug triage').closest('[data-slot="settings-list-row"]')!
    expect(within(bugRow as HTMLElement).getByText('Internal')).toBeTruthy()
  })

  it('refreshes the inbox field pickers when the type changes', async () => {
    const client = new QueryClient()
    client.setQueryData(ticketKeys.types(), TYPES)
    const user = userEvent.setup()
    renderManager(<TicketTypesManager creating={false} onCreatingChange={() => {}} />, client)
    await user.click(await screen.findByRole('button', { name: 'Actions for Question' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    await user.click(await screen.findByRole('button', { name: 'Save changes' }))
    expect(client.getQueryState(ticketKeys.types())?.isInvalidated).toBe(true)
  })

  it('asks the server to restore an archived field when the type is saved', async () => {
    const user = userEvent.setup()
    renderManager(<TicketTypesManager creating={false} onCreatingChange={() => {}} />)
    await user.click(await screen.findByRole('button', { name: 'Actions for Question' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    await user.click(await screen.findByRole('button', { name: 'Restore' }))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(vi.mocked(updateTicketTypeFn).mock.lastCall![0].data.fields).toEqual([
      expect.objectContaining({ key: 'day', restore: true }),
    ])
  })

  it('offers Edit and Archive from the row menu', async () => {
    const user = userEvent.setup()
    renderManager(<TicketTypesManager creating={false} onCreatingChange={() => {}} />)
    await user.click(await screen.findByRole('button', { name: 'Actions for Question' }))
    expect(await screen.findByRole('menuitem', { name: 'Edit' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Archive' })).toBeTruthy()
  })

  it('opens the create dialog when the page asks for a new type', async () => {
    renderManager(<TicketTypesManager creating onCreatingChange={() => {}} />)
    expect(await screen.findByRole('heading', { name: 'New type' })).toBeTruthy()
  })

  it('adds a field without saving or closing the type dialog', async () => {
    const user = userEvent.setup()
    renderManager(<TicketTypesManager creating onCreatingChange={() => {}} />)
    await screen.findByRole('heading', { name: 'New type' })
    await user.type(screen.getByLabelText('Name'), 'Refund')
    await user.click(screen.getByRole('button', { name: 'Add field' }))
    await screen.findByRole('heading', { name: 'Add field' })
    await user.type(screen.getByLabelText('Field name'), 'Order number')
    const fieldDialog = screen
      .getByRole('heading', { name: 'Add field' })
      .closest('[role="dialog"]')
    await user.click(within(fieldDialog as HTMLElement).getByRole('button', { name: 'Add field' }))

    expect(await screen.findByText('Order number')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'New type' })).toBeTruthy()
    expect(createTicketTypeFn).not.toHaveBeenCalled()
  })

  it('reads in the teammate language, the type names as written', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    renderBare(
      <IntlProvider locale="de" messages={de}>
        <QueryClientProvider client={client}>
          <Suspense fallback={null}>
            <TicketTypesManager creating={false} onCreatingChange={() => {}} />
          </Suspense>
        </QueryClientProvider>
      </IntlProvider>
    )
    expect(await screen.findByText('Question')).toHaveAttribute('dir', 'auto')
    expect(
      screen.getByText(/Kunden reichen sie über das Portal und den Messenger ein\./)
    ).toBeTruthy()
    expect(screen.getByText('Intern')).toBeTruthy()
    expect(screen.getByText(/Keine eigenen Felder · 4 Tickets/)).toBeTruthy()
  })
})
