/**
 * A teammate's reply is stored once per send attempt.
 *
 * The reply is saved, the answer never reaches the browser, the composer puts
 * the draft back and the teammate presses Send again. The second send carries
 * the first one's attempt id, so it must hand back the first message: one row,
 * one customer notification, one event, and no second fan-out from a tracker.
 *
 * Real sends and real Postgres (rolled back); only realtime, webhooks and the
 * customer notification are doubles, and those are the calls counted.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, toUuid, type PrincipalId, type TicketId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  assistantInvolvements,
  slaPolicies,
  sql,
  conversationMessages,
  conversations,
  principal,
  teams,
  ticketConversations,
  ticketLinks,
  ticketStatuses,
  tickets,
  user,
  eq,
} from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import * as kv from '@/lib/server/kv/pg-kv'

const spies = vi.hoisted(() => ({
  notifyAgentReply: vi.fn(async () => {}),
  emitMessageCreated: vi.fn(),
  emitConversationAssigned: vi.fn(),
  emitTicketReplied: vi.fn(async () => {}),
}))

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
vi.mock('../conversation.webhooks', () => ({
  emitConversationCreated: vi.fn(),
  emitMessageCreated: spies.emitMessageCreated,
  emitMessageNoteCreated: vi.fn(),
  emitMessageDeleted: vi.fn(),
  emitConversationStatusChanged: vi.fn(),
  emitConversationAssigned: spies.emitConversationAssigned,
  emitConversationPriorityChanged: vi.fn(),
  emitConversationCsatSubmitted: vi.fn(),
  emitConversationCsatCommentAdded: vi.fn(),
}))
vi.mock('../conversation.notify', async (original) => ({
  ...(await original<typeof import('../conversation.notify')>()),
  notifyAgentReply: spies.notifyAgentReply,
}))
vi.mock('../routing', () => ({
  routeConversation: vi.fn(async () => ({ assignedPrincipalId: null })),
}))
vi.mock('@/lib/server/domains/workflows/workflow.service', () => ({
  hasLiveWorkflowForTrigger: vi.fn(async () => false),
}))
vi.mock('@/lib/server/domains/tickets/ticket.webhooks', () => ({
  emitTicketCreated: vi.fn(async () => {}),
  emitTicketStatusChanged: vi.fn(async () => {}),
  emitTicketAssigned: vi.fn(async () => {}),
  emitTicketReplied: spies.emitTicketReplied,
  emitTicketNoteAdded: vi.fn(async () => {}),
  emitTicketExternalStatusChanged: vi.fn(async () => {}),
}))

vi.mock('../../settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: async () => ({ enabled: false, timezone: 'UTC', intervals: [] }),
}))
import { applySlaToConversation } from '../../sla/sla.service'
import { sendAgentMessage } from '../conversation.service'
import { replyReceiptKey } from '../reply-receipt'
import { sendTicketMessage } from '@/lib/server/domains/tickets/ticket-message.service'

const fixture = await createDbTestFixture()

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
const newAttempt = () => toUuid(createId('conversation_message'))

let teammate: PrincipalId
let colleague: PrincipalId
let customer: PrincipalId

function actorOf(principalId: PrincipalId): Actor {
  return { principalId, principalType: 'user', role: 'admin', segmentIds: new Set() }
}

async function insertTeammate(name: string): Promise<PrincipalId> {
  const userId = createId('user')
  const id = createId('principal')
  await testDb.insert(user).values({ id: userId, name, email: `${userId}@acme.test` })
  await testDb
    .insert(principal)
    .values({ id, userId, type: 'user', role: 'admin', displayName: name, createdAt: new Date() })
  return id
}

async function newConversation(channel: 'messenger' | 'github' = 'messenger') {
  const [row] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: customer, channel, status: 'open' })
    .returning()
  return row!.id
}

async function newTicket(type: 'customer' | 'tracker'): Promise<TicketId> {
  const [status] = await testDb
    .insert(ticketStatuses)
    .values({ name: 'Open', slug: `open-${suffix()}`, category: 'open' })
    .returning()
  const [ticket] = await testDb
    .insert(tickets)
    .values({
      title: 'Cannot export',
      statusId: status!.id,
      type,
      requesterPrincipalId: type === 'customer' ? customer : null,
    })
    .returning()
  return ticket!.id
}

async function pair(ticketId: TicketId) {
  const conversationId = await newConversation()
  await testDb
    .insert(ticketConversations)
    .values({ ticketId, conversationId, ticketType: 'customer' })
  return conversationId
}

const messagesWith = (content: string) =>
  testDb.select().from(conversationMessages).where(eq(conversationMessages.content, content))

/** The composer's send: the same arguments again are a retry of it. */
function sendFromInbox(
  conversationId: Awaited<ReturnType<typeof newConversation>>,
  content: string,
  attemptId: string,
  sender: PrincipalId = teammate
) {
  return sendAgentMessage(
    conversationId,
    content,
    { principalId: sender, displayName: 'Alex' },
    actorOf(sender),
    undefined,
    null,
    undefined,
    {
      receiptKey: replyReceiptKey(sender, { attemptId, threadId: conversationId, content }),
    }
  )
}

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  vi.clearAllMocks()
  customer = createId('principal')
  await testDb
    .insert(principal)
    .values({ id: customer, type: 'anonymous', role: 'user', createdAt: new Date() })
  teammate = await insertTeammate('Alex')
  colleague = await insertTeammate('Sam')
})
afterEach(fixture.rollback)
afterAll(fixture.close)

it('counts a teammate reply inserted after handoff in an older transaction', async () => {
  const conversationId = await newConversation()
  const [policy] = await testDb
    .insert(slaPolicies)
    .values({ name: 'Support', firstResponseTargetSecs: 600 })
    .returning()
  // The send runs in a savepoint. Its transaction timestamp already
  // predates this handoff, just as if it waited on the conversation lock.
  await testDb
    .select()
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .for('update')
  await testDb.insert(assistantInvolvements).values({
    conversationId,
    triggeredBy: 'first_touch',
    status: 'handed_off',
    handoffReason: 'explicit_request',
    endedAt: sql`statement_timestamp()`,
  })
  const content = 'I can help ' + suffix()
  await sendFromInbox(conversationId, content, newAttempt())
  const [message] = await messagesWith(content)
  const applied = await applySlaToConversation(conversationId, policy.id, undefined, {
    fromAssistantHandoff: true,
  })
  expect(applied?.responsesSince).toBeDefined()
  expect(applied?.firstResponseAt).toBe(message.createdAt.toISOString())
})

describe('a reply sent again after its confirmation was lost', () => {
  it('stays one message, one customer notification and one event in a conversation', async () => {
    const conversationId = await newConversation()
    const content = `On it ${suffix()}`
    const attemptId = newAttempt()

    const first = await sendFromInbox(conversationId, content, attemptId)
    const retry = await sendFromInbox(conversationId, content, attemptId)

    expect(await messagesWith(content)).toHaveLength(1)
    expect(spies.notifyAgentReply).toHaveBeenCalledTimes(1)
    expect(spies.emitMessageCreated).toHaveBeenCalledTimes(1)
    expect(retry.message.id).toBe(first.message.id)
    expect(retry.message.content).toBe(content)
    expect(retry.conversation.id).toBe(conversationId)
    expect(retry.alreadySent).toBe(true)
    expect(first.alreadySent).toBeUndefined()
  })

  it('rolls back the reply and receipt if recording the assignment fails', async () => {
    const conversationId = await newConversation()
    const content = `On it ${suffix()}`
    const attemptId = newAttempt()
    spies.emitConversationAssigned.mockRejectedValueOnce(new Error('assignment unavailable'))

    await expect(sendFromInbox(conversationId, content, attemptId)).rejects.toThrow(
      'assignment unavailable'
    )
    expect(spies.emitMessageCreated).toHaveBeenCalledTimes(1)
    expect(spies.notifyAgentReply).not.toHaveBeenCalled()
    expect(await messagesWith(content)).toHaveLength(0)
    const owner = async () => {
      const [row] = await testDb
        .select()
        .from(conversations)
        .where(eq(conversations.id, conversationId))
      return row!.assignedAgentPrincipalId
    }
    expect(await owner()).toBeNull()

    const sent = await sendFromInbox(conversationId, content, attemptId)
    expect(sent.alreadySent).toBeUndefined()
    expect(await owner()).toBe(teammate)
    expect(spies.emitConversationAssigned).toHaveBeenCalledTimes(2)
    expect(spies.notifyAgentReply).toHaveBeenCalledTimes(1)
    expect(await messagesWith(content)).toHaveLength(1)
  })

  it('takes back the second insert when two sends of one attempt overlap', async () => {
    const conversationId = await newConversation()
    const content = `On it ${suffix()}`
    const attemptId = newAttempt()
    const first = await sendFromInbox(conversationId, content, attemptId)

    // The second send's caller read the receipt just before the first one
    // committed, so the send itself does not read it again: the claim stops it,
    // its insert rolls back, and the one read after that finds the first reply.
    // The claim, the rollback and the read stay on real Postgres.
    const read = vi.spyOn(kv, 'kvGet')
    try {
      const second = await sendFromInbox(conversationId, content, attemptId)
      expect(read).toHaveBeenCalledTimes(1)
      expect(second.message.id).toBe(first.message.id)
      expect(second.alreadySent).toBe(true)
    } finally {
      read.mockRestore()
    }
    expect(await messagesWith(content)).toHaveLength(1)
    expect(spies.notifyAgentReply).toHaveBeenCalledTimes(1)
  })

  it('keeps a new attempt, a changed draft and another teammate as separate replies', async () => {
    const conversationId = await newConversation()
    const content = `Thanks ${suffix()}`
    const attemptId = newAttempt()

    const sent = [
      await sendFromInbox(conversationId, content, attemptId),
      await sendFromInbox(conversationId, content, newAttempt()),
      await sendFromInbox(conversationId, `${content}!`, attemptId),
      await sendFromInbox(conversationId, content, attemptId, colleague),
    ]

    expect(new Set(sent.map((result) => result.message.id)).size).toBe(4)
    expect(spies.notifyAgentReply).toHaveBeenCalledTimes(4)
  })

  it('stays one message and one ticket.replied on a ticket with its own thread', async () => {
    const ticketId = await newTicket('customer')
    const input = { ticketId, content: `Fixed ${suffix()}`, attemptId: newAttempt() }

    const first = await sendTicketMessage(actorOf(teammate), input)
    const retry = await sendTicketMessage(actorOf(teammate), input)

    expect(await messagesWith(input.content)).toHaveLength(1)
    expect(retry.message.id).toBe(first.message.id)
    expect(spies.emitTicketReplied).toHaveBeenCalledTimes(1)
  })

  it('stays one message and one customer notification on a ticket paired with a conversation', async () => {
    const ticketId = await newTicket('customer')
    await pair(ticketId)
    const input = { ticketId, content: `Fixed ${suffix()}`, attemptId: newAttempt() }

    const first = await sendTicketMessage(actorOf(teammate), input)
    const retry = await sendTicketMessage(actorOf(teammate), input)

    expect(await messagesWith(input.content)).toHaveLength(1)
    expect(retry.message.id).toBe(first.message.id)
    expect(spies.notifyAgentReply).toHaveBeenCalledTimes(1)
    expect(spies.emitTicketReplied).toHaveBeenCalledTimes(1)
  })

  it.each(['paired', 'standalone'])(
    'keeps a %s reply when publishing the first response fails',
    async (kind) => {
      const ticketId = await newTicket('customer')
      if (kind === 'paired') await pair(ticketId)
      await testDb.insert(conversationMessages).values({
        ticketId,
        principalId: customer,
        senderType: 'visitor',
        content: 'Question',
        createdAt: new Date(Date.now() - 60_000),
      })
      const firstResponse = await import('../../tickets/ticket-first-response')
      const publish = vi
        .spyOn(firstResponse, 'publishFirstResponseChange')
        .mockImplementationOnce(() => {
          throw new Error('unavailable')
        })
      const input = { ticketId, content: `Fixed ${suffix()}`, attemptId: newAttempt() }
      const sent = await sendTicketMessage(actorOf(teammate), input)
      expect(publish).toHaveBeenCalledOnce()
      expect(await messagesWith(input.content)).toHaveLength(1)
      expect((await sendTicketMessage(actorOf(teammate), input)).message.id).toBe(sent.message.id)
    }
  )

  it('reports a tracker reply-all failure when the linked tickets cannot be listed', async () => {
    const ticketId = await newTicket('tracker')
    const links = await import('../../tickets/ticket-links.service')
    vi.spyOn(links, 'listLinkedTicketIds').mockRejectedValueOnce(new Error('unavailable'))
    const input = {
      ticketId,
      content: `Fixed ${suffix()}`,
      replyAll: true,
      attemptId: newAttempt(),
    }
    await expect(sendTicketMessage(actorOf(teammate), input)).rejects.toThrow('unavailable')
    expect(await messagesWith(input.content)).toHaveLength(1)
  })

  it('publishes the conversation and message before starting thread delivery', async () => {
    const realtime = await import('@/lib/server/realtime/conversation-channels')
    const conversationId = await newConversation('github')
    const { message } = await sendFromInbox(conversationId, 'Ready', newAttempt())

    expect(message.channelDelivery).toMatchObject({ channel: 'github', status: 'pending' })
    const publish = vi.mocked(realtime.publishConversationMessage)
    expect(realtime.publishConversationUpdate).toHaveBeenCalledBefore(publish)
    expect(publish).toHaveBeenCalledBefore(spies.notifyAgentReply)
  })

  it('keeps the stored conversation details when enrichment fails after the send', async () => {
    const query = await import('../conversation.query')
    const conversationId = await newConversation()
    const [team] = await testDb.insert(teams).values({ name: suffix() }).returning()
    await testDb
      .update(conversations)
      .set({
        assignedTeamId: team.id,
        status: 'snoozed',
        snoozedUntil: new Date(Date.now() + 60_000),
        customAttributes: { plan: 'basic' },
        slaApplied: { policyName: 'Support' },
        translationEnabled: true,
        detectedCustomerLanguage: 'fr',
        csatComment: 'Thanks',
        endNote: 'Resolved earlier',
        spamReason: 'manual',
      })
      .where(eq(conversations.id, conversationId))
    const attemptId = newAttempt()
    vi.spyOn(query, 'conversationToDTO').mockRejectedValueOnce(new Error('unavailable'))
    const sent = await sendFromInbox(conversationId, 'Ready', attemptId)
    const retry = await sendFromInbox(conversationId, 'Ready', attemptId)
    expect(sent.conversation).toEqual(retry.conversation)
  })

  it.each(['notification', 'translation publish'])(
    'keeps a translated reply if the %s throws',
    async (step) => {
      const conversationId = await newConversation()
      const content = `Bonjour ${suffix()}`
      const fail = () => {
        throw new Error('unavailable')
      }
      const realtime = await import('@/lib/server/realtime/conversation-channels')
      if (step === 'notification') spies.notifyAgentReply.mockImplementationOnce(fail)
      else vi.mocked(realtime.publishAgentConversationEvent).mockImplementationOnce(fail)
      const translatedFrom = { originalContent: 'Hello', sourceLocale: 'en', targetLocale: 'fr' }
      const { message } = await sendAgentMessage(
        conversationId,
        content,
        { principalId: teammate },
        actorOf(teammate),
        undefined,
        null,
        { translatedFrom }
      )
      expect(message.translatedFrom).toEqual(translatedFrom)
      expect((await messagesWith(content)).map((row) => row.id)).toEqual([message.id])
    }
  )

  it('does not fan a tracker reply out to its customer tickets a second time', async () => {
    const tracker = await newTicket('tracker')
    const standalone = await newTicket('customer')
    const paired = await newTicket('customer')
    const pairConversation = await pair(paired)
    for (const linkedTicketId of [standalone, paired]) {
      await testDb
        .insert(ticketLinks)
        .values({ trackerTicketId: tracker, linkedTicketId, relation: 'tracks' })
    }
    const input = {
      ticketId: tracker,
      content: `Fixed in 1.2.3 ${suffix()}`,
      replyAll: true,
      attemptId: newAttempt(),
    }

    const first = await sendTicketMessage(actorOf(teammate), input)
    const retry = await sendTicketMessage(actorOf(teammate), input)

    // The tracker's own reply, plus one copy for each customer ticket.
    const stored = await messagesWith(input.content)
    expect(stored.map((m) => m.ticketId ?? m.conversationId).sort()).toEqual(
      [tracker, standalone, pairConversation].sort()
    )
    expect(retry.message.id).toBe(first.message.id)
    // The paired customer is told once.
    expect(spies.notifyAgentReply).toHaveBeenCalledTimes(1)
  })
})
