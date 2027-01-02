/**
 * Messages an integration adds in a customer's name. They take the customer's
 * own send path: the row is the customer's, the team is told, a closed thread
 * reopens. Nobody but the stored visitor or requester can be written as.
 *
 * Real send paths and real Postgres (rolled back); only realtime, webhooks,
 * notification email, file URLs and the messenger settings are doubles.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ConversationId, type PrincipalId, type TicketId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationMessages,
  conversations,
  files,
  principal,
  ticketConversations,
  ticketStatuses,
  tickets,
  user,
  eq,
} from '@/lib/server/db'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'

const spies = vi.hoisted(() => ({
  recordVisitorEvents: vi.fn(async () => undefined),
  notifyVisitorMessage: vi.fn(async () => {}),
  notifyAgentReply: vi.fn(async () => {}),
  emitTicketReplied: vi.fn(async () => {}),
  preventRepliesWhenClosed: false,
}))

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/storage/s3', async (original) => ({
  ...(await original<typeof import('@/lib/server/storage/s3')>()),
  getPublicUrlOrNull: (key: string) => `https://files.test/${key}`,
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
  recordVisitorEvents: spies.recordVisitorEvents,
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
vi.mock('../conversation.notify', async (original) => ({
  ...(await original<typeof import('../conversation.notify')>()),
  notifyVisitorMessage: spies.notifyVisitorMessage,
  notifyAgentReply: spies.notifyAgentReply,
}))
vi.mock('@/lib/server/domains/settings/settings.widget', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.widget')>()),
  getMessengerConfig: vi.fn(async () => ({
    preventRepliesWhenClosed: spies.preventRepliesWhenClosed,
  })),
}))
vi.mock('@/lib/server/domains/tickets/ticket.webhooks', () => ({
  emitTicketCreated: vi.fn(async () => {}),
  emitTicketStatusChanged: vi.fn(async () => {}),
  emitTicketAssigned: vi.fn(async () => {}),
  emitTicketReplied: spies.emitTicketReplied,
  emitTicketNoteAdded: vi.fn(async () => {}),
  emitTicketExternalStatusChanged: vi.fn(async () => {}),
}))

import { sendRelayedVisitorMessage } from '../relayed-visitor-message'
import { sendRelayedRequesterMessage } from '@/lib/server/domains/tickets/relayed-requester-message'
import { serviceActorFromApiAuth } from '@/lib/server/domains/api/service-actor'
import { DELETED_USER_PRINCIPAL_ID } from '@/lib/server/domains/principals/deleted-user-principal'

const fixture = await createDbTestFixture()

let teammate: PrincipalId
let keyPrincipal: PrincipalId
let customer: PrincipalId
let relay: { apiKeyId: ReturnType<typeof createId<'api_key'>>; principalId: PrincipalId }

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

function keyActor(
  permissions: PermissionKey[] = [
    PERMISSIONS.CONVERSATION_VIEW,
    PERMISSIONS.CONVERSATION_VIEW_ALL,
    PERMISSIONS.TICKET_VIEW,
    PERMISSIONS.TICKET_VIEW_ALL,
  ],
  scopePrincipalId?: PrincipalId
) {
  return serviceActorFromApiAuth({
    principalId: keyPrincipal,
    role: 'member',
    permissions: new Set(permissions),
    scopePrincipalId,
  })
}

async function insertPerson(
  values: Partial<typeof principal.$inferInsert> = {}
): Promise<PrincipalId> {
  const userId = createId('user')
  const id = createId('principal')
  await testDb.insert(user).values({ id: userId, name: 'Casey', email: `${userId}@example.com` })
  await testDb.insert(principal).values({
    id,
    userId,
    type: 'user',
    role: 'user',
    displayName: 'Casey',
    createdAt: new Date(),
    ...values,
  })
  return id
}

async function insertConversation(values: Partial<typeof conversations.$inferInsert> = {}) {
  const [row] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: customer, channel: 'messenger', status: 'open', ...values })
    .returning()
  return row!.id as ConversationId
}

async function insertTicket(values: Partial<typeof tickets.$inferInsert> = {}) {
  const [status] = await testDb
    .insert(ticketStatuses)
    .values({ name: 'Open', slug: `open-${suffix()}`, category: 'open' })
    .returning()
  const [row] = await testDb
    .insert(tickets)
    .values({
      title: 'Cannot export',
      statusId: status!.id,
      type: 'customer',
      requesterPrincipalId: customer,
      ...values,
    })
    .returning()
  return row!.id as TicketId
}

async function insertFile(
  uploadedById: PrincipalId,
  values: Partial<typeof files.$inferInsert> = {}
) {
  const [row] = await testDb
    .insert(files)
    .values({
      storageKey: `files/${suffix()}/log.txt`,
      name: 'log.txt',
      contentType: 'text/plain',
      family: 'text',
      size: 3,
      sha256: 'abc',
      source: 'api',
      uploadedById,
      ...values,
    })
    .returning()
  return row!
}

const messagesIn = (conversationId: ConversationId) =>
  testDb
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, conversationId))

const send = (
  conversationId: ConversationId,
  extra: Partial<Parameters<typeof sendRelayedVisitorMessage>[1]> = {},
  actor = keyActor()
) =>
  sendRelayedVisitorMessage(actor, { conversationId, content: 'It still fails', ...extra }, relay)

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  vi.clearAllMocks()
  spies.preventRepliesWhenClosed = false
  teammate = await insertPerson({ role: 'member' })
  customer = await insertPerson()
  keyPrincipal = createId('principal')
  await testDb.insert(principal).values({
    id: keyPrincipal,
    type: 'service',
    role: 'member',
    displayName: 'Integration',
    createdAt: new Date(),
  })
  relay = { apiKeyId: createId('api_key'), principalId: keyPrincipal }
})
afterEach(async () => {
  await fixture.rollback()
})
afterAll(async () => {
  await fixture.close()
})

describe('a relayed visitor message', () => {
  it('is stored as the visitor, reopens the thread and keeps its channel', async () => {
    const id = await insertConversation({
      channel: 'email',
      status: 'closed',
      resolvedAt: new Date(),
    })

    const message = await send(id, { expectedVisitorPrincipalId: customer })

    expect(message.senderType).toBe('visitor')
    const [row] = await messagesIn(id)
    expect(row).toMatchObject({
      principalId: customer,
      senderType: 'visitor',
      isInternal: false,
      metadata: { source: 'api', relayedBy: relay },
    })
    const [conversation] = await testDb.select().from(conversations).where(eq(conversations.id, id))
    expect(conversation).toMatchObject({ status: 'open', channel: 'email', resolvedAt: null })
    expect(conversation!.waitingSince).not.toBeNull()
    expect(spies.notifyVisitorMessage).toHaveBeenCalledTimes(1)
    expect(spies.notifyAgentReply).not.toHaveBeenCalled()
    // The event actor is the customer, so their own message never alerts them.
    expect(spies.recordVisitorEvents).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ principalId: customer, principalType: 'user' }),
      expect.objectContaining({ principalId: customer }),
      expect.anything(),
      expect.anything(),
      false,
      expect.anything()
    )
  })

  it('refuses a visitor the caller did not expect', async () => {
    const id = await insertConversation()
    await expect(send(id, { expectedVisitorPrincipalId: teammate })).rejects.toMatchObject({
      code: 'VISITOR_MISMATCH',
    })
    expect(await messagesIn(id)).toHaveLength(0)
  })

  it.each([
    ['a teammate', () => insertPerson({ role: 'member' }), 'NOT_A_CUSTOMER'],
    ['a service principal', async () => keyPrincipal, 'NOT_A_CUSTOMER'],
    ['a blocked person', () => insertPerson({ blockedAt: new Date() }), 'BLOCKED'],
  ])('never writes as %s', async (_label, visitor, code) => {
    const id = await insertConversation({ visitorPrincipalId: await visitor() })
    await expect(send(id)).rejects.toMatchObject({ code })
    expect(await messagesIn(id)).toHaveLength(0)
  })

  it('never writes as the placeholder for removed people', async () => {
    await testDb
      .insert(principal)
      .values({
        id: DELETED_USER_PRINCIPAL_ID,
        type: 'user',
        role: 'user',
        createdAt: new Date(),
      })
      .onConflictDoNothing()
    const id = await insertConversation({ visitorPrincipalId: DELETED_USER_PRINCIPAL_ID })
    await expect(send(id)).rejects.toMatchObject({ code: 'NOT_A_CUSTOMER' })
  })

  it('respects "prevent replies to closed conversations"', async () => {
    spies.preventRepliesWhenClosed = true
    const id = await insertConversation({ status: 'closed' })
    await expect(send(id)).rejects.toMatchObject({ code: 'CONVERSATION_CLOSED' })
    expect(await messagesIn(id)).toHaveLength(0)
  })

  it('hides a conversation the key may not see', async () => {
    const id = await insertConversation({ assignedAgentPrincipalId: teammate })
    const other = await insertPerson({ role: 'member' })
    await expect(send(id, {}, keyActor([]))).rejects.toMatchObject({
      code: 'CONVERSATION_NOT_FOUND',
    })
    // A personal key follows its creator's scope.
    await expect(
      send(id, {}, keyActor([PERMISSIONS.CONVERSATION_VIEW], other))
    ).rejects.toMatchObject({ code: 'CONVERSATION_NOT_FOUND' })
  })

  it("accepts a file the key uploaded, as the customer's", async () => {
    const id = await insertConversation()
    const file = await insertFile(keyPrincipal)

    await send(id, { attachments: [{ fileId: file.id } as never] })

    const [row] = await messagesIn(id)
    expect(row!.attachments).toMatchObject([{ fileId: file.id, name: 'log.txt' }])
    const [stored] = await testDb.select().from(files).where(eq(files.id, file.id))
    expect(stored).toMatchObject({ uploadedById: customer, messageId: row!.id })
  })

  it.each([
    ["someone else's file", () => insertFile(teammate)],
    ['a file the key already sent', () => insertFile(keyPrincipal, { attachedAt: new Date() })],
    ['a blocked extension', () => insertFile(keyPrincipal, { name: 'run.exe' })],
    [
      'a native executable',
      () => insertFile(keyPrincipal, { contentType: 'application/x-executable', family: 'other' }),
    ],
    ['a script with no extension', () => insertFile(keyPrincipal, { name: 'run', family: 'code' })],
  ])('refuses %s', async (_label, make) => {
    const id = await insertConversation()
    const file = await make()
    await expect(send(id, { attachments: [{ fileId: file.id } as never] })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    })
    expect(await messagesIn(id)).toHaveLength(0)
  })
})

describe('a relayed requester message', () => {
  const sendToTicket = (ticketId: TicketId, expected?: PrincipalId) =>
    sendRelayedRequesterMessage(
      keyActor(),
      { ticketId, content: 'Any news?', expectedRequesterPrincipalId: expected },
      relay
    )

  it("lands on a paired ticket's conversation and signals one ticket reply", async () => {
    const ticketId = await insertTicket()
    const conversationId = await insertConversation({ channel: 'email' })
    await testDb
      .insert(ticketConversations)
      .values({ ticketId, conversationId, ticketType: 'customer' })

    const message = await sendToTicket(ticketId, customer)

    expect(message.senderType).toBe('visitor')
    const rows = await messagesIn(conversationId)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      principalId: customer,
      metadata: { source: 'api', relayedBy: relay },
    })
    const [conversation] = await testDb
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId))
    expect(conversation!.channel).toBe('email')
    expect(spies.emitTicketReplied).toHaveBeenCalledTimes(1)
  })

  it('stays on the thread of a ticket with no conversation', async () => {
    const ticketId = await insertTicket()
    await sendToTicket(ticketId)
    const [row] = await testDb
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.ticketId, ticketId))
    expect(row).toMatchObject({ principalId: customer, senderType: 'visitor', isInternal: false })
  })

  it.each([
    ['no requester', { requesterPrincipalId: null }, 'NO_REQUESTER'],
    ['a back-office ticket', { type: 'back_office' as const }, 'NOT_A_CUSTOMER_TICKET'],
  ])('refuses %s', async (_label, values, code) => {
    await expect(sendToTicket(await insertTicket(values))).rejects.toMatchObject({ code })
  })

  it('refuses a requester the caller did not expect, and a blocked one', async () => {
    const ticketId = await insertTicket()
    await expect(sendToTicket(ticketId, teammate)).rejects.toMatchObject({
      code: 'REQUESTER_MISMATCH',
    })
    await testDb.update(principal).set({ blockedAt: new Date() }).where(eq(principal.id, customer))
    await expect(sendToTicket(ticketId)).rejects.toMatchObject({ code: 'BLOCKED' })
  })
})
