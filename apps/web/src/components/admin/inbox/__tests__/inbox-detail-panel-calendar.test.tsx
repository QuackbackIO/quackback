// @vitest-environment happy-dom
/**
 * A ticket's date field holds a calendar date ("2026-10-01"). The detail panel
 * shows it like its other dates ("Oct 1, 2026"), as the day it names for
 * every agent: read as a moment it would be Sep 30 west of UTC.
 */
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import type { TicketId, TicketTypeId } from '@quackback/ids'
import type { TicketDTO } from '@/lib/server/domains/tickets'
import { applyTicketDetail } from '@/lib/client/mutations/inbox'
import { ticketKeys } from '@/lib/client/queries/inbox'
import { restoreRuntimeLocale, setRuntimeLocale } from '@/test/runtime-locale'

vi.mock('@/components/admin/inbox/ticket-chips', () => ({
  TicketTypeBadge: () => null,
  TicketStageChip: () => null,
}))
vi.mock('@/components/admin/inbox/ticket-controls', () => ({
  TicketStatusControl: () => null,
  TicketAssigneeControl: () => null,
  TicketPriorityControl: () => null,
  TicketWatchControl: () => null,
}))
vi.mock('@/components/admin/inbox/ticket-links', () => ({ TicketLinks: () => null }))
vi.mock('@/components/admin/conversation/company-card', () => ({ CompanyCard: () => null }))
vi.mock('@/components/admin/users/block-person-control', () => ({
  usePersonBlockStatus: () => ({ blocked: false, isLoading: false }),
}))
vi.mock('@/lib/server/functions/conversation', () => ({
  listConversationsForUserFn: vi.fn().mockResolvedValue({ conversations: [], hasMore: false }),
  getConversationAssistantActivityFn: vi.fn().mockResolvedValue(null),
}))
vi.mock('@/lib/server/functions/admin', () => ({
  getPortalUserFn: vi.fn().mockResolvedValue(null),
}))
const context = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('@/lib/server/functions/conversation-attributes', () => ({
  listTicketAttributeDefinitionsFn: async () => [
    { id: 'conv_attr_day', key: 'incident_day', label: 'Incident', fieldType: 'text' },
    { id: 'conv_attr_tier', key: 'tier', label: 'Tier', fieldType: 'text' },
  ],
  setTicketFieldValueFn: async ({ data }: { data: { key: string; value: string } }) => ({
    ...ticket,
    fieldValues: { [data.key]: data.value },
  }),
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useRouteContext: (opts?: { select?: (context: object) => unknown }) =>
    opts?.select ? opts.select(context) : {},
}))

import { InboxDetailPanel } from '../inbox-detail-panel'

const TYPE_ID = 'ticket_type_1' as TicketTypeId

const ticket = {
  id: 'ticket_1' as TicketId,
  number: 142,
  reference: '#142',
  type: 'customer',
  ticketType: {
    id: TYPE_ID,
    name: 'Bug',
    slug: 'bug',
    category: 'customer',
    icon: null,
    color: '#888',
  },
  title: 'Cannot log in',
  status: { id: 'ticket_status_1', name: 'Open', color: '#10b981', category: 'open' },
  stage: { slot: 'received', label: 'Received' },
  priority: 'high',
  requester: null,
  assignee: { principalId: null, displayName: null, teamId: null, teamName: null },
  company: null,
  firstResponseAt: null,
  dueAt: null,
  resolvedAt: null,
  sla: null,
  createdAt: '2026-09-20T10:00:00.000Z',
  updatedAt: '2026-09-20T10:00:00.000Z',
  reopenedCount: 0,
  customAttributes: { incident_day: '2026-10-01' },
  lastMessagePreview: null,
  lastMessageAt: null,
} as unknown as TicketDTO

afterEach(() => {
  context.permissions = []
  cleanup()
  restoreRuntimeLocale()
})

describe('InboxDetailPanel ticket date field', () => {
  function panel(shared: boolean, size?: string) {
    setRuntimeLocale('en-US', 'America/Los_Angeles')
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(ticketKeys.types(), [
      {
        id: TYPE_ID,
        fields: [
          {
            key: 'browser',
            label: 'Browser',
            type: 'text',
            required: false,
            visibleToCustomer: false,
            order: 1,
          },
          {
            key: 'notes',
            label: 'Notes',
            type: 'long_text',
            required: false,
            visibleToCustomer: false,
            order: 2,
          },
          {
            key: 'size',
            label: 'Size',
            type: 'select',
            options: ['Small', 'Large'],
            optionAliases: { Big: 'Large' },
            required: true,
            visibleToCustomer: false,
            order: 3,
          },
          {
            key: 'incident_day',
            label: 'Day it happened',
            type: 'date',
            required: false,
            visibleToCustomer: true,
            order: 0,
          },
        ],
      },
    ])
    render(
      <IntlProvider locale="en" defaultLocale="en">
        <QueryClientProvider client={client}>
          <InboxDetailPanel
            item={{ kind: 'ticket', id: ticket.id }}
            ticket={
              shared
                ? {
                    ...ticket,
                    fieldValues: { ...ticket.customAttributes, ...(size && { size }) },
                    customAttributes: {
                      incident_day: { v: '2026-10-02', src: 'teammate' },
                      tier: 'legacy',
                    },
                  }
                : {
                    ...ticket,
                    customAttributes: { ...ticket.customAttributes, tier: 'legacy' },
                    legacyAttributeKeys: ['tier'],
                  }
            }
            onChanged={() => {}}
            onSelectItem={() => {}}
            onTrackAsFeedback={() => {}}
            onCreateTicket={() => {}}
            onInsertFromCopilot={() => {}}
            visible
          />
        </QueryClientProvider>
      </IntlProvider>
    )

    return client
  }

  it('shows the current name on a read-only ticket with a cached answer', () => {
    context.permissions = ['ticket.view']
    panel(true, 'Big')
    expect(screen.getByText('Large')).toBeInTheDocument()
  })

  it('lets teammates fill empty fields and uses the bare answer for a shared date', async () => {
    context.permissions = ['ticket.view', 'ticket.set_status']
    const client = panel(true)
    expect(screen.getByLabelText('Day it happened')).toHaveValue('2026-10-01')
    expect(screen.getByLabelText('Notes').tagName).toBe('TEXTAREA')
    expect(screen.getByRole('combobox', { name: 'Size' })).toHaveTextContent('None')
    const input = screen.getByRole('textbox', { name: 'Browser' })
    expect(input).toHaveValue('')
    fireEvent.change(input, { target: { value: 'Sample' } })
    fireEvent.blur(input)
    await waitFor(() =>
      expect(client.getQueryData(ticketKeys.detail(ticket.id))).toMatchObject({
        fieldValues: { browser: 'Sample' },
      })
    )
  })

  it('saves a typed date once, on leaving the field', async () => {
    context.permissions = ['ticket.view', 'ticket.set_status']
    const client = panel(true)
    const day = screen.getByLabelText('Day it happened')
    for (const typed of ['0002-10-01', '0202-10-01', '2027-10-01']) {
      fireEvent.change(day, { target: { value: typed } })
      expect(day).toHaveValue(typed)
    }
    expect(client.isMutating()).toBe(0)
    expect(client.getMutationCache().getAll()).toHaveLength(0)
    fireEvent.blur(day)
    await waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(1))
    expect(client.getMutationCache().getAll()[0]!.state.variables).toMatchObject({
      key: 'incident_day',
      value: '2027-10-01',
    })
  })

  it('refreshes the detail and history caches on a ticket update from another tab', () => {
    const client = new QueryClient()
    const activity = ['activity', 'ticket', ticket.id]
    client.setQueryData(activity, [])
    client.setQueryData(ticketKeys.detail(ticket.id), ticket)
    const updated = { ...ticket, fieldValues: { browser: 'Sample' } }
    applyTicketDetail(client, updated)
    expect(client.getQueryData(ticketKeys.detail(ticket.id))).toEqual(updated)
    expect(client.getQueryState(activity)?.isInvalidated).toBe(true)
    // An answer to an earlier edit that arrives late does not replace a newer one.
    applyTicketDetail(client, { ...ticket, updatedAt: '2026-09-19T10:00:00.000Z' })
    expect(client.getQueryData(ticketKeys.detail(ticket.id))).toEqual(updated)
    expect(client.getQueryState(ticketKeys.detail(ticket.id))?.isInvalidated).toBe(true)
  })

  it.each([false, true])(
    'shows read-only empty fields and the date west of UTC (shared key: %s)',
    async (shared) => {
      context.permissions = ['ticket.view']
      panel(shared)
      expect(screen.getByText('Browser')).toBeInTheDocument()
      expect(screen.queryByRole('textbox', { name: 'Browser' })).toBeNull()
      expect(screen.queryByLabelText('Day it happened')).toBeNull()
      const row = screen.getByText('Day it happened').closest('div')!.parentElement!
      expect(row.textContent).toContain('Oct 1, 2026')
      expect(await screen.findByLabelText('Incident')).toHaveValue(shared ? '2026-10-02' : '')
      expect(screen.getByLabelText('Tier')).toHaveValue(shared ? '' : 'legacy')
    }
  )
})
