import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationAttributeDefinitions,
  conversationMessages,
  conversations,
  eq,
  principal,
  workflows,
} from '@/lib/server/db'
import { resolveBlockReply } from '../../conversation/block-reply'
import { resumeWorkflowRun, runWorkflow } from '../workflow.engine'
import { claimedDispatch } from './dispatch-fixture'
import { makeConditionContext } from './workflow-test-utils'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: async () => ({ enabled: false, timezone: 'UTC', intervals: [] }),
}))
vi.mock('../../settings/settings.workflows', () => ({
  getWorkflowAbandonedAutoCloseSettings: async () => ({ enabled: false }),
}))
vi.mock('../../settings/settings.assistant', () => ({
  getAssistantRuntimeConfig: async () => ({
    config: { identity: { name: 'Helper', avatarUrl: null } },
  }),
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationMessage: vi.fn(),
  publishConversationUpdate: vi.fn(),
}))

const fixture = await createDbTestFixture()
beforeEach(fixture.begin)
afterEach(fixture.rollback)
afterAll(fixture.close)

const body = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})

it.each(['empty', 'filled', 'archived'])(
  'continues from the stored seat count when the field is %s',
  async (field) => {
    const key = 'group_seats'
    await testDb
      .insert(conversationAttributeDefinitions)
      .values({ key, label: 'Seats', fieldType: 'number' })
    const [visitor] = await testDb
      .insert(principal)
      .values({ type: 'anonymous', role: 'user', createdAt: new Date() })
      .returning()
    const [chat] = await testDb
      .insert(conversations)
      .values({ visitorPrincipalId: visitor.id, channel: 'messenger' })
      .returning()
    const condition =
      field === 'archived' ? { op: 'is_empty' } : { op: 'eq', value: field === 'filled' ? 4 : 10 }
    const [rule] = await testDb
      .insert(workflows)
      .values({
        name: 'Group booking',
        class: 'customer_facing',
        status: 'live',
        triggerType: 'message.created',
        graph: {
          nodes: [
            { id: 'start', type: 'trigger' },
            {
              id: 'ask',
              type: 'collect_data',
              body: body('How many seats?'),
              attributeKey: key,
              fieldType: 'number',
              required: true,
            },
            {
              id: 'check',
              type: 'condition',
              condition: { field: 'conversation.attr.' + key, ...condition },
            },
            { id: 'thanks', type: 'message', body: body('Thank you') },
          ],
          edges: [
            { from: 'start', to: 'ask' },
            { from: 'ask', to: 'check' },
            { from: 'check', to: 'thanks' },
          ],
        },
      })
      .returning()
    const run = await runWorkflow(rule, makeConditionContext(), {
      conversationId: chat.id,
      progress: await (await claimedDispatch())(),
    })
    expect(run?.state).toBe('waiting')
    const messages = () =>
      testDb
        .select()
        .from(conversationMessages)
        .where(eq(conversationMessages.conversationId, chat.id))
        .orderBy(conversationMessages.id)
    const [prompt] = await messages()
    const saved = { v: 4, src: 'teammate', at: new Date().toISOString() }
    if (field === 'filled')
      await testDb
        .update(conversations)
        .set({ customAttributes: { [key]: saved } })
        .where(eq(conversations.id, chat.id))
    if (field === 'archived')
      await testDb
        .update(conversationAttributeDefinitions)
        .set({ archivedAt: new Date() })
        .where(eq(conversationAttributeDefinitions.key, key))
    const answer = resolveBlockReply(prompt, false, {
      kind: 'collect',
      inReplyToMessageId: prompt.id,
      value: '10',
    })?.metadata.blockReply
    if (answer?.kind !== 'collect') throw new Error('Expected a seat count')
    const done = await resumeWorkflowRun(run!.id, {
      blockAnswer: answer,
      claimEvent: 'block_engaged',
      expectedWaitSeq: 1,
      progress: await (await claimedDispatch())(),
    })
    expect(done?.state).toBe('done')
    const [after] = await testDb.select().from(conversations).where(eq(conversations.id, chat.id))
    expect(after.customAttributes[key]).toEqual(
      field === 'archived'
        ? undefined
        : field === 'filled'
          ? saved
          : expect.objectContaining({ v: 10, src: 'customer' })
    )
    expect((await messages()).map((m) => m.content)).toEqual(['How many seats?', 'Thank you'])
  }
)
