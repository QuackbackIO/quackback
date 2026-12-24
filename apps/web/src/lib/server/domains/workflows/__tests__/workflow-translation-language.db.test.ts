/**
 * Real-Postgres proof of the visitor's language a workflow message is sent in:
 * the first widget message records the Messenger's language on the new
 * conversation, and the send-time order reads it, runs detection only on
 * enough of the visitor's writing, and never waits past the deadline.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ConversationId, type PrincipalId, type UserId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/conversation/conversation.webhooks', () => ({
  emitConversationCreated: vi.fn(async () => {}),
  recordVisitorEvents: vi.fn(),
  emitMessageCreated: vi.fn(async () => {}),
  emitMessageNoteCreated: vi.fn(),
  emitMessageDeleted: vi.fn(),
  emitConversationStatusChanged: vi.fn(async () => {}),
  emitConversationAssigned: vi.fn(),
  emitConversationPriorityChanged: vi.fn(),
  emitConversationCsatSubmitted: vi.fn(),
  emitConversationCsatCommentAdded: vi.fn(),
}))
vi.mock('@/lib/server/domains/conversation/conversation.notify', () => ({
  notifyVisitorMessage: vi.fn(async () => {}),
  notifyAgentReply: vi.fn(async () => {}),
  notifyConversationStarted: vi.fn(async () => {}),
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
}))
vi.mock('@/lib/server/domains/conversation/conversation.query', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/conversation/conversation.query')
  >()),
  conversationToDTO: vi.fn(async (row: { id: string; status: string }) => ({
    id: row.id,
    status: row.status,
  })),
}))
const main = vi.hoisted(() => ({ language: 'en' }))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getMainLanguage: async () => main.language,
}))
vi.mock('@/lib/server/domains/settings/supported-languages', () => ({
  getTranslatedLanguages: async () => ({
    defaultLanguage: main.language,
    extra: ['en', 'fr', 'de', 'es', 'nl', 'it', 'pt-br', 'zh-cn'],
  }),
}))
// Detection is the AI call; each test says what it answers and how fast.
const detect = vi.hoisted(() => ({
  answer: 'fr' as string | null,
  delayMs: 0,
  calls: 0,
}))
vi.mock(
  '@/lib/server/domains/conversation/conversation-translation.service',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@/lib/server/domains/conversation/conversation-translation.service')
    >()),
    maybeDetectCustomerLanguage: async (c: { detectedCustomerLanguage: string | null }) => {
      detect.calls++
      await new Promise((r) => setTimeout(r, detect.delayMs))
      return { ...c, detectedCustomerLanguage: detect.answer }
    },
  })
)

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { conversations, principal, settings, user, eq } from '@/lib/server/db'
import { sendVisitorMessage } from '@/lib/server/domains/conversation/conversation.service'
import { resolveCustomerLanguage } from '../workflow-translation-language'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ v: conversations.visitorLocale }).from(conversations).limit(0)
  },
})

let visitorUserId: UserId
let visitorPrincipalId: PrincipalId

function visitorActor(): Actor {
  return {
    principalId: visitorPrincipalId,
    role: 'user',
    principalType: 'anonymous',
    segmentIds: new Set(),
  }
}

async function send(
  content: string,
  opts: { conversationId?: ConversationId; visitorLocale?: string } = {}
): Promise<ConversationId> {
  const res = await sendVisitorMessage(
    { content, conversationId: opts.conversationId, visitorLocale: opts.visitorLocale },
    { principalId: visitorPrincipalId, displayName: 'Visitor' },
    visitorActor()
  )
  return res.conversation.id as ConversationId
}

async function visitorLocaleOf(id: ConversationId): Promise<string | null> {
  const [row] = await testDb
    .select({ v: conversations.visitorLocale })
    .from(conversations)
    .where(eq(conversations.id, id))
  return row.v
}

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  main.language = 'en'
  detect.answer = 'fr'
  detect.delayMs = 0
  detect.calls = 0
  await testDb.delete(settings)
  await testDb.insert(settings).values({
    name: 'Test',
    slug: `t-${Date.now().toString(36)}`,
    createdAt: new Date(),
    spamFilterConfig: JSON.stringify({ aiClassifier: false, trustedSenders: [] }),
  })
  visitorUserId = createId('user') as UserId
  visitorPrincipalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: visitorUserId, name: 'Visitor' })
  await testDb.insert(principal).values({
    id: visitorPrincipalId,
    userId: visitorUserId,
    role: 'user',
    type: 'anonymous',
    createdAt: new Date(),
  })
})

afterEach(fixture.rollback)
afterAll(fixture.close)

describe('visitor_locale on the first message', () => {
  it('stores the supported locale the first message carries', async () => {
    const id = await send('Hi', { visitorLocale: 'fr-FR' })
    expect(await visitorLocaleOf(id)).toBe('fr')
  })

  it('drops a language the product lacks', async () => {
    const id = await send('Hi', { visitorLocale: 'eo' })
    expect(await visitorLocaleOf(id)).toBeNull()
  })

  it('is not changed by a later message', async () => {
    const id = await send('Hi', { visitorLocale: 'de' })
    await send('Again', { conversationId: id, visitorLocale: 'es' })
    expect(await visitorLocaleOf(id)).toBe('de')
  })
})

describe('resolveCustomerLanguage', () => {
  it('detects from enough writing and stores nothing itself', async () => {
    const id = await send("Bonjour, j'ai une question sur ma facture", { visitorLocale: 'de' })
    await expect(resolveCustomerLanguage(id)).resolves.toMatchObject({
      locale: 'fr',
      source: 'conversation',
      translate: true,
    })
    expect(detect.calls).toBe(1)
  })

  it('does not detect from a short message, and uses the Messenger language', async () => {
    const id = await send('Salut', { visitorLocale: 'fr' })
    await expect(resolveCustomerLanguage(id)).resolves.toMatchObject({
      locale: 'fr',
      source: 'visitor_locale',
    })
    expect(detect.calls).toBe(0)
  })

  it('moves on at the deadline when detection is slow', async () => {
    detect.delayMs = 500
    const id = await send('Hallo, ich habe eine Frage zu meiner Rechnung', { visitorLocale: 'de' })
    const started = Date.now()
    await expect(resolveCustomerLanguage(id, { detectionDeadlineMs: 50 })).resolves.toMatchObject({
      locale: 'de',
      source: 'visitor_locale',
    })
    expect(Date.now() - started).toBeLessThan(400)
  })

  it("uses the person's chosen language without detecting", async () => {
    await testDb.update(user).set({ preferredLanguage: 'es' }).where(eq(user.id, visitorUserId))
    const id = await send("Bonjour, j'ai une question sur ma facture", { visitorLocale: 'fr' })
    await expect(resolveCustomerLanguage(id)).resolves.toMatchObject({
      locale: 'es',
      source: 'chosen',
    })
    expect(detect.calls).toBe(0)
  })

  it('uses a stored detection without detecting again', async () => {
    const id = await send('Hi there, I have a billing question', { visitorLocale: 'fr' })
    await testDb
      .update(conversations)
      .set({ detectedCustomerLanguage: 'it' })
      .where(eq(conversations.id, id))
    await expect(resolveCustomerLanguage(id)).resolves.toMatchObject({
      locale: 'it',
      source: 'conversation',
    })
    expect(detect.calls).toBe(0)
  })

  it('keeps a Traditional Chinese visitor in zh-tw before and after detection answers "zh"', async () => {
    detect.answer = 'zh'
    const id = await send('你好', { visitorLocale: 'zh-TW' })
    await expect(resolveCustomerLanguage(id)).resolves.toMatchObject({
      locale: 'zh-tw',
      source: 'visitor_locale',
    })
    await testDb
      .update(conversations)
      .set({ detectedCustomerLanguage: 'zh' })
      .where(eq(conversations.id, id))
    // The same target (and so the same cached translation) once detection is stored.
    await expect(resolveCustomerLanguage(id)).resolves.toMatchObject({
      locale: 'zh-tw',
      source: 'conversation',
    })
  })

  it('takes the Messenger variant when detection runs at send time', async () => {
    detect.answer = 'pt'
    const id = await send('Olá, tenho uma pergunta sobre a minha fatura', {
      visitorLocale: 'pt-BR',
    })
    await expect(resolveCustomerLanguage(id)).resolves.toMatchObject({
      locale: 'pt-br',
      source: 'conversation',
    })
    expect(detect.calls).toBe(1)
  })

  it('sends in the main language when nothing else is known', async () => {
    main.language = 'de'
    const id = await send('Hi')
    await expect(resolveCustomerLanguage(id)).resolves.toEqual({
      locale: 'de',
      source: 'main',
      mainLanguage: 'de',
      translate: false,
    })
  })
})
