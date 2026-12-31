/**
 * An email whose HTML body is longer than is converted.
 *
 * The conversion reads the start of such a body. The message is stored, and
 * what tells its reader that it goes on is a mark on the message
 * (`emailBodyCut`), which the inbox words in the reader's language. No words
 * are written into the message for it.
 *
 * The mark has to agree with the other cut a long email can get, the one that
 * keeps the whole text as an attached file: "the whole email is attached" is
 * only said when the file does hold the whole text.
 *
 * Real database (rolled back per test) and the real ingest and send path: the
 * message index is what refuses a body made of words that never repeat, and
 * only the database knows where that is.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import {
  createId,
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
  ticketStatuses,
  tickets,
  user,
  eq,
} from '@/lib/server/db'
import { mailSlugFor, withWorkspace } from '@/lib/server/__tests__/workspace-scope'
import type { ParsedInboundEmail } from '../conversation.email-inbound'
import { ingestParsedEmail } from '../conversation.email-inbound.service'
import { inboundReplyToAddress, inboundTicketReplyToAddress } from '../conversation.email-channel'
import { MAX_EMAIL_MESSAGE_LENGTH } from '@/lib/shared/conversation/types'
import { FULL_EMAIL_TEXT_FILE_NAME } from '../conversation.email-body'
import { MAX_INBOUND_HTML_CHARS } from '@/lib/server/content/cap-email-html'

const fixture = await createDbTestFixture()

const WORKSPACE = 'live-t1'
const SLUG = mailSlugFor(WORKSPACE)
const asWorkspace = <T>(fn: () => T): T => withWorkspace(WORKSPACE, fn)

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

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

/** The `i`th of a run of ten-letter words that are all different. */
function word(i: number): string {
  let out = ''
  for (let n = i, k = 0; k < 10; k++, n = Math.floor(n / 26)) {
    out += String.fromCharCode(97 + (n % 26))
  }
  return out
}

/** `count` different words as HTML paragraphs of `perParagraph` words each. */
function differentWords(count: number, perParagraph: number): { html: string; words: string[] } {
  const words = Array.from({ length: count }, (_, i) => word(i))
  let html = ''
  for (let i = 0; i < count; i += perParagraph) {
    html += `<p>${words.slice(i, i + perParagraph).join(' ')}</p>`
  }
  return { html, words }
}

const FIRST = 'FIRSTMARKER'
const LAST = 'LASTMARKER'
/** Paragraphs of prose longer than the conversion limit, a marker in the first and the last. */
function overLimitProse(): string {
  let html = `<p>${FIRST} opens my message.</p>`
  for (let i = 0; html.length <= MAX_INBOUND_HTML_CHARS; i++) {
    html += `<p>Paragraph ${i} of the log I pasted, with some words in it.</p>`
  }
  return `${html}<p>${LAST} closes it.</p>`
}
/** A body over the conversion limit that is nearly all markup. */
function overLimitMarkup(): string {
  let html = `<p>${FIRST}</p>`
  const style = 'font-family: Helvetica, Arial, sans-serif; '.repeat(8)
  for (let i = 0; html.length <= MAX_INBOUND_HTML_CHARS; i++) {
    html += `<p><span style="${style}">line ${i}</span></p>`
  }
  return `${html}<p>${LAST}</p>`
}

/** Words the server once wrote into a cut message. None may be stored now. */
const NOTICE_WORDS = /too long to show|left out|not kept/i

const uploadsAsText = () => storage.uploads.map((bytes) => Buffer.from(bytes).toString('utf8'))

describe.skipIf(!fixture.available)('an email with a long HTML body (real DB, rolled back)', () => {
  beforeEach(fixture.begin)
  beforeEach(() => {
    storage.usable = true
    storage.failing = false
    storage.uploads.length = 0
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  const firstEmail = (over: Partial<ParsedInboundEmail>) =>
    email({
      toAddresses: [`${SLUG}@tenaevexeo.resend.app`],
      from: `stranger-${suffix()}@acme.com`,
      subject: 'Logs inline',
      text: null,
      ...over,
    })
  const firstMessageOf = async (result: unknown) =>
    (await messagesOf((result as { conversationId: ConversationId }).conversationId))[0]!

  describe('within the conversion limit, made of words that never repeat', () => {
    it.each([
      ['85,000 words in 8,500 paragraphs', 85_000, 10],
      ['90,000 words in one paragraph', 90_000, 90_000],
    ])(
      'delivers a first email of %s',
      async (_name, count, perParagraph) => {
        const { html, words } = differentWords(count, perParagraph)
        expect(html.length).toBeLessThan(MAX_INBOUND_HTML_CHARS)

        const result = await asWorkspace(() => ingestParsedEmail(firstEmail({ html })))

        expect(result.status).toBe('ingested')
        const stored = await firstMessageOf(result)
        expect(stored.content.startsWith(words[0]!)).toBe(true)
        expect(stored.content.length).toBeLessThanOrEqual(MAX_EMAIL_MESSAGE_LENGTH)
        // The HTML was converted whole, so the file is the whole text and the
        // formatted body runs to the last word.
        expect(stored.metadata).toMatchObject({ source: 'email', emailBodyCut: 'attached' })
        expect(stored.attachments?.map((a) => a.name)).toEqual([FULL_EMAIL_TEXT_FILE_NAME])
        const [file] = uploadsAsText()
        expect(file!.split(/\s+/)).toEqual(words)
        expect(JSON.stringify(stored.contentJson)).toContain(words.at(-1))
      },
      60_000
    )

    it('delivers it as a reply too', async () => {
      const customer = await seedCustomer()
      const conversationId = await seedConversation(customer.id)
      const { html, words } = differentWords(85_000, 10)

      const result = await asWorkspace(() =>
        ingestParsedEmail(conversationReply(conversationId, customer.email, { text: null, html }))
      )

      expect(result).toEqual({ status: 'ingested', conversationId })
      const [stored] = await messagesOf(conversationId)
      expect(stored!.metadata).toMatchObject({ emailBodyCut: 'attached' })
      expect(uploadsAsText()[0]!.split(/\s+/)).toEqual(words)
    }, 60_000)
  })

  describe('over the conversion limit', () => {
    it('marks an HTML-only reply, and does not call the file of its start the whole email', async () => {
      const customer = await seedCustomer()
      const conversationId = await seedConversation(customer.id)

      const result = await asWorkspace(() =>
        ingestParsedEmail(
          conversationReply(conversationId, customer.email, { text: null, html: overLimitProse() })
        )
      )

      expect(result).toEqual({ status: 'ingested', conversationId })
      const [stored] = await messagesOf(conversationId)
      expect(stored!.content.startsWith(FIRST)).toBe(true)
      expect(stored!.content).toHaveLength(MAX_EMAIL_MESSAGE_LENGTH)
      expect(stored!.metadata).toMatchObject({ source: 'email', emailBodyCut: 'html' })
      // The text that was converted is still kept in a file: more than the
      // message shows, and not the whole email.
      expect(stored!.attachments?.map((a) => a.name)).toEqual([FULL_EMAIL_TEXT_FILE_NAME])
      const [file] = uploadsAsText()
      expect(file!.length).toBeGreaterThan(MAX_EMAIL_MESSAGE_LENGTH)
      expect(file).not.toContain(LAST)
      // Nothing is written into the message to say so.
      expect(stored!.content).not.toMatch(NOTICE_WORDS)
      expect(JSON.stringify(stored!.contentJson)).not.toMatch(NOTICE_WORDS)
      expect(file).not.toMatch(NOTICE_WORDS)
    }, 60_000)

    it('marks an HTML-only reply whose text is short', async () => {
      const customer = await seedCustomer()
      const conversationId = await seedConversation(customer.id)

      await asWorkspace(() =>
        ingestParsedEmail(
          conversationReply(conversationId, customer.email, { text: null, html: overLimitMarkup() })
        )
      )

      const [stored] = await messagesOf(conversationId)
      expect(stored!.content.length).toBeLessThan(MAX_EMAIL_MESSAGE_LENGTH)
      expect(stored!.content).not.toContain(LAST)
      expect(stored!.metadata).toMatchObject({ emailBodyCut: 'html' })
      expect(stored!.attachments).toBeNull()
      expect(storage.uploads).toEqual([])
      expect(stored!.content).not.toMatch(NOTICE_WORDS)
    }, 60_000)

    it('marks a reply with a short text part, whose formatted body alone was cut', async () => {
      const customer = await seedCustomer()
      const conversationId = await seedConversation(customer.id)

      await asWorkspace(() =>
        ingestParsedEmail(
          conversationReply(conversationId, customer.email, {
            text: 'My typed reply.',
            html: overLimitProse(),
          })
        )
      )

      const [stored] = await messagesOf(conversationId)
      expect(stored!.content).toBe('My typed reply.')
      expect(stored!.metadata).toMatchObject({ emailBodyCut: 'html' })
      expect(JSON.stringify(stored!.contentJson)).not.toContain(LAST)
      expect(JSON.stringify(stored!.contentJson)).not.toMatch(NOTICE_WORDS)
    }, 60_000)

    it('says the whole email is attached when its text part is, in full', async () => {
      const customer = await seedCustomer()
      const conversationId = await seedConversation(customer.id)
      let text = `${FIRST} `
      for (let i = 0; text.length < MAX_EMAIL_MESSAGE_LENGTH + 5000; i++) text += `Line ${i}. `
      text += LAST

      await asWorkspace(() =>
        ingestParsedEmail(
          conversationReply(conversationId, customer.email, { text, html: overLimitProse() })
        )
      )

      const [stored] = await messagesOf(conversationId)
      expect(stored!.metadata).toMatchObject({ emailBodyCut: 'attached' })
      expect(uploadsAsText()).toEqual([text])
    }, 60_000)

    it('says the rest was not kept when there is no file for text the index cannot hold', async () => {
      storage.usable = false
      // Over the limit as HTML and, as text, more different words than the
      // message index takes.
      const { html } = differentWords(130_000, 10)
      expect(html.length).toBeGreaterThan(MAX_INBOUND_HTML_CHARS)

      const result = await asWorkspace(() => ingestParsedEmail(firstEmail({ html })))

      expect(result.status).toBe('ingested')
      const stored = await firstMessageOf(result)
      expect(stored.content).toHaveLength(MAX_EMAIL_MESSAGE_LENGTH)
      expect(stored.metadata).toMatchObject({ emailBodyCut: 'dropped' })
    }, 60_000)

    it('marks a first email', async () => {
      const result = await asWorkspace(() =>
        ingestParsedEmail(firstEmail({ html: overLimitMarkup() }))
      )

      expect(result.status).toBe('ingested')
      const stored = await firstMessageOf(result)
      expect(stored.content.startsWith(FIRST)).toBe(true)
      expect(stored.metadata).toMatchObject({ source: 'email', emailBodyCut: 'html' })
      expect(stored.content).not.toMatch(NOTICE_WORDS)
    }, 60_000)

    it('marks a ticket reply', async () => {
      const customer = await seedCustomer()
      const ticketId = await seedTicket(customer.id)

      const result = await asWorkspace(() =>
        ingestParsedEmail(
          email({
            toAddresses: [inboundTicketReplyToAddress(ticketId, SLUG)!],
            from: customer.email,
            text: null,
            html: overLimitProse(),
          })
        )
      )

      expect(result).toEqual({ status: 'ingested_ticket', ticketId })
      const [stored] = await ticketMessagesOf(ticketId)
      expect(stored!.content).toHaveLength(MAX_EMAIL_MESSAGE_LENGTH)
      expect(stored!.metadata).toMatchObject({ source: 'email', emailBodyCut: 'html' })
      expect(stored!.content).not.toMatch(NOTICE_WORDS)
    }, 60_000)
  })

  describe('preformatted text', () => {
    const PRE = '<p>Hi</p><pre>id    total\n-- \nhttps://e.com/jo</pre>'
    const preBlockOf = (stored: { contentJson: unknown } | undefined) =>
      (stored?.contentJson as { content?: { type: string; attrs?: unknown }[] }).content?.[1]
    const KEPT = { type: 'codeBlock', attrs: { language: 'email-pre' } }

    it('is stored as the text of an email on a reply', async () => {
      const customer = await seedCustomer()
      const conversationId = await seedConversation(customer.id)
      await asWorkspace(() =>
        ingestParsedEmail(
          conversationReply(conversationId, customer.email, { text: null, html: PRE })
        )
      )
      const [stored] = await messagesOf(conversationId)
      expect(preBlockOf(stored)).toMatchObject(KEPT)
      expect(stored!.content).toBe('Hi\nid    total\n-- \nhttps://e.com/jo')
    })

    it('is stored as the text of an email on a first email', async () => {
      const result = await asWorkspace(() => ingestParsedEmail(firstEmail({ html: PRE })))
      expect(result.status).toBe('ingested')
      expect(preBlockOf(await firstMessageOf(result))).toMatchObject(KEPT)
    })

    it('is stored as the text of an email on a ticket reply', async () => {
      const customer = await seedCustomer()
      const ticketId = await seedTicket(customer.id)
      const result = await asWorkspace(() =>
        ingestParsedEmail(
          email({
            toAddresses: [inboundTicketReplyToAddress(ticketId, SLUG)!],
            from: customer.email,
            text: null,
            html: PRE,
          })
        )
      )
      expect(result).toEqual({ status: 'ingested_ticket', ticketId })
      const [stored] = await ticketMessagesOf(ticketId)
      expect(preBlockOf(stored)).toMatchObject(KEPT)
    })
  })

  it('leaves a message whose HTML was converted whole unmarked', async () => {
    const customer = await seedCustomer()
    const conversationId = await seedConversation(customer.id)

    await asWorkspace(() =>
      ingestParsedEmail(
        conversationReply(conversationId, customer.email, {
          text: null,
          html: '<p>Short and <b>whole</b>.</p>',
        })
      )
    )

    const [stored] = await messagesOf(conversationId)
    expect(stored!.content).toBe('Short and whole.')
    expect(stored!.metadata).not.toHaveProperty('emailBodyCut')
  })
})
