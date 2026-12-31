/**
 * A long email reply arrives whole.
 *
 * The chat composer's 4,000-character limit used to apply to a reply that
 * arrived by email too. The append threw, every front door answered that as a
 * transient failure, and the provider redelivered the same message until it
 * gave up: the team never saw the reply. A first email on a new thread had no
 * such limit, so only replies were lost.
 *
 * Real database (rolled back per test) and the real send path, because the
 * defect sat in the seam between the ingest and the message write, which a
 * double of either side cannot show.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import {
  createId,
  type ChannelAccountId,
  type ConversationId,
  type PrincipalId,
  type TicketId,
  type TicketStatusId,
  type UserId,
} from '@quackback/ids'

process.env.BASE_URL = 'https://quackback.test'
process.env.SECRET_KEY ||= 'x'.repeat(32)
process.env.EMAIL_INBOUND_DOMAIN = 'tenaevexeo.resend.app'
process.env.EMAIL_INBOUND_SIGNING_SECRET = 'whsec_dGVzdHNlY3JldA=='

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
// The emits dispatch to the bus (which needs runtime config); the write under
// test is the message row.
vi.mock('../conversation.webhooks', async (orig) => ({
  ...(await orig<typeof import('../conversation.webhooks')>()),
  emitConversationCreated: vi.fn().mockResolvedValue(undefined),
  emitMessageCreated: vi.fn().mockResolvedValue(undefined),
  emitConversationStatusChanged: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/server/domains/tickets/ticket.webhooks', async (orig) => ({
  ...(await orig<typeof import('@/lib/server/domains/tickets/ticket.webhooks')>()),
  emitTicketReplied: vi.fn().mockResolvedValue(undefined),
  emitTicketStatusChanged: vi.fn().mockResolvedValue(undefined),
}))
// A real bucket keyed on the sender would burn a shared budget across runs.
vi.mock('@/lib/server/utils/rate-bucket', () => ({
  incrementBucket: vi.fn().mockResolvedValue({ count: 1 }),
  incrementBuckets: vi.fn().mockResolvedValue([1]),
  bucketRetryAfter: vi.fn().mockResolvedValue(60),
}))
// Storage is the double: an upload is recorded, never sent anywhere.
const storage = vi.hoisted(() => ({ usable: true, failing: false, uploads: [] as Uint8Array[] }))
vi.mock('@/lib/server/storage/s3', async (orig) => ({
  ...(await orig<typeof import('@/lib/server/storage/s3')>()),
  isS3Usable: () => storage.usable,
  uploadObject: async (_key: string, bytes: Uint8Array) => {
    if (storage.failing) throw new Error('storage unreachable')
    storage.uploads.push(bytes)
  },
  getPublicUrlOrNull: (key: string) => `https://quackback.test/api/storage/${key}`,
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationMessages,
  conversations,
  principal,
  settings,
  ticketConversations,
  ticketStatuses,
  tickets,
  user,
  eq,
} from '@/lib/server/db'
import { mailSlugFor, withWorkspace } from '@/lib/server/__tests__/workspace-scope'
import type { ParsedInboundEmail } from '../conversation.email-inbound'
import { ingestParsedEmail } from '../conversation.email-inbound.service'
import { inboundReplyToAddress, inboundTicketReplyToAddress } from '../conversation.email-channel'
import { pollOnce, type ImapClient } from '../conversation.email-imap'
import {
  MAX_CONVERSATION_MESSAGE_LENGTH,
  MAX_EMAIL_MESSAGE_LENGTH,
} from '@/lib/shared/conversation/types'
import { FULL_EMAIL_TEXT_FILE_NAME, InboundEmailRefusedError } from '../conversation.email-body'
import { createEmailConversation } from '../conversation.email-cold-inbound'
import { appendInboundTicketReply } from '@/lib/server/domains/tickets/requester.service'
import { tiptapJsonToText } from '@/lib/server/markdown-tiptap'

const fixture = await createDbTestFixture()

const WORKSPACE = 'live-t1'
const SLUG = mailSlugFor(WORKSPACE)
const asWorkspace = <T>(fn: () => T): T => withWorkspace(WORKSPACE, fn)

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

/** Prose of exactly `length` characters whose last words differ from its first,
 *  so a body cut anywhere is not equal to the whole. */
function prose(length: number): string {
  let out = ''
  for (let i = 0; out.length < length; i++) out += `Sentence ${i} of my reply. `
  return out.slice(0, length - 4) + ' END'
}

async function seedCustomer(): Promise<{ id: PrincipalId; email: string }> {
  const userId = createId('user') as UserId
  const id = createId('principal') as PrincipalId
  const email = `customer-${suffix()}@acme.com`
  await testDb.insert(user).values({ id: userId, name: 'Ada', email })
  await testDb
    .insert(principal)
    .values({ id, userId, role: 'user', type: 'user', createdAt: new Date() })
  return { id, email }
}

async function seedConversation(visitorPrincipalId: PrincipalId): Promise<ConversationId> {
  const id = createId('conversation') as ConversationId
  await testDb
    .insert(conversations)
    .values({ id, visitorPrincipalId, channel: 'email', subject: 'Export' })
  return id
}

async function seedTicket(requesterPrincipalId: PrincipalId): Promise<TicketId> {
  await testDb
    .insert(settings)
    .values({ name: 'Acme', slug: `acme_${suffix()}`, createdAt: new Date() })
  await testDb
    .update(ticketStatuses)
    .set({ isDefault: false })
    .where(eq(ticketStatuses.isDefault, true))
  const statusId = createId('ticket_status') as TicketStatusId
  await testDb.insert(ticketStatuses).values({
    id: statusId,
    name: 'T-Open',
    slug: `t_open_${suffix()}`,
    category: 'open',
    publicStage: 'received',
    position: 100,
    isDefault: true,
  })
  const id = createId('ticket') as TicketId
  await testDb
    .insert(tickets)
    .values({ id, title: 'Cannot export', statusId, type: 'customer', requesterPrincipalId })
  return id
}

const email = (over: Partial<ParsedInboundEmail>): ParsedInboundEmail => ({
  toAddresses: [],
  ccAddresses: [],
  replyToAddresses: [],
  from: 'customer@acme.com',
  subject: 'Re: Export',
  text: 'Hi',
  messageId: `<${suffix()}@acme.com>`,
  emailId: null,
  inReplyTo: null,
  references: [],
  autoSubmitted: null,
  autoResponseSuppress: null,
  precedence: null,
  hasListHeaders: false,
  authenticationResults: 'mx; spf=pass; dmarc=pass (p=reject) header.from=acme.com',
  ...over,
})

const conversationReply = (
  conversationId: ConversationId,
  from: string,
  over: Partial<ParsedInboundEmail> = {}
) => email({ toAddresses: [inboundReplyToAddress(conversationId, SLUG)!], from, ...over })

const messagesOf = (conversationId: ConversationId) =>
  testDb
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, conversationId))

const ticketMessagesOf = (ticketId: TicketId) =>
  testDb.select().from(conversationMessages).where(eq(conversationMessages.ticketId, ticketId))

describe.skipIf(!fixture.available)('a long email reply (real DB, rolled back)', () => {
  beforeEach(fixture.begin)
  beforeEach(() => {
    storage.usable = true
    storage.failing = false
    storage.uploads.length = 0
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('stores a conversation reply longer than the chat limit whole', async () => {
    const customer = await seedCustomer()
    const conversationId = await seedConversation(customer.id)
    const body = prose(MAX_CONVERSATION_MESSAGE_LENGTH + 2000)

    const result = await asWorkspace(() =>
      ingestParsedEmail(conversationReply(conversationId, customer.email, { text: body }))
    )

    expect(result).toEqual({ status: 'ingested', conversationId })
    const stored = await messagesOf(conversationId)
    expect(stored.map((m) => m.content)).toEqual([body])
  })

  it('stores a ticket reply longer than the chat limit whole', async () => {
    const customer = await seedCustomer()
    const ticketId = await seedTicket(customer.id)
    const body = prose(MAX_CONVERSATION_MESSAGE_LENGTH + 2000)

    const result = await asWorkspace(() =>
      ingestParsedEmail(
        email({
          toAddresses: [inboundTicketReplyToAddress(ticketId, SLUG)!],
          from: customer.email,
          text: body,
        })
      )
    )

    expect(result).toEqual({ status: 'ingested_ticket', ticketId })
    const stored = await ticketMessagesOf(ticketId)
    expect(stored.map((m) => m.content)).toEqual([body])
  })

  it('stores a reply at the email limit whole', async () => {
    const customer = await seedCustomer()
    const conversationId = await seedConversation(customer.id)
    const body = prose(MAX_EMAIL_MESSAGE_LENGTH)

    await asWorkspace(() =>
      ingestParsedEmail(conversationReply(conversationId, customer.email, { text: body }))
    )

    const [stored] = await messagesOf(conversationId)
    expect(stored!.content).toBe(body)
    expect(stored!.metadata).not.toHaveProperty('emailBodyCut')
    expect(storage.uploads).toEqual([])
  })

  it('stores a long reply that came as both text and HTML whole, in the text and in the rich body', async () => {
    const customer = await seedCustomer()
    const conversationId = await seedConversation(customer.id)
    const lines = Array.from({ length: 2000 }, (_, i) => `Line ${i} of what I tried.`)
    expect(lines.join('\n').length).toBeGreaterThan(MAX_CONVERSATION_MESSAGE_LENGTH * 10)

    const result = await asWorkspace(() =>
      ingestParsedEmail(
        conversationReply(conversationId, customer.email, {
          text: lines.join('\n'),
          html: `<div>${lines.map((line) => `<p>${line}</p>`).join('')}</div>`,
        })
      )
    )

    expect(result).toEqual({ status: 'ingested', conversationId })
    const [stored] = await messagesOf(conversationId)
    expect(stored!.content).toBe(lines.join('\n'))
    // The inbox renders the rich body when there is one, so that is the copy a
    // teammate reads.
    const shown = tiptapJsonToText(stored!.contentJson!)
    expect(shown.split('\n').filter(Boolean)).toEqual(lines)
    expect(stored!.metadata).not.toHaveProperty('emailBodyCut')
  })

  it('stores a long reply to a ticket paired with a conversation whole', async () => {
    const customer = await seedCustomer()
    const ticketId = await seedTicket(customer.id)
    const conversationId = await seedConversation(customer.id)
    await testDb
      .insert(ticketConversations)
      .values({ ticketId, conversationId, ticketType: 'customer' })
    const body = prose(MAX_CONVERSATION_MESSAGE_LENGTH + 2000)

    const result = await asWorkspace(() =>
      ingestParsedEmail(
        email({
          toAddresses: [inboundTicketReplyToAddress(ticketId, SLUG)!],
          from: customer.email,
          text: body,
        })
      )
    )

    // The pair's reply lands on the conversation, whose send checks the length
    // a second time.
    expect(result).toEqual({ status: 'ingested_ticket', ticketId })
    expect((await messagesOf(conversationId)).map((m) => m.content)).toEqual([body])
  })

  it.each(['pass', 'none'])(
    'records the sender on a paired ticket reply only for passing authentication (DMARC %s)',
    async (verdict) => {
      const from = `visitor-${suffix()}@example.test`
      const [requester] = await testDb
        .insert(principal)
        .values({ type: 'anonymous', role: 'user', contactEmail: from, createdAt: new Date() })
        .returning()
      const ticketId = await seedTicket(requester.id)
      const conversationId = await seedConversation(requester.id)
      await testDb
        .insert(ticketConversations)
        .values({ ticketId, conversationId, ticketType: 'customer' })

      const result = await asWorkspace(() =>
        ingestParsedEmail(
          email({
            toAddresses: [inboundTicketReplyToAddress(ticketId, SLUG)!],
            from,
            authenticationResults: 'mx.test; dmarc=' + verdict,
          })
        )
      )

      expect(result).toEqual({ status: 'ingested_ticket', ticketId })
      const [reply] = await messagesOf(conversationId)
      if (verdict === 'pass') expect(reply.metadata).toHaveProperty('authenticatedSender', from)
      else expect(reply.metadata).not.toHaveProperty('authenticatedSender')
    }
  )

  describe('a body over the email limit', () => {
    const OVER = MAX_EMAIL_MESSAGE_LENGTH + 5000

    it('keeps the start in the message and the whole text as an attached file', async () => {
      const customer = await seedCustomer()
      const conversationId = await seedConversation(customer.id)
      const body = prose(OVER)
      const delivery = conversationReply(conversationId, customer.email, { text: body })

      const first = await asWorkspace(() => ingestParsedEmail(structuredClone(delivery)))
      const second = await asWorkspace(() => ingestParsedEmail(structuredClone(delivery)))

      expect(first).toEqual({ status: 'ingested', conversationId })
      expect(second).toEqual({ status: 'duplicate' })
      const stored = await messagesOf(conversationId)
      expect(stored).toHaveLength(1)
      expect(stored[0]!.content).toBe(body.slice(0, MAX_EMAIL_MESSAGE_LENGTH).trim())
      expect(stored[0]!.metadata).toMatchObject({ source: 'email', emailBodyCut: 'attached' })
      expect(stored[0]!.attachments?.map((a) => a.name)).toEqual([FULL_EMAIL_TEXT_FILE_NAME])
      // Not one character is lost: the file is the whole body.
      expect(storage.uploads.map((bytes) => Buffer.from(bytes).toString('utf8'))).toEqual([body])
    })

    it('does the same for a ticket reply', async () => {
      const customer = await seedCustomer()
      const ticketId = await seedTicket(customer.id)
      const body = prose(OVER)

      const result = await asWorkspace(() =>
        ingestParsedEmail(
          email({
            toAddresses: [inboundTicketReplyToAddress(ticketId, SLUG)!],
            from: customer.email,
            text: body,
          })
        )
      )

      expect(result).toEqual({ status: 'ingested_ticket', ticketId })
      const [stored] = await ticketMessagesOf(ticketId)
      expect(stored!.content).toHaveLength(MAX_EMAIL_MESSAGE_LENGTH)
      expect(stored!.metadata).toMatchObject({ emailBodyCut: 'attached' })
      expect(storage.uploads.map((bytes) => Buffer.from(bytes).toString('utf8'))).toEqual([body])
    })

    // Cut only once the whole text is safely in the file. A body the file
    // could not take is stored whole, as a first email always was.
    const firstEmail = (text: string) =>
      email({
        toAddresses: [`${SLUG}@tenaevexeo.resend.app`],
        from: `stranger-${suffix()}@acme.com`,
        subject: 'Logs inline',
        text,
      })
    const firstMessageOf = async (result: unknown) =>
      (await messagesOf((result as { conversationId: ConversationId }).conversationId))[0]!

    it.each([
      ['there is no file storage', () => (storage.usable = false)],
      ['the upload fails', () => (storage.failing = true)],
    ])('stores a first email whole when %s', async (_name, breakStorage) => {
      breakStorage()
      const body = prose(OVER)

      const result = await asWorkspace(() => ingestParsedEmail(firstEmail(body)))

      expect(result.status).toBe('ingested')
      const stored = await firstMessageOf(result)
      expect(stored.content).toBe(body)
      expect(stored.metadata).not.toHaveProperty('emailBodyCut')
      expect(stored.attachments).toBeNull()
    })

    it('stores a reply whole when there is no file storage', async () => {
      storage.usable = false
      const customer = await seedCustomer()
      const conversationId = await seedConversation(customer.id)
      const body = prose(OVER)

      const result = await asWorkspace(() =>
        ingestParsedEmail(conversationReply(conversationId, customer.email, { text: body }))
      )

      expect(result).toEqual({ status: 'ingested', conversationId })
      const [stored] = await messagesOf(conversationId)
      expect(stored!.content).toBe(body)
      expect(stored!.metadata).not.toHaveProperty('emailBodyCut')
    })

    it('stores a ticket reply whole when there is no file storage', async () => {
      storage.usable = false
      const customer = await seedCustomer()
      const ticketId = await seedTicket(customer.id)
      const body = prose(OVER)

      await asWorkspace(() =>
        ingestParsedEmail(
          email({
            toAddresses: [inboundTicketReplyToAddress(ticketId, SLUG)!],
            from: customer.email,
            text: body,
          })
        )
      )

      const [stored] = await ticketMessagesOf(ticketId)
      expect(stored!.content).toBe(body)
    })

    // The file policy refuses a program from an email sender, and reads these
    // opening bytes as one. The file here is text this server wrote out, so it
    // is stored as text whatever the email begins with.
    it.each([
      ['a Windows program', 'MZ'],
      ['a script', '#!/bin/sh\n'],
      ['a Linux program', '\x7fELF'],
    ])('keeps the whole text of a first email that begins like %s', async (_name, opening) => {
      const body = opening + prose(OVER)

      const result = await asWorkspace(() => ingestParsedEmail(firstEmail(body)))

      const stored = await firstMessageOf(result)
      expect(stored.metadata).toMatchObject({ emailBodyCut: 'attached' })
      expect(stored.content).toBe(body.slice(0, MAX_EMAIL_MESSAGE_LENGTH))
      expect(stored.attachments).toMatchObject([
        { name: FULL_EMAIL_TEXT_FILE_NAME, contentType: 'text/plain' },
      ])
      expect(storage.uploads.map((bytes) => Buffer.from(bytes).toString('utf8'))).toEqual([body])
    })

    it('still refuses a program the customer attached to the same email', async () => {
      const result = await asWorkspace(() =>
        ingestParsedEmail({
          ...firstEmail(prose(OVER)),
          attachments: [
            {
              bytes: Buffer.from('MZ\x90\x00 this is a program'),
              contentType: 'text/plain',
              filename: 'notes.txt',
              contentId: null,
              disposition: 'attachment',
            },
          ],
        })
      )

      const stored = await firstMessageOf(result)
      expect(stored.attachments?.map((a) => a.name)).toEqual([FULL_EMAIL_TEXT_FILE_NAME])
    })

    it('cuts a body with no file to go to only when the message index cannot hold it', async () => {
      storage.usable = false
      let body = ''
      for (let i = 0; body.length < 1_300_000; i++) body += `w${i.toString(36)}x${i} `

      const result = await asWorkspace(() => ingestParsedEmail(firstEmail(body)))

      // Stored, so the delivery is not retried; marked, so the inbox says the
      // rest is gone.
      expect(result.status).toBe('ingested')
      const stored = await firstMessageOf(result)
      expect(stored.content).toHaveLength(MAX_EMAIL_MESSAGE_LENGTH)
      expect(stored.metadata).toMatchObject({ emailBodyCut: 'dropped' })
    })

    it('retries a body the index cannot hold when the upload fails, instead of cutting it', async () => {
      storage.failing = true
      let body = ''
      for (let i = 0; body.length < 1_300_000; i++) body += `w${i.toString(36)}x${i} `

      const delivery = asWorkspace(() => ingestParsedEmail(firstEmail(body)))

      await expect(delivery).rejects.toThrow('storage unreachable')
      const stored = await testDb.select().from(conversationMessages)
      expect(stored).toHaveLength(0)
    })

    it('gives the whole text the last place in a full tray of attachments', async () => {
      const customer = await seedCustomer()
      const conversationId = await seedConversation(customer.id)
      const files = Array.from({ length: 10 }, (_, i) => ({
        bytes: Buffer.from(`%PDF-1.4\n${i} 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n`),
        contentType: 'application/pdf',
        filename: `file-${i}.pdf`,
        contentId: null,
        disposition: 'attachment' as const,
      }))

      const result = await asWorkspace(() =>
        ingestParsedEmail(
          conversationReply(conversationId, customer.email, {
            text: prose(OVER),
            attachments: files,
          })
        )
      )

      // A message holds ten attachments: an eleventh is refused by the write.
      expect(result).toEqual({ status: 'ingested', conversationId })
      const [stored] = await messagesOf(conversationId)
      expect(stored!.attachments?.map((a) => a.name)).toEqual([
        ...files.slice(0, 9).map((f) => f.filename),
        FULL_EMAIL_TEXT_FILE_NAME,
      ])
    })

    it('never cuts a character in half', async () => {
      const customer = await seedCustomer()
      const conversationId = await seedConversation(customer.id)
      // An emoji is two UTF-16 units; this one straddles the limit.
      const body = 'a'.repeat(MAX_EMAIL_MESSAGE_LENGTH - 1) + '😀 and then some more words'

      await asWorkspace(() =>
        ingestParsedEmail(conversationReply(conversationId, customer.email, { text: body }))
      )

      const [stored] = await messagesOf(conversationId)
      expect(stored!.content).toBe('a'.repeat(MAX_EMAIL_MESSAGE_LENGTH - 1))
    })

    it('stores a first email too big for the message index, which used to fail on every delivery', async () => {
      // 1.3 MB in which no word repeats: Postgres refuses a full-text vector
      // that size, and the vector is built inside the message insert.
      let body = ''
      for (let i = 0; body.length < 1_300_000; i++) body += `w${i.toString(36)}x${i} `
      const delivery = email({
        toAddresses: [`${SLUG}@tenaevexeo.resend.app`],
        from: `stranger-${suffix()}@acme.com`,
        subject: 'Logs attached inline',
        text: body,
      })

      const result = await asWorkspace(() => ingestParsedEmail(delivery))

      expect(result.status).toBe('ingested')
      const [stored] = await messagesOf(
        (result as { conversationId: ConversationId }).conversationId
      )
      expect(stored!.content).toHaveLength(MAX_EMAIL_MESSAGE_LENGTH)
      expect(stored!.metadata).toMatchObject({ emailBodyCut: 'attached' })
      expect(storage.uploads.map((bytes) => Buffer.from(bytes).toString('utf8'))).toEqual([
        body.trim(),
      ])
    })
  })

  // The bound is a promise about the database: whatever a body at the limit is
  // made of, the message row's full-text vector fits. These are the densest
  // texts there are for that vector, every word distinct and as short as its
  // alphabet allows.
  it.each([
    ['distinct short words', (i: number) => i.toString(36)],
    [
      'distinct CJK words',
      (i: number) => String.fromCharCode(0x4e00 + (i % 20000), 0x4e00 + Math.floor(i / 20000)),
    ],
    ['distinct astral words', (i: number) => String.fromCodePoint(0x20000 + i)],
  ])('stores a body at the limit made of %s', async (_name, word) => {
    const customer = await seedCustomer()
    const conversationId = await seedConversation(customer.id)
    let body = ''
    for (let i = 0; body.length < MAX_EMAIL_MESSAGE_LENGTH; i++) body += `${word(i)} `
    body = Array.from(body.slice(0, MAX_EMAIL_MESSAGE_LENGTH - 2))
      .join('')
      .trim()

    const result = await asWorkspace(() =>
      ingestParsedEmail(conversationReply(conversationId, customer.email, { text: body }))
    )

    expect(result).toEqual({ status: 'ingested', conversationId })
    const [stored] = await messagesOf(conversationId)
    expect(stored!.content).toBe(body)
  })

  it('marks an IMAP reply seen once it is stored, so the next poll does not fetch it again', async () => {
    const customer = await seedCustomer()
    const conversationId = await seedConversation(customer.id)
    const body = prose(MAX_CONVERSATION_MESSAGE_LENGTH + 2000)
    const raw = [
      `From: ${customer.email}`,
      `To: ${inboundReplyToAddress(conversationId, SLUG)}`,
      'Subject: Re: Export',
      `Message-ID: <${suffix()}@acme.com>`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      body.replace(/(.{70}) /g, '$1\r\n'),
    ].join('\r\n')
    const seen: number[] = []
    const client: ImapClient = {
      fetchUnseen: async () => [{ uid: 7, raw }],
      markSeen: async (uid) => {
        seen.push(uid)
      },
      close: async () => {},
    }

    const polled = await asWorkspace(() => pollOnce(client, ingestParsedEmail))

    expect(polled).toEqual({ fetched: 1, ingested: 1, failed: 0 })
    expect(seen).toEqual([7])
    expect(await messagesOf(conversationId)).toHaveLength(1)
  })

  it('stores an IMAP reply whose multipart boundary is 1 MB long, and marks it seen', async () => {
    const customer = await seedCustomer()
    const conversationId = await seedConversation(customer.id)
    const boundary = 'b'.repeat(1024 * 1024)
    const raw = [
      `From: ${customer.email}`,
      `To: ${inboundReplyToAddress(conversationId, SLUG)}`,
      'Subject: Re: Export',
      `Message-ID: <${suffix()}@acme.com>`,
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      'The export still fails for me.',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      'It stops at row 500.',
      `--${boundary}--`,
      '',
    ].join('\r\n')
    const seen: number[] = []
    const client: ImapClient = {
      fetchUnseen: async () => [{ uid: 9, raw: Buffer.from(raw, 'latin1') }],
      markSeen: async (uid) => {
        seen.push(uid)
      },
      close: async () => {},
    }

    const polled = await asWorkspace(() => pollOnce(client, ingestParsedEmail))

    expect(polled).toEqual({ fetched: 1, ingested: 1, failed: 0 })
    expect(seen).toEqual([9])
    // The body could not be taken apart, so it is stored as it was written.
    const [stored] = await messagesOf(conversationId)
    expect(stored!.content.startsWith('The export still fails for me.')).toBe(true)
  })

  it('uploads a long reply’s attachment once however often the message is delivered', async () => {
    const customer = await seedCustomer()
    const conversationId = await seedConversation(customer.id)
    const delivery = conversationReply(conversationId, customer.email, {
      text: prose(MAX_CONVERSATION_MESSAGE_LENGTH + 2000),
      attachments: [
        {
          bytes: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n'),
          contentType: 'application/pdf',
          filename: 'export.pdf',
          contentId: null,
          disposition: 'attachment',
        },
      ],
    })

    const deliver = () =>
      asWorkspace(() => ingestParsedEmail(structuredClone(delivery))).catch(
        (err: Error) => err.message
      )
    const outcomes = [await deliver(), await deliver(), await deliver()]

    expect(storage.uploads).toHaveLength(1)
    expect(outcomes).toEqual([
      { status: 'ingested', conversationId },
      { status: 'duplicate' },
      { status: 'duplicate' },
    ])
  })

  describe('a write that refuses the message for good', () => {
    // The ingest acknowledges only this error, so each write has to raise it:
    // left as the write's own typed error, the refusal would be redelivered.
    it('is marked by the ticket reply write', async () => {
      const customer = await seedCustomer()
      const ticketId = await seedTicket(customer.id)

      await expect(
        appendInboundTicketReply(ticketId, customer.id, { content: '   ' })
      ).rejects.toMatchObject({ name: 'InboundEmailRefusedError', code: 'VALIDATION_ERROR' })
    })

    it('is marked by the first-email write when it will not take an attachment', async () => {
      const customer = await seedCustomer()

      await expect(
        createEmailConversation({
          parsed: email({ from: customer.email }),
          channelAccountId: createId('channel_account') as ChannelAccountId,
          principalId: customer.id,
          unverified: false,
          content: 'See attached.',
          // A file this sender never uploaded.
          attachments: [
            {
              fileId: createId('file'),
              url: 'https://quackback.test/api/storage/files/x.pdf',
              name: 'x.pdf',
              contentType: 'application/pdf',
              size: 10,
            },
          ],
        })
      ).rejects.toBeInstanceOf(InboundEmailRefusedError)
    })
  })
})
