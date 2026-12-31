import { createId } from '@quackback/ids'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'

const lines = vi.hoisted(() => [] as string[])
vi.mock('@/lib/server/logger', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/server/logger')>()
  return {
    ...original,
    logger: original.createLogger({
      level: 'warn',
      destination: { write: (line) => void lines.push(line) },
    }),
  }
})
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationMessages,
  conversations,
  db,
  eq,
  events,
  inArray,
  jobQueue,
  officeHoursSchedules,
  principal,
  settings,
  slaEvents,
  slaPolicies,
  workflowRuns,
  workflows,
} from '@/lib/server/db'
import { hydrateEvent } from '@/lib/server/events/outbox'
import { toLegacyEvent } from '@/lib/server/events/to-legacy-event'
import * as defaultSla from '../../settings/settings.sla-default'
import { dispatchWorkflowsForEvent } from '../../workflows/event-trigger'
import type { Actor } from '@/lib/server/policy/types'
import { recordTeammateOpening, recordVisitorEvents } from '../conversation.webhooks'

const fixture = await createDbTestFixture()
beforeEach(() => fixture.begin())
afterEach(() => fixture.rollback())
afterAll(() => fixture.close())

async function openingChat(senderType: 'agent' | 'visitor') {
  const [customer, teammate] = await testDb
    .insert(principal)
    .values([
      { role: 'user', type: 'user', createdAt: new Date() },
      { role: 'admin', type: 'user', createdAt: new Date() },
    ])
    .returning()
  const [chat] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: customer!.id, channel: 'messenger' })
    .returning()
  const sender = senderType === 'agent' ? teammate! : customer!
  const [message] = await testDb
    .insert(conversationMessages)
    .values({
      conversationId: chat!.id,
      principalId: sender.id,
      senderType,
      content: 'Your order is ready.',
    })
    .returning()

  async function record() {
    const actor = { principalId: sender.id, principalType: 'user' } as unknown as Actor
    const author = { principalId: sender.id, displayName: 'Alex' }
    const release = await db.transaction(async (tx) => {
      if (senderType === 'agent') return recordTeammateOpening(tx, actor, author, message!, chat!)
      const result = await recordVisitorEvents(tx, actor, author, message!, chat!, true, false)
      return result.release!
    })
    const saved = await testDb
      .select()
      .from(events)
      .where(inArray(events.entityId, [chat!.id, message!.id]))
    return { release, saved }
  }
  return { chat, record }
}

it('keeps the creation workflow waiting when the teammate opening arrives second', async () => {
  const { chat, record } = await openingChat('agent')
  await withDefaultSla()
  await testDb.insert(workflows).values({
    name: 'Follow up',
    class: 'customer_facing',
    status: 'live',
    triggerType: 'conversation.created',
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'pause', type: 'wait', seconds: 60 },
      ],
      edges: [{ from: 'start', to: 'pause' }],
    },
  })
  const { saved } = await record()
  const deliver = (type: string) =>
    dispatchWorkflowsForEvent(
      toLegacyEvent(hydrateEvent(saved.find((row) => row.type === type)!), 'workflow')
    )
  const runs = () =>
    testDb
      .select({ state: workflowRuns.state })
      .from(workflowRuns)
      .where(eq(workflowRuns.conversationId, chat!.id))
  await deliver('conversation.created')
  expect(await runs()).toEqual([{ state: 'waiting' }])
  await deliver('message.created')
  expect(await runs()).toEqual([{ state: 'waiting' }])
})

async function withDefaultSla() {
  const [policy] = await testDb
    .insert(slaPolicies)
    .values({ name: 'Standard', timeToCloseTargetSecs: 3600 })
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
  await testDb.insert(settings).values({
    name: 'Support',
    slug: 'support',
    createdAt: new Date(),
    metadata: JSON.stringify({ defaultSlaPolicy: { policyId: policy!.id } }),
  })
  return { opening, policy }
}

for (const sender of ['agent', 'visitor'] as const) {
  it.each([
    'missing',
    'deleted',
    'archived',
    'invalid ID',
    'invalid target',
    'invalid schedule',
    'invalid legacy timezone',
    'unreadable legacy hours',
    'malformed widget hours',
    'invalid legacy hours',
    'unreadable workspace hours',
    'malformed setting',
  ])(`records the ${sender} opening without a default SLA (%s)`, async (scenario) => {
    const { chat, record } = await openingChat(sender)
    const { policy } = await withDefaultSla()
    if (scenario === 'archived')
      await testDb
        .update(slaPolicies)
        .set({ deletedAt: new Date() })
        .where(eq(slaPolicies.id, policy.id))
    else if (scenario === 'malformed widget hours') {
      await testDb.update(settings).set({ widgetConfig: '{' })
    } else if (scenario === 'unreadable workspace hours') {
      await testDb.update(settings).set({
        metadata: JSON.stringify({
          defaultSlaPolicy: { policyId: policy.id },
          officeHours: { enabled: true, timezone: 'UTC', intervals: [null] },
        }),
      })
    } else if (scenario === 'invalid legacy timezone' || scenario.endsWith('legacy hours')) {
      const invalidZone = scenario === 'invalid legacy timezone'
      const start = scenario === 'unreadable legacy hours' ? { toString: null } : 'bad'
      const officeHours = {
        enabled: true,
        timezone: invalidZone ? 'Invalid/Zone' : 'UTC',
        days: [{ enabled: true, start: invalidZone ? '09:00' : start, end: '17:00' }],
      }
      await testDb
        .update(settings)
        .set({ widgetConfig: JSON.stringify({ messenger: { officeHours } }) })
    } else if (scenario === 'invalid schedule') {
      const [schedule] = await testDb
        .insert(officeHoursSchedules)
        .values({
          timezone: 'Invalid/Zone',
          intervals: [{ day: 1, start: '09:00', end: '17:00' }],
        })
        .returning()
      await testDb
        .update(slaPolicies)
        .set({ officeHoursScheduleId: schedule.id })
        .where(eq(slaPolicies.id, policy.id))
    } else if (scenario === 'deleted')
      await testDb.delete(slaPolicies).where(eq(slaPolicies.id, policy.id))
    else if (scenario === 'invalid target')
      await testDb
        .update(slaPolicies)
        .set({ timeToCloseTargetSecs: -60 })
        .where(eq(slaPolicies.id, policy.id))
    else {
      const policyId = scenario === 'missing' ? createId('sla_policy') : 'invalid'
      await testDb.update(settings).set({
        metadata:
          scenario === 'malformed setting'
            ? '{'
            : JSON.stringify({ defaultSlaPolicy: { policyId } }),
      })
    }
    lines.length = 0
    const { saved, release } = await record()
    if (
      scenario.includes('hours') ||
      scenario === 'invalid legacy timezone' ||
      scenario === 'invalid schedule'
    ) {
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain(policy.id)
    }
    expect(saved.map(({ type }) => type).sort()).toEqual([
      'conversation.created',
      'message.created',
    ])
    await release()
    const [row] = await testDb.select().from(conversations).where(eq(conversations.id, chat.id))
    expect(row.slaApplied).toBeNull()
    expect(
      await testDb.select().from(slaEvents).where(eq(slaEvents.conversationId, chat.id))
    ).toHaveLength(0)
  })
}

it('holds both events until the default deadline is set', async () => {
  const { record } = await openingChat('agent')
  const { opening } = await withDefaultSla()
  const read = defaultSla.getDefaultSlaPolicySettings
  let whileSettingDeadline = ''
  const lookup = vi
    .spyOn(defaultSla, 'getDefaultSlaPolicySettings')
    .mockImplementationOnce(async (tx) => {
      whileSettingDeadline = await opening()
      return read(tx)
    })
  try {
    const { release } = await record()
    expect(whileSettingDeadline).toBe('held')
    expect(await opening()).toBe('held')
    await release()
    expect(await opening()).toBe('due')
  } finally {
    lookup.mockRestore()
  }
})

it.each(['agent', 'visitor'] as const)('saves the SLA with the %s opening', async (senderType) => {
  const { chat, record } = await openingChat(senderType)
  const { opening, policy } = await withDefaultSla()

  const { release, saved } = await record()
  expect(saved.map(({ type }) => type).sort()).toEqual(['conversation.created', 'message.created'])
  // Only a customer's first message rings the team bell.
  expect(saved.find(({ type }) => type === 'message.created')!.payload).toMatchObject({
    isFirstMessage: senderType === 'visitor',
  })
  expect(await opening()).toBe('held')

  const [beforeRelease] = await testDb
    .select()
    .from(conversations)
    .where(eq(conversations.id, chat!.id))
  expect(beforeRelease!.slaApplied).toMatchObject({ policyId: policy!.id })
  const timeline = await testDb
    .select()
    .from(slaEvents)
    .where(eq(slaEvents.conversationId, chat!.id))
  expect(timeline.map((row) => row.kind)).toEqual(['applied'])
  await release()
  expect(await opening()).toBe('due')
  const [after] = await testDb.select().from(conversations).where(eq(conversations.id, chat!.id))
  expect(after!.slaApplied).toMatchObject({ policyId: policy!.id })
})
