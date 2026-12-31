import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ConversationId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  conversationMessages,
  conversations,
  eq,
  events,
  principal,
  slaEvents,
  teams,
  user,
  webhooks,
  workflows,
} from '@/lib/server/db'
import { hydrateEvent } from '@/lib/server/events/outbox'
import { webhookResolver } from '@/lib/server/events/resolvers/webhook.resolver'
import { toLegacyEvent } from '@/lib/server/events/to-legacy-event'
import type { Actor } from '@/lib/server/policy/types'
import * as chat from '../../conversation/conversation.service'
import { eventToWorkflowTrigger } from '../../workflows/event-trigger'
import { listLiveWorkflowsForTrigger } from '../../workflows/workflow.service'
import { snoozedSpans } from '../sla.pause-history'
import { reconcileSnoozePauses } from '../sla.pause-reconcile'
import { recordStatusChange } from './status-history'
import { createSlaPolicy } from '../sla-policy.service'
import { applySlaToConversation, loadSlaApplied } from '../sla.service'
import { recordSlaFromEvent } from '../sla.event-hooks'
import { sweepOverdueSlaBreaches, sweepSlaBreachTriggers } from '../sla.sweep'

vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: vi.fn(async () => ({ enabled: false, timezone: 'UTC', intervals: [] })),
}))

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationUpdate: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationEvent: vi.fn(),
}))
vi.mock('../../conversation/conversation.notify', () => ({ notifyVisitorMessage: vi.fn() }))
vi.mock('../../conversation-attributes/ai-classification.service', () => ({
  classifyConversationAttributes: vi.fn(async () => {}),
}))
vi.mock('../../channels', () => ({
  requireChannelAdapter: () => ({ deliverLifecycleEvent: vi.fn() }),
}))

const queries: string[] = []
const fixture = await createDbTestFixture({
  logger: { logQuery: (query) => queries.push(query) },
})
const at = (time: string) => new Date('2026-01-05T' + time + ':00Z')
const agent = createId('principal')
const visitor = createId('principal')
const actor: Actor = {
  principalId: agent,
  principalType: 'user',
  role: 'admin',
  segmentIds: new Set(),
}

async function seed(status: 'open' | 'snoozed' | 'closed', pauseOnSnooze = true) {
  const [row] = await testDb
    .insert(conversations)
    .values({
      visitorPrincipalId: visitor,
      status,
      channel: 'messenger',
      source: 'email',
      snoozedUntil: status === 'snoozed' ? at('11:00') : null,
    })
    .returning()
  const policy = await createSlaPolicy({
    name: createId('sla_policy'),
    firstResponseTargetSecs: 3600,
    pauseOnSnooze,
  })
  await applySlaToConversation(row.id, policy.id, at('10:00'))
  return row.id
}

async function replay(id: ConversationId, previousStatus: string, newStatus: string) {
  const rows = await testDb
    .select()
    .from(events)
    .where(and(eq(events.entityId, id), eq(events.type, 'conversation.status_changed')))
  expect(rows).toHaveLength(1)
  expect(rows[0].payload).toMatchObject({ previousStatus, newStatus })
  expect(rows[0].occurredAt).toEqual(at('11:01'))
  const before = await loadSlaApplied(id)
  const log = () => testDb.select().from(slaEvents).where(eq(slaEvents.conversationId, id))
  const entries = await log()
  await recordSlaFromEvent(toLegacyEvent(hydrateEvent(rows[0])))
  expect(await loadSlaApplied(id)).toEqual(before)
  expect(await log()).toEqual(entries)
}

describe('conversation status and SLA commit together', () => {
  beforeEach(async () => {
    queries.length = 0
    await fixture.begin()
    for (const id of [agent, visitor]) {
      const userId = createId('user')
      await testDb.insert(user).values({ id: userId, name: id })
      await testDb.insert(principal).values({
        id,
        userId,
        role: id === agent ? 'admin' : 'member',
        type: 'user',
        createdAt: new Date(),
      })
    }
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(at('11:01'))
  })
  afterEach(async () => {
    vi.useRealTimers()
    await fixture.rollback()
  })
  afterAll(fixture.close)

  it.each(['manual', 'timed'])('pauses on %s snooze before reactions', async (kind) => {
    const id = await seed('open')
    const row =
      kind === 'manual'
        ? await chat.setConversationStatus(id, 'snoozed', actor)
        : await chat.snoozeConversation(id, at('12:00'), actor)
    expect(await loadSlaApplied(id)).toMatchObject({ pausedAt: at('11:01').toISOString() })
    expect(row.slaApplied).toEqual(await loadSlaApplied(id))
    await replay(id, 'open', 'snoozed')
  })

  it.each(['open', 'closed', 'timer', 'priority', 'assignee', 'team', 'end', 'spam'] as const)(
    'resumes on %s before reactions',
    async (kind) => {
      const id = await seed('snoozed')
      switch (kind) {
        case 'open':
        case 'closed':
          await chat.setConversationStatus(id, kind, actor)
          break
        case 'timer':
          await chat.sweepDueSnoozedConversations()
          break
        case 'priority':
          await chat.setConversationPriority(id, 'urgent', actor)
          break
        case 'assignee':
          await chat.assignConversation(id, agent, actor)
          break
        case 'team': {
          const [team] = await testDb.insert(teams).values({ name: 'Help' }).returning()
          await chat.assignTeam(id, team.id, actor, undefined, { keepAgent: true })
          break
        }
        case 'end':
          await chat.endConversation(id, 'spam', null, actor)
          break
        case 'spam':
          await chat.autoFileConversationAsSpam(id)
          break
      }
      expect(await loadSlaApplied(id)).toMatchObject({
        pausedAt: null,
        firstResponseDueAt: at('12:01').toISOString(),
        pausedSpans: [{ from: at('10:00').toISOString(), until: at('11:01').toISOString() }],
      })
      await replay(id, 'snoozed', ['closed', 'end', 'spam'].includes(kind) ? 'closed' : 'open')
    }
  )

  it.each(['closed', 'open'] as const)('records a restore from spam when %s', async (status) => {
    const id = await seed(status)
    await testDb.update(conversations).set({ endReason: 'spam' }).where(eq(conversations.id, id))
    await chat.restoreConversationFromSpam(id, actor)
    await replay(id, status, 'open')
  })

  it.each([
    ['visitor', 'snoozed'],
    ['visitor', 'closed'],
    ['agent', 'closed'],
    ['assistant', 'closed'],
    ['handoff', 'snoozed'],
  ] as const)('reopens silently on %s from %s', async (kind, status) => {
    const id = await seed(status)
    const triggerType = 'conversation.status_changed'
    const [hook] = await testDb
      .insert(webhooks)
      .values({
        createdById: agent,
        url: 'https://hooks.example.invalid/status',
        secret: 'unused',
        events: [triggerType],
        createdAt: at('10:00'),
      })
      .returning()
    const [workflow] = await testDb
      .insert(workflows)
      .values({
        name: 'On status change',
        class: 'background',
        status: 'live',
        triggerType,
        graph: { nodes: [{ id: 'start', type: 'trigger' }], edges: [] },
      })
      .returning()
    const deliveries = async () => {
      const rows = await testDb.select().from(events).where(eq(events.entityId, id))
      const targets = []
      for (const row of rows) {
        const event = hydrateEvent(row)
        const hooks = await webhookResolver.resolve(event)
        if (hooks.some((target) => target.deliveryKey === hook.id)) targets.push(hook.id)
        const trigger = eventToWorkflowTrigger(toLegacyEvent(event))
        if (trigger) {
          const matches = await listLiveWorkflowsForTrigger(trigger.triggerType)
          if (matches.some((match) => match.id === workflow.id)) targets.push(workflow.id)
        }
      }
      return targets
    }
    if (kind === 'agent') {
      await chat.sendAgentMessage(
        id,
        'Hello',
        { principalId: agent },
        actor,
        undefined,
        undefined,
        undefined,
        { notifyCustomer: false }
      )
    } else if (kind === 'assistant') {
      await chat.appendAssistantReply(id, 'Hello', { principalId: agent }, { waiting: false })
    } else if (kind === 'visitor') {
      await chat.sendVisitorMessage(
        { conversationId: id, content: 'Hello' },
        { principalId: visitor },
        { ...actor, role: 'user', principalId: visitor },
        undefined,
        { fromTicketThread: true }
      )
    } else {
      await testDb.transaction((tx) => chat.stageAssistantHandoff(tx, id, agent))
    }
    const [row] = await testDb.select().from(conversations).where(eq(conversations.id, id))
    expect(row.status).toBe('open')
    expect(row.slaApplied).toMatchObject({
      pausedAt: null,
      firstResponseDueAt: at(status === 'snoozed' ? '12:01' : '11:00').toISOString(),
    })
    expect(await deliveries()).toEqual([])
    await chat.setConversationStatus(id, 'snoozed', actor)
    expect(await deliveries()).toEqual([hook.id, workflow.id])
  })

  it('does not revive a snooze on replay after a silent handoff and reapplication', async () => {
    const id = await seed('open')
    vi.setSystemTime(at('10:15'))
    await chat.setConversationStatus(id, 'snoozed', actor)
    vi.setSystemTime(at('10:30'))
    await testDb.transaction((tx) => chat.stageAssistantHandoff(tx, id, agent))
    const stamp = await loadSlaApplied(id)
    expect(stamp).toMatchObject({ pausedAt: null, firstResponseDueAt: at('11:15').toISOString() })
    const next = await applySlaToConversation(id, stamp!.policyId, at('10:45'))
    await reconcileSnoozePauses(id, at('11:00'))
    expect(await loadSlaApplied(id)).toEqual(next)
    expect(await snoozedSpans(id, at('10:00'))).toEqual([{ from: at('10:15'), until: at('10:30') }])
  })

  it('does not pause a new clock for a snooze that ended without a status event', async () => {
    const id = await seed('open', false)
    await chat.setConversationStatus(id, 'snoozed', actor)
    await testDb.transaction((tx) => chat.stageAssistantHandoff(tx, id, agent))
    const policy = await createSlaPolicy({
      name: createId('sla_policy'),
      firstResponseTargetSecs: 3600,
    })
    const applied = await applySlaToConversation(id, policy.id, at('11:05'))
    await reconcileSnoozePauses(id, at('11:06'))
    expect(await loadSlaApplied(id)).toEqual(applied)
    await testDb.insert(conversationMessages).values({
      conversationId: id,
      principalId: visitor,
      senderType: 'visitor',
      content: 'Hello',
      createdAt: at('11:09'),
    })
    await reconcileSnoozePauses(id, at('11:10'))
    expect(await loadSlaApplied(id)).toEqual(applied)
  })

  it('counts active time between snoozes when the first wake reaction is still queued', async () => {
    const id = await seed('open')
    vi.setSystemTime(at('10:05'))
    await chat.setConversationStatus(id, 'snoozed', actor)
    await testDb.update(conversations).set({ status: 'open' }).where(eq(conversations.id, id))
    await recordStatusChange('conversation', id, 'snoozed', 'open', at('10:15'))

    vi.setSystemTime(at('10:30'))
    await chat.setConversationStatus(id, 'snoozed', actor)
    vi.setSystemTime(at('10:50'))
    await chat.setConversationStatus(id, 'open', actor)
    await reconcileSnoozePauses(id, at('11:00'))
    expect(await loadSlaApplied(id)).toMatchObject({
      pausedAt: null,
      firstResponseDueAt: at('11:30').toISOString(),
      pausedSpans: [
        { from: at('10:05').toISOString(), until: at('10:15').toISOString() },
        { from: at('10:30').toISOString(), until: at('10:50').toISOString() },
      ],
    })
  })

  it('settles a silent wake before the legacy snooze reaction runs', async () => {
    const id = await seed('open')
    await testDb.update(conversations).set({ status: 'snoozed' }).where(eq(conversations.id, id))
    await recordStatusChange('conversation', id, 'open', 'snoozed', at('10:30'))
    await testDb.transaction((tx) => chat.stageAssistantHandoff(tx, id, agent))
    const stamp = await loadSlaApplied(id)
    expect(stamp).toMatchObject({ pausedAt: null, firstResponseDueAt: at('11:31').toISOString() })
    await reconcileSnoozePauses(id, at('11:10'))
    expect(await loadSlaApplied(id)).toEqual(stamp)
  })

  it.each(['spam', 'handoff'])('locks the conversation before the %s update', async (kind) => {
    const id = await seed('snoozed')
    queries.length = 0
    if (kind === 'spam') await chat.autoFileConversationAsSpam(id)
    else await testDb.transaction((tx) => chat.stageAssistantHandoff(tx, id, agent))
    const first = queries.find((query) => /"conversations"/.test(query))
    expect(first).toMatch(/from "conversations".*for no key update/i)
  })

  it('skips locked conversations when claiming due timers', async () => {
    await seed('snoozed')
    expect(await chat.sweepDueSnoozedConversations()).toEqual({ woken: 1 })
    expect(
      queries.some((query) => /from "conversations".*for (no key )?update skip locked/i.test(query))
    ).toBe(true)
  })

  it('rolls back only the failed wake and retries it on the next sweep', async () => {
    const ids = [await seed('snoozed'), await seed('snoozed'), await seed('snoozed')]
    const outbox = await import('@/lib/server/events/outbox-dispatch')
    const write = vi
      .spyOn(outbox, 'writeEventToOutbox')
      .mockRejectedValueOnce(new Error('outbox unavailable'))
    try {
      expect(await chat.sweepDueSnoozedConversations()).toEqual({ woken: 2 })
    } finally {
      write.mockRestore()
    }
    const rows = await testDb.select().from(conversations)
    expect(rows.filter((row) => row.status === 'snoozed')).toHaveLength(1)
    for (const row of rows) {
      if (row.status === 'snoozed') {
        expect(row.snoozedUntil).toEqual(at('11:00'))
        expect(row.slaApplied).toMatchObject({ pausedAt: at('10:00').toISOString() })
      } else {
        expect(row.snoozedUntil).toBeNull()
        expect(row.slaApplied).toMatchObject({
          pausedAt: null,
          firstResponseDueAt: at('12:01').toISOString(),
        })
      }
    }
    expect(await chat.sweepDueSnoozedConversations()).toEqual({ woken: 1 })
    for (const id of ids) await replay(id, 'snoozed', 'open')
  })

  it('rolls back the timed snooze when its status event fails', async () => {
    const id = await seed('open')
    const outbox = await import('@/lib/server/events/outbox-dispatch')
    const write = vi
      .spyOn(outbox, 'writeEventToOutbox')
      .mockRejectedValueOnce(new Error('outbox unavailable'))
    try {
      await expect(chat.snoozeConversation(id, at('12:00'), actor)).rejects.toThrow(
        'outbox unavailable'
      )
    } finally {
      write.mockRestore()
    }
    const [row] = await testDb.select().from(conversations).where(eq(conversations.id, id))
    expect(row.status).toBe('open')
    expect(row.slaApplied).toMatchObject({ pausedAt: null, pauseRevision: 0 })
  })

  it.each(['manual', 'handoff'])(
    'stays awake after a snooze and %s wake in the same millisecond',
    async (kind) => {
      const id = await seed('open')
      await chat.setConversationStatus(id, 'snoozed', actor)
      if (kind === 'manual') await chat.setConversationStatus(id, 'open', actor)
      else await testDb.transaction((tx) => chat.stageAssistantHandoff(tx, id, agent))
      const stamp = await loadSlaApplied(id)
      expect(stamp).toMatchObject({
        pausedAt: null,
        pauseRevision: 2,
        firstResponseDueAt: at('11:00').toISOString(),
      })
      await testDb.insert(conversationMessages).values({
        conversationId: id,
        principalId: visitor,
        senderType: 'visitor',
        content: 'Later',
        createdAt: at('11:10'),
      })
      for (const row of await testDb.select().from(events).where(eq(events.entityId, id))) {
        await recordSlaFromEvent(toLegacyEvent(hydrateEvent(row)))
      }
      expect(await loadSlaApplied(id)).toEqual(stamp)
    }
  )

  it('allows a snooze without running a legacy test customer clock', async () => {
    const { getOrCreateTestCustomer } = await import('@/lib/server/test-customer')
    const customer = await getOrCreateTestCustomer(agent, 'en')
    const id = await seed('open')
    const before = await loadSlaApplied(id)
    await testDb
      .update(conversations)
      .set({ visitorPrincipalId: customer.id })
      .where(eq(conversations.id, id))
    const row = await chat.setConversationStatus(id, 'snoozed', actor)
    expect(row.status).toBe('snoozed')
    expect(row.slaApplied).toEqual(before)
  })

  it('keeps a running clock for a policy that opts out', async () => {
    const id = await seed('open', false)
    const before = await loadSlaApplied(id)
    await chat.snoozeConversation(id, null, actor)
    expect(await loadSlaApplied(id)).toEqual(before)
    await replay(id, 'open', 'snoozed')
  })

  it('reaches a real breach behind a full batch of snoozed conversations', async () => {
    vi.setSystemTime(at('10:55'))
    const first = await seed('open')
    await chat.setConversationStatus(first, 'snoozed', actor)
    const slaApplied = await loadSlaApplied(first)
    await testDb.insert(conversations).values(
      Array.from({ length: 499 }, () => ({
        visitorPrincipalId: visitor,
        status: 'snoozed' as const,
        channel: 'messenger' as const,
        slaApplied,
      }))
    )
    const due = await seed('open')
    const now = at('11:01')
    expect((await sweepSlaBreachTriggers(now)).map((c) => c.conversationId)).toEqual([due])
    expect(await sweepOverdueSlaBreaches(now)).toEqual({ recorded: 1 })
    expect((await loadSlaApplied(due))?.firstResponseBreachedAt).toEqual(now.toISOString())
  })
})
