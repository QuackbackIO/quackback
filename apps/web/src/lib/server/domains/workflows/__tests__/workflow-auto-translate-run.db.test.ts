/**
 * Real-DB proof that a run keeps the Conversations switch it started with:
 * whether workflow messages are translated is copied into the run's cursor, carried
 * through a park, and read on resume, so turning it off mid-run does not
 * change the language halfway. The executor is spied: what it is handed
 * (the translation target) is the engine's whole job here.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createId, type PrincipalId, type UserId, type ConversationId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { conversations, workflowRuns, user, principal, type TiptapContent } from '@/lib/server/db'
import { makeConditionContext } from './workflow-test-utils'
import type { WorkflowGraph } from '@/lib/shared/workflows/graph'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
const { applyAction, scheduleWorkflowResume, resolveCustomerLanguage, workflowMessagesTranslate } =
  vi.hoisted(() => ({
    applyAction: vi.fn().mockResolvedValue({ label: 'ok' }),
    scheduleWorkflowResume: vi.fn().mockResolvedValue(undefined),
    resolveCustomerLanguage: vi.fn(),
    workflowMessagesTranslate: vi.fn(),
  }))
vi.mock('../action.executor', () => ({ applyAction }))
vi.mock('../workflow-wait-queue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../workflow-wait-queue')>()),
  scheduleWorkflowResume,
}))
vi.mock('../workflow-translation-language', () => ({
  resolveCustomerLanguage,
  workflowMessagesTranslate,
}))
vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: vi.fn(async () => ({ enabled: false, timezone: 'UTC', intervals: [] })),
}))
vi.mock('@/lib/server/domains/settings/settings.workflows', () => ({
  getWorkflowAbandonedAutoCloseSettings: vi.fn(async () => ({
    enabled: false,
    waitMinutes: 5,
    keepIfEmailCaptured: true,
  })),
}))

import { createWorkflow, setWorkflowStatus } from '../workflow.service'
import { runWorkflow, resumeWorkflowRun } from '../workflow.engine'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: workflowRuns.id }).from(workflowRuns).limit(0)
  },
})

async function seedConversation(): Promise<ConversationId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: 'Visitor' })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'user', type: 'user', createdAt: new Date() })
  const [row] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: principalId, channel: 'messenger', priority: 'none' })
    .returning()
  return row.id
}

const doc = (text: string): TiptapContent => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})
const graph: WorkflowGraph = {
  nodes: [
    { id: 't', type: 'trigger' },
    { id: 'm1', type: 'message', body: doc('Hello') },
    { id: 'w', type: 'wait', seconds: 60 },
    { id: 'm2', type: 'message', body: doc('Still there?') },
  ],
  edges: [
    { from: 't', to: 'm1' },
    { from: 'm1', to: 'w' },
    { from: 'w', to: 'm2' },
  ],
}
const ctx = () =>
  makeConditionContext({
    conversation: {
      status: 'open',
      channel: 'messenger',
      priority: 'none',
      waitingMinutes: null,
      tagIds: [],
      assignedTeamId: null,
    },
  })

/** The translation target the executor was handed for each send_block. */
const targets = () =>
  applyAction.mock.calls
    .filter(([action]) => (action as { type: string }).type === 'send_block')
    .map(
      ([, wctx]) =>
        (wctx as { resolvedBlockDeps?: { translation?: unknown } }).resolvedBlockDeps
          ?.translation ?? null
    )

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  applyAction.mockClear()
  workflowMessagesTranslate.mockReset()
  workflowMessagesTranslate.mockResolvedValue(true)
  resolveCustomerLanguage.mockReset()
  resolveCustomerLanguage.mockResolvedValue({
    locale: 'fr',
    source: 'visitor_locale',
    mainLanguage: 'en',
    translate: true,
  })
})
afterEach(fixture.rollback)
afterAll(fixture.close)

describe('a translating run', () => {
  it('copies the switch at start and keeps it through a park, even when it is turned off', async () => {
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'Welcome',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      graph,
    })
    await setWorkflowStatus(wf.id, 'live')

    const waiting = await runWorkflow(wf, ctx(), { conversationId })
    expect(waiting?.state).toBe('waiting')
    expect(waiting?.cursor).toMatchObject({ waitKind: 'timer', autoTranslate: true })

    workflowMessagesTranslate.mockResolvedValue(false)
    const done = await resumeWorkflowRun(waiting!.id)
    expect(done?.state).toBe('done')

    const expected = { workflowId: wf.id, sourceLocale: 'en', targetLocale: 'fr' }
    expect(targets()).toEqual([expected, expected])
    expect(resolveCustomerLanguage).toHaveBeenCalledTimes(2)
  })

  it('never translates a run that started with the switch off, whatever the workflow stored', async () => {
    workflowMessagesTranslate.mockResolvedValue(false)
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'Welcome',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      triggerSettings: { autoTranslate: true },
      graph,
    })
    await setWorkflowStatus(wf.id, 'live')
    const waiting = await runWorkflow(wf, ctx(), { conversationId })
    expect(waiting?.cursor).not.toHaveProperty('autoTranslate')

    workflowMessagesTranslate.mockResolvedValue(true)
    await resumeWorkflowRun(waiting!.id)
    expect(targets()).toEqual([null, null])
    expect(resolveCustomerLanguage).not.toHaveBeenCalled()
  })

  it('sends untranslated when the customer reads the main language', async () => {
    resolveCustomerLanguage.mockResolvedValue({
      locale: 'en',
      source: 'main',
      mainLanguage: 'en',
      translate: false,
    })
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'Welcome',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      graph,
    })
    await runWorkflow(wf, ctx(), { conversationId })
    expect(targets()).toEqual([null])
  })
})
