/**
 * The visitor's thread presents the AI agent as the responder only while it
 * actually answers. With replies switched on but no AI set up on the install,
 * the team fronts the thread instead of an AI that never replies.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from './db-test-fixture'
import { settings } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('./db-test-fixture')).testDb,
}))
const isAssistantConfigured = vi.hoisted(() => vi.fn(() => false))
vi.mock('@/lib/server/domains/assistant', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/assistant')>()),
  isAssistantConfigured,
}))
import { runGetMyConversation } from '@/lib/server/functions/conversation'

const fixture = await createDbTestFixture()

async function seedRespondingAgent(): Promise<void> {
  await testDb.insert(settings).values({
    id: createId('workspace'),
    name: 'Acme',
    slug: 'acme',
    createdAt: new Date(),
    widgetConfig: JSON.stringify({
      messenger: { assistant: { enabled: true, respond: true } },
    }),
  })
}

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
})
afterEach(fixture.rollback)
afterAll(fixture.close)

describe('who fronts the visitor thread', () => {
  it('is the team when replies are on but no AI is set up', async () => {
    isAssistantConfigured.mockReturnValue(false)
    await seedRespondingAgent()
    expect((await runGetMyConversation(null, {})).assistant).toBeNull()
  })

  it('is the AI agent when it is set up and responding', async () => {
    isAssistantConfigured.mockReturnValue(true)
    await seedRespondingAgent()
    expect((await runGetMyConversation(null, {})).assistant).toEqual({
      name: 'Quackback AI',
      avatarUrl: null,
    })
  })
})
