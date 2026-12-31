/**
 * A teammate's reply typed in the inbox on a customer ticket's conversation is
 * a reply on that ticket, the same as one typed in the ticket view: the
 * replier starts watching the ticket and the ticket counts as updated. Before,
 * only the ticket view did either, so an inbox reply left the replier out of
 * the ticket's alerts and left the ticket's place in "recently updated" lists
 * where it was. The ticket.replied signal still goes out exactly once.
 *
 * Real conversation send and real Postgres (rolled back); only realtime,
 * webhooks and the reply email are doubles.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ConversationId, type PrincipalId, type TicketId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationMessages,
  conversations,
  principal,
  ticketConversations,
  ticketStatuses,
  ticketSubscriptions,
  tickets,
  user,
  and,
  eq,
} from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { PERMISSIONS } from '@/lib/shared/permissions'

const spies = vi.hoisted(() => ({ emitTicketReplied: vi.fn(async () => {}) }))

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
  publishTyping: vi.fn(),
  publishTicketEvent: vi.fn(),
}))
vi.mock('@/lib/server/domains/conversation/conversation.webhooks', () => ({
  recordVisitorEvents: async () => ({ deferred: true }),
  emitConversationCreated: vi.fn(),
  emitMessageCreated: vi.fn(),
  emitMessageNoteCreated: vi.fn(),
  emitMessageDeleted: vi.fn(),
  emitConversationStatusChanged: vi.fn(),
  emitConversationAssigned: vi.fn(),
  emitConversationPriorityChanged: vi.fn(),
  emitConversationCsatSubmitted: vi.fn(),
  emitConversationCsatCommentAdded: vi.fn(),
}))
vi.mock('@/lib/server/domains/conversation/conversation.notify', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/conversation/conversation.notify')>()),
  notifyAgentReply: vi.fn(async () => {}),
  notifyVisitorMessage: vi.fn(async () => {}),
}))
vi.mock('@/lib/server/domains/conversation/routing', () => ({
  routeConversation: vi.fn(async () => ({ assignedPrincipalId: null })),
}))
vi.mock('@/lib/server/domains/workflows/workflow.service', () => ({
  hasLiveWorkflowForTrigger: vi.fn(async () => false),
}))
vi.mock('../ticket.webhooks', () => ({
  emitTicketCreated: vi.fn(async () => {}),
  emitTicketStatusChanged: vi.fn(async () => {}),
  emitTicketAssigned: vi.fn(async () => {}),
  emitTicketReplied: spies.emitTicketReplied,
  emitTicketNoteAdded: vi.fn(async () => {}),
  emitTicketExternalStatusChanged: vi.fn(async () => {}),
}))

import {
  deleteConversationMessage,
  sendAgentMessage,
  sendVisitorMessage,
} from '@/lib/server/domains/conversation/conversation.service'
import {
  publishConversationEvent,
  publishTicketEvent,
} from '@/lib/server/realtime/conversation-channels'
import { emitMessageDeleted } from '@/lib/server/domains/conversation/conversation.webhooks'
import { getTicketWatchStatus } from '../ticket-subscription.service'
import { serviceActorFromApiAuth } from '@/lib/server/domains/api/service-actor'

const fixture = await createDbTestFixture()

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
const LONG_AGO = new Date('2026-01-01T00:00:00.000Z')

let teammate: PrincipalId
let apiKey: PrincipalId
let customer: PrincipalId

function teammateActor(principalId: PrincipalId): Actor {
  return { principalId, principalType: 'user', role: 'admin', segmentIds: new Set() }
}

async function pairedTicket(
  requesterPrincipalId = customer
): Promise<{ ticketId: TicketId; conversationId: ConversationId }> {
  const [status] = await testDb
    .insert(ticketStatuses)
    .values({ name: 'Open', slug: `open-${suffix()}`, category: 'open' })
    .returning()
  const [ticket] = await testDb
    .insert(tickets)
    .values({
      title: 'Cannot export',
      statusId: status!.id,
      type: 'customer',
      requesterPrincipalId,
      updatedAt: LONG_AGO,
    })
    .returning()
  const [conversation] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: customer, channel: 'messenger', status: 'open' })
    .returning()
  await testDb
    .insert(ticketConversations)
    .values({ ticketId: ticket!.id, conversationId: conversation!.id, ticketType: 'customer' })
  return { ticketId: ticket!.id, conversationId: conversation!.id }
}

async function watchReason(ticketId: TicketId, principalId: PrincipalId) {
  const [row] = await testDb
    .select({ reason: ticketSubscriptions.reason })
    .from(ticketSubscriptions)
    .where(
      and(
        eq(ticketSubscriptions.ticketId, ticketId),
        eq(ticketSubscriptions.principalId, principalId)
      )
    )
  return row?.reason ?? null
}

async function updatedAtOf(ticketId: TicketId): Promise<Date> {
  const [row] = await testDb
    .select({ updatedAt: tickets.updatedAt })
    .from(tickets)
    .where(eq(tickets.id, ticketId))
  return row!.updatedAt
}

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  vi.clearAllMocks()
  const userId = createId('user')
  teammate = createId('principal')
  apiKey = createId('principal')
  customer = createId('principal')
  await testDb.insert(user).values({ id: userId, name: 'Alex', email: `${userId}@acme.test` })
  await testDb.insert(principal).values([
    {
      id: teammate,
      userId,
      type: 'user',
      role: 'admin',
      displayName: 'Alex',
      createdAt: new Date(),
    },
    { id: apiKey, type: 'service', role: 'admin', displayName: 'Key', createdAt: new Date() },
    { id: customer, type: 'anonymous', role: 'user', createdAt: new Date() },
  ])
})
afterEach(fixture.rollback)
afterAll(fixture.close)

describe('a teammate reply typed in the inbox on a ticket conversation', () => {
  it('makes the replier a watcher and marks the ticket updated, with one ticket.replied', async () => {
    const { ticketId, conversationId } = await pairedTicket()

    const { message } = await sendAgentMessage(
      conversationId,
      'Looking into it now',
      { principalId: teammate, displayName: 'Alex' },
      teammateActor(teammate)
    )

    // Runs just after the send returns, off its path.
    await vi.waitFor(() => expect(spies.emitTicketReplied).toHaveBeenCalledTimes(1))
    expect(await watchReason(ticketId, teammate)).toBe('replier')
    expect((await updatedAtOf(ticketId)).getTime()).toBe(new Date(message.createdAt).getTime())
    expect(publishTicketEvent).toHaveBeenCalledWith(ticketId, {
      kind: 'ticket_message',
      ticketId,
      message: expect.objectContaining({ id: message.id }),
    })
  })

  it('does not make an API key a watcher, but still marks the ticket updated', async () => {
    const { ticketId, conversationId } = await pairedTicket()
    const actor = serviceActorFromApiAuth({
      principalId: apiKey,
      role: 'admin',
      permissions: new Set([PERMISSIONS.CONVERSATION_VIEW, PERMISSIONS.CONVERSATION_REPLY]),
    })

    await sendAgentMessage(conversationId, 'Automated update', { principalId: apiKey }, actor)

    await vi.waitFor(() => expect(spies.emitTicketReplied).toHaveBeenCalledTimes(1))
    expect(await watchReason(ticketId, apiKey)).toBeNull()
    expect((await updatedAtOf(ticketId)).getTime()).toBeGreaterThan(LONG_AGO.getTime())
  })
})

describe('a visitor reply on a ticket conversation', () => {
  async function reply(conversationId: ConversationId) {
    const { message } = await sendVisitorMessage(
      { conversationId, content: 'I tried again' },
      { principalId: customer },
      { principalId: customer, principalType: 'anonymous', role: 'user', segmentIds: new Set() }
    )
    await vi.waitFor(() => expect(spies.emitTicketReplied).toHaveBeenCalledTimes(1))
    return message
  }

  it('restores a missing requester watch', async () => {
    const { ticketId, conversationId } = await pairedTicket()
    expect(await watchReason(ticketId, customer)).toBeNull()
    await reply(conversationId)
    expect(await watchReason(ticketId, customer)).toBe('requester')
  })

  it('keeps a manual watch and its mute', async () => {
    const { ticketId, conversationId } = await pairedTicket()
    const mutedUntil = new Date(Date.now() + 3_600_000)
    await testDb.insert(ticketSubscriptions).values({
      ticketId,
      principalId: customer,
      reason: 'manual',
      mutedUntil,
    })
    await reply(conversationId)
    expect(await getTicketWatchStatus(customer, ticketId)).toEqual({
      watching: true,
      reason: 'manual',
      mutedUntil,
    })
  })

  it('subscribes neither party when the visitor is not the requester', async () => {
    const { ticketId, conversationId } = await pairedTicket(teammate)
    await reply(conversationId)
    expect(await watchReason(ticketId, customer)).toBeNull()
    expect(await watchReason(ticketId, teammate)).toBeNull()
  })

  it('pushes the reply to an open ticket thread', async () => {
    const { ticketId, conversationId } = await pairedTicket()
    const message = await reply(conversationId)
    expect(publishTicketEvent).toHaveBeenCalledWith(ticketId, {
      kind: 'ticket_message',
      ticketId,
      message: expect.objectContaining({ id: message.id }),
    })
  })
})

describe('deleting a message on a ticket conversation', () => {
  it('announces two competing deletes only once per audience, even when the preview stays put', async () => {
    const { ticketId, conversationId } = await pairedTicket()
    const [reply] = await testDb
      .insert(conversationMessages)
      .values({
        conversationId,
        principalId: teammate,
        senderType: 'agent',
        content: 'Trying again',
      })
      .returning()
    const messageId = reply.id
    const actor = teammateActor(teammate)
    await Promise.all([
      deleteConversationMessage(messageId, actor),
      deleteConversationMessage(messageId, actor),
    ])

    expect.soft(publishConversationEvent).toHaveBeenCalledTimes(1)
    expect.soft(emitMessageDeleted).toHaveBeenCalledTimes(1)
    expect(publishTicketEvent).toHaveBeenCalledExactlyOnceWith(ticketId, {
      kind: 'message_deleted',
      ticketId,
      messageId,
    })
  })

  it('keeps a deleted note off the customer channel', async () => {
    const { ticketId, conversationId } = await pairedTicket()
    const [note] = await testDb
      .insert(conversationMessages)
      .values({
        conversationId,
        principalId: teammate,
        senderType: 'agent',
        content: 'Check logs',
        isInternal: true,
      })
      .returning()
    await deleteConversationMessage(note.id, teammateActor(teammate))
    expect(publishConversationEvent).not.toHaveBeenCalled()
    expect(emitMessageDeleted).not.toHaveBeenCalled()
    expect(publishTicketEvent).toHaveBeenCalledExactlyOnceWith(ticketId, {
      kind: 'message_deleted',
      ticketId,
      messageId: note.id,
    })
  })
})
