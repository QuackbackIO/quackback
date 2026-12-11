// @vitest-environment node
/**
 * Automatic conversation translation, against the real database: which
 * conversations it covers, that the inbox, the thread and the send agree,
 * and that a teammate turning it off wins.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ConversationId, type PrincipalId, type UserId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
const state = vi.hoisted(() => ({
  model: 'test-model' as string | null,
  on: true,
  defaultLanguage: 'en',
  extra: ['fr', 'pt-br'],
  settingsDown: false,
}))
vi.mock('@/lib/server/domains/ai/translate-call', () => ({
  translationModelFor: (feature: string) => (feature === 'inboxTranslation' ? state.model : null),
  callTranslationModel: async () => ({ content: 'Bonjour' }),
  translationOverAllowance: async () => false,
}))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getLanguageConfig: async () => {
    if (state.settingsDown) throw new Error('settings down')
    return { translateConversations: state.on }
  },
  getMainLanguage: async () => state.defaultLanguage,
}))
vi.mock('@/lib/server/domains/settings/supported-languages', () => ({
  getTranslatedLanguages: async () => ({
    defaultLanguage: state.defaultLanguage,
    extra: state.extra,
  }),
  getTranslationGlossary: async () => ({ protectedTerms: [], fixedTranslations: [] }),
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationUpdate: vi.fn(),
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { conversations, principal, user, eq, type Conversation } from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { conversationToDTO, listConversationsForAgent } from '../conversation.query'
import {
  getInboxTranslationContext,
  resolveOutgoingReplyTranslation,
  setInboxTranslationEnabled,
  translationContextOf,
} from '../conversation-translation.service'

const fixture = await createDbTestFixture()
let teammateUserId: UserId
let agent: Actor

async function conversationIn(
  detected: string | null,
  over: Partial<Pick<Conversation, 'translationEnabled' | 'translationDismissedAt'>> = {}
): Promise<Conversation> {
  const visitorPrincipalId = createId('principal') as PrincipalId
  await testDb
    .insert(principal)
    .values({ id: visitorPrincipalId, role: 'user', type: 'anonymous', createdAt: new Date() })
  const [row] = await testDb
    .insert(conversations)
    .values({
      id: createId('conversation') as ConversationId,
      visitorPrincipalId,
      status: 'open',
      channel: 'messenger',
      detectedCustomerLanguage: detected,
      ...over,
    })
    .returning()
  return row
}

const isOn = async (row: Conversation) => (await translationContextOf(row)).enabled

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  Object.assign(state, {
    model: 'test-model',
    on: true,
    defaultLanguage: 'en',
    extra: ['fr', 'pt-br'],
    settingsDown: false,
  })
  teammateUserId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb
    .insert(user)
    .values({ id: teammateUserId, name: 'Teammate', preferredLanguage: 'en' })
  await testDb.insert(principal).values({
    id: principalId,
    userId: teammateUserId,
    role: 'admin',
    type: 'user',
    createdAt: new Date(),
  })
  agent = { principalId, role: 'admin', principalType: 'user', segmentIds: new Set() }
})
afterEach(fixture.rollback)
afterAll(fixture.close)

describe('which conversations are translated automatically', () => {
  it.each([
    ['fr', true],
    ['pt', true],
    ['en', false],
    ['de', false],
    ['und', false],
    [null, false],
  ])('a customer writing in %s: %s', async (detected, on) => {
    expect(await isOn(await conversationIn(detected))).toBe(on)
  })

  it('never the default language, whatever its variant', async () => {
    Object.assign(state, { defaultLanguage: 'pt-br', extra: ['pt-pt'] })
    expect(await isOn(await conversationIn('pt'))).toBe(false)
  })

  it('reads another code for a supported language', async () => {
    state.extra = ['nb']
    expect(await isOn(await conversationIn('no'))).toBe(true)
  })

  it.each([{ on: false }, { model: null }, { settingsDown: true }])('not with %o', async (over) => {
    Object.assign(state, over)
    expect(await isOn(await conversationIn('fr'))).toBe(false)
    expect(await isOn(await conversationIn('fr', { translationEnabled: true }))).toBe(true)
  })

  it('not once dismissed', async () => {
    expect(await isOn(await conversationIn('fr', { translationDismissedAt: new Date() }))).toBe(
      false
    )
  })
})

describe('the inbox, the thread and the send', () => {
  it('all translate it, and nothing is stored', async () => {
    const row = await conversationIn('fr')
    expect((await conversationToDTO(row, 'agent')).translation?.enabled).toBe(true)
    expect((await conversationToDTO(row, 'visitor')).translation).toBeNull()
    const { conversations: list } = await listConversationsForAgent({}, agent)
    expect(list.find((c) => c.id === row.id)?.translation?.enabled).toBe(true)
    expect((await getInboxTranslationContext(row.id))?.enabled).toBe(true)
    const sent = await resolveOutgoingReplyTranslation({
      conversationId: row.id,
      content: 'Hello',
      contentJson: null,
      teammateUserId,
      context: await translationContextOf(row),
    })
    expect(sent.content).toBe('Bonjour')
    const [after] = await testDb.select().from(conversations).where(eq(conversations.id, row.id))
    expect(after.translationEnabled).toBe(false)
  })

  it('stop once a teammate turns it off, and start again when turned on', async () => {
    const row = await conversationIn('fr')
    expect(await isOn(await setInboxTranslationEnabled(row.id, false, agent))).toBe(false)
    expect(await isOn(await setInboxTranslationEnabled(row.id, true, agent))).toBe(true)
  })

  it("translates a teammate with no language of their own from the workspace's", async () => {
    state.defaultLanguage = 'de'
    await testDb.update(user).set({ preferredLanguage: null }).where(eq(user.id, teammateUserId))
    const row = await conversationIn('fr')
    const sent = await resolveOutgoingReplyTranslation({
      conversationId: row.id,
      content: 'Hallo',
      contentJson: null,
      teammateUserId,
    })
    expect(sent.translatedFrom?.sourceLocale).toBe('de')
  })
})
