import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import { ALL_PERMISSIONS, PERMISSIONS } from '@/lib/shared/permissions'
import type { ApiAuthContext } from '../auth'
import { personalContext } from './personal-context'
import { requestAs } from './route-fixture'

vi.stubEnv('BASE_URL', 'https://workspace.example.test')
// Separate connections must see committed receipts and race for the same claim.
const schema = 'reply_' + randomUUID().replaceAll('-', '')
const pool = postgres(requireTestDatabaseUrl(), {
  max: 6,
  prepare: false,
  onnotice: () => {},
  connection: { search_path: schema },
})
const db = createDbFromSql(pool)
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db,
}))
vi.mock('@/lib/server/realtime/conversation-channels')
vi.mock('../../settings/settings.helpers', async (original) => ({
  ...(await original<typeof import('../../settings/settings.helpers')>()),
  findSettingsCached: async () => db.query.settings.findFirst(),
}))
vi.mock('@/lib/server/events/hook-context', () => ({
  buildHookContext: async () => ({
    workspaceName: 'Test',
    portalBaseUrl: 'https://workspace.example.test',
    logoUrl: null,
  }),
}))
vi.mock('@/lib/server/domains/settings/settings.support', () => ({
  isPortalSupportEnabled: async () => false,
}))
vi.mock('../../settings/settings.service', () => ({
  getLanguageConfig: async () => ({ mainLanguage: 'en' }),
}))
vi.mock('@quackback/email', async (original) => ({
  ...(await original<typeof import('@quackback/email')>()),
  sendConversationMessageEmail: async () => ({
    sent: true,
    messageId: randomUUID() + '@example.test',
  }),
}))

const {
  conversationMessages,
  conversations,
  conversationOutboundEmails,
  eq,
  files,
  principal,
  settings,
  tickets,
  ticketConversations,
  ticketStatuses,
  ticketSubscriptions,
} = await import('@/lib/server/db')
const { Route: conversationReply } =
  await import('@/routes/api/v1/conversations/$conversationId.reply')
const { Route: ticketReply } = await import('@/routes/api/v1/tickets/$ticketId.reply')
const notify = vi.spyOn(await import('../../conversation/conversation.notify'), 'notifyAgentReply')
const replied = vi.spyOn(await import('../../tickets/ticket.webhooks'), 'emitTicketReplied')

function workspaceKey(): ApiAuthContext {
  const key = personalContext(['write:chat'], ...ALL_PERMISSIONS)
  return {
    ...key,
    scopePrincipalId: undefined,
    apiKey: { ...key.apiKey, kind: 'workspace', createdById: null },
  }
}
const first = workspaceKey()
const second = workspaceKey()
const personal = personalContext(['write:chat'], ...ALL_PERMISSIONS)
const visitor = createId('principal')
const statusId = createId('ticket_status')

beforeAll(async () => {
  await pool.begin(async (tx) => {
    await tx`create schema ${pool(schema)}`
    for (const table of [
      'settings',
      'principal',
      'user',
      'conversations',
      'conversation_messages',
      'tickets',
      'ticket_statuses',
      'ticket_conversations',
      'ticket_subscriptions',
      'notification_preferences',
      'events',
      'audit_log',
      'job_queue',
      'kv_store',
      'files',
      'conversation_outbound_emails',
      'conversation_message_reactions',
      'conversation_message_flags',
      'conversation_participants',
      'conversation_tags',
      'conversation_tag_assignments',
      'api_keys',
      'email_senders',
      'channel_accounts',
      'channel_identities',
      'team_members',
    ]) {
      await tx`create table ${pool(table)} (like public.${pool(table)} including all)`
    }
  })
  await db.insert(settings).values({ name: 'Test', slug: 'test', createdAt: new Date() })
  await db.insert(ticketStatuses).values({ id: statusId, name: 'Open', slug: 'open' })
  await db
    .insert(principal)
    .values({ id: visitor, type: 'anonymous', role: 'user', createdAt: new Date() })
  for (const key of [first, second, personal]) {
    await db.insert(principal).values({
      id: key.principalId,
      type: 'service',
      role: 'admin',
      serviceMetadata: { kind: 'api_key', apiKeyId: key.apiKey.id },
      displayName: 'Test key',
      createdAt: new Date(),
    })
  }
}, 60_000)
afterAll(async () => {
  try {
    await pool`drop schema if exists ${pool(schema)} cascade`
  } finally {
    await pool.end()
    vi.unstubAllEnvs()
  }
}, 60_000)

// Both sends launch work after commit. Drain it before counting persisted effects.
async function delivered() {
  await Promise.all([...notify.mock.results, ...replied.mock.results].map((result) => result.value))
}

afterEach(async () => {
  await delivered()
  vi.clearAllMocks()
})

async function thread(kind: 'tickets' | 'conversations', email = false) {
  const conversationId = createId('conversation')
  const ticketId = createId('ticket')
  await db.insert(conversations).values({
    id: conversationId,
    channel: 'email',
    visitorPrincipalId: visitor,
    visitorEmail: email ? 'visitor@example.test' : null,
  })
  if (kind === 'tickets') {
    await db
      .insert(tickets)
      .values({ id: ticketId, statusId, title: 'Question', requesterPrincipalId: visitor })
    await db
      .insert(ticketConversations)
      .values({ ticketId, conversationId, ticketType: 'customer' })
    await db
      .insert(ticketSubscriptions)
      .values({ ticketId, principalId: visitor, reason: 'requester' })
  }
  const id = kind === 'tickets' ? ticketId : conversationId
  function post(key?: string, auth = first, content = 'Ready', fileId?: string) {
    return requestAs(kind === 'tickets' ? ticketReply : conversationReply, auth, {
      path: `${kind}/${id}/reply`,
      params: kind === 'tickets' ? { ticketId } : { conversationId },
      method: 'POST',
      headers: key === undefined ? {} : { 'Idempotency-Key': key },
      body: { content, attachments: fileId ? [{ fileId }] : undefined },
    })
  }
  async function send(...args: Parameters<typeof post>) {
    const response = await post(...args)
    const body: unknown = await response.json()
    expect(response.status, JSON.stringify(body)).toBe(201)
    expect(body).toMatchObject({ data: { id: expect.stringMatching(/^conversation_msg_/) } })
    return body as { data: { id: string } }
  }
  const messages = () =>
    db
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, conversationId))
  return { send, post, messages, conversationId, ticketId }
}

describe.each(['tickets', 'conversations'] as const)('POST /%s/{id}/reply', (kind) => {
  it(
    'returns the committed reply with one outbound email and one set of dispatch jobs',
    { timeout: 30_000 },
    async () => {
      const { send, messages, conversationId, ticketId } = await thread(kind, true)
      const key = 'Az0._:-'.padEnd(128, '9')
      const original = await send(key)
      await delivered()
      const retry = await send(key)
      await delivered()
      expect(await messages()).toHaveLength(1)
      expect(retry).toEqual(original)
      const emails = await db
        .select()
        .from(conversationOutboundEmails)
        .where(eq(conversationOutboundEmails.conversationId, conversationId))
      expect(emails).toHaveLength(1)
      const jobs = await pool`
        select e.type from events e join job_queue j on j.payload->>'eventId' = e.event_id
        where j.queue = 'event-dispatch' and e.entity_id in (${conversationId}, ${ticketId})
        order by e.type
      `
      expect(jobs.map((job) => job.type)).toEqual(
        kind === 'tickets' ? ['message.created', 'ticket.replied'] : ['message.created']
      )
    }
  )

  it('returns the same message to two overlapping callers', async () => {
    const { post, messages } = await thread(kind)
    let pending: ReturnType<typeof post>[] = []
    try {
      await pool.begin(async (gate) => {
        // Hold both inserts until both callers have missed the early receipt read.
        await gate`lock table conversation_messages in share mode`
        pending = [post('x'), post('x')]
        await vi.waitFor(
          async () => {
            const blocked = await gate`
              select pid from pg_locks where relation = 'conversation_messages'::regclass
              and mode = 'RowExclusiveLock' and not granted
            `
            expect(blocked).toHaveLength(2)
          },
          { timeout: 10_000 }
        )
      })
    } finally {
      await Promise.allSettled(pending)
    }
    const [a, b] = await Promise.all(pending)
    expect([a.status, b.status]).toEqual([201, 201])
    const stored = await messages()
    expect(stored).toHaveLength(1)
    for (const response of [a, b]) {
      expect(await response.json()).toMatchObject({ data: { id: stored[0].id } })
    }
  })

  it('treats changed text and changed files as new replies', async () => {
    const { send, messages } = await thread(kind)
    const fileId = createId('file')
    await db.insert(files).values({
      id: fileId,
      storageKey: 'files/' + fileId,
      name: 'notes.txt',
      contentType: 'text/plain',
      declaredType: 'text/plain',
      family: 'text',
      size: 12,
      sha256: '0'.repeat(64),
      source: 'widget',
      uploadedById: first.principalId,
    })
    const initial = await send('edit')
    const edited = await send('edit', first, 'Done')
    const attached = await send('edit', first, 'Done', fileId)
    expect(new Set([initial.data.id, edited.data.id, attached.data.id]).size).toBe(3)
    await db.update(files).set({ deletedAt: new Date() }).where(eq(files.id, fileId))
    expect(await send('edit', first, 'Done', fileId)).toEqual(attached)
    expect(await messages()).toHaveLength(3)
  })

  it('keeps different attempts and threads separate', async () => {
    const a = await thread(kind)
    const b = await thread(kind)
    const original = await a.send('first')
    expect(await a.send('first')).toEqual(original)
    expect((await a.send('second')).data.id).not.toBe(original.data.id)
    expect((await b.send('first')).data.id).not.toBe(original.data.id)
    expect(await a.messages()).toHaveLength(2)
    expect(await b.messages()).toHaveLength(1)
  })

  it('keeps workspace principals separate', async () => {
    const { send, messages } = await thread(kind)
    const a = await send('shared', first)
    const b = await send('shared', second)
    expect(a.data.id).not.toBe(b.data.id)
    expect(await send('shared', second)).toEqual(b)
    expect((await messages()).map((row) => row.principalId)).toEqual(
      expect.arrayContaining([first.principalId, second.principalId])
    )
  })

  it('checks visibility again before returning a personal key’s receipt', async () => {
    const { send, post } = await thread(kind)
    const original = await send('access', personal)
    expect(await send('access', personal)).toEqual(original)
    const permissions = new Set([PERMISSIONS.CONVERSATION_REPLY, PERMISSIONS.TICKET_REPLY])
    expect((await post('access', { ...personal, permissions })).status).toBe(404)
  })

  it('refuses malformed keys before writing', async () => {
    const { post, messages } = await thread(kind)
    for (const key of ['', 'a'.repeat(129), 'bad key', 'a/b', 'é']) {
      const response = await post(key)
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({
        error: { message: expect.stringContaining('Idempotency-Key') },
      })
    }
    expect(await messages()).toHaveLength(0)
  })

  it('sends twice without a key', async () => {
    const { send, messages } = await thread(kind)
    expect((await send()).data.id).not.toBe((await send()).data.id)
    expect(await messages()).toHaveLength(2)
  })
})
