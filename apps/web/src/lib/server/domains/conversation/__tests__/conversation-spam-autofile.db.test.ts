/**
 * End-to-end proof of the inbound auto-spam filter (real DB, rolled back):
 * a cold inbound email the classifier scores as spam is auto-filed — closed
 * with endReason 'spam', out of triage, surfaced by the Spam view — while a
 * legitimate verdict leaves the thread open, and a workspace-trusted sender
 * bypasses classification entirely. The AI completion is mocked at the same
 * seams the unit test uses; everything below it (ingest, filing, view query)
 * is real.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createId, type PrincipalId, type TeamId, type UserId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'

process.env.BASE_URL = 'https://quackback.test'
process.env.SECRET_KEY ||= 'x'.repeat(32)

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  teams,
  channelAccounts,
  conversations,
  principal,
  settings,
  user,
  eq,
} from '@/lib/server/db'
import type { ParsedInboundEmail } from '../conversation.email-inbound'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
// Event dispatch + realtime need runtime config; stub them (the ingest test's
// idiom). conversationToDTO is stubbed so the Spam-view query doesn't need the
// full card graph.
vi.mock('../conversation.webhooks', async (orig) => ({
  ...(await orig<typeof import('../conversation.webhooks')>()),
  emitConversationCreated: vi.fn().mockResolvedValue(undefined),
  emitMessageCreated: vi.fn().mockResolvedValue(undefined),
  emitConversationStatusChanged: vi.fn().mockResolvedValue(undefined),
}))
const mockSendAck = vi.fn().mockResolvedValue('sent')
vi.mock('../conversation.auto-ack', () => ({
  maybeSendColdInboundAck: (...args: unknown[]) => mockSendAck(...args),
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
}))
vi.mock('../conversation.query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../conversation.query')>()),
  conversationToDTO: vi.fn(async (row: { id: string }) => ({ id: row.id })),
}))
vi.mock('@/lib/server/utils/rate-bucket', () => ({
  incrementBucket: vi.fn().mockResolvedValue({ count: 1 }),
  incrementBuckets: vi.fn().mockResolvedValue([1]),
  bucketRetryAfter: vi.fn().mockResolvedValue(60),
}))
vi.mock('@/lib/server/storage/s3', async (importOriginal) => {
  const { config } = await import('@/lib/server/config')
  return {
    ...(await importOriginal<typeof import('@/lib/server/storage/s3')>()),
    isS3Usable: () => true,
    uploadImageBuffer: async (bytes: Buffer, mime: string) => ({
      url: `${config.baseUrl}/api/storage/chat-images/img-${bytes.length}.${mime.split('/')[1]}`,
    }),
    uploadObject: async (key: string) => `${config.baseUrl}/api/storage/${key}`,
  }
})

// AI seams: the verdict is the variable under test; everything around it is real.
const mockChat = vi.fn()
vi.mock('@tanstack/ai', () => ({
  chat: (...args: unknown[]) => mockChat(...args),
}))
vi.mock('@tanstack/ai-openai/compatible', () => ({
  openaiCompatibleText: (...args: unknown[]) => ({ kind: 'text', args }),
}))
vi.mock('@/lib/server/domains/ai/config', () => ({
  isAiClientConfigured: () => true,
  structuredOutputProviderOptions: () => ({}),
}))
vi.mock('@/lib/server/domains/ai/models', () => ({
  getChatModel: () => 'test-classify-model',
}))
vi.mock('@/lib/server/domains/ai/usage-middleware', () => ({
  createUsageLoggingMiddleware: () => ({ name: 'ai-usage-logging' }),
}))
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({
  enforceAiTokenBudget: vi.fn().mockResolvedValue(undefined),
}))

// The real filter, wrapped so a test can await the outcome of the run the
// visitor send starts in the background.
vi.mock('../conversation.spam-filter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../conversation.spam-filter')>()
  return { ...actual, maybeAutoFileSpam: vi.fn(actual.maybeAutoFileSpam) }
})

import { ingestParsedEmail } from '../conversation.email-inbound.service'
import { listConversationsForAgent } from '../conversation.query'
import { maybeAutoFileSpam } from '../conversation.spam-filter'
import { sendVisitorMessage } from '../conversation.service'
import { emitConversationCreated, emitMessageCreated } from '../conversation.webhooks'

/** Mail filed by a fixed rule raises nothing a customer or the team sees. */
async function expectNoSignals(): Promise<void> {
  // The acknowledgement is sent out of band; let it start if it is going to.
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(emitConversationCreated).not.toHaveBeenCalled()
  expect(emitMessageCreated).not.toHaveBeenCalled()
  expect(mockSendAck).not.toHaveBeenCalled()
}

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: channelAccounts.id }).from(channelAccounts).limit(0)
    await db.select({ id: settings.id }).from(settings).limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

let agentPrincipalId: PrincipalId | null = null

async function seedWorkspace(trustedSenders: string[] = []): Promise<void> {
  const [team] = await testDb
    .insert(teams)
    .values({ name: `T-${suffix()}` })
    .returning()
  await testDb.insert(channelAccounts).values({
    owningTeamId: team.id as TeamId,
    role: 'inbound',
    channel: 'email',
    address: 'support@quackback.io',
    inboundTrust: 'strict',
  })
  // Exactly one settings row inside the rolled-back transaction, so
  // requireSettings resolves deterministically to this workspace's config.
  await testDb.delete(settings)
  await testDb.insert(settings).values({
    name: 'Test',
    slug: `t-${suffix()}`,
    createdAt: new Date(),
    spamFilterConfig: JSON.stringify({ trustedSenders }),
  })
  // The rolled-back row changes between examples, but the settings cache survives.
  const { invalidateSettingsCache } = await import('@/lib/server/domains/settings/settings.helpers')
  await invalidateSettingsCache()
  // An agent for the Spam-view query.
  const agentUserId = createId('user') as UserId
  agentPrincipalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: agentUserId, name: 'Agent' })
  await testDb.insert(principal).values({
    id: agentPrincipalId,
    userId: agentUserId,
    role: 'admin',
    type: 'user',
    createdAt: new Date(),
  })
}

function agentActor(): Actor {
  return {
    principalId: agentPrincipalId,
    role: 'admin',
    principalType: 'user',
    segmentIds: new Set(),
  }
}

const coldEmail = (over: Partial<ParsedInboundEmail> = {}): ParsedInboundEmail => ({
  toAddresses: ['support@quackback.io'],
  ccAddresses: [],
  replyToAddresses: [],
  from: 'customer@acme.com',
  subject: 'Help with billing',
  text: 'My invoice looks wrong.',
  messageId: `<${suffix()}@acme.com>`,
  emailId: null,
  inReplyTo: null,
  references: [],
  autoSubmitted: null,
  autoResponseSuppress: null,
  precedence: null,
  hasListHeaders: false,
  authenticationResults: 'mx.quackback.io; spf=pass; dmarc=pass (p=reject) header.from=acme.com',
  ...over,
})

async function spamViewIds(): Promise<string[]> {
  const page = await listConversationsForAgent({ spamOnly: true }, agentActor())
  return page.conversations.map((c) => c.id)
}

/** The Spam-view DTO's filing-reason badge field for one conversation. */
async function spamViewReason(id: string): Promise<string | null> {
  const page = await listConversationsForAgent({ spamOnly: true }, agentActor())
  return page.conversations.find((c) => c.id === id)?.spamReason ?? null
}

describe.skipIf(!fixture.available)('inbound auto-spam filter (real DB, rolled back)', () => {
  beforeEach(fixture.begin)
  beforeEach(() => vi.clearAllMocks())
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('auto-files an obvious-spam cold inbound into the Spam view', async () => {
    await seedWorkspace()
    mockChat.mockResolvedValue({ spam: true })

    const res = await ingestParsedEmail(
      coldEmail({
        from: 'promo@bulk-deals.example',
        subject: 'YOU WON A FREE CRUISE',
        text: 'Congratulations! Claim your prize now, limited offer, click here.',
      })
    )
    expect(res.status).toBe('ingested')
    if (res.status !== 'ingested') return

    const stored = await testDb.query.conversations.findFirst({
      where: eq(conversations.id, res.conversationId),
    })
    expect(stored?.status).toBe('closed')
    expect(stored?.endReason).toBe('spam')
    expect(stored?.spamReason).toBe('ai_classifier')
    // And the Spam view is the list that surfaces it — with the filing reason.
    await expect(spamViewIds()).resolves.toContain(res.conversationId)
    await expect(spamViewReason(res.conversationId)).resolves.toBe('ai_classifier')
  })

  it("never files a teammate's test thread, nor spends a classification on it", async () => {
    await seedWorkspace()
    mockChat.mockResolvedValue({ spam: true })
    const customer = createId('principal') as PrincipalId
    await testDb.insert(principal).values({
      id: customer,
      role: 'user',
      type: 'anonymous',
      testOwnerPrincipalId: agentPrincipalId,
      createdAt: new Date(),
    })
    const [thread] = await testDb
      .insert(conversations)
      .values({ visitorPrincipalId: customer, channel: 'messenger', status: 'open' })
      .returning()
    const filed = await maybeAutoFileSpam(thread.id, {
      senderEmail: null,
      trustedSenderEmail: null,
      subject: null,
      content: 'Hi! Is anyone there? Claim your prize now.',
      signals: { autoResponder: true },
    })
    expect(filed).toBe(false)
    const stored = await testDb.query.conversations.findFirst({
      where: eq(conversations.id, thread.id),
    })
    expect(stored?.status).toBe('open')
    expect(stored?.endReason).toBeNull()
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('leaves a legitimate message in triage untouched', async () => {
    await seedWorkspace()
    mockChat.mockResolvedValue({ spam: false })

    const res = await ingestParsedEmail(coldEmail())
    expect(res.status).toBe('ingested')
    if (res.status !== 'ingested') return

    const stored = await testDb.query.conversations.findFirst({
      where: eq(conversations.id, res.conversationId),
    })
    expect(stored?.status).toBe('open')
    expect(stored?.endReason).toBeNull()
    await expect(spamViewIds()).resolves.not.toContain(res.conversationId)
    // Accepted mail raises its signals and is acknowledged.
    expect(emitConversationCreated).toHaveBeenCalledTimes(1)
    expect(emitMessageCreated).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(mockSendAck).toHaveBeenCalledTimes(1))
  })

  it('bypasses classification for a workspace-trusted sender', async () => {
    await seedWorkspace(['acme.com'])
    mockChat.mockResolvedValue({ spam: true })

    const res = await ingestParsedEmail(coldEmail())
    expect(res.status).toBe('ingested')
    if (res.status !== 'ingested') return

    // The classifier verdict was spam, yet the trusted domain kept the thread open.
    const stored = await testDb.query.conversations.findFirst({
      where: eq(conversations.id, res.conversationId),
    })
    expect(stored?.status).toBe('open')
    expect(stored?.endReason).toBeNull()
  })

  it('files a cold auto-responder to Spam without invoking the AI classifier', async () => {
    await seedWorkspace()
    mockChat.mockResolvedValue({ spam: false })

    const res = await ingestParsedEmail(
      coldEmail({
        from: 'noreply@bulk-mailer.example',
        precedence: 'bulk',
        subject: 'Limited-time offer inside',
        text: 'Buy now, act fast.',
      })
    )
    // No threading headers and no plus-address: ingested, not suppressed.
    expect(res.status).toBe('ingested')
    if (res.status !== 'ingested') return

    const stored = await testDb.query.conversations.findFirst({
      where: eq(conversations.id, res.conversationId),
    })
    expect(stored?.status).toBe('closed')
    expect(stored?.endReason).toBe('spam')
    expect(stored?.spamReason).toBe('auto_responder')
    await expectNoSignals()
    await expect(spamViewIds()).resolves.toContain(res.conversationId)
    await expect(spamViewReason(res.conversationId)).resolves.toBe('auto_responder')
    // The deterministic signal filed it; the AI path never ran.
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('still hard-drops an auto-responder that replies to an existing thread', async () => {
    await seedWorkspace()
    const res = await ingestParsedEmail(
      coldEmail({
        precedence: 'bulk',
        inReplyTo: '<some-thread@acme.com>',
        references: ['<some-thread@acme.com>'],
      })
    )
    expect(res.status).toBe('suppressed')
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('files a sender-auth failure to Spam without invoking the AI classifier', async () => {
    await seedWorkspace()
    mockChat.mockResolvedValue({ spam: false })

    const res = await ingestParsedEmail(
      coldEmail({
        from: 'spoofer@lookalike.example',
        authenticationResults:
          'mx.quackback.io; spf=fail; dmarc=fail (p=none) header.from=lookalike.example',
      })
    )
    expect(res.status).toBe('ingested')
    if (res.status !== 'ingested') return

    const stored = await testDb.query.conversations.findFirst({
      where: eq(conversations.id, res.conversationId),
    })
    expect(stored?.status).toBe('closed')
    expect(stored?.endReason).toBe('spam')
    expect(stored?.spamReason).toBe('sender_auth_failure')
    await expectNoSignals()
    expect(mockChat).not.toHaveBeenCalled()
  })

  it('files a bursting sender to Spam without invoking the AI classifier', async () => {
    await seedWorkspace()
    mockChat.mockResolvedValue({ spam: false })
    const { incrementBucket } = await import('@/lib/server/utils/rate-bucket')
    vi.mocked(incrementBucket).mockImplementation(async (spec: { key: string }) => ({
      count: spec.key.includes(':burst:') ? 5 : 1,
    }))

    const res = await ingestParsedEmail(coldEmail({ from: 'flooder@acme.com' }))
    expect(res.status).toBe('ingested')
    if (res.status !== 'ingested') return

    const stored = await testDb.query.conversations.findFirst({
      where: eq(conversations.id, res.conversationId),
    })
    expect(stored?.status).toBe('closed')
    expect(stored?.endReason).toBe('spam')
    expect(stored?.spamReason).toBe('burst_rate')
    await expectNoSignals()
    expect(mockChat).not.toHaveBeenCalled()
  })

  // A widget visitor's conversation records no email (the anonymous user's
  // address is a synthetic placeholder), so a burst keyed only on the email
  // could never fire for one: it counts on the visitor instead.
  it('files a messenger visitor who opens threads in a burst', async () => {
    await seedWorkspace()
    mockChat.mockResolvedValue({ spam: false })
    const { incrementBucket } = await import('@/lib/server/utils/rate-bucket')
    vi.mocked(incrementBucket).mockImplementation(async (spec: { key: string }) => ({
      count: spec.key.includes(':burst:') ? 5 : 1,
    }))
    const visitorUserId = createId('user') as UserId
    const visitor = createId('principal') as PrincipalId
    const syntheticEmail = `temp-${visitorUserId}@anon.quackback.io`
    await testDb.insert(user).values({ id: visitorUserId, name: 'Visitor', email: syntheticEmail })
    await testDb.insert(principal).values({
      id: visitor,
      userId: visitorUserId,
      role: 'user',
      type: 'anonymous',
      createdAt: new Date(),
    })

    const res = await sendVisitorMessage(
      { content: 'Cheap watches, best prices' },
      { principalId: visitor, displayName: null, email: syntheticEmail },
      { principalId: visitor, role: 'user', principalType: 'anonymous', segmentIds: new Set() }
    )

    // The filter runs after the send returns.
    await vi.waitFor(
      async () => {
        const stored = await testDb.query.conversations.findFirst({
          where: eq(conversations.id, res.conversation.id as never),
        })
        expect(stored?.spamReason).toBe('burst_rate')
      },
      { timeout: 5000, interval: 50 }
    )
    const burstKeys = vi
      .mocked(incrementBucket)
      .mock.calls.map(([spec]) => (spec as { key: string }).key)
      .filter((key) => key.includes(':burst:'))
    expect(burstKeys).toEqual([`conversation:cold:burst:principal:${visitor}`])
    expect(mockChat).not.toHaveBeenCalled()
  })

  it("counts an identified messenger visitor's burst on their email address", async () => {
    await seedWorkspace()
    mockChat.mockResolvedValue({ spam: false })
    const { incrementBucket } = await import('@/lib/server/utils/rate-bucket')
    vi.mocked(incrementBucket).mockImplementation(async (spec: { key: string }) => ({
      count: spec.key.includes(':burst:') ? 5 : 1,
    }))
    const visitorUserId = createId('user') as UserId
    const visitor = createId('principal') as PrincipalId
    await testDb
      .insert(user)
      .values({ id: visitorUserId, name: 'Known', email: `known-${suffix()}@acme.com` })
    await testDb.insert(principal).values({
      id: visitor,
      userId: visitorUserId,
      role: 'user',
      type: 'user',
      createdAt: new Date(),
    })

    const res = await sendVisitorMessage(
      { content: 'Hello again' },
      { principalId: visitor, displayName: 'Known', email: 'Known@acme.com' },
      { principalId: visitor, role: 'user', principalType: 'user', segmentIds: new Set() }
    )

    await vi.waitFor(
      async () => {
        const stored = await testDb.query.conversations.findFirst({
          where: eq(conversations.id, res.conversation.id as never),
        })
        expect(stored?.spamReason).toBe('burst_rate')
      },
      { timeout: 5000, interval: 50 }
    )
    const burstKeys = vi
      .mocked(incrementBucket)
      .mock.calls.map(([spec]) => (spec as { key: string }).key)
      .filter((key) => key.includes(':burst:'))
    expect(burstKeys).toEqual(['conversation:cold:burst:known@acme.com'])
  })

  it('keeps a trusted sender in triage even when a signal matches', async () => {
    await seedWorkspace(['bulk-mailer.example'])
    mockChat.mockResolvedValue({ spam: false })

    const res = await ingestParsedEmail(
      coldEmail({ from: 'noreply@bulk-mailer.example', precedence: 'bulk' })
    )
    expect(res.status).toBe('ingested')
    if (res.status !== 'ingested') return

    const stored = await testDb.query.conversations.findFirst({
      where: eq(conversations.id, res.conversationId),
    })
    expect(stored?.status).toBe('open')
    expect(stored?.endReason).toBeNull()
    expect(emitConversationCreated).toHaveBeenCalledTimes(1)
    expect(mockChat).not.toHaveBeenCalled()
  })

  // The trust list outranks every FILING path, and that is correct — but a hard
  // DMARC reject is a REFUSAL, decided before any filing path runs, and the two
  // must not be confused. Trusting a domain says "mail genuinely from these
  // people is never spam"; it cannot say "anyone claiming to be these people is
  // fine", because the whole content of a reject verdict is that we could not
  // establish the sender is who they claim. Routing the refusal through the
  // ordinary spam filter would have handed a stranger the open inbox by
  // spoofing an address the workspace trusts, which is strictly worse than the
  // destruction this change replaced.
  it('quarantines a hard DMARC reject even when the spoofed domain is trusted', async () => {
    await seedWorkspace(['acme.com'])
    mockChat.mockResolvedValue({ spam: false })

    const res = await ingestParsedEmail(
      coldEmail({
        from: 'spoofer@acme.com',
        authenticationResults: 'mx.quackback.io; dmarc=fail (p=reject) header.from=acme.com',
      })
    )

    expect(res.status).toBe('quarantined')
    if (res.status !== 'quarantined') return
    const stored = await testDb.query.conversations.findFirst({
      where: eq(conversations.id, res.conversationId),
    })
    expect(stored?.status).toBe('closed')
    expect(stored?.endReason).toBe('spam')
    expect(stored?.spamReason).toBe('sender_auth_reject')
    // Retained AND reviewable: the Spam view is where the agent finds it.
    await expect(spamViewIds()).resolves.toContain(res.conversationId)
    await expect(spamViewReason(res.conversationId)).resolves.toBe('sender_auth_reject')
    expect(mockChat).not.toHaveBeenCalled()
  })

  // A widget visitor can type any address before a chat, so that address may
  // key the burst counter and carry replies, but it never makes them a
  // trusted sender. Only an address the person proved they own does: a
  // confirmed account email (a verified sign-in or widget identity token).
  describe('the trust list on the messenger', () => {
    // An earlier burst test leaves its counter in place; start each one quiet.
    beforeEach(async () => {
      const { incrementBucket } = await import('@/lib/server/utils/rate-bucket')
      vi.mocked(incrementBucket).mockImplementation(async () => ({ count: 1 }))
    })

    /** The settled result of the filter run the most recent send started. */
    async function filterOutcome(): Promise<boolean> {
      const run = vi.mocked(maybeAutoFileSpam)
      await vi.waitFor(() => expect(run).toHaveBeenCalled(), { timeout: 5000, interval: 20 })
      return await run.mock.results.at(-1)!.value
    }

    async function seedVisitor(opts: {
      type: 'anonymous' | 'user'
      email?: string
      emailVerified?: boolean
    }): Promise<{ principalId: PrincipalId; email: string }> {
      const userId = createId('user') as UserId
      const principalId = createId('principal') as PrincipalId
      const email = opts.email ?? `temp-${userId}@anon.quackback.io`
      await testDb.insert(user).values({
        id: userId,
        name: 'Visitor',
        email,
        emailVerified: opts.emailVerified ?? false,
      })
      await testDb.insert(principal).values({
        id: principalId,
        userId,
        role: 'user',
        type: opts.type,
        createdAt: new Date(),
      })
      return { principalId, email }
    }

    const visitorActor = (principalId: PrincipalId, type: 'anonymous' | 'user'): Actor => ({
      principalId,
      role: 'user',
      principalType: type,
      segmentIds: new Set(),
    })

    async function storedConversation(id: string) {
      return testDb.query.conversations.findFirst({ where: eq(conversations.id, id as never) })
    }

    it('does not let a typed pre-chat email on a trusted domain skip the filter', async () => {
      await seedWorkspace(['acme.com'])
      mockChat.mockResolvedValue({ spam: true })
      const visitor = await seedVisitor({ type: 'anonymous' })

      const res = await sendVisitorMessage(
        { content: 'Cheap watches, best prices', visitorEmail: 'boss@acme.com' },
        { principalId: visitor.principalId, displayName: null, email: visitor.email },
        visitorActor(visitor.principalId, 'anonymous')
      )

      await expect(filterOutcome()).resolves.toBe(true)
      expect(mockChat).toHaveBeenCalledTimes(1)
      const stored = await storedConversation(res.conversation.id)
      expect(stored?.visitorEmail).toBe('boss@acme.com')
      expect(stored?.spamReason).toBe('ai_classifier')
    })

    // The burst rule runs before the thread exists, so the thread is filed in
    // its insert, with no trust bypass for the typed address.
    it('still counts a burst on the typed pre-chat email, on a trusted domain too', async () => {
      await seedWorkspace(['example.com'])
      mockChat.mockResolvedValue({ spam: false })
      const { incrementBucket } = await import('@/lib/server/utils/rate-bucket')
      vi.mocked(incrementBucket).mockImplementation(async (spec: { key: string }) => ({
        count: spec.key.includes(':burst:') ? 5 : 1,
      }))
      const visitor = await seedVisitor({ type: 'anonymous' })

      const res = await sendVisitorMessage(
        { content: 'Hello', visitorEmail: 'Typed@Example.com' },
        { principalId: visitor.principalId, displayName: null, email: visitor.email },
        visitorActor(visitor.principalId, 'anonymous')
      )

      expect((await storedConversation(res.conversation.id))?.spamReason).toBe('burst_rate')
      expect(maybeAutoFileSpam).not.toHaveBeenCalled()
      const burstKeys = vi
        .mocked(incrementBucket)
        .mock.calls.map(([spec]) => (spec as { key: string }).key)
        .filter((key) => key.includes(':burst:'))
      expect(burstKeys).toEqual(['conversation:cold:burst:typed@example.com'])
    })

    it('does not trust an account email the person never confirmed', async () => {
      await seedWorkspace(['acme.com'])
      mockChat.mockResolvedValue({ spam: true })
      // A password sign-up is signed in at once, before any address check.
      const visitor = await seedVisitor({
        type: 'user',
        email: `signup-${suffix()}@acme.com`,
        emailVerified: false,
      })

      const res = await sendVisitorMessage(
        { content: 'Cheap watches, best prices' },
        { principalId: visitor.principalId, displayName: 'Signup', email: visitor.email },
        visitorActor(visitor.principalId, 'user')
      )

      await expect(filterOutcome()).resolves.toBe(true)
      expect((await storedConversation(res.conversation.id))?.spamReason).toBe('ai_classifier')
    })

    it('keeps the bypass for a confirmed account email on a trusted domain', async () => {
      await seedWorkspace(['acme.com'])
      mockChat.mockResolvedValue({ spam: true })
      const visitor = await seedVisitor({
        type: 'user',
        email: `known-${suffix()}@acme.com`,
        emailVerified: true,
      })

      const res = await sendVisitorMessage(
        { content: 'Cheap watches, best prices' },
        { principalId: visitor.principalId, displayName: 'Known', email: visitor.email },
        visitorActor(visitor.principalId, 'user')
      )

      await expect(filterOutcome()).resolves.toBe(false)
      expect(mockChat).not.toHaveBeenCalled()
      const stored = await storedConversation(res.conversation.id)
      expect(stored?.status).toBe('open')
      expect(stored?.endReason).toBeNull()
    })

    it('keeps the bypass for a confirmed account email even when the burst rule matches', async () => {
      await seedWorkspace(['acme.com'])
      mockChat.mockResolvedValue({ spam: true })
      const { incrementBucket } = await import('@/lib/server/utils/rate-bucket')
      vi.mocked(incrementBucket).mockImplementation(async (spec: { key: string }) => ({
        count: spec.key.includes(':burst:') ? 5 : 1,
      }))
      const visitor = await seedVisitor({
        type: 'user',
        email: `busy-${suffix()}@acme.com`,
        emailVerified: true,
      })

      const res = await sendVisitorMessage(
        { content: 'Another question' },
        { principalId: visitor.principalId, displayName: 'Busy', email: visitor.email },
        visitorActor(visitor.principalId, 'user')
      )

      await expect(filterOutcome()).resolves.toBe(false)
      const stored = await storedConversation(res.conversation.id)
      expect(stored?.status).toBe('open')
      expect(stored?.spamReason).toBeNull()
    })
  })
})
