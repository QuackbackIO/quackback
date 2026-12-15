/**
 * The ticket reply email reads a reply's words from the stored message: its doc
 * when it was written in the rich composer, its text when it was not. This is
 * the read, over real rows.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId, type ConversationMessageId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { principal, conversations, conversationMessages } from '@/lib/server/db'
import type { TiptapContent } from '@/lib/shared/db-types'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import { storedReplyContent } from '../ticket-reply-email'

const fixture = await createDbTestFixture()

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
})
afterEach(fixture.rollback)
afterAll(fixture.close)

async function storeReply(content: string, contentJson: TiptapContent | null) {
  const [visitor] = await testDb
    .insert(principal)
    .values({ type: 'anonymous', role: 'user', createdAt: new Date() })
    .returning()
  const [conversation] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: visitor.id, channel: 'email', customAttributes: {} })
    .returning()
  const [message] = await testDb
    .insert(conversationMessages)
    .values({ conversationId: conversation.id, senderType: 'agent', content, contentJson })
    .returning()
  return message.id
}

it('returns the text and no doc for a reply written as plain text', async () => {
  const id = await storeReply('Rename __init__ first', null)
  expect(await storedReplyContent(id)).toEqual({
    content: 'Rename __init__ first',
    contentJson: null,
  })
})

it('returns the doc of a reply written in the rich composer', async () => {
  const doc: TiptapContent = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: 'bold words', marks: [{ type: 'bold' }] }],
      },
    ],
  }
  const id = await storeReply('**bold words**', doc)
  expect(await storedReplyContent(id)).toEqual({ content: '**bold words**', contentJson: doc })
})

it('returns null when the message is gone', async () => {
  expect(await storedReplyContent(createId('conversation_message') as ConversationMessageId)).toBe(
    null
  )
})
