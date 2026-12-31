/**
 * "Reply while offline" (support.offline_reply) covers one email: a teammate's
 * chat reply mailed to a customer who left the chat. Turning it off must not
 * stop the emails that are the customer's only copy of a message: the first
 * message of a conversation a teammate started, a reply on the customer's own
 * ticket, and a reply to a person added to the thread. Real database, real
 * email package, real sink and gate (installed by ensureEmailLogSink); the
 * console provider stands in for one, so a send that went ahead logs as
 * skipped with no reason and a switched-off one as skipped with workspace_off.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { createId, type PrincipalId } from '@quackback/ids'
import {
  conversationParticipants,
  conversations,
  emailLog,
  eq,
  principal,
  settings,
  ticketConversations,
  ticketStatuses,
  ticketSubscriptions,
  tickets,
  user,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/realtime/presence', () => ({
  isAnyAgentOnline: async () => false,
  readAvailableAgentIds: async () => [],
  isPrincipalOnline: async () => false,
}))
vi.mock('@/lib/server/events/hook-context', () => ({
  buildHookContext: async () => ({
    workspaceName: 'Acme',
    portalBaseUrl: 'https://acme.example.com',
    logoUrl: null,
  }),
}))
vi.mock('@/lib/server/domains/settings/settings.support', () => ({
  isPortalSupportEnabled: async () => false,
}))

const { ensureEmailLogSink } = await import('@/lib/server/email/email-log.sink')
const { notifyAgentReply, notifyConversationStarted } = await import('../conversation.notify')

const fixture = await createDbTestFixture()
afterAll(fixture.close)

const PROVIDER_ENV = [
  'EMAIL_SES_ACCESS_KEY_ID',
  'EMAIL_SMTP_HOST',
  'EMAIL_RESEND_API_KEY',
  'RESEND_API_KEY',
] as const
const savedEnv: Record<string, string | undefined> = {}

async function storeOfflineReplyOff() {
  const metadata = JSON.stringify({ emailSettings: { off: { 'support.offline_reply': true } } })
  const [row] = await testDb.select({ id: settings.id }).from(settings).limit(1)
  if (row) await testDb.update(settings).set({ metadata })
  else
    await testDb
      .insert(settings)
      .values({ name: 'Acme', slug: `acme-${createId('user')}`, createdAt: new Date(), metadata })
  const { invalidateSettingsCache } = await import('@/lib/server/domains/settings/settings.helpers')
  await invalidateSettingsCache()
}

/** A portal customer with an account email. */
async function customer(): Promise<{ id: PrincipalId; email: string }> {
  const email = `customer-${randomUUID()}@example.com`
  const userId = createId('user')
  await testDb.insert(user).values({ id: userId, name: 'Casey', email })
  const [row] = await testDb
    .insert(principal)
    .values({ userId, type: 'user', role: 'user', createdAt: new Date() })
    .returning({ id: principal.id })
  return { id: row.id, email }
}

async function messengerConversation(visitorPrincipalId: PrincipalId) {
  const [row] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId, channel: 'messenger', customAttributes: {} })
    .returning({ id: conversations.id })
  return row.id
}

async function logOf(address: string) {
  return testDb
    .select({ status: emailLog.status, error: emailLog.error, purpose: emailLog.purpose })
    .from(emailLog)
    .where(eq(emailLog.address, address))
}

const SENT = (purpose: string) => [{ status: 'skipped', error: null, purpose }]

describe.skipIf(!fixture.available)('"Reply while offline" turned off (real DB)', () => {
  beforeEach(async () => {
    for (const key of PROVIDER_ENV) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
    await fixture.begin()
    ensureEmailLogSink()
    await storeOfflineReplyOff()
  })
  afterEach(async () => {
    await fixture.rollback()
    for (const key of PROVIDER_ENV) {
      if (savedEnv[key] !== undefined) process.env[key] = savedEnv[key]
      else delete process.env[key]
    }
  })

  it('still suppresses a chat reply mailed to a customer who left', async () => {
    const visitor = await customer()
    const conversationId = await messengerConversation(visitor.id)

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId: visitor.id,
      content: 'Any luck?',
      agentName: 'Priya',
      channel: 'messenger',
    })

    await vi.waitFor(async () =>
      expect(await logOf(visitor.email)).toEqual([
        { status: 'skipped', error: 'workspace_off', purpose: 'support.offline_reply' },
      ])
    )
  })

  it('still sends the first message of a conversation a teammate started', async () => {
    const visitor = await customer()
    const conversationId = await messengerConversation(visitor.id)

    await notifyConversationStarted({
      conversationId,
      visitorPrincipalId: visitor.id,
      content: 'Hi Casey, a quick question about your order',
      agentName: 'Priya',
    })

    await vi.waitFor(async () =>
      expect(await logOf(visitor.email)).toEqual(SENT('support.team_reply'))
    )
  })

  it("still sends a reply on the customer's own ticket", async () => {
    const visitor = await customer()
    const conversationId = await messengerConversation(visitor.id)
    const [status] = await testDb.select({ id: ticketStatuses.id }).from(ticketStatuses).limit(1)
    const [ticket] = await testDb
      .insert(tickets)
      .values({
        type: 'customer',
        title: 'Printer on fire',
        statusId: status.id,
        requesterPrincipalId: visitor.id,
      })
      .returning({ id: tickets.id })
    await testDb
      .insert(ticketConversations)
      .values({ ticketId: ticket.id, conversationId, ticketType: 'customer' })
    await testDb
      .insert(ticketSubscriptions)
      .values({ ticketId: ticket.id, principalId: visitor.id, reason: 'requester' })

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId: visitor.id,
      content: 'We sent a new printer',
      agentName: 'Priya',
      channel: 'messenger',
    })

    await vi.waitFor(async () =>
      expect(await logOf(visitor.email)).toEqual(SENT('support.team_reply'))
    )
  })

  it('still sends a reply to a person added to the thread', async () => {
    const visitor = await customer()
    const participant = await customer()
    const conversationId = await messengerConversation(visitor.id)
    await testDb.insert(conversationParticipants).values({
      conversationId,
      principalId: participant.id,
      addedByPrincipalId: visitor.id,
    })

    await notifyAgentReply({
      conversationId,
      visitorPrincipalId: visitor.id,
      content: 'Looping you both in',
      agentName: 'Priya',
      channel: 'messenger',
    })

    await vi.waitFor(async () =>
      expect(await logOf(participant.email)).toEqual(SENT('support.team_reply'))
    )
    // The primary visitor's copy is the ordinary offline cover, and stays off.
    expect(await logOf(visitor.email)).toEqual([
      { status: 'skipped', error: 'workspace_off', purpose: 'support.offline_reply' },
    ])
  })
})
