import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type TicketId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  assistantInvolvements,
  conversationMessages,
  conversations,
  eq,
  principal,
  sql,
} from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { ensureAssistantPrincipal } from '../assistant.principal'
import { acceptTurn, mayPreview, readTurnState } from '../assistant.turn-state'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const fixture = await createDbTestFixture()
beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
})
afterEach(fixture.rollback)
afterAll(fixture.close)

async function lead() {
  const assistant = await ensureAssistantPrincipal(testDb)
  const [teammate] = await testDb
    .insert(principal)
    .values({ role: 'user', type: 'anonymous', createdAt: new Date() })
    .returning()
  const [chat] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: teammate!.id, channel: 'messenger', status: 'open' })
    .returning()
  const who = teammate!.id
  const chatId = chat!.id
  const send = async (props: Partial<typeof conversationMessages.$inferInsert> = {}) => {
    const [r] = await testDb
      .insert(conversationMessages)
      .values({
        conversationId: chatId,
        principalId: who,
        senderType: 'agent',
        content: 'Invoice sent',
        ...props,
      })
      .returning()
    return r!.id
  }
  const view = () => readTurnState(chatId, assistant.id)
  const check = async (initial: Awaited<ReturnType<typeof view>>, expected: boolean) => {
    const guard = mayPreview(chatId, assistant.id, initial)
    const result = await testDb.execute(sql`select ${guard} as allowed`)
    expect(getExecuteRows<{ allowed: boolean }>(result)[0]?.allowed).toBe(expected)
    const current = await view()
    const accepted = await testDb.transaction((tx) =>
      acceptTurn(tx, chatId, initial, current, 'unable')
    )
    expect(accepted).toBe(expected)
  }
  return { chatId, view, check, send }
}

describe('the preview and final reply see the same takeover', () => {
  it('a public reply replaces a deleted one even when the count is unchanged', async () => {
    const { send, view, check } = await lead()
    const old = await send()
    const initial = await view()
    await check(initial, true)
    await testDb
      .update(conversationMessages)
      .set({ deletedAt: new Date() })
      .where(eq(conversationMessages.id, old))
    await send({ createdAt: new Date(0) })
    await check(initial, false)
    await check(await view(), true)
  })
  it('a handoff ends the previous preview only', async () => {
    const { chatId, view, check } = await lead()
    const initial = await view()
    await testDb
      .insert(assistantInvolvements)
      .values({
        conversationId: chatId,
        triggeredBy: 'first_touch',
        status: 'handed_off',
        handoffReason: 'explicit_request',
        endedAt: new Date(),
      })
    await check(initial, false)
    await check(await view(), true)
  })
  it('ignores notes and broadcasts, and counts a reply with only an attachment', async () => {
    const { send, view, check } = await lead()
    const initial = await view()
    await send({ isInternal: true })
    const [api] = await testDb
      .insert(principal)
      .values({
        type: 'service',
        role: 'admin',
        serviceMetadata: { kind: 'api_key', apiKeyId: 'test' },
        createdAt: new Date(),
      })
      .returning()
    await send({ principalId: api!.id })
    await send({ metadata: { statusIncidentLinkId: 'link' } })
    await send({ metadata: { repliedAllFromTicketId: createId('ticket') as TicketId } })
    const card = { type: 'doc', content: [{ type: 'quackbackEmbed' }] }
    await send({ content: '', contentJson: card })
    await check(initial, true)
    await send({
      content: '',
      contentJson: card,
      attachments: [
        { url: '/invoice.pdf', name: 'invoice.pdf', size: 47, contentType: 'application/pdf' },
      ],
    })
    await check(initial, false)
  })
})
