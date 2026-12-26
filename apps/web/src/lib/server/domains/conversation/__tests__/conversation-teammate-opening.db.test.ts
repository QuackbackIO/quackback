import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SlaPolicyId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
const defaultSla = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('@/lib/server/domains/settings/settings.sla-default', () => ({
  getDefaultSlaPolicySettings: defaultSla.read,
}))
vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: async () => ({ enabled: false, timezone: 'UTC', intervals: [] }),
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationMessages,
  conversations,
  eq,
  events,
  inArray,
  jobQueue,
  principal,
  slaPolicies,
} from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { recordTeammateOpening } from '../conversation.webhooks'

const fixture = await createDbTestFixture()
beforeEach(() => fixture.begin())
afterEach(() => fixture.rollback())
afterAll(() => fixture.close())

it('holds both events until the default deadline is set', async () => {
  const [customer, teammate] = await testDb
    .insert(principal)
    .values([
      { role: 'user', type: 'user', createdAt: new Date() },
      { role: 'admin', type: 'user', createdAt: new Date() },
    ])
    .returning()
  const [policy] = await testDb
    .insert(slaPolicies)
    .values({ name: 'Standard', timeToCloseTargetSecs: 3600 })
    .returning()
  const [chat] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: customer!.id, channel: 'messenger' })
    .returning()
  const [message] = await testDb
    .insert(conversationMessages)
    .values({
      conversationId: chat!.id,
      principalId: teammate!.id,
      senderType: 'agent',
      content: 'Your order is ready.',
    })
    .returning()

  const earlier = (await testDb.select({ id: jobQueue.id }).from(jobQueue)).map(({ id }) => id)
  // One event can feed several listeners. Every one of its jobs must wait.
  const opening = async () => {
    const jobs = await testDb.select().from(jobQueue)
    const due = jobs
      .filter(({ id }) => !earlier.includes(id))
      .map(({ runAt }) => runAt.getTime() <= Date.now() + 1000)
    if (due.every((now) => now)) return due.length ? 'due' : 'missing'
    return due.some((now) => now) ? 'partly due' : 'held'
  }
  let whileSettingDeadline = ''
  defaultSla.read.mockImplementation(async () => {
    whileSettingDeadline = await opening()
    return { policyId: policy!.id as SlaPolicyId }
  })

  const actor = { principalId: teammate!.id, principalType: 'user' } as unknown as Actor
  const release = await testDb.transaction((tx) =>
    recordTeammateOpening(
      tx,
      actor,
      { principalId: teammate!.id, displayName: 'Alex' },
      message!,
      chat!
    )
  )
  const saved = await testDb
    .select()
    .from(events)
    .where(inArray(events.entityId, [chat!.id, message!.id]))
  expect(saved.map(({ type }) => type).sort()).toEqual(['conversation.created', 'message.created'])
  // Only a customer's first message rings the team bell.
  expect(saved.find(({ type }) => type === 'message.created')!.payload).toMatchObject({
    isFirstMessage: false,
  })
  expect(await opening()).toBe('held')

  await release()
  expect(whileSettingDeadline).toBe('held')
  expect(await opening()).toBe('due')
  const [after] = await testDb.select().from(conversations).where(eq(conversations.id, chat!.id))
  expect(after!.slaApplied).toMatchObject({ policyId: policy!.id })
})
