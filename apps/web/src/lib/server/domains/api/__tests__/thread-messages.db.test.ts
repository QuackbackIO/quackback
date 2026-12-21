import { beforeEach, afterEach, afterAll, describe, it, expect, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationMessages,
  conversations,
  principal,
  user,
  eq,
  ticketStatuses,
  tickets,
  ticketConversations,
} from '@/lib/server/db'
import { requestAs } from './route-fixture'
import { personalContext } from './personal-context'
import { Route as messages } from '@/routes/api/v1/messages/$messageId'
import { Route as flag } from '@/routes/api/v1/messages/$messageId.saved'
import { Route as react } from '@/routes/api/v1/messages/$messageId.reaction'
import { Route as unreact } from '@/routes/api/v1/messages/$messageId.reaction.remove'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/realtime/conversation-channels')
vi.mock('../../conversation/conversation.webhooks')

const fixture = await createDbTestFixture()
const view = [P.CONVERSATION_VIEW, P.CONVERSATION_VIEW_ALL] as const
const member = personalContext(
  ['write:chat', 'write:account'],
  ...view,
  P.CONVERSATION_NOTE,
  P.CONVERSATION_REPLY
)
const conversationId = createId('conversation')
const messageId = createId('conversation_message')
const entry = { params: { messageId }, path: 'messages/' + messageId }
const get = (auth = member, query = '') =>
  requestAs(messages, auth, { ...entry, path: entry.path + query })
const reaction = {
  ...entry,
  method: 'POST',
  body: { emoji: '👍' },
  path: entry.path + '/reaction',
} as const
const save = { ...entry, method: 'PUT', path: entry.path + '/saved' } as const

describe.skipIf(!fixture.available)('message API and personal actions in a workspace', () => {
  beforeEach(async () => {
    await fixture.begin()
    const userId = createId('user')
    await testDb.insert(user).values({ id: userId, name: 'Example' })
    await testDb.insert(principal).values({
      id: member.scopePrincipalId!,
      userId,
      role: 'member',
      type: 'user',
      createdAt: new Date(),
    })
    await testDb.insert(principal).values({
      id: member.principalId,
      type: 'service',
      displayName: 'CLI key',
      createdAt: new Date(),
    })
    await testDb.insert(conversations).values({
      id: conversationId,
      visitorPrincipalId: member.scopePrincipalId!,
      channel: 'messenger',
    })
    await testDb.insert(conversationMessages).values({
      id: messageId,
      conversationId,
      content: 'Question',
      senderType: 'visitor',
      principalId: member.scopePrincipalId!,
      createdAt: new Date(),
    })
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it('filters internal notes, old assignment notices and deleted messages for single-message reads', async () => {
    const row = eq(conversationMessages.id, messageId)
    expect(await (await get()).json()).toMatchObject({
      data: { id: messageId, conversationId, ticketId: null, content: 'Question' },
    })
    await testDb.update(conversationMessages).set({ isInternal: true }).where(row)
    expect((await get()).status).toBe(404)
    expect((await get(member, '?includeInternal=false')).status).toBe(404)
    expect((await get(member, '?includeInternal=1')).status).toBe(400)
    const internal = await get(member, '?includeInternal=true')
    expect(await internal.json()).toMatchObject({ data: { id: messageId, isInternal: true } })
    await testDb
      .update(conversationMessages)
      .set({
        isInternal: false,
        senderType: 'system',
        content: 'Conversation assigned to the Support team',
      })
      .where(row)
    expect((await get()).status).toBe(404)
    await testDb.update(conversationMessages).set({ deletedAt: new Date() }).where(row)
    expect((await get(member, '?includeInternal=true')).status).toBe(404)
  })

  it('does not disclose a conversation ID when only the paired customer ticket is visible', async () => {
    const ticketsOnly = personalContext(['read:chat'], P.TICKET_VIEW, P.TICKET_VIEW_ALL)
    expect((await get(ticketsOnly)).status).toBe(404)
    const statusId = createId('ticket_status')
    const ticketId = createId('ticket')
    await testDb
      .insert(ticketStatuses)
      .values({ id: statusId, name: 'New', slug: 'status_' + statusId.slice(-12) })
    await testDb
      .insert(tickets)
      .values({ id: ticketId, statusId, title: 'Example', type: 'customer' })
    await testDb
      .insert(ticketConversations)
      .values({ ticketId, conversationId, ticketType: 'customer' })
    expect(await (await get(ticketsOnly)).json()).toMatchObject({
      data: { id: messageId, conversationId: null, ticketId: null, content: 'Question' },
    })
    const unscoped = personalContext(['read:feedback'], ...view)
    expect((await get(unscoped)).status).toBe(403)
  })

  it('associates reactions and saved messages with the teammate and hides personal state without read:account', async () => {
    expect((await requestAs(flag, member, save)).status).toBe(200)
    expect((await requestAs(react, member, reaction)).status).toBe(200)
    const withAccount: typeof member = {
      ...member,
      apiKey: { ...member.apiKey, scopes: ['read:chat', 'read:account'] },
    }
    expect(await (await get(withAccount)).json()).toMatchObject({
      data: {
        flaggedAt: expect.any(String),
        reactions: [{ emoji: '👍', count: 1, hasReacted: true }],
      },
    })
    const chatOnly: typeof member = {
      ...member,
      apiKey: { ...member.apiKey, scopes: ['read:chat'] },
    }
    expect(await (await get(chatOnly)).json()).toMatchObject({
      data: { flaggedAt: null, reactions: [{ emoji: '👍', count: 1, hasReacted: null }] },
    })
    const other = personalContext(['read:chat', 'read:account'], ...view)
    expect(await (await get(other)).json()).toMatchObject({
      data: { flaggedAt: null, reactions: [{ emoji: '👍', count: 1, hasReacted: false }] },
    })
    expect((await requestAs(flag, member, { ...save, method: 'DELETE' })).status).toBe(200)
    expect(
      (await requestAs(unreact, member, { ...reaction, path: reaction.path + '/remove' })).status
    ).toBe(200)
    expect(await (await get()).json()).toMatchObject({ data: { flaggedAt: null, reactions: [] } })
  })

  it('can edit and delete the key owner’s dashboard reply only with both write grants', async () => {
    await testDb
      .update(conversationMessages)
      .set({ senderType: 'agent' })
      .where(eq(conversationMessages.id, messageId))
    const patch = { ...entry, method: 'PATCH', body: { content: 'Changed' } } as const
    const remove = { ...entry, method: 'DELETE' } as const
    const denied: (typeof member)[] = [
      personalContext(['write:account', 'write:chat'], ...view, P.CONVERSATION_REPLY),
      { ...member, apiKey: { ...member.apiKey, scopes: ['write:chat'] } },
      { ...member, apiKey: { ...member.apiKey, scopes: ['read:chat', 'write:account'] } },
    ]
    for (const caller of denied) {
      expect((await requestAs(messages, caller, patch)).status).toBe(403)
      expect((await requestAs(messages, caller, remove)).status).toBe(403)
    }
    expect(await (await get()).json()).toMatchObject({
      data: { id: messageId, content: 'Question' },
    })
    expect((await requestAs(messages, member, patch)).status).toBe(200)
    expect(await (await get()).json()).toMatchObject({
      data: { id: messageId, content: 'Changed' },
    })
    expect((await requestAs(messages, member, remove)).status).toBe(200)
    expect((await get()).status).toBe(404)
    const [deleted] = await testDb
      .select({ by: conversationMessages.deletedByPrincipalId })
      .from(conversationMessages)
      .where(eq(conversationMessages.id, messageId))
    expect(deleted?.by).toBe(member.principalId)
  })

  it('requires both scopes, note and reply access for personal message actions', async () => {
    for (const denied of [
      personalContext(['write:chat'], ...view, P.CONVERSATION_REPLY, P.CONVERSATION_NOTE),
      personalContext(
        ['write:account', 'read:chat'],
        ...view,
        P.CONVERSATION_REPLY,
        P.CONVERSATION_NOTE
      ),
      personalContext(['write:chat', 'write:account'], ...view, P.CONVERSATION_REPLY),
      personalContext(['write:chat', 'write:account'], ...view, P.CONVERSATION_NOTE),
    ]) {
      expect((await requestAs(flag, denied, save)).status).toBe(403)
      expect((await requestAs(react, denied, reaction)).status).toBe(403)
    }
    expect((await requestAs(react, member, { ...reaction, body: { emoji: 'x' } })).status).toBe(400)
  })
})
