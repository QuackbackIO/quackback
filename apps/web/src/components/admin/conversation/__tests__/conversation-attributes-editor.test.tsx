// @vitest-environment happy-dom
/**
 * Coverage for the inbox detail panel's attributes editor: renders one
 * typed control per live definition and shows a visible "AI" badge next to
 * the value for src:'ai' envelopes — the AI attributes parity Phase 1
 * upgrade from hover-only provenance. Other sources keep the hover title and
 * get no badge; once a teammate edit lands (src becomes 'teammate' on
 * refetch), the badge disappears.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import type { ReactElement } from 'react'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ConversationId, TicketId } from '@quackback/ids'
import type { LinkedTicketSummary } from '@/lib/shared/inbox/items'

const DEFINITIONS = [
  { id: 'date', key: 'due', label: 'Due date', fieldType: 'date', archivedAt: null, options: null },
  {
    id: 'conversation_attribute_1',
    key: 'issue_type',
    label: 'Issue type',
    description: null,
    fieldType: 'select',
    options: [
      { id: 'opt_billing', label: 'Billing', description: null },
      { id: 'opt_bug', label: 'Bug', description: null },
    ],
    requiredToClose: false,
    sourceHint: null,
    aiDetect: true,
    detectOnClose: false,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  {
    id: 'conversation_attribute_2',
    key: 'priority',
    label: 'Priority',
    description: null,
    fieldType: 'text',
    options: null,
    requiredToClose: false,
    sourceHint: null,
    aiDetect: false,
    detectOnClose: false,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
]

const hoisted = vi.hoisted(() => ({
  setConversationAttributeValueFn: vi.fn(),
}))

vi.mock('@/lib/server/functions/conversation-attributes', () => ({
  setConversationAttributeValueFn: hoisted.setConversationAttributeValueFn,
}))

vi.mock('@/lib/client/queries/conversation-attributes', () => ({
  conversationAttributeQueries: {
    live: () => ({
      queryKey: ['test', 'conversation-attributes', 'live'],
      queryFn: async () => DEFINITIONS,
    }),
  },
}))

import { conversationKeys } from '@/lib/client/queries/conversation-keys'
import { inboxQueries, ticketKeys } from '@/lib/client/queries/inbox'
import { AttributeValueInput } from '../attribute-value-input'
import { ConversationAttributesEditor, TicketFieldEditor } from '../conversation-attributes-editor'

afterEach(cleanup)

function renderWithClient(ui: ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>)
  return queryClient
}

const TARGET = { conversationId: 'conversation_1' as ConversationId }

describe('ConversationAttributesEditor', () => {
  it.each(['ticket', 'conversation'])(
    'refreshes both cached views after a %s edit',
    async (side) => {
      const { conversationId } = TARGET
      const ticketId = 'ticket_1' as TicketId
      const client = renderWithClient(
        <ConversationAttributesEditor
          target={side === 'ticket' ? { ticketId } : TARGET}
          customAttributes={{}}
          onChanged={() => {}}
        />
      )
      const thread = conversationKeys.agentThread(conversationId)
      const other = conversationKeys.agentThread('conversation_2' as ConversationId)
      const detail = ticketKeys.detail(ticketId)
      const link: LinkedTicketSummary = {
        id: ticketId,
        number: 1,
        title: 'Request',
        statusName: 'Open',
        statusCategory: 'open',
        ticketTypeId: null,
      }
      client.setQueryData(inboxQueries.conversationTicketLink(conversationId).queryKey, link)
      for (const key of [thread, other, detail]) client.setQueryData(key, {})
      const input = await screen.findByRole('textbox')
      fireEvent.change(input, { target: { value: 'high' } })
      fireEvent.blur(input)
      await waitFor(() => {
        expect(client.getQueryState(thread)?.isInvalidated).toBe(true)
        expect(client.getQueryState(detail)?.isInvalidated).toBe(true)
      })
      expect(client.getQueryState(other)?.isInvalidated).toBe(false)
    }
  )

  it('shows a visible AI badge next to a value written by the AI classifier', async () => {
    renderWithClient(
      <ConversationAttributesEditor
        target={TARGET}
        customAttributes={{
          issue_type: { v: 'opt_billing', src: 'ai', at: '2026-07-01T00:00:00Z' },
        }}
        onChanged={() => {}}
      />
    )

    expect(await screen.findByText('Issue type')).toBeInTheDocument()
    expect(screen.getByText('AI')).toBeInTheDocument()
  })

  it('does not show the AI badge for teammate-set values, keeping the hover title instead', async () => {
    renderWithClient(
      <ConversationAttributesEditor
        target={TARGET}
        customAttributes={{
          issue_type: { v: 'opt_billing', src: 'teammate', at: '2026-07-01T00:00:00Z' },
        }}
        onChanged={() => {}}
      />
    )

    expect(await screen.findByText('Issue type')).toBeInTheDocument()
    expect(screen.queryByText('AI')).not.toBeInTheDocument()
    const row = screen.getByText('Issue type').closest('div')!.parentElement as HTMLElement
    expect(row).toHaveAttribute('title', 'Set by teammate')
  })

  it('keeps a bare form answer out of the ticket workspace editor after a clear', async () => {
    renderWithClient(
      <ConversationAttributesEditor
        target={{ ticketId: 'ticket_1' as TicketId }}
        customAttributes={{ priority: 'form answer' }}
        onChanged={() => {}}
      />
    )
    expect(await screen.findByRole('textbox')).toHaveValue('')
  })

  it('keeps unsaved typing when a saved value arrives, and follows it once settled', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const ui = (v: string) => (
      <QueryClientProvider client={queryClient}>
        <ConversationAttributesEditor
          target={TARGET}
          customAttributes={{ priority: { v, src: 'teammate' } }}
          onChanged={() => {}}
        />
      </QueryClientProvider>
    )
    const { rerender } = render(ui('one'))
    const input = await screen.findByRole('textbox')
    rerender(ui('two'))
    expect(input).toHaveValue('two')
    fireEvent.change(input, { target: { value: 'typing' } })
    rerender(ui('three'))
    expect(input).toHaveValue('typing')
  })

  it('does not clear the answer when the browser cannot read what was typed', async () => {
    const client = renderWithClient(
      <ConversationAttributesEditor
        target={TARGET}
        customAttributes={{ priority: { v: 'kept', src: 'teammate' } }}
        onChanged={() => {}}
      />
    )
    const input = await screen.findByRole('textbox')
    Object.defineProperty(input, 'validity', { value: { badInput: true } })
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(input).toHaveValue('kept')
    expect(client.getMutationCache().getAll()).toHaveLength(0)
  })

  it('does not show a badge for an unset attribute', async () => {
    renderWithClient(
      <ConversationAttributesEditor target={TARGET} customAttributes={{}} onChanged={() => {}} />
    )

    expect(await screen.findByText('Issue type')).toBeInTheDocument()
    expect(screen.queryByText('AI')).not.toBeInTheDocument()
  })
})

it.each([
  ['2024-02-29T23:45:00-08:00', '2024-02-29'],
  ['2024-02-29T27:45:00Z', ''],
])('shows the same day as the rules for %s', async (due, day) => {
  renderWithClient(
    <ConversationAttributesEditor target={TARGET} customAttributes={{ due }} onChanged={() => {}} />
  )
  expect.soft(await screen.findByLabelText('Due date')).toHaveValue(day)
  const { container } = render(
    <AttributeValueInput
      definition={{ fieldType: 'date', options: null }}
      value={due}
      onChange={() => {}}
    />
  )
  expect.soft(container.querySelector('input')).toHaveValue(day)
})

it.each([
  ['Old', 'New'],
  ['Removed', 'Removed'],
])('shows the ticket option for %s', (value, label) => {
  renderWithClient(
    <TicketFieldEditor
      ticketId={'ticket_1' as TicketId}
      field={{
        key: 'tree',
        type: 'select',
        label: 'Tree',
        options: ['New'],
        optionAliases: { Old: 'New' },
        order: 0,
        required: false,
        visibleToCustomer: false,
      }}
      value={value}
      onChanged={() => {}}
    />
  )
  expect(screen.getByLabelText('Tree')).toHaveTextContent(label)
})
