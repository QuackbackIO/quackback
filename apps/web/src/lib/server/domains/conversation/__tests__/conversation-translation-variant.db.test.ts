/**
 * Real-Postgres proof that a teammate's translated reply goes out in the
 * variant the visitor reads: detection names only a language ("zh", "pt"),
 * and the visitor's Messenger, chosen or sign-in language says which script
 * or variant to write ("zh-tw", "pt-br"), the same rule a workflow message
 * follows.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ConversationId, type PrincipalId, type UserId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
// The model call: records the locale each translation was asked for.
const asked = vi.hoisted(() => ({ locales: [] as string[], systems: [] as string[] }))
vi.mock('@/lib/server/domains/ai/translate-call', () => ({
  callTranslationModel: async (input: { system: string; metadata: { targetLocale?: string } }) => {
    asked.locales.push(input.metadata.targetLocale ?? '')
    asked.systems.push(input.system)
    return { content: 'translated' }
  },
  translationOverAllowance: async () => false,
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { conversations, principal, user, eq } from '@/lib/server/db'
import { resolveOutgoingReplyTranslation } from '../conversation-translation.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ v: conversations.visitorLocale }).from(conversations).limit(0)
  },
})

let visitorUserId: UserId
let teammateUserId: UserId

async function conversationWith(facts: {
  detected: string
  visitorLocale?: string | null
}): Promise<ConversationId> {
  const visitorPrincipalId = createId('principal') as PrincipalId
  await testDb.insert(principal).values({
    id: visitorPrincipalId,
    userId: visitorUserId,
    role: 'user',
    type: 'anonymous',
    createdAt: new Date(),
  })
  const id = createId('conversation') as ConversationId
  await testDb.insert(conversations).values({
    id,
    visitorPrincipalId,
    status: 'open',
    channel: 'widget',
    translationEnabled: true,
    detectedCustomerLanguage: facts.detected,
    visitorLocale: facts.visitorLocale ?? null,
  } as typeof conversations.$inferInsert)
  return id
}

async function reply(conversationId: ConversationId) {
  return resolveOutgoingReplyTranslation({
    conversationId,
    content: 'Thanks, we are on it.',
    contentJson: null,
    teammateUserId,
  })
}

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  asked.locales = []
  asked.systems = []
  visitorUserId = createId('user') as UserId
  teammateUserId = createId('user') as UserId
  await testDb.insert(user).values([
    { id: visitorUserId, name: 'Visitor' },
    { id: teammateUserId, name: 'Teammate', preferredLanguage: 'en' },
  ])
})

afterEach(fixture.rollback)
afterAll(fixture.close)

describe("a teammate's translated reply", () => {
  it('goes out in Traditional Chinese to a zh-tw Messenger visitor detected as zh', async () => {
    const id = await conversationWith({ detected: 'zh', visitorLocale: 'zh-tw' })
    const result = await reply(id)
    expect(asked.locales).toEqual(['zh-tw'])
    expect(asked.systems[0]).toContain('"zh-tw"')
    expect(result.translatedFrom).toMatchObject({ sourceLocale: 'en', targetLocale: 'zh-tw' })
  })

  it("takes the person's chosen variant, Brazilian Portuguese, over a bare pt", async () => {
    await testDb.update(user).set({ preferredLanguage: 'pt-BR' }).where(eq(user.id, visitorUserId))
    const id = await conversationWith({ detected: 'pt', visitorLocale: 'en' })
    const result = await reply(id)
    expect(asked.locales).toEqual(['pt-br'])
    expect(result.translatedFrom?.targetLocale).toBe('pt-br')
  })

  it('takes the sign-in language when it is the only variant known', async () => {
    await testDb.update(user).set({ detectedLocale: 'zh-TW' }).where(eq(user.id, visitorUserId))
    const id = await conversationWith({ detected: 'zh' })
    expect((await reply(id)).translatedFrom?.targetLocale).toBe('zh-tw')
  })

  it('keeps the bare detected language when the known tags are of another language', async () => {
    const id = await conversationWith({ detected: 'zh', visitorLocale: 'fr' })
    const result = await reply(id)
    expect(asked.locales).toEqual(['zh'])
    expect(result.translatedFrom?.targetLocale).toBe('zh')
  })
})
