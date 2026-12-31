/**
 * The mention cleanup backfill against real rows: a reply or a rename that
 * lands between the step's read and its write is never overwritten.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ConversationId, type PrincipalId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { conversationMessages, conversations, eq, principal } from '@/lib/server/db'

/** Runs while the step reads the newest message, between its read and its write. */
const meanwhile = vi.hoisted(() => ({ run: null as null | (() => Promise<void>) }))
vi.mock('../conversation.preview', async (original) => {
  const real = await original<typeof import('../conversation.preview')>()
  return {
    ...real,
    newestCustomerVisibleMessage: async (
      ...args: Parameters<typeof real.newestCustomerVisibleMessage>
    ) => {
      const latest = await real.newestCustomerVisibleMessage(...args)
      await meanwhile.run?.()
      return latest
    },
  }
})

import { conversationPreviewMentionsBackfill } from '../conversation-preview-mentions.backfill'

const fixture = await createDbTestFixture()
beforeEach(fixture.begin)
afterEach(async () => {
  meanwhile.run = null
  await fixture.rollback()
})
afterAll(fixture.close)

const DIRECTIVE = '[@ id="principal_01m98exay6e8h9qgfsgckp2crm" label="Quinn Johnson"]'
const EVERY_ID = { fromId: null, toId: 'ffffffff-ffff-ffff-ffff-ffffffffffff' }

async function seed() {
  const visitor = createId('principal') as PrincipalId
  await testDb
    .insert(principal)
    .values({ id: visitor, role: 'user', type: 'user', createdAt: new Date() })
  const id = createId('conversation') as ConversationId
  await testDb.insert(conversations).values({
    id,
    visitorPrincipalId: visitor,
    channel: 'messenger',
    subject: `Hi ${DIRECTIVE}`,
    lastMessagePreview: `Looping in ${DIRECTIVE}`,
  })
  await testDb.insert(conversationMessages).values({
    conversationId: id,
    senderType: 'agent',
    content: `Looping in ${DIRECTIVE}`,
  })
  return id
}

async function read(id: ConversationId) {
  const [row] = await testDb
    .select({ subject: conversations.subject, preview: conversations.lastMessagePreview })
    .from(conversations)
    .where(eq(conversations.id, id))
  return row
}

describe.skipIf(!fixture.available)('conversation preview mentions backfill', () => {
  it('keeps a rename that lands meanwhile, and still cleans the preview', async () => {
    const id = await seed()
    meanwhile.run = async () => {
      await testDb.update(conversations).set({ subject: 'Renamed' }).where(eq(conversations.id, id))
    }
    await conversationPreviewMentionsBackfill.step(testDb as never, EVERY_ID)
    expect(await read(id)).toEqual({ subject: 'Renamed', preview: 'Looping in @Quinn Johnson' })
  })

  it('keeps a newer preview that lands meanwhile, and still cleans the subject', async () => {
    const id = await seed()
    meanwhile.run = async () => {
      await testDb
        .update(conversations)
        .set({ lastMessagePreview: 'A newer reply' })
        .where(eq(conversations.id, id))
    }
    await conversationPreviewMentionsBackfill.step(testDb as never, EVERY_ID)
    expect(await read(id)).toEqual({ subject: 'Hi @Quinn Johnson', preview: 'A newer reply' })
  })
})
