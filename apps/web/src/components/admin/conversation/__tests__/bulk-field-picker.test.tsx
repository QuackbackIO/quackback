// @vitest-environment happy-dom
/** The bar's Field control: which fields it offers, and what it sends. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TicketId } from '@quackback/ids'
import type { TicketFormField } from '@/lib/shared/tickets'

const calls = vi.hoisted(() => ({ all: vi.fn(), forTicket: vi.fn() }))
vi.mock('@/lib/client/hooks/use-permission', () => ({ usePermission: () => false }))
vi.mock('@/components/admin/conversation/inbox-nav-sidebar', () => ({
  useInboxTeams: () => ({ data: [] }),
}))
vi.mock('@/lib/server/functions/conversation-attributes', () => ({
  listConversationAttributesFn: calls.all,
  listTicketAttributeDefinitionsFn: calls.forTicket,
  attributeValueCountsFn: vi.fn(),
}))

import { BulkActionBar, type BulkFieldControl } from '../bulk-action-bar'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const formField = (key: string, patch: Partial<TicketFormField>): TicketFormField => ({
  key,
  label: key,
  type: 'text',
  required: false,
  visibleToCustomer: false,
  order: 0,
  ...patch,
})
const FIELDS = [
  formField('severity', {
    label: 'Severity',
    type: 'select',
    options: ['Low', 'High'],
    required: true,
  }),
  formField('note', { label: 'Note' }),
  formField('old', { label: 'Old', archivedAt: '2026-01-01T00:00:00.000Z' }),
]
const ATTRIBUTES = [
  { key: 'deadline', label: 'Deadline', fieldType: 'date', options: null },
  { key: 'urgent', label: 'Urgent', fieldType: 'checkbox', options: null },
]

function renderBar(field: Partial<BulkFieldControl> | undefined, props: object = {}) {
  calls.all.mockResolvedValue(ATTRIBUTES)
  calls.forTicket.mockResolvedValue(ATTRIBUTES)
  const onApply = vi.fn()
  const noop = () => {}
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <BulkActionBar
        count={3}
        solo={false}
        pending={false}
        openMenu="field"
        onOpenMenuChange={noop}
        onClear={noop}
        onAssign={noop}
        onAssignTeam={noop}
        onPriority={noop}
        onSnooze={noop}
        onTag={noop}
        onMacro={noop}
        onClose={noop}
        field={field && { disabled: false, ticketFields: [], onApply, ...field }}
        {...props}
      />
    </QueryClientProvider>
  )
  return onApply
}

async function choose(name: string) {
  await userEvent.click(await screen.findByRole('combobox', { name: 'Choose a field' }))
  await userEvent.click(await screen.findByRole('option', { name }))
}
const button = (name: string) => screen.getByRole('button', { name })

it('offers the shared type’s live fields and the workspace attributes', async () => {
  renderBar({ ticketFields: FIELDS })
  await userEvent.click(await screen.findByRole('combobox', { name: 'Choose a field' }))
  await screen.findByRole('option', { name: 'Deadline' })
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
    'Severity',
    'Note',
    'Deadline',
    'Urgent',
  ])
})

it('sets a type field once a value is chosen', async () => {
  const onApply = renderBar({ ticketFields: FIELDS })
  await choose('Note')
  expect(button('Apply')).toBeDisabled()
  await userEvent.type(screen.getByRole('textbox', { name: 'Note' }), 'Checked')
  await userEvent.click(button('Apply'))
  expect(onApply).toHaveBeenCalledExactlyOnceWith({
    kind: 'field',
    key: 'note',
    value: 'Checked',
  })
})

it('clears a value, but never a required field', async () => {
  const onApply = renderBar({ ticketFields: FIELDS })
  await choose('Severity')
  expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
  await choose('Deadline')
  await userEvent.click(button('Clear'))
  expect(onApply).toHaveBeenCalledExactlyOnceWith({ key: 'deadline', value: null })
})

it('can turn a checkbox off for every ticket', async () => {
  const onApply = renderBar({})
  await choose('Urgent')
  await userEvent.click(button('Apply'))
  expect(onApply).toHaveBeenCalledExactlyOnceWith({ key: 'urgent', value: false })
})

it('reads the attributes through a ticket for someone who sees only tickets', async () => {
  renderBar({ ticketId: 'ticket_1' as TicketId })
  await waitFor(() => expect(calls.forTicket).toHaveBeenCalled())
  expect(calls.forTicket).toHaveBeenCalledWith({ data: { ticketId: 'ticket_1' } })
  expect(calls.all).not.toHaveBeenCalled()
})

it('is off for a selection with conversations and absent without the permission', () => {
  renderBar({ disabled: true }, { openMenu: null })
  expect(button('Field')).toBeDisabled()
  expect(button('Field')).toHaveAttribute('title', 'Only available for tickets')
  cleanup()
  renderBar(undefined, { openMenu: null })
  expect(screen.queryByRole('button', { name: 'Field' })).toBeNull()
})
