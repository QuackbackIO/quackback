/**
 * An item that left the teammate's scope leaves every cached inbox list at
 * once, and its open thread or detail refetches so the pane shows not found.
 */
import { describe, it, expect, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import type { ConversationId, TicketId } from '@quackback/ids'
import {
  createInboxRemovalHandler,
  REMOVAL_COUNTS_DELAY_MS,
  removeInboxItemFromCaches,
  settleOpenItemAfterScopeChange,
} from '../inbox-removal'
import { conversationKeys } from '@/lib/client/queries/conversation-keys'
import { inboxKeys, ticketKeys } from '@/lib/client/queries/inbox'

const conv = (id: string) => ({ kind: 'conversation', conversation: { id } })
const ticket = (id: string) => ({ kind: 'ticket', ticket: { id } })

function seeded() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData([...inboxKeys.items(), 'mine'], {
    items: [conv('conversation_1'), ticket('ticket_1'), conv('conversation_2')],
    cursor: null,
  })
  qc.setQueryData([...inboxKeys.items(), 'team'], { items: [ticket('ticket_1')], cursor: 'c' })
  qc.setQueryData([...conversationKeys.agentConversations(), 'mine'], {
    conversations: [{ id: 'conversation_1' }, { id: 'conversation_2' }],
  })
  qc.setQueryData(conversationKeys.agentThread('conversation_1' as ConversationId), { x: 1 })
  qc.setQueryData(ticketKeys.detail('ticket_1' as TicketId), { id: 'ticket_1' })
  qc.setQueryData(ticketKeys.thread('ticket_1' as TicketId), { messages: [] })
  return qc
}

describe('removeInboxItemFromCaches', () => {
  it('takes a ticket out of every unified list and drops its cached detail and thread', () => {
    const qc = seeded()
    removeInboxItemFromCaches(qc, { kind: 'ticket', id: 'ticket_1' as TicketId })
    expect(qc.getQueryData<{ items: unknown[] }>([...inboxKeys.items(), 'mine'])?.items).toEqual([
      conv('conversation_1'),
      conv('conversation_2'),
    ])
    expect(qc.getQueryData<{ items: unknown[] }>([...inboxKeys.items(), 'team'])?.items).toEqual([])
    // Reset, not just invalidated: the ticket pane shows not found only once
    // its data is gone, and a failed refetch would keep the old data.
    expect(qc.getQueryData(ticketKeys.detail('ticket_1' as TicketId))).toBeUndefined()
    expect(qc.getQueryData(ticketKeys.thread('ticket_1' as TicketId))).toBeUndefined()
    // The other items are untouched.
    expect(
      qc.getQueryData(conversationKeys.agentThread('conversation_1' as ConversationId))
    ).toEqual({ x: 1 })
  })

  it('drops a list that was already loading when the ticket went', async () => {
    const qc = seeded()
    const queryKey = [...inboxKeys.items(), 'mine']
    let finish = (_page: unknown) => {}
    const loading = qc
      .fetchQuery({ queryKey, queryFn: () => new Promise((resolve) => (finish = resolve)) })
      .catch(() => {})
    removeInboxItemFromCaches(qc, { kind: 'ticket', id: 'ticket_1' as TicketId })
    finish({ items: [ticket('ticket_1')] })
    await loading
    expect(JSON.stringify(qc.getQueryData(queryKey))).not.toContain('ticket_1')
  })

  it('after a scope change, drops an open ticket the server now answers Not found for', async () => {
    const qc = seeded()
    const gone = Object.assign(new Error('Ticket not found'), { statusCode: 404 })
    qc.setQueryDefaults(ticketKeys.detail('ticket_1' as TicketId), {
      queryFn: () => Promise.reject(gone),
    })
    await settleOpenItemAfterScopeChange(qc, { kind: 'ticket', id: 'ticket_1' as TicketId })
    expect(qc.getQueryData(ticketKeys.detail('ticket_1' as TicketId))).toBeUndefined()
    expect(qc.getQueryData<{ items: unknown[] }>([...inboxKeys.items(), 'team'])?.items).toEqual([])
  })

  it('after a scope change, keeps an open ticket the server still returns', async () => {
    const qc = seeded()
    qc.setQueryDefaults(ticketKeys.detail('ticket_1' as TicketId), {
      queryFn: async () => ({ id: 'ticket_1', title: 'fresh' }),
    })
    await settleOpenItemAfterScopeChange(qc, { kind: 'ticket', id: 'ticket_1' as TicketId })
    expect(qc.getQueryData(ticketKeys.detail('ticket_1' as TicketId))).toEqual({
      id: 'ticket_1',
      title: 'fresh',
    })
    expect(qc.getQueryData<{ items: unknown[] }>([...inboxKeys.items(), 'team'])?.items).toEqual([
      ticket('ticket_1'),
    ])
  })

  it('takes a conversation out of the unified and the conversation lists, and drops its thread', () => {
    const qc = seeded()
    removeInboxItemFromCaches(qc, {
      kind: 'conversation',
      id: 'conversation_1' as ConversationId,
    })
    expect(qc.getQueryData<{ items: unknown[] }>([...inboxKeys.items(), 'mine'])?.items).toEqual([
      ticket('ticket_1'),
      conv('conversation_2'),
    ])
    expect(
      qc.getQueryData<{ conversations: unknown[] }>([
        ...conversationKeys.agentConversations(),
        'mine',
      ])?.conversations
    ).toEqual([{ id: 'conversation_2' }])
    expect(
      qc.getQueryData(conversationKeys.agentThread('conversation_1' as ConversationId))
    ).toBeUndefined()
    expect(qc.getQueryData(ticketKeys.detail('ticket_1' as TicketId))).toEqual({ id: 'ticket_1' })
  })
})

describe('createInboxRemovalHandler', () => {
  it('clears shown ticket answers at once and refetches the lists once per burst of tickets', () => {
    vi.useFakeTimers()
    try {
      const qc = seeded()
      const sortField = { label: 'Needed by', type: 'date', value: '2026-01-02' }
      const items = [...inboxKeys.items(), 'sorted']
      const chats = [...conversationKeys.agentConversations(), 'sorted']
      qc.setQueryData(items, { items: [{ ...conv('conversation_1'), sortField }] })
      qc.setQueryData(chats, { conversations: [], sortFields: { conversation_1: sortField } })
      const refreshLists = vi.fn()
      const handler = createInboxRemovalHandler(qc, vi.fn(), refreshLists)
      handler.onRemoved({ itemKind: 'conversation', id: 'conversation_2' })
      vi.advanceTimersByTime(REMOVAL_COUNTS_DELAY_MS)
      expect(refreshLists).not.toHaveBeenCalled()
      for (let i = 0; i < 3; i++) handler.onRemoved({ itemKind: 'ticket', id: 'ticket_' + i })
      expect(JSON.stringify([qc.getQueryData(items), qc.getQueryData(chats)])).not.toContain(
        'Needed by'
      )
      vi.advanceTimersByTime(REMOVAL_COUNTS_DELAY_MS)
      expect(refreshLists).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes each removed item out at once, and refetches the counts once for a burst', () => {
    vi.useFakeTimers()
    try {
      const qc = seeded()
      const refreshCounts = vi.fn()
      const handler = createInboxRemovalHandler(qc, refreshCounts, vi.fn())
      // A sweep's removals arrive one after another, a few milliseconds apart.
      for (const [itemKind, id] of [
        ['conversation', 'conversation_1'],
        ['ticket', 'ticket_1'],
        ['conversation', 'conversation_2'],
      ] as const) {
        handler.onRemoved({ itemKind, id })
        vi.advanceTimersByTime(5)
      }
      expect(qc.getQueryData<{ items: unknown[] }>([...inboxKeys.items(), 'mine'])?.items).toEqual(
        []
      )
      expect(refreshCounts).not.toHaveBeenCalled()
      vi.advanceTimersByTime(REMOVAL_COUNTS_DELAY_MS)
      expect(refreshCounts).toHaveBeenCalledTimes(1)
      // A removal after the burst refetches again.
      handler.onRemoved({ itemKind: 'conversation', id: 'conversation_3' })
      vi.advanceTimersByTime(REMOVAL_COUNTS_DELAY_MS)
      expect(refreshCounts).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancel drops a pending count refetch', () => {
    vi.useFakeTimers()
    try {
      const refreshCounts = vi.fn()
      const handler = createInboxRemovalHandler(seeded(), refreshCounts, vi.fn())
      handler.onRemoved({ itemKind: 'ticket', id: 'ticket_1' })
      handler.cancel()
      vi.advanceTimersByTime(REMOVAL_COUNTS_DELAY_MS)
      expect(refreshCounts).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
