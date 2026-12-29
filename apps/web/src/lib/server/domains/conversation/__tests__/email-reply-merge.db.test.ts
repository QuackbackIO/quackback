import { createHmac, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId, toUuid } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import {
  makeWorkspaceDescriptor,
  makeWorkspaceSecrets,
} from '@/lib/server/__tests__/workspace-scope'
import {
  createWorkspaceScope,
  runWithWorkspaceScope,
} from '@/lib/server/workspaces/workspace-context'
import {
  conversationMessages,
  conversations,
  emailLog,
  eq,
  files,
  principal,
  settings,
  sql,
  ticketConversations,
  ticketStatuses,
  tickets,
  user,
} from '@/lib/server/db'
import { mergeAnonymousToIdentified } from '@/lib/server/auth/merge-anonymous'
import { mergeLeadIntoUser } from '../../users/user.merge'
import { REPOINT_STEPS } from '../../principals/principal-repoint'
import { MAX_EMAIL_MESSAGE_LENGTH } from '@/lib/shared/conversation/types'
import { FULL_EMAIL_TEXT_FILE_NAME } from '../conversation.email-body'
import { inboundReplyToAddress, inboundTicketReplyToAddress } from '../conversation.email-channel'
import type { ParsedInboundEmail } from '../conversation.email-inbound'
import { ingestInboundEmail, ingestParsedEmail } from '../conversation.email-inbound.service'
import { assertConversationSendRate } from '../conversation.ratelimit'
import { handleCloudflareInboundEmail } from '../email-cloudflare-handler'

process.env.BASE_URL = 'https://quackback.test'
process.env.SECRET_KEY ||= 'x'.repeat(32)
process.env.EMAIL_INBOUND_DOMAIN = 'mail.example.test'
process.env.EMAIL_INBOUND_SIGNING_SECRET = 'whsec_dGVzdHNlY3JldA=='
process.env.INBOUND_HMAC_SECRET = 'test-inbound-secret'

// Pause just before the write checks the uploaded files, on either route.
const beforeWrite = vi.hoisted(() => vi.fn<() => Promise<void>>())
vi.mock('../../files/files.service', async (orig) => {
  const service = await orig<typeof import('../../files/files.service')>()
  return {
    ...service,
    resolveAttachments: async (...args: Parameters<typeof service.resolveAttachments>) => {
      await beforeWrite()
      return service.resolveAttachments(...args)
    },
  }
})

const uploads = vi.hoisted(() => new Map<string, Uint8Array>())
vi.mock('@/lib/server/storage/s3', async (orig) => ({
  ...(await orig<typeof import('@/lib/server/storage/s3')>()),
  isS3Usable: () => true,
  uploadObject: async (key: string, bytes: Uint8Array) => {
    uploads.set(key, bytes)
  },
  getPublicUrlOrNull: (key: string) => (key ? `https://quackback.test/api/storage/${key}` : null),
}))
vi.mock('../../settings/settings.support', () => ({ isConversationsEnabled: async () => true }))
vi.mock('@/lib/server/jobs/job-queue', () => ({ enqueueJob: vi.fn() }))
vi.mock('../conversation.notify', () => ({ notifyVisitorMessage: vi.fn() }))
vi.mock('../conversation.webhooks', () => ({
  recordVisitorEvents: async () => ({ deferred: true }),
}))
vi.mock('../../tickets/ticket.webhooks', () => ({ emitTicketReplied: vi.fn() }))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationMessage: vi.fn(),
  publishTicketEvent: vi.fn(),
}))
vi.mock('../conversation.query', async (orig) => ({
  ...(await orig<typeof import('../conversation.query')>()),
  conversationToDTO: (row: { id: string }) => ({ id: row.id }),
}))

// Separate workspace connections see each other's commits. A third connection
// holds the chat only while we line up the two writers.
const schema = 'email_merge_' + randomUUID().replaceAll('-', '')
const workspace = makeWorkspaceDescriptor('mail-test')
const secrets = makeWorkspaceSecrets(workspace.workspaceKey)
const connect = () =>
  postgres(requireTestDatabaseUrl(), {
    max: 1,
    prepare: false,
    onnotice: () => {},
    // The race needs visible commits, but the disposable rows need no disk flush.
    connection: { search_path: schema, application_name: schema, synchronous_commit: 'off' },
  })
const control = connect()
const db = createDbFromSql(control)
const chatLocks: unknown[] = []
function connection() {
  const sql = connect()
  const db = createDbFromSql(sql, {
    logger: {
      logQuery(query, params) {
        if (/^select .*from "conversations" .*for (no key )?update/i.test(query))
          chatLocks.push(params[0])
      },
    },
  })
  const scope = createWorkspaceScope({ workspace, secrets, sql, db, origin: 'test' })
  return { sql, run: <T>(fn: () => T) => runWithWorkspaceScope(scope, fn) }
}
const inbound = connection()
const merging = connection()
const statusId = createId('ticket_status')

beforeAll(async () => {
  await control.begin(async (tx) => {
    await tx`create schema ${tx(schema)}`
    for (const table of new Set([
      'user',
      'api_keys',
      'kv_store',
      'settings',
      'rate_bucket',
      'ticket_statuses',
      'ticket_conversations',
      'ticket_subscriptions',
      'conversation_outbound_emails',
      ...REPOINT_STEPS.map((step) => step.table),
    ])) {
      await tx`create table ${tx(table)} (like public.${tx(table)} including all)`
    }
    // LIKE leaves out the foreign keys that matter during a merge.
    await tx`alter table conversations add foreign key (visitor_principal_id) references principal (id) on delete restrict`
    await tx`alter table conversation_messages add foreign key (principal_id) references principal (id) on delete restrict`
    await tx`alter table files add foreign key (uploaded_by_id) references principal (id) on delete set null`
  })
  await Promise.all([inbound.sql`select 1`, merging.sql`select 1`])
  await db.insert(settings).values({ name: 'Test', slug: 'mail-test', createdAt: new Date() })
  await db.insert(ticketStatuses).values({
    id: statusId,
    name: 'Open',
    slug: 'open',
    publicStage: 'received',
    isDefault: true,
  })
}, 60_000)

afterAll(async () => {
  try {
    await control`drop schema if exists ${control(schema)} cascade`
  } finally {
    await Promise.all([control.end(), inbound.sql.end(), merging.sql.end()])
  }
}, 60_000)
beforeEach(() => {
  chatLocks.length = 0
  beforeWrite.mockReset()
  uploads.clear()
})

type Merge = 'sign-in' | 'admin'
type Path = 'conversation' | 'paired ticket' | 'ticket'

async function thread(path: Path, kind: Merge = 'sign-in') {
  const anonUserId = createId('user')
  const userId = createId('user')
  const sender = createId('principal')
  const survivor = createId('principal')
  const email = `${userId}@example.test`
  await db.insert(user).values([
    { id: anonUserId, name: 'Visitor', email: `${anonUserId}@example.test`, isAnonymous: true },
    { id: userId, name: 'Pat', email },
  ])
  await db.insert(principal).values([
    {
      id: sender,
      userId: anonUserId,
      role: 'user',
      type: 'anonymous',
      contactEmail: email,
      createdAt: new Date(),
    },
    { id: survivor, userId, role: 'user', type: 'user', createdAt: new Date() },
  ])
  const conversationId = createId('conversation')
  const ticketId = createId('ticket')
  if (path !== 'ticket') {
    await db
      .insert(conversations)
      .values({ id: conversationId, visitorPrincipalId: sender, channel: 'email' })
  }
  if (path !== 'conversation') {
    await db
      .insert(tickets)
      .values({ id: ticketId, title: 'Export', statusId, requesterPrincipalId: sender })
    if (path === 'paired ticket') {
      await db
        .insert(ticketConversations)
        .values({ ticketId, conversationId, ticketType: 'customer' })
    }
  }
  const slug = workspace.email.mailSlug
  const address =
    path === 'conversation'
      ? inboundReplyToAddress(conversationId, slug)!
      : inboundTicketReplyToAddress(ticketId, slug)!
  const mail: ParsedInboundEmail = {
    toAddresses: [address],
    ccAddresses: [],
    replyToAddresses: [],
    from: email,
    subject: 'Re: Export',
    text: 'A reply',
    messageId: `<${randomUUID()}@example.test>`,
    emailId: null,
    inReplyTo: null,
    references: [],
    autoSubmitted: null,
    autoResponseSuppress: null,
    precedence: null,
    hasListHeaders: false,
    authenticationResults: null,
    attachments: [
      {
        bytes: Buffer.from('A note'),
        contentType: 'text/plain',
        filename: 'notes.txt',
        contentId: null,
        disposition: 'attachment',
      },
    ],
  }
  const deliver = () => inbound.run(() => ingestParsedEmail(structuredClone(mail)))
  const merge = () =>
    merging.run(async () => {
      if (kind === 'admin') return mergeLeadIntoUser(sender, survivor)
      expect(
        await mergeAnonymousToIdentified({
          anonPrincipalId: sender,
          targetPrincipalId: survivor,
          anonUserId,
          anonDisplayName: 'Visitor',
          targetDisplayName: 'Pat',
        })
      ).toBe(true)
    })
  const messages = () =>
    db
      .select()
      .from(conversationMessages)
      .where(
        path === 'ticket'
          ? eq(conversationMessages.ticketId, ticketId)
          : eq(conversationMessages.conversationId, conversationId)
      )
  const expected =
    path === 'conversation'
      ? { status: 'ingested', conversationId }
      : { status: 'ingested_ticket', ticketId }
  return {
    survivor,
    userId,
    conversationId,
    ticketId,
    mail,
    deliver,
    merge,
    messages,
    expected,
  }
}

type Thread = Awaited<ReturnType<typeof thread>>

async function expectRejection(mail: ParsedInboundEmail, error: string) {
  await vi.waitFor(async () => {
    const rows = await db.select().from(emailLog).where(eq(emailLog.messageId, mail.messageId!))
    expect(rows).toMatchObject([
      {
        direction: 'inbound',
        emailType: 'rejected',
        status: 'rejected',
        address: mail.from,
        error,
      },
    ])
  })
}

async function queuedReply(
  { conversationId, ticketId, merge, deliver }: Thread,
  hold: 'chat' | 'ticket' = 'chat'
) {
  let moving: Promise<void> | undefined
  let delivery: ReturnType<typeof deliver> | undefined
  try {
    await db.transaction(async (tx) => {
      // Holding the ticket stops the merge after it has moved the chat and files.
      if (hold === 'ticket')
        await tx.select().from(tickets).where(eq(tickets.id, ticketId)).for('update')
      else
        await tx
          .select()
          .from(conversations)
          .where(eq(conversations.id, conversationId))
          .for('update')
      const waitForWriters = (count: number) =>
        vi.waitFor(
          async () => {
            const [row] = await tx.execute<{ waiting: number }>(sql`
              select count(distinct pid)::int as waiting
              from pg_locks join pg_stat_activity using(pid)
              where application_name = ${schema} and not granted and locktype <> 'advisory'
            `)
            expect(row?.waiting).toBe(count)
          },
          { interval: 25, timeout: 10000 }
        )
      const startMerge = async () => {
        moving = merge()
        await waitForWriters(1)
      }
      if (hold === 'ticket') await startMerge()
      else beforeWrite.mockImplementationOnce(startMerge)
      delivery = deliver()
      await waitForWriters(2)
    })
  } finally {
    await Promise.all([moving, delivery])
  }
  return delivery
}

for (const path of ['conversation', 'paired ticket'] as const) {
  describe(path, () => {
    for (const kind of ['sign-in', 'admin'] as const) {
      for (const timing of ['queued behind', 'checked before'] as const) {
        it(`delivers once with its files when ${timing} the ${kind} merge`, async () => {
          const t = await thread(path, kind)
          t.mail.text = 'Words '.repeat(Math.ceil(MAX_EMAIL_MESSAGE_LENGTH / 6) + 10).trim()
          if (timing === 'checked before') beforeWrite.mockImplementationOnce(t.merge)
          const result = timing === 'queued behind' ? await queuedReply(t) : await t.deliver()
          expect(result).toEqual(t.expected)
          // A moved attachment can refuse the first send before it takes a lock.
          expect(chatLocks.filter((id) => id === toUuid(t.conversationId))).toHaveLength(
            timing === 'queued behind' ? 2 : 1
          )
          expect(await t.deliver()).toEqual({ status: 'duplicate' })
          const messages = await t.messages()
          expect(messages).toMatchObject([
            {
              principalId: t.survivor,
              senderType: 'visitor',
              attachments: [{ name: 'notes.txt' }, { name: FULL_EMAIL_TEXT_FILE_NAME }],
            },
          ])
          const saved = await db.select().from(files).where(eq(files.uploadedById, t.survivor))
          expect(saved.map((file) => file.messageId)).toEqual([messages[0]!.id, messages[0]!.id])
          expect(uploads.size).toBe(2)
          for (const file of saved) {
            expect(Buffer.from(uploads.get(file.storageKey)!).toString()).toBe(
              file.name === 'notes.txt' ? 'A note' : t.mail.text
            )
          }
        })
      }
    }

    it('checks the block on the surviving account', async () => {
      const t = await thread(path)
      await db.update(principal).set({ blockedAt: new Date() }).where(eq(principal.id, t.survivor))
      beforeWrite.mockImplementationOnce(t.merge)
      expect(await t.deliver()).toEqual({ status: 'suppressed' })
      expect(await t.messages()).toEqual([])
    })

    it('reopens a closed chat like any other email reply', async () => {
      const t = await thread(path, 'admin')
      beforeWrite.mockImplementationOnce(async () => {
        await t.merge()
        await db
          .update(conversations)
          .set({ status: 'closed' })
          .where(eq(conversations.id, t.conversationId))
      })
      expect(await t.deliver()).toEqual(t.expected)
      expect(await t.messages()).toMatchObject([{ principalId: t.survivor }])
      const [chat] = await db
        .select({ status: conversations.status })
        .from(conversations)
        .where(eq(conversations.id, t.conversationId))
      expect(chat!.status).toBe('open')
    })

    it('checks the rate limit on the surviving account', async () => {
      const t = await thread(path)
      for (let i = 0; i < 20; i++) await inbound.run(() => assertConversationSendRate(t.survivor))
      beforeWrite.mockImplementationOnce(t.merge)
      expect(await t.deliver()).toEqual({ status: 'rate_limited' })
      expect(await t.messages()).toEqual([])
      await expectRejection(t.mail, 'rate_limited')
    })

    it('checks the address again after the merge', async () => {
      const t = await thread(path, 'admin')
      beforeWrite.mockImplementationOnce(async () => {
        await t.merge()
        await db.update(principal).set({ contactEmail: null }).where(eq(principal.id, t.survivor))
        await db
          .update(user)
          .set({ email: `${randomUUID()}@example.test` })
          .where(eq(user.id, t.userId))
      })
      expect(await t.deliver()).toEqual({ status: 'from_mismatch' })
      expect(await t.messages()).toEqual([])
      await expectRejection(t.mail, 'from_mismatch')
    })
  })
}

it('logs a reply whose conversation disappeared during the merge as rejected', async () => {
  const t = await thread('conversation')
  beforeWrite.mockImplementationOnce(async () => {
    await t.merge()
    await db.delete(conversations).where(eq(conversations.id, t.conversationId))
  })
  expect(await t.deliver()).toEqual({ status: 'no_conversation' })
  await expectRejection(t.mail, 'no_conversation')
})

it.each(['Cloudflare', 'Resend'])('acks and logs a dropped %s retry once', async (route) => {
  const t = await thread('conversation')
  const { from, toAddresses: to, messageId, text } = t.mail
  await db.update(principal).set({ blockedAt: new Date() }).where(eq(principal.id, t.survivor))
  beforeWrite.mockImplementationOnce(t.merge)
  if (route === 'Cloudflare') {
    const body = `From: ${from}\r\nMessage-ID: ${messageId}\r\n\r\n${text}`
    const timestamp = String(Math.floor(Date.now() / 1000))
    const slug = workspace.email.mailSlug!
    const request = new Request('https://quackback.test/api/chat/email/inbound', {
      method: 'POST',
      headers: {
        'content-type': 'message/rfc822',
        'x-qb-envelope-to': to[0]!,
        'x-qb-mail-slug': slug,
        'x-qb-timestamp': timestamp,
        'x-qb-signature': createHmac('sha256', process.env.INBOUND_HMAC_SECRET!)
          .update(`${timestamp}.${slug}.${body}`)
          .digest('hex'),
      },
      body,
    })
    const response = await inbound.run(() => handleCloudflareInboundEmail(request))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'suppressed' })
  } else {
    const result = await inbound.run(() =>
      ingestInboundEmail({ data: { from, to, message_id: messageId, text } })
    )
    expect(result).toEqual({ status: 'suppressed' })
  }
  expect(await t.messages()).toEqual([])
  await expectRejection(t.mail, 'suppressed')
})

it('keeps a file uploaded while the merge is already moving the ticket', async () => {
  const t = await thread('paired ticket')
  expect(await queuedReply(t, 'ticket')).toEqual(t.expected)
  expect(await t.deliver()).toEqual({ status: 'duplicate' })
  const messages = await t.messages()
  expect(messages).toMatchObject([
    { principalId: t.survivor, attachments: [{ name: 'notes.txt' }] },
  ])
  expect(await db.select().from(files).where(eq(files.uploadedById, t.survivor))).toMatchObject([
    { messageId: messages[0]!.id },
  ])
  expect(uploads.size).toBe(1)
})

it('checks for a duplicate that arrived during the merge', async () => {
  const t = await thread('conversation')
  t.mail.attachments = []
  beforeWrite.mockImplementationOnce(async () => {
    await t.merge()
    expect(await t.deliver()).toEqual(t.expected)
  })
  expect(await t.deliver()).toEqual({ status: 'duplicate' })
  expect(await t.messages()).toMatchObject([{ principalId: t.survivor, content: 'A reply' }])
})

it('does not retry a refusal if the original sender still exists', async () => {
  const t = await thread('conversation')
  t.mail.attachments = []
  beforeWrite.mockImplementationOnce(async () => {
    await db
      .update(conversations)
      .set({ visitorPrincipalId: t.survivor })
      .where(eq(conversations.id, t.conversationId))
  })
  expect(await t.deliver()).toEqual({ status: 'unstorable', reason: 'CONVERSATION_NOT_FOUND' })
  expect(await t.messages()).toEqual([])
})

it('stops after a second refusal', async () => {
  const t = await thread('conversation')
  t.mail.attachments = []
  const next = createId('principal')
  await db.insert(principal).values({
    id: next,
    type: 'anonymous',
    role: 'user',
    contactEmail: t.mail.from,
    createdAt: new Date(),
  })
  beforeWrite.mockImplementationOnce(t.merge)
  beforeWrite.mockImplementationOnce(async () => {
    await db
      .update(conversations)
      .set({ visitorPrincipalId: next })
      .where(eq(conversations.id, t.conversationId))
    await db.delete(principal).where(eq(principal.id, t.survivor))
  })
  expect(await t.deliver()).toEqual({ status: 'unstorable', reason: 'CONVERSATION_NOT_FOUND' })
  expect(
    await db.query.conversations.findFirst({ where: eq(conversations.id, t.conversationId) })
  ).toMatchObject({ visitorPrincipalId: next })
  expect(await t.messages()).toEqual([])
})

it('lets the provider retry a database failure on a ticket without a chat', async () => {
  const t = await thread('ticket')
  t.mail.attachments = []
  beforeWrite.mockImplementationOnce(t.merge)
  await expect(t.deliver()).rejects.toMatchObject({ cause: { code: '23503' } })
  expect(await t.messages()).toEqual([])
  expect(await t.deliver()).toEqual(t.expected)
  expect(await t.deliver()).toEqual({ status: 'duplicate' })
  expect(await t.messages()).toMatchObject([{ principalId: t.survivor, content: 'A reply' }])
})
