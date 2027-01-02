// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { renderInEnglish as render } from '@/test/english-intl'
import { FieldsEditor } from '../fields-editor'
import type { TicketFormField } from '@/lib/shared/tickets'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const ticketFieldUsageFn = vi.hoisted(() =>
  vi.fn(async () => ({
    views: ['Orders'],
    hiddenViews: 0,
    workflows: [],
    hiddenWorkflows: 0,
    live: 0,
  }))
)
vi.mock('@/lib/server/functions/ticket-types', () => ({ ticketFieldUsageFn }))

const FIELD: TicketFormField = {
  key: 'order_number',
  label: 'Order number',
  type: 'text',
  required: false,
  visibleToCustomer: true,
  order: 0,
}

afterEach(cleanup)

describe('FieldsEditor delete', () => {
  it('asks before removing a field and removes it only on confirm', () => {
    const onChange = vi.fn()
    render(<FieldsEditor category="customer" fields={[FIELD]} onChange={onChange} />)

    fireEvent.click(screen.getByTitle('Delete field'))
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByText('Delete field?')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Delete field' }))
    expect(onChange).toHaveBeenCalledWith([])
  })

  it('keeps the field when the confirmation is cancelled', () => {
    const onChange = vi.fn()
    render(<FieldsEditor category="customer" fields={[FIELD]} onChange={onChange} />)
    fireEvent.click(screen.getByTitle('Delete field'))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('FieldsEditor archive', () => {
  function edit(fields: TicketFormField[], onChange = vi.fn()) {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FieldsEditor
          category="customer"
          typeId="ticket_type_1"
          originalFields={[FIELD]}
          fields={fields}
          onChange={onChange}
        />
      </QueryClientProvider>
    )
    return onChange
  }

  it('archives a saved field after showing what uses it', async () => {
    const onChange = edit([FIELD])
    fireEvent.click(screen.getByTitle('Archive field'))
    expect(await screen.findByText('Orders')).toBeTruthy()
    expect(ticketFieldUsageFn).toHaveBeenCalledWith({
      data: { id: 'ticket_type_1', key: 'order_number' },
    })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Archive field' }))
    expect(onChange).toHaveBeenCalledWith([])
  })

  it('lists an archived field and restores it', () => {
    const onChange = edit([])
    expect(screen.getByText('Archived')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect(onChange).toHaveBeenCalledWith([FIELD])
  })
})
