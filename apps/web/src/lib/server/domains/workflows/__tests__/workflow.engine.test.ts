/**
 * Real-DB coverage for the workflow run engine (§4.6, Slice 5d-i). The engine's
 * job is orchestration: walk the graph, invoke the shared executor for each
 * planned action in order, and record the run + timeline. The action *effects* are
 * covered by action.executor + sla.service tests, so here applyAction is spied
 * (the real conversation mutations emit realtime/events that need runtime config)
 * while the workflow_runs / workflow_run_events writes stay real. Runs inside the
 * fixture rollback.
 */
import { randomUUID } from 'node:crypto'
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import {
  createId,
  toUuid,
  type PrincipalId,
  type UserId,
  type ConversationId,
} from '@quackback/ids'

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  apiKeys,
  events,
  conversations,
  conversationMessages,
  workflowRuns,
  workflowRunEvents,
  workflows,
  user,
  principal,
  eq,
  and,
  sql,
} from '@/lib/server/db'
import type { ConditionContext } from '@/lib/shared/workflows/condition.evaluator'
import type { WorkflowGraph } from '@/lib/shared/workflows/graph'
import { assistantGraph, makeConditionContext } from './workflow-test-utils'
import type { WorkflowContext } from '../action.executor'
import { claimedDispatch } from './dispatch-fixture'
import { interruptWithReason } from '../workflow-failure'
import {
  beginAction,
  finishAction,
  reclaimCheckpoint,
  startCheckpoint,
} from '../workflow-checkpoint'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

// Spy the executor — the engine only orchestrates; action effects are tested
// against the real services elsewhere. vi.hoisted so it exists at mock-factory time.
const { applyAction, scheduleWorkflowResume } = vi.hoisted(() => ({
  applyAction: vi.fn().mockResolvedValue('ok'),
  scheduleWorkflowResume: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../action.executor', () => ({ applyAction }))
// The durable-wait timer is BullMQ; the engine's scheduling call is spied here,
// keeping the rest of the module (workflowWaitJobId) real so tests can rebuild
// the job id a scheduled call would have used.
vi.mock('../workflow-wait-queue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../workflow-wait-queue')>()),
  scheduleWorkflowResume,
}))
// Wrapped, delegating to the real resolver by default, so a test can inject a
// one-shot failure mid-resume without changing any other test's behavior.
vi.mock('../condition.context', async (importOriginal) => {
  const original = await importOriginal<typeof import('../condition.context')>()
  return { ...original, resolveConditionContext: vi.fn(original.resolveConditionContext) }
})
// Resume rebuilds its condition context, which reads the workspace office-hours
// schedule from the settings blob — the fixture has no settings row, so pin the
// default (disabled = 24/7) like condition.context.test.ts does.
vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: vi.fn(async () => ({
    enabled: false,
    timezone: 'UTC',
    intervals: [],
  })),
}))
// Abandoned-journey auto-close (stamped into an input wait's cursor at park
// time) is read the same way office-hours is above: the fixture has no
// settings row, so pin the (disabled) default here and let individual tests
// override it with mockResolvedValueOnce for the on/off matrix.
const { getWorkflowAbandonedAutoCloseSettings } = vi.hoisted(() => ({
  getWorkflowAbandonedAutoCloseSettings: vi.fn(async () => ({
    enabled: false,
    waitMinutes: 5,
    keepIfEmailCaptured: true,
  })),
}))
vi.mock('@/lib/server/domains/settings/settings.workflows', () => ({
  getWorkflowAbandonedAutoCloseSettings,
}))
// Same wrap-not-replace treatment as condition.context above (SF8): applyAction
// itself is fully mocked in this file, so send_block's OWN internal calls to
// these never happen here — these spies exist purely to prove
// applyPlanAndSettle's hoisted per-plan resolution (see workflow.engine.ts)
// calls each exactly once per plan, however many send_block actions it has.
vi.mock('../workflow-variables', async (importOriginal) => {
  const original = await importOriginal<typeof import('../workflow-variables')>()
  return { ...original, resolveWorkflowVariables: vi.fn(original.resolveWorkflowVariables) }
})
vi.mock('@/lib/server/domains/assistant/assistant.principal', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@/lib/server/domains/assistant/assistant.principal')>()
  return { ...original, ensureAssistantPrincipal: vi.fn(original.ensureAssistantPrincipal) }
})

import {
  createWorkflow,
  setWorkflowStatus,
  updateWorkflow,
  softDeleteWorkflow,
} from '../workflow.service'
import {
  planWorkflow,
  runWorkflow,
  resumeWorkflowRun,
  interruptWaitingRuns,
  resumeRunWaitingOnRating,
} from '../workflow.engine'
import { savedRating } from '../workflow-rating'
import { workflowWaitJobId } from '../workflow-wait-queue'
import { resolveConditionContext } from '../condition.context'
import { resolveWorkflowVariables } from '../workflow-variables'
import { ensureAssistantPrincipal } from '@/lib/server/domains/assistant/assistant.principal'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: workflowRuns.id, customerFacing: workflowRuns.customerFacing })
      .from(workflowRuns)
      .limit(0)
    await db.select({ id: conversations.id }).from(conversations).limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

/** A standalone principal, not tied to any conversation — used as a
 *  frequency-cap subject shared across multiple conversations' runs. */
async function seedPrincipal(): Promise<PrincipalId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: `Person-${suffix()}` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'member', type: 'user', createdAt: new Date() })
  return principalId
}

async function seedConversation(): Promise<ConversationId> {
  const principalId = await seedPrincipal()
  const [row] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: principalId, channel: 'messenger', priority: 'none' })
    .returning()
  return row.id
}

const ctx = (status = 'open'): ConditionContext =>
  makeConditionContext({
    conversation: {
      status,
      channel: 'messenger',
      priority: 'none',
      waitingMinutes: null,
      tagIds: [],
      assignedTeamId: null,
    },
  })

beforeEach(() => {
  applyAction.mockClear()
  scheduleWorkflowResume.mockClear()
  getWorkflowAbandonedAutoCloseSettings.mockClear()
})

describe.skipIf(!fixture.available)('runWorkflow (real DB, rolled back)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('rolls back a stale worker’s run and timeline when another worker owns the lease', async () => {
    const read = await claimedDispatch()
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'Close',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'act', type: 'action', action: { type: 'close' } },
        ],
        edges: [{ from: 't', to: 'act' }],
      },
    })

    await expect(
      runWorkflow(wf, ctx(), { conversationId, progress: await read(randomUUID()) })
    ).rejects.toThrow('lease lost')
    expect(
      await testDb.select().from(workflowRuns).where(eq(workflowRuns.workflowId, wf.id))
    ).toEqual([])
    expect(
      await testDb.select().from(workflowRunEvents).where(eq(workflowRunEvents.workflowId, wf.id))
    ).toEqual([])
    expect(applyAction).not.toHaveBeenCalled()
    const retry = await read()
    expect(retry.pending([wf])).toEqual([wf])
    const run = await runWorkflow(wf, ctx(), { conversationId, progress: retry })
    expect(run?.state).toBe('done')
    expect(applyAction).toHaveBeenCalledTimes(1)
    expect((await read()).pending([wf])).toEqual([])
  })

  it('only the current lease of the original dispatch can take over a checkpoint', async () => {
    const read = await claimedDispatch()
    const id = (await read()).jobId
    const flow = await createWorkflow({
      name: 'After takeover',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'last', type: 'action', action: { type: 'close' } },
        ],
        edges: [{ from: 't', to: 'last' }],
      },
    })
    const [original] = await testDb
      .insert(workflowRuns)
      .values({
        workflowId: flow.id,
        conversationId: await seedConversation(),
        cursor: startCheckpoint(id),
      })
      .returning()
    const leaseToken = randomUUID()
    const other = await claimedDispatch()
    const otherId = (await other()).jobId
    await testDb.execute(
      sql`UPDATE job_queue SET lease_token=${leaseToken} WHERE id IN (${id}, ${otherId})`
    )
    expect(await reclaimCheckpoint({ id, leaseToken: randomUUID() }, original.id)).toBeNull()
    expect(await reclaimCheckpoint({ id: otherId, leaseToken }, original.id)).toBeNull()
    const resumed = await reclaimCheckpoint({ id, leaseToken }, original.id)
    expect(resumed?.id).toBe(original.id)
    expect(await beginAction(original, { type: 'close' })).toBe(false)
    expect(await finishAction(original, 0)).toBe(false)
    expect(await interruptWithReason(original, 'action_failed:close')).toBeNull()
    expect(await finishAction(resumed!, 0)).toBe(true)
    expect(
      await testDb.select().from(workflowRunEvents).where(eq(workflowRunEvents.runId, original.id))
    ).toEqual([])
  })

  it('rolls back the interruption if its reason cannot be committed', async () => {
    const wf = await createWorkflow({
      name: 'Failure receipt',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'last', type: 'action', action: { type: 'close' } },
        ],
        edges: [{ from: 't', to: 'last' }],
      },
    })
    const [run] = await testDb
      .insert(workflowRuns)
      .values({
        workflowId: wf.id,
        conversationId: await seedConversation(),
        cursor: startCheckpoint(randomUUID()),
      })
      .returning()
    // Refuse only the event insert via its workflow foreign key.
    const invalid = { ...run, workflowId: createId('workflow') }
    await expect(interruptWithReason(invalid, 'action_failed:close')).rejects.toThrow()
    const [after] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
    expect(after).toMatchObject({ state: 'running', cursor: run.cursor })
    expect(await interruptWithReason(run, 'action_failed:close')).toMatchObject({
      state: 'interrupted',
    })
    expect(await interruptWithReason(run, 'action_failed:close')).toBeNull()
    expect(
      await testDb.select().from(workflowRunEvents).where(eq(workflowRunEvents.runId, run.id))
    ).toMatchObject([{ kind: 'action_failed:close' }])
  })

  it('keeps a rolled-back background start eligible when a sibling commits later', async () => {
    const read = await claimedDispatch()
    const progress = await read()
    const rule = (name: string) =>
      createWorkflow({
        name,
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'act', type: 'action', action: { type: 'close' } },
          ],
          edges: [{ from: 't', to: 'act' }],
        },
      })
    const first = await rule('First')
    const second = await rule('Second')
    progress.selectBackground([first, second])
    await expect(
      testDb.transaction(async (tx) => {
        await progress.recordStart(tx, first)
        throw new Error('timeline unavailable')
      })
    ).rejects.toThrow('timeline unavailable')
    await testDb.transaction((tx) => progress.recordStart(tx, second))
    expect((await read()).pending([first, second])).toEqual([first])
  })

  it('replays the original branch only for the same revision and keeps customer text out of the receipt', async () => {
    const read = await claimedDispatch()
    const progress = await read()
    const sibling = await createWorkflow({
      name: 'Notify the right team',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          {
            id: 'b',
            type: 'branch',
            branches: [
              {
                key: 'urgent',
                condition: { field: 'conversation.priority', op: 'eq', value: 'urgent' },
              },
              {
                key: 'normal',
                condition: { field: 'conversation.priority', op: 'eq', value: 'none' },
              },
            ],
          },
          { id: 'call', type: 'action', action: { type: 'add_note', body: 'Call the customer' } },
          { id: 'log', type: 'action', action: { type: 'add_note', body: 'Schedule a check-in' } },
        ],
        edges: [
          { from: 't', to: 'b' },
          { from: 'b', to: 'call', branch: 'urgent' },
          { from: 'b', to: 'log', branch: 'normal' },
        ],
      },
    })
    const first = await createWorkflow({
      name: 'Escalate',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'p', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
        ],
        edges: [{ from: 't', to: 'p' }],
      },
    })
    const before = planWorkflow(sibling, ctx(), progress)
    expect(before?.actions).toEqual([{ type: 'add_note', body: 'Schedule a check-in' }])
    progress.selectBackground([first, sibling])
    await testDb.transaction((tx) => progress.recordStart(tx, first))

    const retry = await read()
    expect(retry.previous.remaining).toEqual({
      [sibling.id]: { revision: sibling.updatedAt.getTime(), choices: [false, true] },
    })
    const edited = { ...sibling, updatedAt: new Date(sibling.updatedAt.getTime() + 1) }
    expect(retry.pending([first, edited])).toEqual([])
    expect(retry.pending([first, sibling])).toEqual([sibling])
    const changed = ctx()
    changed.conversation.priority = 'urgent'
    expect(planWorkflow(sibling, changed, retry)).toEqual(before)
    expect(planWorkflow(sibling, changed)?.actions).toEqual([
      { type: 'add_note', body: 'Call the customer' },
    ])
  })

  it('runs each planned action in order and records a completed run + timeline', async () => {
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'Escalate + close',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'a1', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          { id: 'a2', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'a1' },
          { from: 'a1', to: 'a2' },
        ],
      },
    })

    const run = await runWorkflow(wf, ctx(), { conversationId })
    expect(run?.state).toBe('done')
    expect(run?.endedAt).not.toBeNull()

    // Both actions dispatched, in order, against this conversation.
    expect(applyAction).toHaveBeenCalledTimes(2)
    expect(applyAction.mock.calls[0][0]).toEqual({ type: 'set_priority', priority: 'urgent' })
    expect(applyAction.mock.calls[1][0]).toEqual({ type: 'close' })
    expect(applyAction.mock.calls[0][1]).toMatchObject({ conversationId })

    const events = await testDb
      .select()
      .from(workflowRunEvents)
      .where(eq(workflowRunEvents.runId, run!.id))
    expect(events.map((e) => e.kind).sort()).toEqual(['completed', 'started'])
  })

  it('pauses at a wait with a resume cursor, running only the pre-wait actions', async () => {
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'Escalate, wait, close',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'a1', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          { id: 'w', type: 'wait', seconds: 3600 },
          { id: 'a2', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'a1' },
          { from: 'a1', to: 'w' },
          { from: 'w', to: 'a2' },
        ],
      },
    })

    const run = await runWorkflow(wf, ctx(), { conversationId })
    expect(run?.state).toBe('waiting')
    expect(run?.cursor).toMatchObject({ resumeNodeId: 'a2', waitSeconds: 3600 })
    // A plain timer wait is untouched by abandoned auto-close: no expiresAt
    // field at all (the setting only ever applies to an 'input' park), and
    // the setting isn't even read for one.
    expect(run?.cursor).not.toHaveProperty('expiresAt')
    expect(getWorkflowAbandonedAutoCloseSettings).not.toHaveBeenCalled()
    // Only the pre-wait action ran; the post-wait one waits for resume.
    expect(applyAction).toHaveBeenCalledTimes(1)
    expect(applyAction.mock.calls[0][0]).toEqual({ type: 'set_priority', priority: 'urgent' })
    // The durable timer was scheduled for this run, keyed to its first wait.
    expect(scheduleWorkflowResume).toHaveBeenCalledWith(
      run!.id,
      3600,
      1,
      expect.objectContaining({ execute: expect.any(Function) })
    )

    const events = await testDb
      .select()
      .from(workflowRunEvents)
      .where(eq(workflowRunEvents.runId, run!.id))
    expect(events.map((e) => e.kind).sort()).toEqual(['started', 'waiting'])
  })

  it('resumes a waiting run from its cursor and completes it', async () => {
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'wait then close',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'w', type: 'wait', seconds: 60 },
          { id: 'a', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'w' },
          { from: 'w', to: 'a' },
        ],
      },
    })
    await setWorkflowStatus(wf.id, 'live') // a resume only acts on a live workflow
    const waiting = await runWorkflow(wf, ctx(), { conversationId })
    expect(waiting?.state).toBe('waiting')
    expect(applyAction).not.toHaveBeenCalled() // nothing before the wait

    // The timer fires -> resume walks from the cursor and runs the tail.
    const resumed = await resumeWorkflowRun(waiting!.id)
    expect(resumed?.state).toBe('done')
    expect(resumed?.endedAt).not.toBeNull()
    expect(applyAction).toHaveBeenCalledTimes(1)
    expect(applyAction.mock.calls[0][0]).toEqual({ type: 'close' })
  })

  it('runs its actions under the workflow channel, fresh and resumed, whatever started it', async () => {
    const { getAuditAttribution, runWithAuditAttribution } =
      await import('@/lib/server/audit/attribution')
    const seen: unknown[] = []
    applyAction.mockImplementation(async () => {
      seen.push(getAuditAttribution())
      return 'ok'
    })
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'Escalate, wait, close',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'a1', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          { id: 'w', type: 'wait', seconds: 60 },
          { id: 'a2', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'a1' },
          { from: 'a1', to: 'w' },
          { from: 'w', to: 'a2' },
        ],
      },
    })
    await setWorkflowStatus(wf.id, 'live')

    // Started by an API write: the workflow, not the key, made these changes.
    const waiting = await runWithAuditAttribution(
      { channel: 'api', credentialKind: 'api_key', clientName: 'Zapier' },
      () => runWorkflow(wf, ctx(), { conversationId })
    )
    expect(waiting?.state).toBe('waiting')
    await runWithAuditAttribution({ channel: 'system' }, () => resumeWorkflowRun(waiting!.id))

    const expected = { channel: 'workflow', clientName: 'Escalate, wait, close' }
    expect(seen).toEqual([expected, expected])
    applyAction.mockResolvedValue('ok')
  })

  it('does not resume a run that was interrupted while waiting', async () => {
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'wait then close',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'w', type: 'wait', seconds: 60 },
          { id: 'a', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'w' },
          { from: 'w', to: 'a' },
        ],
      },
    })
    const waiting = await runWorkflow(wf, ctx(), { conversationId })

    // A reply/close interrupts every waiting run on the conversation.
    expect(await interruptWaitingRuns(conversationId)).toBe(1)

    // A late timer resolves to a no-op: the tail never runs.
    expect(await resumeWorkflowRun(waiting!.id)).toBeNull()
    expect(applyAction).not.toHaveBeenCalled()
  })

  it('schedules a distinct durable-timer job id for each wait in a single run', async () => {
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'wait, act, wait, act',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'w1', type: 'wait', seconds: 60 },
          { id: 'a1', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          { id: 'w2', type: 'wait', seconds: 120 },
          { id: 'a2', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'w1' },
          { from: 'w1', to: 'a1' },
          { from: 'a1', to: 'w2' },
          { from: 'w2', to: 'a2' },
        ],
      },
    })
    await setWorkflowStatus(wf.id, 'live')

    const parkedAtFirstWait = await runWorkflow(wf, ctx(), { conversationId })
    expect(parkedAtFirstWait?.state).toBe('waiting')

    // Resuming the first wait runs a1, then parks again at the second wait —
    // this is the case that used to strand: the old jobId was keyed by run id
    // alone, so this second schedule call would dedupe against the first.
    const parkedAtSecondWait = await resumeWorkflowRun(parkedAtFirstWait!.id)
    expect(parkedAtSecondWait?.state).toBe('waiting')
    expect(parkedAtSecondWait?.id).toBe(parkedAtFirstWait!.id) // same run throughout

    const done = await resumeWorkflowRun(parkedAtFirstWait!.id)
    expect(done?.state).toBe('done')

    expect(scheduleWorkflowResume).toHaveBeenCalledTimes(2)
    const [, , firstWaitSeq] = scheduleWorkflowResume.mock.calls[0]
    const [, , secondWaitSeq] = scheduleWorkflowResume.mock.calls[1]
    const firstJobId = workflowWaitJobId(parkedAtFirstWait!.id, firstWaitSeq as number)
    const secondJobId = workflowWaitJobId(parkedAtFirstWait!.id, secondWaitSeq as number)
    expect(firstJobId).not.toBe(secondJobId)
  })

  it('rejects a second resume once a run has been claimed, running nothing', async () => {
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'wait then close',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'w', type: 'wait', seconds: 60 },
          { id: 'a', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'w' },
          { from: 'w', to: 'a' },
        ],
      },
    })
    await setWorkflowStatus(wf.id, 'live')
    const waiting = await runWorkflow(wf, ctx(), { conversationId })

    // Simulate another resume attempt already having claimed this run (flipped
    // it to 'running') but not yet having settled it — e.g. it is still mid
    // action, or it crashed before reaching a settle.
    await testDb
      .update(workflowRuns)
      .set({ state: 'running' })
      .where(eq(workflowRuns.id, waiting!.id))

    const second = await resumeWorkflowRun(waiting!.id)
    expect(second).toBeNull() // the atomic claim only matches state = 'waiting'
    expect(applyAction).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'leaves a newer claim of the same run alone (another action pending: %s)',
    async (anotherAction) => {
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Wait and prioritise',
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'w', type: 'wait', seconds: 60 },
            { id: 'a', type: 'action', action: { type: 'set_priority', priority: 'high' } },
            ...(anotherAction
              ? [{ id: 'b', type: 'action' as const, action: { type: 'close' as const } }]
              : []),
          ],
          edges: [
            { from: 't', to: 'w' },
            { from: 'w', to: 'a' },
            ...(anotherAction ? [{ from: 'a', to: 'b' }] : []),
          ],
        },
      })
      await setWorkflowStatus(wf.id, 'live')
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      const newer = { ...waiting!.cursor, resumedAt: new Date(Date.now() + 60_000).toISOString() }
      applyAction.mockImplementationOnce(async () => {
        await testDb
          .update(workflowRuns)
          .set({ cursor: newer })
          .where(eq(workflowRuns.id, waiting!.id))
        return 'ok'
      })

      const result = await resumeWorkflowRun(waiting!.id)
      expect(applyAction).toHaveBeenCalledTimes(1)
      expect(result).toMatchObject({ state: 'running', cursor: newer, endedAt: null })
    }
  )

  it('keeps a run interrupted (not resurrected) when the interrupt lands mid-run, before the settle', async () => {
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'act then wait',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'a', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          { id: 'w', type: 'wait', seconds: 60 },
          { id: 'a2', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'a' },
          { from: 'a', to: 'w' },
          { from: 'w', to: 'a2' },
        ],
      },
    })

    // A reply/close interrupts the run in the window between the actions
    // running and the settle write. applyAction is the only hook available at
    // that point, so it stands in for the interleaving.
    applyAction.mockImplementationOnce(async () => {
      await interruptWaitingRuns(conversationId)
      return 'ok'
    })

    const run = await runWorkflow(wf, ctx(), { conversationId })
    expect(run?.state).toBe('interrupted') // the interrupt won, not the wait settle
    expect(scheduleWorkflowResume).not.toHaveBeenCalled() // no timer for a run that isn't parked

    const events = await testDb
      .select()
      .from(workflowRunEvents)
      .where(eq(workflowRunEvents.runId, run!.id))
    // Only 'started' — no 'waiting' (settle lost the race) and no 'completed'.
    expect(events.map((e) => e.kind).sort()).toEqual(['started'])
  })

  it('interrupts (does not act) a paused workflow whose wait resumes after the pause', async () => {
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'wait then close',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'w', type: 'wait', seconds: 60 },
          { id: 'a', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'w' },
          { from: 'w', to: 'a' },
        ],
      },
    })
    await setWorkflowStatus(wf.id, 'live')
    const waiting = await runWorkflow(wf, ctx(), { conversationId })
    expect(waiting?.state).toBe('waiting')

    // Paused after the run parked, before its timer fired — pausing only stops
    // new dispatches, so this run is still sitting at the wait.
    await setWorkflowStatus(wf.id, 'paused')

    const resumed = await resumeWorkflowRun(waiting!.id)
    expect(resumed?.state).toBe('interrupted')
    expect(applyAction).not.toHaveBeenCalled()
  })

  it('settles a run parked at a successor-less wait as done even when the workflow was paused', async () => {
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'act then trailing wait',
      class: 'background',
      triggerType: 'conversation.created',
      // The wait is the last node: nothing runs after it, so the run's work
      // finished before it parked — resuming is bookkeeping, not action.
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'a', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          { id: 'w', type: 'wait', seconds: 60 },
        ],
        edges: [
          { from: 't', to: 'a' },
          { from: 'a', to: 'w' },
        ],
      },
    })
    await setWorkflowStatus(wf.id, 'live')
    const waiting = await runWorkflow(wf, ctx(), { conversationId })
    expect(waiting?.state).toBe('waiting')
    expect(waiting?.cursor).toMatchObject({ resumeNodeId: null })

    // Paused while parked. The run completed its actions before the wait, so
    // it must count as done, not interrupted — there was nothing left to skip.
    await setWorkflowStatus(wf.id, 'paused')

    const resumed = await resumeWorkflowRun(waiting!.id)
    expect(resumed?.state).toBe('done')
  })

  it('stamps the resume moment into the cursor at claim time', async () => {
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'wait then close',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'w', type: 'wait', seconds: 60 },
          { id: 'a', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'w' },
          { from: 'w', to: 'a' },
        ],
      },
    })
    await setWorkflowStatus(wf.id, 'live')
    const waiting = await runWorkflow(wf, ctx(), { conversationId })
    expect((waiting?.cursor as { resumedAt?: string }).resumedAt).toBeUndefined()

    const before = Date.now()
    const resumed = await resumeWorkflowRun(waiting!.id)
    expect(resumed?.state).toBe('done')
    // The claim merged resumedAt into the cursor; the settle preserved it. The
    // sweeper reads it as the run's liveness marker, since a timer can fire
    // much later than the wait's scheduled time.
    const resumedAt = (resumed?.cursor as { resumedAt?: string }).resumedAt
    expect(resumedAt).toBeDefined()
    expect(new Date(resumedAt!).getTime()).toBeGreaterThanOrEqual(before - 1000)
  })

  async function parkBeforeClose(manual = false) {
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'wait then close',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'w', type: 'wait', seconds: 60 },
          { id: 'a', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'w' },
          { from: 'w', to: 'a' },
        ],
      },
    })
    await setWorkflowStatus(wf.id, 'live')
    const waiting = await runWorkflow(wf, ctx(), { conversationId, manual })
    expect(waiting?.state).toBe('waiting')
    return { conversationId, wf, run: waiting! }
  }

  it('recognises a manual start without message history after trigger edits', async () => {
    const { wf, run } = await parkBeforeClose(true)
    expect(run.cursor.manualThroughEvent).toBe('0')
    // Simulate a timer whose explicit origin was lost on an older worker.
    await testDb
      .update(workflowRuns)
      .set({ cursor: sql`cursor - 'reminderReview'` })
      .where(eq(workflowRuns.id, run.id))
    await updateWorkflow(wf.id, { triggerType: 'conversation.teammate_unresponsive' })
    await updateWorkflow(wf.id, { triggerType: 'conversation.created' })
    expect((await resumeWorkflowRun(run.id))?.cursor.reminderReview).toBe('unnecessary')
  })

  it('does not turn an ordinary timer into a reminder after a trigger edit', async () => {
    const { wf, run } = await parkBeforeClose()
    await updateWorkflow(wf.id, { triggerType: 'conversation.customer_unresponsive' })
    expect((await resumeWorkflowRun(run.id))?.state).toBe('done')
    expect(applyAction).toHaveBeenCalledTimes(1)
  })

  it('keeps a verified ordinary timer from an older worker after a rename', async () => {
    const { wf, run } = await parkBeforeClose()
    await testDb
      .update(workflowRuns)
      .set({
        cursor: sql`cursor - 'reminderReview'`,
      })
      .where(eq(workflowRuns.id, run.id))
    await updateWorkflow(wf.id, { name: 'New name' })
    expect((await resumeWorkflowRun(run.id))?.state).toBe('done')
    expect(applyAction).toHaveBeenCalledTimes(1)
  })

  it('checks a quiet legacy timer once even if the trigger changed and the timer retries', async () => {
    const { wf, run } = await parkBeforeClose()
    await testDb
      .update(workflowRuns)
      .set({
        cursor: sql`cursor - 'reminderReview'`,
      })
      .where(eq(workflowRuns.id, run.id))
    await updateWorkflow(wf.id, { triggerType: 'conversation.teammate_unresponsive' })
    await updateWorkflow(wf.id, { triggerType: 'conversation.created' })
    expect((await resumeWorkflowRun(run.id))?.state).toBe('done')
    expect(await resumeWorkflowRun(run.id)).toBeNull()
    const events = await testDb
      .select()
      .from(workflowRunEvents)
      .where(eq(workflowRunEvents.runId, run.id))
    expect(events.map((e) => e.kind)).not.toContain('reminder_review_required')
  })

  it.each(['block_engaged', 'swept_assistant_expired'])(
    'recognises a new turn before a legacy reminder timer after %s',
    async (kind) => {
      const { wf, run } = await parkBeforeClose()
      await updateWorkflow(wf.id, { triggerType: 'conversation.teammate_unresponsive' })
      await testDb
        .update(workflowRuns)
        .set({
          cursor: sql`(cursor - 'reminderReview') || '{"waitSeq":2}'::jsonb`,
        })
        .where(eq(workflowRuns.id, run.id))
      await testDb.insert(workflowRunEvents).values({ runId: run.id, workflowId: wf.id, kind })
      expect((await resumeWorkflowRun(run.id))?.state).toBe('done')
      expect(applyAction).toHaveBeenCalledTimes(1)
    }
  )

  it('leaves the wait untouched on a failed lookup so a retry can still claim it', async () => {
    const { run } = await parkBeforeClose()
    vi.mocked(resolveConditionContext).mockRejectedValueOnce(new Error('transient blip'))
    await expect(resumeWorkflowRun(run.id)).rejects.toThrow('transient blip')

    const [row] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
    expect(row.state).toBe('waiting')
    expect(row.cursor).toEqual(run.cursor)
    const resumed = await resumeWorkflowRun(run.id)
    expect(resumed?.state).toBe('done')
    expect(applyAction).toHaveBeenCalledTimes(1)
  })

  it('skips an action if a teammate pauses the workflow during preparation', async () => {
    const { wf, run } = await parkBeforeClose()
    vi.mocked(resolveConditionContext).mockImplementationOnce(async () => {
      await setWorkflowStatus(wf.id, 'paused')
      return ctx()
    })

    expect((await resumeWorkflowRun(run.id))?.state).toBe('interrupted')
    expect(applyAction).not.toHaveBeenCalled()
  })

  it('does not consume the next wait if another worker advances during preparation', async () => {
    const { run } = await parkBeforeClose()
    const next = { ...run.cursor, waitSeq: 2 }
    vi.mocked(resolveConditionContext).mockImplementationOnce(async () => {
      await testDb.update(workflowRuns).set({ cursor: next }).where(eq(workflowRuns.id, run.id))
      return ctx()
    })

    // Callers without a sequence must still target only the cursor they observed.
    expect(await resumeWorkflowRun(run.id)).toBeNull()
    expect(applyAction).not.toHaveBeenCalled()
    const [row] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
    expect(row).toMatchObject({ state: 'waiting', cursor: next })
  })

  it('lets a visitor cancel a timer during preparation', async () => {
    const { conversationId, run } = await parkBeforeClose()
    vi.mocked(resolveConditionContext).mockImplementationOnce(async () => {
      await interruptWaitingRuns(conversationId)
      return ctx()
    })

    expect(await resumeWorkflowRun(run.id)).toBeNull()
    expect(applyAction).not.toHaveBeenCalled()
  })

  it('is a silent no-op (no run, no dispatch) when the entry gate matches nothing', async () => {
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'Only closed',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          {
            id: 'g',
            type: 'condition',
            condition: { field: 'conversation.status', op: 'eq', value: 'closed' },
          },
          { id: 'a', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'g' },
          { from: 'g', to: 'a' },
        ],
      },
    })

    const run = await runWorkflow(wf, ctx('open'), { conversationId })
    expect(run).toBeNull()
    expect(applyAction).not.toHaveBeenCalled()
    const runs = await testDb.select().from(workflowRuns).where(eq(workflowRuns.workflowId, wf.id))
    expect(runs).toHaveLength(0)
  })

  it('stops on the first failed action and marks it on the timeline by default', async () => {
    const conversationId = await seedConversation()
    applyAction.mockRejectedValueOnce(new Error('boom')) // first action throws
    const wf = await createWorkflow({
      name: 'Two actions',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'a1', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          { id: 'a2', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'a1' },
          { from: 'a1', to: 'a2' },
        ],
      },
    })

    const run = await runWorkflow(wf, ctx(), { conversationId })
    expect(run?.state).toBe('interrupted')
    expect(applyAction).toHaveBeenCalledTimes(1)
    const events = await testDb
      .select()
      .from(workflowRunEvents)
      .where(eq(workflowRunEvents.runId, run!.id))
    expect(events.map((e) => e.kind).sort()).toEqual(['action_failed:set_priority', 'started'])
  })

  it('enforces the customer_facing exclusive lock at the DB level: a lock-lost race is skipped, not thrown', async () => {
    const conversationId = await seedConversation()
    const wf = await createWorkflow({
      name: 'CF workflow',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      // A wait keeps the first run in state 'waiting' (still exclusive) rather
      // than settling straight to 'done', so the second call actually contends
      // for the lock instead of finding it already released.
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'w', type: 'wait', seconds: 3600 },
          { id: 'a', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'w' },
          { from: 'w', to: 'a' },
        ],
      },
    })

    // Both calls would pass hasActiveCustomerFacingRun's read (there is nothing
    // to see yet) — exactly what two triggers firing close together
    // (conversation.created + the first message.created) would do. Run
    // sequentially (this fixture's single connection can't safely interleave two
    // concurrent nested transactions) so the second call deterministically hits
    // the same insert-time conflict a true race would produce; the DB's partial
    // unique index, not the read-only pre-check, is what must decide.
    const first = await runWorkflow(wf, ctx(), { conversationId })
    const second = await runWorkflow(wf, ctx(), { conversationId })
    expect(first?.state).toBe('waiting')
    expect(second).toBeNull() // lock lost, skipped rather than thrown

    const rows = await testDb
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.conversationId, conversationId))
    expect(rows).toHaveLength(1)
    expect(rows[0].customerFacing).toBe(true)
  })

  it('a background-class run on the same conversation still inserts fine alongside a customer_facing run', async () => {
    const conversationId = await seedConversation()
    const graph: WorkflowGraph = {
      nodes: [
        { id: 't', type: 'trigger' },
        { id: 'a', type: 'action', action: { type: 'close' } },
      ],
      edges: [{ from: 't', to: 'a' }],
    }
    const cf = await createWorkflow({
      name: 'CF workflow',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      graph,
    })
    const bg = await createWorkflow({
      name: 'BG workflow',
      class: 'background',
      triggerType: 'conversation.created',
      graph,
    })

    const cfRun = await runWorkflow(cf, ctx(), { conversationId })
    const bgRun = await runWorkflow(bg, ctx(), { conversationId })
    expect(cfRun).not.toBeNull()
    expect(bgRun).not.toBeNull() // the exclusive index only scopes customer_facing rows

    const rows = await testDb
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.conversationId, conversationId))
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.customerFacing).sort()).toEqual([false, true])
  })

  describe('frequency cap race-proofing (advisory lock + in-transaction re-check)', () => {
    it('caps each current author separately on a group conversation', async () => {
      const wf = await createWorkflow({
        name: 'One response per participant',
        class: 'background',
        triggerType: 'message.created',
        triggerSettings: { frequencyCap: { type: 'once' } },
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'a', type: 'action', action: { type: 'set_priority', priority: 'high' } },
          ],
          edges: [{ from: 't', to: 'a' }],
        },
      })
      const conversationId = await seedConversation()
      const sender = await seedPrincipal()
      const other = await seedPrincipal()
      const stale = await seedPrincipal()
      const fire = async (author: PrincipalId) => {
        const [message] = await testDb
          .insert(conversationMessages)
          .values({
            conversationId,
            principalId: author,
            senderType: 'visitor',
            content: 'My copy is missing.',
          })
          .returning()
        return runWorkflow(wf, ctx(), {
          conversationId,
          subjectPrincipalId: stale,
          visitorMessageId: message.id,
        })
      }
      expect((await fire(sender))?.subjectPrincipalId).toBe(sender)
      expect((await fire(other))?.subjectPrincipalId).toBe(other)
      expect(await fire(sender)).toBeNull()
      const starts = await testDb
        .select()
        .from(workflowRunEvents)
        .where(and(eq(workflowRunEvents.workflowId, wf.id), eq(workflowRunEvents.kind, 'started')))
      expect(starts.map((row) => row.subjectPrincipalId).sort()).toEqual([sender, other].sort())
      const completions = await testDb
        .select()
        .from(workflowRunEvents)
        .where(
          and(eq(workflowRunEvents.workflowId, wf.id), eq(workflowRunEvents.kind, 'completed'))
        )
      expect(completions.map((row) => row.subjectPrincipalId).sort()).toEqual(
        [sender, other].sort()
      )
    })

    it('re-checks the cap authoritatively at insert time: a second call sees the first started event and is denied', async () => {
      const wf = await createWorkflow({
        name: 'Once-capped background workflow',
        class: 'background',
        triggerType: 'conversation.created',
        triggerSettings: { frequencyCap: { type: 'once' } },
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [{ from: 't', to: 'a' }],
        },
      })
      const person = await seedPrincipal()
      const conversationA = await seedConversation()
      const conversationB = await seedConversation()

      // Sequential (this fixture's single connection can't interleave two
      // concurrent transactions — see the customer_facing lock test above for
      // the same caveat); the real concurrent race is covered separately
      // against a real, non-rollback DB in frequency-cap-race.test.ts. This
      // pins the correctness of the re-check itself: runWorkflow used to have
      // no cap awareness at all (only the dispatcher's pre-check did), so
      // this is new behavior, not just a race fix.
      const first = await runWorkflow(wf, ctx(), {
        conversationId: conversationA,
        subjectPrincipalId: person,
      })
      const second = await runWorkflow(wf, ctx(), {
        conversationId: conversationB,
        subjectPrincipalId: person,
      })

      expect(first?.state).toBe('done')
      expect(second).toBeNull() // cap denied on the authoritative re-check

      const runs = await testDb
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.workflowId, wf.id))
      expect(runs).toHaveLength(1)

      const events = await testDb
        .select()
        .from(workflowRunEvents)
        .where(eq(workflowRunEvents.workflowId, wf.id))
      expect(events.filter((e) => e.kind === 'started')).toHaveLength(1)
    })

    it('does not gate an uncapped workflow: the same person can start it on two different conversations', async () => {
      const wf = await createWorkflow({
        name: 'Uncapped background workflow',
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [{ from: 't', to: 'a' }],
        },
      })
      const person = await seedPrincipal()
      const conversationA = await seedConversation()
      const conversationB = await seedConversation()

      const first = await runWorkflow(wf, ctx(), {
        conversationId: conversationA,
        subjectPrincipalId: person,
      })
      const second = await runWorkflow(wf, ctx(), {
        conversationId: conversationB,
        subjectPrincipalId: person,
      })

      expect(first?.state).toBe('done')
      expect(second?.state).toBe('done') // nothing to cap, no lock taken, no denial

      const runs = await testDb
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.workflowId, wf.id))
      expect(runs).toHaveLength(2)
    })

    it('logs the started event in the same transaction as the run insert (visible immediately, not only after a later call)', async () => {
      const wf = await createWorkflow({
        name: 'n_total capped workflow',
        class: 'background',
        triggerType: 'conversation.created',
        triggerSettings: { frequencyCap: { type: 'n_total', count: 1 } },
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [{ from: 't', to: 'a' }],
        },
      })
      const person = await seedPrincipal()
      const conversationId = await seedConversation()

      const run = await runWorkflow(wf, ctx(), { conversationId, subjectPrincipalId: person })
      expect(run?.state).toBe('done')

      const events = await testDb
        .select()
        .from(workflowRunEvents)
        .where(and(eq(workflowRunEvents.workflowId, wf.id), eq(workflowRunEvents.kind, 'started')))
      expect(events).toHaveLength(1)
      expect(events[0].runId).toBe(run!.id)
    })
  })

  describe('graph-version snapshot pinning (G1 regression)', () => {
    it('resumes on the ORIGINAL post-wait action, ignoring an edit made while the run was parked', async () => {
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'wait then close',
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'w', type: 'wait', seconds: 60 },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [
            { from: 't', to: 'w' },
            { from: 'w', to: 'a' },
          ],
        },
      })
      await setWorkflowStatus(wf.id, 'live')
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      expect(waiting?.state).toBe('waiting')
      // The run's own snapshot, not a live reference, pinned at insert time.
      expect(waiting?.graph).toMatchObject({ nodes: expect.any(Array) })

      // Edit the workflow while the run sits parked: the post-wait node 'a' now
      // sets priority instead of closing. A live workflow (still 'live', still
      // has a node with this id) is exactly the case that used to silently walk
      // the new logic instead of the run's original path.
      await updateWorkflow(wf.id, {
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'w', type: 'wait', seconds: 60 },
            { id: 'a', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          ],
          edges: [
            { from: 't', to: 'w' },
            { from: 'w', to: 'a' },
          ],
        },
      })

      const resumed = await resumeWorkflowRun(waiting!.id)
      expect(resumed?.state).toBe('done')
      // The ORIGINAL action ran, not the edited one.
      expect(applyAction).toHaveBeenCalledTimes(1)
      expect(applyAction.mock.calls[0][0]).toEqual({ type: 'close' })
    })

    it('resumes down the ORIGINAL path when the resume node was deleted from the live graph, instead of silently settling done', async () => {
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'wait then close',
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'w', type: 'wait', seconds: 60 },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [
            { from: 't', to: 'w' },
            { from: 'w', to: 'a' },
          ],
        },
      })
      await setWorkflowStatus(wf.id, 'live')
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      expect(waiting?.state).toBe('waiting')
      expect(waiting?.cursor).toMatchObject({ resumeNodeId: 'a' })

      // Delete the resume node from the live workflow while the run is parked.
      // Against the live graph, walking from 'a' finds no such node and the old
      // code path would silently settle the run 'done' with no action taken.
      await updateWorkflow(wf.id, {
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'w', type: 'wait', seconds: 60 },
          ],
          edges: [{ from: 't', to: 'w' }],
        },
      })

      const resumed = await resumeWorkflowRun(waiting!.id)
      expect(resumed?.state).toBe('done')
      // The action still ran: the snapshot still has node 'a', unlike the live
      // graph. A silent no-action 'done' (the bug) would leave this at 0.
      expect(applyAction).toHaveBeenCalledTimes(1)
      expect(applyAction.mock.calls[0][0]).toEqual({ type: 'close' })
    })

    it('still interrupts (does not act) a run parked at a wait whose workflow was soft-deleted', async () => {
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'wait then close',
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'w', type: 'wait', seconds: 60 },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [
            { from: 't', to: 'w' },
            { from: 'w', to: 'a' },
          ],
        },
      })
      await setWorkflowStatus(wf.id, 'live')
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      expect(waiting?.state).toBe('waiting')

      // The workflow itself is deleted while the run sits parked. The graph
      // snapshot has nothing to do with this: a vanished workflow must still
      // settle the run interrupted rather than act on a snapshot of something
      // that no longer exists.
      await softDeleteWorkflow(wf.id)

      const resumed = await resumeWorkflowRun(waiting!.id)
      expect(resumed?.state).toBe('interrupted')
      expect(applyAction).not.toHaveBeenCalled()
    })

    it('resumes correctly after a backfill-style repair of a run stranded with an empty graph snapshot (0184/0185 regression)', async () => {
      // 0184 added workflow_runs.graph with a bare '{}' default and no
      // backfill: a run that was already parked 'waiting' at deploy time
      // carries an empty snapshot. Simulate that stranded row directly
      // (rather than via runWorkflow, which always stamps the real graph),
      // confirm the empty snapshot really does drop the post-wait action,
      // then apply 0185's backfill UPDATE and confirm the same run resumes
      // into the real graph instead.
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'wait then close',
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'w', type: 'wait', seconds: 60 },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [
            { from: 't', to: 'w' },
            { from: 'w', to: 'a' },
          ],
        },
      })
      await setWorkflowStatus(wf.id, 'live')

      const [stranded] = await testDb
        .insert(workflowRuns)
        .values({
          workflowId: wf.id,
          conversationId,
          state: 'waiting',
          graph: {}, // the pre-backfill default, not a real snapshot
          cursor: { resumeNodeId: 'a' },
        })
        .returning()

      // 0185's backfill: UPDATE workflow_runs SET graph = workflows.graph
      // FROM workflows WHERE workflow_runs.workflow_id = workflows.id AND
      // workflow_runs.graph = '{}'::jsonb — scoped here to this one row.
      // (Raw sql bypasses the TypeID<->uuid column mapping, so ids are
      // converted to their raw uuid form with toUuid before interpolation.)
      await testDb.execute(sql`
        UPDATE ${workflowRuns}
        SET graph = ${workflows}.graph
        FROM ${workflows}
        WHERE ${workflowRuns}.workflow_id = ${workflows}.id
          AND ${workflowRuns}.id = ${toUuid(stranded.id)}
          AND ${workflowRuns}.graph = '{}'::jsonb
      `)

      const resumed = await resumeWorkflowRun(stranded.id)
      expect(resumed?.state).toBe('done')
      // The backfilled snapshot carries the real post-wait action, unlike the
      // stranded '{}' it replaced — a silent no-action 'done' (the bug the
      // backfill fixes) would leave this at 0.
      expect(applyAction).toHaveBeenCalledTimes(1)
      expect(applyAction.mock.calls[0][0]).toEqual({ type: 'close' })
    })
  })

  describe('a request_csat step that asks nothing', () => {
    function csatGraph(): WorkflowGraph {
      return {
        nodes: [
          { id: 't', type: 'trigger' },
          {
            id: 'csat',
            type: 'request_csat',
            body: { type: 'doc', content: [{ type: 'text', text: 'How did we do?' }] },
            allowTypingInterrupt: false,
          },
          { id: 'a', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'csat' },
          { from: 'csat', to: 'a', branch: '5' },
        ],
      }
    }

    it('ends the run instead of parking, so the conversation is free for the next workflow', async () => {
      // What the executor returns when the ask is declined (open conversation,
      // or already asked or rated): nothing was posted.
      applyAction.mockResolvedValueOnce({
        label: 'csat skipped — already asked, or the conversation is open',
        blockSkipped: true,
      })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Ask for a rating',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: csatGraph(),
      })
      await setWorkflowStatus(wf.id, 'live')

      const run = await runWorkflow(wf, ctx(), { conversationId })
      expect(run?.state).toBe('done')
      // The skipped step ran nothing after it: no rating to branch on.
      expect(applyAction).toHaveBeenCalledTimes(1)

      // The customer_facing lock is released: another customer-facing run
      // on the same conversation starts instead of losing the lock.
      applyAction.mockResolvedValueOnce({ label: 'sent csat block', blockMessageId: 'msg_1' })
      const next = await runWorkflow(wf, ctx(), { conversationId })
      expect(next).not.toBeNull()
      expect(next?.state).toBe('waiting')
    })

    it('still parks when the ask was posted', async () => {
      applyAction.mockResolvedValueOnce({
        label: 'sent csat block',
        blockMessageId: 'conversation_message_csat_1',
      })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Ask for a rating',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: csatGraph(),
      })
      await setWorkflowStatus(wf.id, 'live')

      const run = await runWorkflow(wf, ctx(), { conversationId })
      expect(run?.state).toBe('waiting')
      expect(run?.cursor).toMatchObject({ waitKind: 'input', blockKind: 'csat' })
    })
  })

  describe('a request_csat step on a close the closing message already asked', () => {
    /** Branches on the rating: 2 takes the low path, 5 the high one. */
    function branchingGraph(): WorkflowGraph {
      return {
        nodes: [
          { id: 't', type: 'trigger' },
          {
            id: 'csat',
            type: 'request_csat',
            body: { type: 'doc', content: [{ type: 'text', text: 'How did we do?' }] },
            allowTypingInterrupt: false,
          },
          { id: 'low', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          { id: 'high', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'csat' },
          { from: 'csat', to: 'low', branch: '2' },
          { from: 'csat', to: 'high', branch: '5' },
        ],
      }
    }

    /** The ask lost to the closing message: the executor posted nothing. */
    function askDeclined() {
      applyAction.mockResolvedValueOnce({
        label: 'csat skipped — already asked, or the conversation is open',
        blockSkipped: true,
      })
    }

    it('ignores a rating event for a different entity type with the same id', async () => {
      const conversationId = await seedConversation()
      const submittedAt = new Date()
      await testDb.insert(events).values({
        eventId: randomUUID(),
        type: 'conversation.csat_submitted',
        entityType: 'ticket',
        entityId: conversationId,
        actorType: 'system',
        payload: { rating: 1, submittedAt: submittedAt.toISOString() },
      })
      expect(await savedRating(testDb, conversationId, { rating: 5, submittedAt })).toMatchObject({
        rating: 5,
      })
    })

    async function closedConversation(rating: number | null = null): Promise<ConversationId> {
      const conversationId = await seedConversation()
      await testDb
        .update(conversations)
        .set({
          status: 'closed',
          resolvedAt: new Date(),
          csatRating: rating,
          csatSubmittedAt: rating === null ? null : new Date(),
        })
        .where(eq(conversations.id, conversationId))
      return conversationId
    }

    async function liveWorkflow() {
      const wf = await createWorkflow({
        name: 'Ask for a rating',
        class: 'customer_facing',
        triggerType: 'conversation.status_changed',
        graph: branchingGraph(),
      })
      await setWorkflowStatus(wf.id, 'live')
      return wf
    }

    it('waits without asking, then the rating from the closing message (2) takes the low branch', async () => {
      askDeclined()
      const conversationId = await closedConversation()
      const wf = await liveWorkflow()

      const run = await runWorkflow(wf, ctx('closed'), { conversationId })
      expect(run?.state).toBe('waiting')
      // Waiting on the close's rating, with no block of its own to answer.
      expect(run?.cursor).toMatchObject({
        waitKind: 'input',
        blockKind: 'csat',
        blockMessageId: '',
        watchesRating: true,
      })
      expect(applyAction).toHaveBeenCalledTimes(1)
      applyAction.mockClear()

      // The customer rates 2 from the closing message's links.
      await testDb
        .update(conversations)
        .set({ csatRating: 2, csatSubmittedAt: new Date() })
        .where(eq(conversations.id, conversationId))
      const resumed = await resumeRunWaitingOnRating(conversationId, {
        rating: 2,
        submittedAt: new Date(),
      })
      expect(resumed?.state).toBe('done')
      const events = await testDb
        .select()
        .from(workflowRunEvents)
        .where(eq(workflowRunEvents.runId, resumed!.id))
      expect(events.filter((e) => e.kind === 'block_engaged')).toHaveLength(1)
      expect(applyAction.mock.calls.map((c) => c[0])).toEqual([
        { type: 'record_csat', rating: 2 },
        { type: 'set_priority', priority: 'urgent' },
      ])
    })

    it('continues at once down the matching branch when a rating is already on file', async () => {
      askDeclined()
      const conversationId = await closedConversation(5)
      const wf = await liveWorkflow()

      const run = await runWorkflow(wf, ctx('closed'), { conversationId })
      expect(run?.state).toBe('done')
      expect(applyAction.mock.calls.slice(1).map((c) => c[0])).toEqual([
        { type: 'record_csat', rating: 5 },
        { type: 'close' },
      ])
    })

    it('thanks a rated handoff after an AI decline but skips the estimate and form while closed', async () => {
      const conversationId = await closedConversation(5)
      const [chat] = await testDb
        .select()
        .from(conversations)
        .where(eq(conversations.id, conversationId))
      const body = { type: 'doc', content: [{ type: 'text', text: 'Thank you' }] }
      const wf = await createWorkflow({
        name: 'Rated handoff',
        class: 'customer_facing',
        triggerType: 'conversation.status_changed',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'rate', type: 'request_csat', body, allowTypingInterrupt: false },
            { id: 'ai', type: 'let_assistant_answer' },
            { id: 'thanks', type: 'message', body },
            { id: 'estimate', type: 'show_reply_time' },
            { id: 'form', type: 'send_ticket_form', body },
          ],
          edges: [
            { from: 't', to: 'rate' },
            { from: 'rate', to: 'ai', branch: '5' },
            { from: 'ai', to: 'thanks', branch: 'escalated' },
            { from: 'thanks', to: 'estimate' },
            { from: 'estimate', to: 'form' },
          ],
        },
      })
      askDeclined()
      const sent: string[] = []
      const send = async (action: { block: { kind: string } }, context: WorkflowContext) => {
        context.beforeWrite?.(chat)
        sent.push(action.block.kind)
        return { label: 'sent' }
      }
      applyAction
        .mockResolvedValueOnce({ label: 'rating recorded' })
        .mockResolvedValueOnce({ label: 'assistant declined', assistantDeclined: true })
        .mockImplementationOnce(send)
        .mockImplementationOnce(send)
        .mockImplementationOnce(send)

      const run = await runWorkflow(wf, ctx('closed'), {
        conversationId,
        fromAssistantHandoff: true,
      })
      expect(run?.state).toBe('done')
      expect(sent).toEqual(['message'])
      expect(applyAction.mock.calls[3][1].afterRating).toBe(true)
      const events = await testDb
        .select()
        .from(workflowRunEvents)
        .where(eq(workflowRunEvents.runId, run!.id))
      expect(
        events
          .map((event) => event.kind)
          .filter((kind) => kind.startsWith('handoff_skipped'))
          .sort()
      ).toEqual([
        'handoff_skipped:closed:send_ticket_form',
        'handoff_skipped:closed:show_reply_time',
      ])
    })

    it('gives up after the same timeout as its own ask, taking no branch', async () => {
      getWorkflowAbandonedAutoCloseSettings.mockResolvedValueOnce({
        enabled: true,
        waitMinutes: 5,
        keepIfEmailCaptured: true,
      })
      askDeclined()
      const conversationId = await closedConversation()
      const wf = await liveWorkflow()

      const run = await runWorkflow(wf, ctx('closed'), { conversationId })
      expect(run?.state).toBe('waiting')
      const expiresAt = (run?.cursor as { expiresAt?: string | null }).expiresAt
      expect(expiresAt).toBeTruthy()
      // Five minutes, as for an ask the step posted itself.
      expect(new Date(expiresAt!).getTime() - Date.now()).toBeGreaterThan(4 * 60_000)
      applyAction.mockClear()

      const { sweepExpiredInputWaits } = await import('../workflow-sweep')
      expect(await sweepExpiredInputWaits(new Date(Date.now() + 10 * 60_000))).toBe(1)
      const [after] = await testDb
        .select({ state: workflowRuns.state })
        .from(workflowRuns)
        .where(eq(workflowRuns.id, run!.id))
      expect(after?.state).toBe('interrupted')
      expect(applyAction).not.toHaveBeenCalled()
      // A rating after the timeout drives nothing.
      expect(
        await resumeRunWaitingOnRating(conversationId, { rating: 2, submittedAt: new Date() })
      ).toBeNull()
    })

    it('a rating that lands while the step is deciding is not missed', async () => {
      const conversationId = await closedConversation()
      // The rating commits between the declined ask and the park.
      applyAction.mockImplementationOnce(async () => {
        await testDb
          .update(conversations)
          .set({ csatRating: 2, csatSubmittedAt: new Date() })
          .where(eq(conversations.id, conversationId))
        return { label: 'csat skipped', blockSkipped: true }
      })
      const wf = await liveWorkflow()
      const run = await runWorkflow(wf, ctx('closed'), { conversationId })
      expect(run?.state).toBe('done')
      expect(applyAction.mock.calls.at(-1)?.[0]).toEqual({
        type: 'set_priority',
        priority: 'urgent',
      })
    })

    it('a rating from the link in its own rating email resumes a step that did ask', async () => {
      applyAction.mockResolvedValueOnce({ label: 'sent csat block', blockMessageId: 'msg_csat' })
      const conversationId = await closedConversation()
      const wf = await liveWorkflow()
      const run = await runWorkflow(wf, ctx('closed'), { conversationId })
      expect(run?.state).toBe('waiting')
      applyAction.mockClear()

      // A rating from before the ask is not an answer to it.
      expect(
        await resumeRunWaitingOnRating(conversationId, {
          rating: 5,
          submittedAt: new Date(Date.now() - 60 * 60_000),
        })
      ).toBeNull()

      // The link handler persists the score before it emits the event.
      // The follow-up rechecks that row before it can affect the chat.
      const submittedAt = new Date()
      await testDb
        .update(conversations)
        .set({ csatRating: 5, csatSubmittedAt: submittedAt })
        .where(eq(conversations.id, conversationId))
      const resumed = await resumeRunWaitingOnRating(conversationId, {
        rating: 5,
        submittedAt,
      })
      expect(resumed?.state).toBe('done')
      expect(applyAction.mock.calls.map((c) => c[0])).toEqual([
        { type: 'record_csat', rating: 5 },
        { type: 'close' },
      ])
    })
  })

  describe('conversational block layer (Phase C, slice C-1)', () => {
    /** A graph with one interactive reply_buttons node, matching graph.test.ts's
     *  fixture: two labeled branches, keyed by the button's own key. */
    function buttonsGraph(): WorkflowGraph {
      return {
        nodes: [
          { id: 't', type: 'trigger' },
          {
            id: 'b',
            type: 'reply_buttons',
            body: { type: 'doc', content: [{ type: 'text', text: 'Pick one' }] },
            options: [
              { key: 'yes', label: 'Yes' },
              { key: 'no', label: 'No' },
            ],
            allowTyping: false,
          },
          { id: 'a_yes', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          { id: 'a_no', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 't', to: 'b' },
          { from: 'b', to: 'a_yes', branch: 'yes' },
          { from: 'b', to: 'a_no', branch: 'no' },
        ],
      } as WorkflowGraph
    }

    it('does not wait for an answer to a failed question with Continue selected', async () => {
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Collect the topic',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        triggerSettings: { onActionFailure: 'continue' },
        graph: buttonsGraph(),
      })
      applyAction.mockRejectedValueOnce(new Error('Question could not be posted'))
      const run = await runWorkflow(wf, ctx(), { conversationId })
      expect(run?.state).toBe('interrupted')
      expect(applyAction).toHaveBeenCalledTimes(1)
      const events = await testDb
        .select()
        .from(workflowRunEvents)
        .where(eq(workflowRunEvents.runId, run!.id))
      expect(events.map((event) => event.kind).sort()).toEqual([
        'action_failed:send_block',
        'started',
      ])
    })

    it('can start on retry when preparing the first customer message fails', async () => {
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Send welcome',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: buttonsGraph(),
      })
      const read = await claimedDispatch()
      const first = await read()
      first.pending([wf])
      vi.mocked(resolveWorkflowVariables).mockRejectedValueOnce(new Error('cannot load greeting'))
      await expect(runWorkflow(wf, ctx(), { conversationId, progress: first })).rejects.toThrow(
        'cannot load greeting'
      )
      expect(applyAction).not.toHaveBeenCalled()
      const retry = await read()
      expect(retry.pending([wf])).toEqual([wf])
      expect(
        await testDb.select().from(workflowRuns).where(eq(workflowRuns.workflowId, wf.id))
      ).toEqual([])
      applyAction.mockImplementationOnce(async (_action, context: WorkflowContext) => {
        const blockMessageId = createId('conversation_message')
        if (!context.onBlockInserted) throw new Error('Missing queued message receipt')
        await testDb.transaction((tx) => context.onBlockInserted!(tx, blockMessageId))
        return { label: 'sent question', blockMessageId }
      })
      expect((await runWorkflow(wf, ctx(), { conversationId, progress: retry }))?.state).toBe(
        'waiting'
      )
      expect(applyAction).toHaveBeenCalledTimes(1)
      expect((await read()).pending([wf])).toEqual([])
    })

    it.each([
      { source: 'manual', triggerType: 'conversation.created', manual: true },
      { source: 'page visit', triggerType: 'page.visited', manual: false },
    ] as const)(
      'releases a $source run without posting a question if wait settings are unavailable',
      async ({ triggerType, manual }) => {
        const conversationId = await seedConversation()
        const wf = await createWorkflow({
          name: 'Direct question',
          class: 'customer_facing',
          triggerType,
          graph: buttonsGraph(),
        })
        getWorkflowAbandonedAutoCloseSettings.mockRejectedValueOnce(new Error('read failed'))
        const run = await runWorkflow(wf, ctx(), { conversationId, manual })
        expect(applyAction).not.toHaveBeenCalled()
        expect(run?.state).toBe('interrupted')
        const events = await testDb
          .select({ kind: workflowRunEvents.kind })
          .from(workflowRunEvents)
          .where(eq(workflowRunEvents.runId, run!.id))
        expect(events.map((e) => e.kind).sort()).toEqual(['action_failed:send_block', 'started'])
      }
    )

    it('does not replay a sent question if reading settings fails before the input wait is saved', async () => {
      const conversationId = await seedConversation()
      const graph = buttonsGraph()
      graph.nodes.push({ id: 'w', type: 'wait', seconds: 60 })
      graph.edges = [{ from: 't', to: 'w' }, { from: 'w', to: 'b' }, ...graph.edges.slice(1)]
      const wf = await createWorkflow({
        name: 'Ask after a delay',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph,
      })
      await setWorkflowStatus(wf.id, 'live')
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      expect(waiting?.state).toBe('waiting')
      applyAction.mockResolvedValueOnce({
        label: 'sent buttons block',
        blockMessageId: 'conversation_message_block1',
      })
      getWorkflowAbandonedAutoCloseSettings.mockRejectedValueOnce(new Error('read failed'))
      expect((await resumeWorkflowRun(waiting!.id))?.state).toBe('interrupted')
      expect(await resumeWorkflowRun(waiting!.id)).toBeNull()
      expect(applyAction).toHaveBeenCalledTimes(1)
      const events = await testDb
        .select()
        .from(workflowRunEvents)
        .where(eq(workflowRunEvents.runId, waiting!.id))
      expect(events.map((e) => e.kind)).toContain('resume_failed_after_side_effects')
    })

    it('parks at an interactive block with an InputWaitCursor and schedules NO durable timer', async () => {
      applyAction.mockResolvedValueOnce({
        label: 'sent buttons block',
        blockMessageId: 'conversation_message_block1',
      })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Ask yes/no',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: buttonsGraph(),
      })

      const run = await runWorkflow(wf, ctx(), { conversationId })
      expect(run?.state).toBe('waiting')
      expect(run?.cursor).toMatchObject({
        waitKind: 'input',
        resumeNodeId: 'b', // the interactive node's OWN id, not a successor
        blockMessageId: 'conversation_message_block1',
        blockKind: 'buttons',
        allowTypingInterrupt: false,
      })
      expect(applyAction).toHaveBeenCalledTimes(1)
      expect(applyAction.mock.calls[0][0]).toMatchObject({ type: 'send_block', nodeId: 'b' })
      // The defining behavior of an input wait: no BullMQ timer.
      expect(scheduleWorkflowResume).not.toHaveBeenCalled()

      const events = await testDb
        .select()
        .from(workflowRunEvents)
        .where(eq(workflowRunEvents.runId, run!.id))
      expect(events.map((e) => e.kind).sort()).toEqual(['started', 'waiting'])
    })

    it('leaves expiresAt null on the InputWaitCursor when abandoned auto-close is disabled (default)', async () => {
      applyAction.mockResolvedValueOnce({
        label: 'sent buttons block',
        blockMessageId: 'conversation_message_block_ac_off',
      })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Ask yes/no',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: buttonsGraph(),
      })

      const run = await runWorkflow(wf, ctx(), { conversationId })
      expect(run?.cursor).toMatchObject({ waitKind: 'input', expiresAt: null })
    })

    it('stamps expiresAt = park time + waitMinutes on the InputWaitCursor when abandoned auto-close is enabled', async () => {
      getWorkflowAbandonedAutoCloseSettings.mockResolvedValueOnce({
        enabled: true,
        waitMinutes: 15,
        keepIfEmailCaptured: true,
      })
      applyAction.mockResolvedValueOnce({
        label: 'sent buttons block',
        blockMessageId: 'conversation_message_block_ac_on',
      })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Ask yes/no',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: buttonsGraph(),
      })

      const before = Date.now()
      const run = await runWorkflow(wf, ctx(), { conversationId })
      const after = Date.now()

      const cursor = run?.cursor as { waitKind: string; expiresAt: string | null } | undefined
      expect(cursor?.waitKind).toBe('input')
      expect(cursor?.expiresAt).not.toBeNull()
      const expiresAtMs = new Date(cursor!.expiresAt!).getTime()
      // 15 minutes after park time, park time bounded by [before, after].
      expect(expiresAtMs).toBeGreaterThanOrEqual(before + 15 * 60_000)
      expect(expiresAtMs).toBeLessThanOrEqual(after + 15 * 60_000)
    })

    it('records no checkpoint until the answer is ready to apply', async () => {
      const read = await claimedDispatch()
      applyAction.mockResolvedValueOnce({
        label: 'sent buttons',
        blockMessageId: 'conversation_message_question',
      })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Ask yes/no',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: buttonsGraph(),
      })
      await setWorkflowStatus(wf.id, 'live')
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      const answer = {
        blockAnswer: { kind: 'buttons' as const, buttonKey: 'yes' },
        expectedWaitSeq: 1,
      }
      vi.mocked(resolveConditionContext).mockRejectedValueOnce(new Error('context unavailable'))

      await expect(
        resumeWorkflowRun(waiting!.id, { ...answer, progress: await read() })
      ).rejects.toThrow('context unavailable')
      const retry = await read()
      expect(retry.previous.wait).toBeUndefined()
      const done = await resumeWorkflowRun(waiting!.id, { ...answer, progress: retry })
      expect(done?.state).toBe('done')
      expect((await read()).previous.wait).toBe(waiting!.id)
    })

    it('resumes at the interactive node itself with a matching blockAnswer and routes by buttonKey', async () => {
      applyAction.mockResolvedValueOnce({
        label: 'sent buttons block',
        blockMessageId: 'conversation_message_block2',
      })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Ask yes/no',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: buttonsGraph(),
      })
      await setWorkflowStatus(wf.id, 'live')
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      expect(waiting?.state).toBe('waiting')
      applyAction.mockClear()

      const resumed = await resumeWorkflowRun(waiting!.id, {
        blockAnswer: { kind: 'buttons', buttonKey: 'no' },
      })
      expect(resumed?.state).toBe('done')
      expect(applyAction).toHaveBeenCalledTimes(1)
      expect(applyAction.mock.calls[0][0]).toEqual({ type: 'close' }) // the 'no' branch

      const events = await testDb
        .select()
        .from(workflowRunEvents)
        .where(eq(workflowRunEvents.runId, waiting!.id))
      expect(events.map((e) => e.kind).sort()).toEqual(['completed', 'started', 'waiting'])
    })

    it('blockAnswer resume retry-safety: the atomic claim no-ops a second concurrent resume attempt', async () => {
      applyAction.mockResolvedValueOnce({
        label: 'sent buttons block',
        blockMessageId: 'conversation_message_block3',
      })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Ask yes/no',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: buttonsGraph(),
      })
      await setWorkflowStatus(wf.id, 'live')
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      applyAction.mockClear()

      // Two "attempts" at the same resume (e.g. a BullMQ-style retry, or
      // event-trigger.ts racing a second matching reply) — only the first
      // claim (waiting -> running) succeeds; the second sees the run already
      // claimed and no-ops, exactly like a timer-wait retry already does.
      const [first, second] = await Promise.all([
        resumeWorkflowRun(waiting!.id, {
          blockAnswer: { kind: 'buttons', buttonKey: 'yes' },
          claimEvent: 'block_engaged',
        }),
        resumeWorkflowRun(waiting!.id, {
          blockAnswer: { kind: 'buttons', buttonKey: 'yes' },
          claimEvent: 'block_engaged',
        }),
      ])
      const results = [first, second]
      expect(results.filter((r) => r !== null)).toHaveLength(1)
      const events = await testDb
        .select()
        .from(workflowRunEvents)
        .where(eq(workflowRunEvents.runId, waiting!.id))
      expect(events.filter((e) => e.kind === 'block_engaged')).toHaveLength(1)
      expect(applyAction).toHaveBeenCalledTimes(1) // the 'yes' branch action ran exactly once

      const [after] = await testDb
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.id, waiting!.id))
      expect(after.state).toBe('done')
    })

    it('does not resume an input-wait run that was interrupted while parked (a teammate/free-text reply superseded it)', async () => {
      applyAction.mockResolvedValueOnce({
        label: 'sent buttons block',
        blockMessageId: 'conversation_message_block4',
      })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Ask yes/no',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: buttonsGraph(),
      })
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      applyAction.mockClear()

      expect(await interruptWaitingRuns(conversationId)).toBe(1)

      const resumed = await resumeWorkflowRun(waiting!.id, {
        blockAnswer: { kind: 'buttons', buttonKey: 'yes' },
      })
      expect(resumed).toBeNull()
      expect(applyAction).not.toHaveBeenCalled()
    })

    it('CSAT resume applies record_csat as the conversation VISITOR, not the run’s own service actor (amendment 1)', async () => {
      applyAction.mockResolvedValueOnce({
        label: 'sent csat block',
        blockMessageId: 'conversation_message_block5',
      })
      const conversationId = await seedConversation()
      const [{ visitorPrincipalId }] = await testDb
        .select({ visitorPrincipalId: conversations.visitorPrincipalId })
        .from(conversations)
        .where(eq(conversations.id, conversationId))

      const wf = await createWorkflow({
        name: 'Ask for a rating',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            {
              id: 'csat',
              type: 'request_csat',
              body: { type: 'doc', content: [{ type: 'text', text: 'Rate us' }] },
              allowTypingInterrupt: false,
            },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [
            { from: 't', to: 'csat' },
            { from: 'csat', to: 'a', branch: '5' },
          ],
        },
      })
      await setWorkflowStatus(wf.id, 'live')
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      expect(waiting?.state).toBe('waiting')
      applyAction.mockClear()

      const resumed = await resumeWorkflowRun(waiting!.id, {
        blockAnswer: { kind: 'csat', rating: 5, comment: 'Great!' },
      })
      expect(resumed?.state).toBe('done')

      // Two actions this resume: record_csat (the rating), then the branch's close.
      expect(applyAction).toHaveBeenCalledTimes(2)
      const [csatAction, csatCtx] = applyAction.mock.calls[0]!
      expect(csatAction).toEqual({ type: 'record_csat', rating: 5, comment: 'Great!' })
      // The engine's own service actor has principalType 'service' and a null
      // principalId — record_csat's actor must be neither: it must resolve to
      // the conversation's real visitor (recordCsat requires the caller to BE
      // the visitor, and the resulting csat_submitted event needs a human
      // actor to legitimately trigger other workflows).
      expect(csatCtx.actor.principalType).not.toBe('service')
      expect(csatCtx.actor.principalId).toBe(visitorPrincipalId)

      expect(applyAction.mock.calls[1][0]).toEqual({ type: 'close' })
      // Every other action in the same resume still runs as the ordinary
      // workflow service actor.
      expect(applyAction.mock.calls[1][1].actor.principalType).toBe('service')
    })

    it('SF8: resolves send_block deps (assistant principal + variables) exactly ONCE for a plan with multiple chained send_block actions', async () => {
      vi.mocked(resolveWorkflowVariables).mockClear()
      vi.mocked(ensureAssistantPrincipal).mockClear()
      const conversationId = await seedConversation()
      // Two plain 'message' nodes in a row: each pushes its own send_block
      // action but neither parks (only the interactive kinds — buttons,
      // collect, collectReply, csat — park), so both land in ONE plan.
      const wf = await createWorkflow({
        name: 'Two messages then close',
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            {
              id: 'm1',
              type: 'message',
              body: { type: 'doc', content: [{ type: 'text', text: 'First' }] },
            },
            {
              id: 'm2',
              type: 'message',
              body: { type: 'doc', content: [{ type: 'text', text: 'Second' }] },
            },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [
            { from: 't', to: 'm1' },
            { from: 'm1', to: 'm2' },
            { from: 'm2', to: 'a' },
          ],
        } as WorkflowGraph,
      })
      await setWorkflowStatus(wf.id, 'live')

      const run = await runWorkflow(wf, ctx(), { conversationId })
      expect(run?.state).toBe('done')

      // Three actions applied (two send_block + close), but the per-plan
      // deps resolved only once each — not once per send_block.
      expect(applyAction).toHaveBeenCalledTimes(3)
      expect(resolveWorkflowVariables).toHaveBeenCalledTimes(1)
      expect(resolveWorkflowVariables).toHaveBeenCalledWith(conversationId)
      expect(ensureAssistantPrincipal).toHaveBeenCalledTimes(1)
      // Both send_block calls received the SAME resolved deps object.
      const sendBlockCalls = applyAction.mock.calls.filter(
        (c: unknown[]) => (c[0] as { type: string }).type === 'send_block'
      )
      expect(sendBlockCalls).toHaveLength(2)
      expect(sendBlockCalls[0][1].resolvedBlockDeps).toBeDefined()
      expect(sendBlockCalls[0][1].resolvedBlockDeps).toBe(sendBlockCalls[1][1].resolvedBlockDeps)
    })

    it('SF8: a plan with NO send_block never resolves the block deps at all', async () => {
      vi.mocked(resolveWorkflowVariables).mockClear()
      vi.mocked(ensureAssistantPrincipal).mockClear()
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Just close',
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [{ from: 't', to: 'a' }],
        },
      })
      await setWorkflowStatus(wf.id, 'live')

      const run = await runWorkflow(wf, ctx(), { conversationId })
      expect(run?.state).toBe('done')

      expect(resolveWorkflowVariables).not.toHaveBeenCalled()
      expect(ensureAssistantPrincipal).not.toHaveBeenCalled()
      const [, callCtx] = applyAction.mock.calls[0]!
      expect(callCtx.resolvedBlockDeps).toBeUndefined()
    })
  })

  describe('let_assistant_answer parking (Phase C, slice C-6)', () => {
    it.each(['manual', 'queued'])(
      'takes the escalation path if the %s assistant step fails under Continue',
      async (mode) => {
        const conversationId = await seedConversation()
        const wf = await createWorkflow({
          name: 'Escalate when unavailable',
          class: 'customer_facing',
          triggerType: 'conversation.created',
          triggerSettings: { onActionFailure: 'continue' },
          graph: assistantGraph(),
        })
        const progress = mode === 'queued' ? await (await claimedDispatch())() : undefined
        progress?.pending([wf])
        applyAction.mockRejectedValueOnce(new Error('Assistant unavailable'))
        const run = await runWorkflow(wf, ctx(), { conversationId, progress })
        expect(run?.state).toBe('done')
        expect(applyAction.mock.calls.map(([action]) => action.type)).toEqual([
          'let_assistant_answer',
          'set_priority',
        ])
        const events = await testDb
          .select()
          .from(workflowRunEvents)
          .where(eq(workflowRunEvents.runId, run!.id))
        expect(events.map((event) => event.kind).sort()).toEqual([
          'action_failed:let_assistant_answer',
          'completed',
          'started',
        ])
      }
    )

    it.each([false, true])(
      'does not repeat a step after an assistant handoff (immediate: %s)',
      async (immediate) => {
        const graph = assistantGraph()
        graph.nodes.push({ id: 'before', type: 'action', action: { type: 'close' } })
        graph.edges[0] = { from: 't', to: 'before' }
        graph.edges.push({ from: 'before', to: 'la' }, { from: 'a_escalated', to: 'before' })
        const conversationId = await seedConversation()
        const wf = await createWorkflow({
          name: 'Route the escalation',
          class: 'customer_facing',
          triggerType: 'conversation.created',
          graph,
        })
        await setWorkflowStatus(wf.id, 'live')
        applyAction.mockResolvedValueOnce({ label: 'closed' }).mockResolvedValueOnce({
          label: 'assistant',
          assistantDeclined: immediate,
        })
        const run = await runWorkflow(wf, ctx(), { conversationId })
        if (!immediate) {
          expect(run?.cursor).toMatchObject({
            waitKind: 'assistant',
            visitedNodeIds: ['t', 'before'],
          })
          await resumeWorkflowRun(run!.id, { assistantOutcome: 'escalated', expectedWaitSeq: 1 })
        }
        expect(applyAction.mock.calls.map(([action]) => action.type)).toEqual([
          'close',
          'let_assistant_answer',
          'set_priority',
        ])
        const [settled] = await testDb
          .select()
          .from(workflowRuns)
          .where(eq(workflowRuns.id, run!.id))
        expect(settled.state).toBe('done')
      }
    )

    it('parks with an assistant WaitCursor and schedules NO durable timer', async () => {
      applyAction.mockResolvedValueOnce({ label: 'handed to assistant' })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Let Quinn answer',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: assistantGraph(),
      })

      const run = await runWorkflow(wf, ctx(), { conversationId })
      expect(run?.state).toBe('waiting')
      expect(run?.cursor).toMatchObject({ waitKind: 'assistant', resumeNodeId: 'la' })
      expect(applyAction).toHaveBeenCalledTimes(1)
      expect(applyAction.mock.calls[0][0]).toEqual({
        type: 'let_assistant_answer',
        instructions: 'Focus on billing only',
      })
      // The defining behavior of a non-timer wait: no BullMQ timer scheduled.
      expect(scheduleWorkflowResume).not.toHaveBeenCalled()

      const events = await testDb
        .select()
        .from(workflowRunEvents)
        .where(eq(workflowRunEvents.runId, run!.id))
      expect(events.map((e) => e.kind).sort()).toEqual(['started', 'waiting'])
    })

    it.each([
      'declined',
      'unconfirmed',
      'handoff',
      'current close',
      'current resolved',
      'current expiry',
      'current handoff',
    ] as const)(
      'carries only a confirmed new turn past a reminder assistant (%s)',
      async (outcome) => {
        const conversationId = await seedConversation()
        const since = new Date(Date.now() - 3600000)
        await testDb
          .update(conversations)
          .set({ lastMessageAt: since, waitingSince: null })
          .where(eq(conversations.id, conversationId))
        const graph = assistantGraph()
        graph.nodes.push({ id: 'delay', type: 'wait', seconds: 60 })
        const resolved = outcome === 'current resolved'
        if (resolved) graph.edges[1] = { from: 'la', to: 'delay' }
        else graph.edges[2] = { from: 'la', to: 'delay', branch: 'escalated' }
        graph.edges.push({ from: 'delay', to: resolved ? 'a_default' : 'a_escalated' })
        const wf = await createWorkflow({
          name: 'Check for a handoff',
          class: 'customer_facing',
          triggerType: 'conversation.customer_unresponsive',
          triggerSettings: { inactivityMinutes: 15 },
          graph,
        })
        await setWorkflowStatus(wf.id, 'live')
        applyAction.mockResolvedValueOnce({
          label: 'assistant',
          assistantDeclined: outcome === 'declined',
        })
        const start = await runWorkflow(wf, ctx(), {
          conversationId,
          silenceSinceAt: since.toISOString(),
        })
        expect(start?.state).toBe('waiting')
        if (outcome === 'declined') {
          expect(start?.cursor).toMatchObject({
            waitKind: 'timer',
            silenceReplies: 0,
            silenceReplyVersion: 2,
          })
          expect(start?.cursor).not.toHaveProperty('reminderReview')
          return
        }
        expect(start?.cursor.waitKind).toBe('assistant')
        if (!outcome.startsWith('current')) {
          // A legacy assistant wait has no count. A close can take the same
          // path as a real handoff, but it cannot prove customer engagement.
          await testDb
            .update(workflowRuns)
            .set({ cursor: sql`cursor - 'reminderReview' - 'silenceReplies'` })
            .where(eq(workflowRuns.id, start!.id))
        }
        const next = await resumeWorkflowRun(start!.id, {
          assistantOutcome: resolved ? 'resolved' : 'escalated',
          claimEvent: outcome.endsWith('handoff')
            ? 'block_engaged'
            : outcome === 'current expiry'
              ? 'swept_assistant_expired'
              : undefined,
        })
        expect(next?.cursor).toMatchObject({ waitKind: 'timer', waitSeq: 2 })
        if (outcome === 'current close' || resolved)
          expect.soft(next?.cursor.silenceReplies).toBe(0)
        else expect(next?.cursor).not.toHaveProperty('silenceReplies')
        const result = await resumeWorkflowRun(start!.id)
        expect(result?.state).toBe('done')
        if (outcome === 'unconfirmed') expect(result?.cursor.silenceReplies).toBe(0)
        expect(applyAction).toHaveBeenCalledTimes(2)
      }
    )

    it.each([
      ['teammate opening', 'before dispatch', false, -1],
      ['inbox', 'before dispatch', true, 0],
      ['email', 'during preview', true, 1],
      ['personal', 'before dispatch', true, 1],
      ['workspace', 'before dispatch', false, 1],
      ['private note', 'during preview', false, 1],
      ['withdrawn', 'before dispatch', false, 1],
    ] as const)(
      'checks the %s reply %s before escalating a decline',
      async (source, order, takeover, offset) => {
        const conversationId = await seedConversation()
        const [chat] = await testDb
          .select()
          .from(conversations)
          .where(eq(conversations.id, conversationId))
        const firstMessageAt = Date.now() - 60_000
        await testDb.insert(conversationMessages).values({
          conversationId,
          principalId: chat.visitorPrincipalId,
          senderType: 'visitor',
          content: 'Where is my refund?',
          createdAt: new Date(firstMessageAt),
        })
        const creator = await seedPrincipal()
        let principalId = creator
        if (source === 'personal' || source === 'workspace') {
          principalId = createId('principal')
          await testDb
            .insert(principal)
            .values({ id: principalId, role: 'member', type: 'service', createdAt: new Date() })
          await testDb.insert(apiKeys).values({
            name: source,
            kind: source,
            keyHash: randomUUID().replaceAll('-', '').repeat(2),
            keyPrefix: 'qb_test',
            createdById: source === 'personal' ? creator : null,
            principalId,
          })
        }
        const reply = () =>
          testDb.insert(conversationMessages).values({
            conversationId,
            principalId,
            senderType: 'agent',
            content: 'I have refunded your order.',
            // Include ties, even when both messages predate dispatch.
            createdAt: new Date(firstMessageAt + offset),
            metadata: source === 'email' ? { source: 'email', emailMessageId: randomUUID() } : null,
            isInternal: source === 'private note',
            deletedAt: source === 'withdrawn' ? new Date() : null,
          })
        const wf = await createWorkflow({
          name: 'Refund help',
          class: 'customer_facing',
          triggerType: 'conversation.created',
          graph: assistantGraph(),
        })
        const progress = await (await claimedDispatch())()
        progress.pending([wf])
        if (order === 'before dispatch') await reply()
        applyAction.mockImplementationOnce(async () => {
          if (order === 'during preview') await reply()
          return { label: 'assistant declined', assistantDeclined: true }
        })
        const run = await runWorkflow(wf, ctx(), {
          conversationId,
          progress,
          fromConversationCreated: true,
        })
        expect(run?.state).toBe(takeover ? 'interrupted' : 'done')
        expect(applyAction.mock.calls.map(([action]) => action.type)).toEqual(
          takeover ? ['let_assistant_answer'] : ['let_assistant_answer', 'set_priority']
        )
        const events = await testDb
          .select()
          .from(workflowRunEvents)
          .where(eq(workflowRunEvents.runId, run!.id))
        expect(events.map((event) => event.kind).sort()).toEqual([
          takeover ? 'interrupted:teammate_replied' : 'completed',
          'started',
        ])
      }
    )

    it.each(['expiry', 'reply'])('records one takeover when %s dispatch wins', async (first) => {
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Refund follow-up',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: assistantGraph(),
      })
      await setWorkflowStatus(wf.id, 'live')
      applyAction.mockResolvedValueOnce({ label: 'handed to assistant' })
      const run = await runWorkflow(wf, ctx(), { conversationId })
      expect(run?.state).toBe('waiting')
      // Started before parking, committed after the wait took its snapshot.
      await testDb.insert(conversationMessages).values({
        conversationId,
        principalId: await seedPrincipal(),
        senderType: 'agent',
        content: 'Your refund has been sent.',
        createdAt: new Date(Date.parse(String(run!.cursor.waitStartedAt)) - 1),
      })
      applyAction.mockClear()
      const expire = () =>
        resumeWorkflowRun(run!.id, {
          assistantOutcome: 'escalated',
          claimEvent: 'swept_assistant_expired',
          expectedWaitSeq: 1,
        })
      const deliver = () => interruptWaitingRuns(conversationId, { teammateReply: true })
      if (first === 'expiry') {
        await expire()
        expect(await deliver()).toBe(0)
      } else {
        expect(await deliver()).toBe(1)
        await expire()
      }
      const [saved] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run!.id))
      expect(saved.state).toBe('interrupted')
      expect(applyAction).not.toHaveBeenCalled()
      const history = await testDb
        .select()
        .from(workflowRunEvents)
        .where(eq(workflowRunEvents.runId, run!.id))
      expect(history.map((event) => event.kind).sort()).toEqual([
        'interrupted:teammate_replied',
        'started',
        'waiting',
      ])
    })

    it.each([-1, -0.5, 0, 1])('checks replies against the saved turn (%s ms)', async (offset) => {
      const conversationId = await seedConversation()
      const principalId = await seedPrincipal()
      // The visitor transaction started before the teammate released the chat lock.
      const createdAt = Date.now() - 60_000
      const at = (ms: number) =>
        sql`${new Date(createdAt).toISOString()}::timestamptz + ${500 + ms * 1000} * interval '1 microsecond'`
      const [question] = await testDb
        .insert(conversationMessages)
        .values({
          conversationId,
          principalId,
          senderType: 'visitor',
          content: 'What about my refund?',
          createdAt: at(0),
        })
        .returning()
      await testDb.insert(conversationMessages).values({
        conversationId,
        principalId: await seedPrincipal(),
        senderType: 'agent',
        content: 'Refunded.',
        createdAt: at(offset),
      })
      const wf = await createWorkflow({
        name: 'Help with a new question',
        class: 'customer_facing',
        triggerType: 'message.created',
        graph: assistantGraph(),
      })
      const progress = Object.assign(await (await claimedDispatch())(), {
        occurredAt: createdAt - 1000,
      })
      progress.pending([wf])
      applyAction.mockResolvedValueOnce({ label: 'assistant declined', assistantDeclined: true })
      const run = await runWorkflow(wf, ctx(), {
        conversationId,
        progress,
        visitorMessageId: question.id,
      })
      expect(run?.state).toBe(offset < 0 ? 'done' : 'interrupted')
      expect(applyAction).toHaveBeenCalledTimes(offset < 0 ? 2 : 1)
    })

    it('resumes the escalated edge immediately when Quinn declines to run', async () => {
      applyAction
        .mockResolvedValueOnce({ label: 'assistant declined', assistantDeclined: true })
        .mockResolvedValueOnce({ label: 'priority set' })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Let Quinn answer',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: assistantGraph(),
      })

      const run = await runWorkflow(wf, ctx(), { conversationId })
      expect(run?.state).toBe('done')
      expect(applyAction).toHaveBeenCalledTimes(2)
      expect(applyAction.mock.calls[1][0]).toEqual({ type: 'set_priority', priority: 'urgent' })
    })

    it('stamps expiresAt on an assistant WaitCursor so a silent Quinn cannot hold the lock forever', async () => {
      getWorkflowAbandonedAutoCloseSettings.mockResolvedValueOnce({
        enabled: true,
        waitMinutes: 15,
        keepIfEmailCaptured: true,
      })
      applyAction.mockResolvedValueOnce({ label: 'handed to assistant' })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Let Quinn answer',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: assistantGraph(),
      })

      const run = await runWorkflow(wf, ctx(), { conversationId })
      expect(run?.cursor).toMatchObject({ waitKind: 'assistant' })
      expect(run?.cursor).toHaveProperty('expiresAt')
      expect(getWorkflowAbandonedAutoCloseSettings).toHaveBeenCalled()
    })

    it.each([
      ['earlier reply', 'done'],
      ['private note', 'done'],
      ['late commit', 'interrupted'],
      ['same millisecond', 'interrupted'],
      ['late commit on an older wait', 'done'],
      ['new reply on an older wait', 'interrupted'],
    ] as const)('checks for a teammate takeover on resume (%s)', async (scenario, expected) => {
      const conversationId = await seedConversation()
      const principalId = await seedPrincipal()
      const reply = (createdAt: Date, isInternal = false) =>
        testDb.insert(conversationMessages).values({
          conversationId,
          principalId,
          senderType: 'agent',
          content: 'Receipt attached',
          createdAt,
          isInternal,
        })
      await reply(new Date(Date.now() - 60_000))
      const wf = await createWorkflow({
        name: 'Check a receipt',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: assistantGraph(),
      })
      await setWorkflowStatus(wf.id, 'live')
      applyAction.mockResolvedValueOnce({ label: 'handed to assistant' })
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      expect(waiting?.cursor).toMatchObject({ waitKind: 'assistant', teammateRepliesAtWait: 1 })
      if (scenario.endsWith('older wait')) {
        await testDb
          .update(workflowRuns)
          .set({ cursor: sql`cursor - 'teammateRepliesAtWait'` })
          .where(eq(workflowRuns.id, waiting!.id))
      }
      if (scenario !== 'earlier reply') {
        const since = Date.parse(String(waiting!.cursor.waitStartedAt))
        await reply(
          new Date(
            since +
              (scenario === 'same millisecond' ? 0 : scenario.startsWith('new reply') ? 1 : -1)
          ),
          scenario === 'private note'
        )
      }
      applyAction.mockClear()
      const resumed = await resumeWorkflowRun(waiting!.id, { assistantOutcome: 'escalated' })
      expect(resumed?.state).toBe(expected)
      expect(applyAction).toHaveBeenCalledTimes(expected === 'interrupted' ? 0 : 1)
    })

    it('resumes with outcome "escalated": follows the labeled escalated edge', async () => {
      applyAction.mockResolvedValueOnce({ label: 'handed to assistant' })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Let Quinn answer',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: assistantGraph(),
      })
      await setWorkflowStatus(wf.id, 'live')
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      expect(waiting?.state).toBe('waiting')
      applyAction.mockClear()

      const resumed = await resumeWorkflowRun(waiting!.id, { assistantOutcome: 'escalated' })
      expect(resumed?.state).toBe('done')
      expect(applyAction).toHaveBeenCalledTimes(1)
      expect(applyAction.mock.calls[0][0]).toEqual({ type: 'set_priority', priority: 'urgent' })
    })

    it('resumes with outcome "resolved": follows the unlabeled default edge', async () => {
      applyAction.mockResolvedValueOnce({ label: 'handed to assistant' })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Let Quinn answer',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: assistantGraph(),
      })
      await setWorkflowStatus(wf.id, 'live')
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      applyAction.mockClear()

      const resumed = await resumeWorkflowRun(waiting!.id, { assistantOutcome: 'resolved' })
      expect(resumed?.state).toBe('done')
      expect(applyAction).toHaveBeenCalledTimes(1)
      expect(applyAction.mock.calls[0][0]).toEqual({ type: 'close' })
    })

    it('assistantOutcome resume retry-safety: the atomic claim no-ops a second concurrent resume attempt', async () => {
      applyAction.mockResolvedValueOnce({ label: 'handed to assistant' })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Let Quinn answer',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: assistantGraph(),
      })
      await setWorkflowStatus(wf.id, 'live')
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      applyAction.mockClear()

      // Two "attempts" at the same resume (e.g. event-trigger.ts's
      // assistant.handed_off resume racing a close resume) — only the first
      // claim (waiting -> running) succeeds; the second sees the run already
      // claimed and no-ops, exactly like a blockAnswer/timer-wait retry.
      const [first, second] = await Promise.all([
        resumeWorkflowRun(waiting!.id, {
          assistantOutcome: 'escalated',
          claimEvent: 'block_engaged',
        }),
        resumeWorkflowRun(waiting!.id, {
          assistantOutcome: 'escalated',
          claimEvent: 'block_engaged',
        }),
      ])
      const results = [first, second]
      expect(results.filter((r) => r !== null)).toHaveLength(1)
      const events = await testDb
        .select()
        .from(workflowRunEvents)
        .where(eq(workflowRunEvents.runId, waiting!.id))
      expect(events.filter((e) => e.kind === 'block_engaged')).toHaveLength(1)
      expect(applyAction).toHaveBeenCalledTimes(1)

      const [after] = await testDb
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.id, waiting!.id))
      expect(after.state).toBe('done')
    })

    it('does not resume an assistant-wait run that was interrupted while parked (a teammate takeover superseded it)', async () => {
      applyAction.mockResolvedValueOnce({ label: 'handed to assistant' })
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Let Quinn answer',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: assistantGraph(),
      })
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      applyAction.mockClear()

      expect(await interruptWaitingRuns(conversationId)).toBe(1)

      const resumed = await resumeWorkflowRun(waiting!.id, { assistantOutcome: 'escalated' })
      expect(resumed).toBeNull()
      expect(applyAction).not.toHaveBeenCalled()
    })
  })

  describe('interruptWaitingRuns cursor-aware exclusions (Phase C, slice C-6)', () => {
    it('excludeWaitKind leaves an assistant-wait run alone but still interrupts a plain timer wait on the same conversation', async () => {
      applyAction.mockResolvedValueOnce({ label: 'handed to assistant' })
      const conversationId = await seedConversation()

      const assistantWf = await createWorkflow({
        name: 'Let Quinn answer',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'la', type: 'let_assistant_answer' },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [
            { from: 't', to: 'la' },
            { from: 'la', to: 'a' },
          ],
        },
      })
      const assistantWaiting = await runWorkflow(assistantWf, ctx(), { conversationId })
      expect(assistantWaiting?.cursor).toMatchObject({ waitKind: 'assistant' })

      const timerWf = await createWorkflow({
        name: 'wait then close',
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'w', type: 'wait', seconds: 60 },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [
            { from: 't', to: 'w' },
            { from: 'w', to: 'a' },
          ],
        },
      })
      const timerWaiting = await runWorkflow(timerWf, ctx(), { conversationId })
      expect(timerWaiting?.cursor).toMatchObject({ waitKind: 'timer' })

      const interrupted = await interruptWaitingRuns(conversationId, {
        excludeWaitKind: 'assistant',
      })
      expect(interrupted).toBe(1) // only the timer wait

      const [assistantAfter] = await testDb
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.id, assistantWaiting!.id))
      expect(assistantAfter.state).toBe('waiting') // untouched

      const [timerAfter] = await testDb
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.id, timerWaiting!.id))
      expect(timerAfter.state).toBe('interrupted')
    })

    it('excludeRunId leaves the just-resumed run alone but still interrupts every other waiting run on the conversation', async () => {
      applyAction.mockResolvedValue({ label: 'handed to assistant' })
      const conversationId = await seedConversation()

      const assistantWf = await createWorkflow({
        name: 'Let Quinn answer',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'la', type: 'let_assistant_answer' },
            { id: 'w', type: 'wait', seconds: 60 },
          ],
          edges: [
            { from: 't', to: 'la' },
            { from: 'la', to: 'w' },
          ],
        },
      })
      await setWorkflowStatus(assistantWf.id, 'live')
      const assistantWaiting = await runWorkflow(assistantWf, ctx(), { conversationId })

      // Resolve it (close's resume-instead-of-interrupt) — it re-parks at the
      // wait node that follows on its default edge.
      const resumed = await resumeWorkflowRun(assistantWaiting!.id, {
        assistantOutcome: 'resolved',
      })
      expect(resumed?.state).toBe('waiting')
      expect(resumed?.cursor).toMatchObject({ waitKind: 'timer' })

      const otherWf = await createWorkflow({
        name: 'wait then close (background)',
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'w', type: 'wait', seconds: 60 },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [
            { from: 't', to: 'w' },
            { from: 'w', to: 'a' },
          ],
        },
      })
      const otherWaiting = await runWorkflow(otherWf, ctx(), { conversationId })

      const interrupted = await interruptWaitingRuns(conversationId, {
        excludeRunId: resumed!.id,
      })
      expect(interrupted).toBe(1) // only the other background run

      const [resumedAfter] = await testDb
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.id, resumed!.id))
      expect(resumedAfter.state).toBe('waiting') // untouched, still re-parked

      const [otherAfter] = await testDb
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.id, otherWaiting!.id))
      expect(otherAfter.state).toBe('interrupted')
    })

    it('SF3: a close that resumes a run into a NEWLY-parked INPUT wait (not just a timer) survives the same close-triggered interrupt', async () => {
      // Mirrors event-trigger.ts's own close sequence exactly: resumeWorkflowRun
      // (via tryResumeAssistantWait) runs to completion — including any re-park
      // — BEFORE dispatchWorkflowsForEvent calls interruptWaitingRuns with
      // excludeRunId. The re-park landing on an 'input' wait (a CSAT/buttons
      // block a workflow posts right after resolving) rather than a plain
      // timer is the case the SF3 review flagged specifically: a post-close
      // CSAT survey must not be interrupted by the very close that triggered it.
      applyAction.mockResolvedValue({
        label: 'sent csat block',
        blockMessageId: 'conversation_message_postclose_csat',
      })
      const conversationId = await seedConversation()

      const assistantWf = await createWorkflow({
        name: 'Let Quinn answer, then CSAT',
        class: 'customer_facing',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'la', type: 'let_assistant_answer' },
            {
              id: 'csat',
              type: 'request_csat',
              body: { type: 'doc', content: [{ type: 'text', text: 'How did we do?' }] },
              allowTypingInterrupt: false,
            },
          ],
          edges: [
            { from: 't', to: 'la' },
            { from: 'la', to: 'csat' },
          ],
        },
      })
      await setWorkflowStatus(assistantWf.id, 'live')
      const assistantWaiting = await runWorkflow(assistantWf, ctx(), { conversationId })

      // The close's own resume-instead-of-interrupt (tryResumeAssistantWait's
      // equivalent call): resolves down the default edge into the CSAT block,
      // which parks fresh at an INPUT wait (not a timer).
      const resumed = await resumeWorkflowRun(assistantWaiting!.id, {
        assistantOutcome: 'resolved',
      })
      expect(resumed?.state).toBe('waiting')
      expect(resumed?.cursor).toMatchObject({
        waitKind: 'input',
        blockKind: 'csat',
        blockMessageId: 'conversation_message_postclose_csat',
      })

      const otherWf = await createWorkflow({
        name: 'idle auto-close timer (background)',
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'w', type: 'wait', seconds: 60 },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [
            { from: 't', to: 'w' },
            { from: 'w', to: 'a' },
          ],
        },
      })
      const otherWaiting = await runWorkflow(otherWf, ctx(), { conversationId })

      // The close's own trailing interrupt call — same excludeRunId shape
      // dispatchWorkflowsForEvent passes.
      const interrupted = await interruptWaitingRuns(conversationId, { excludeRunId: resumed!.id })
      expect(interrupted).toBe(1) // only the sibling background timer

      const [resumedAfter] = await testDb
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.id, resumed!.id))
      expect(resumedAfter.state).toBe('waiting') // the newly-parked input wait survives
      expect(resumedAfter.cursor).toMatchObject({ waitKind: 'input' })

      const [otherAfter] = await testDb
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.id, otherWaiting!.id))
      expect(otherAfter.state).toBe('interrupted')
    })
  })

  describe('side-effect replay guard', () => {
    it('carries on after a queued message commits and its follow-up work throws', async () => {
      const read = await claimedDispatch()
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Message then close',
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            {
              id: 'm',
              type: 'message',
              body: { type: 'doc', content: [{ type: 'text', text: 'Hello' }] },
            },
            { id: 'a', type: 'action', action: { type: 'close' } },
          ],
          edges: [
            { from: 't', to: 'm' },
            { from: 'm', to: 'a' },
          ],
        } as WorkflowGraph,
      })
      applyAction.mockImplementationOnce(async (_action, context: WorkflowContext) => {
        if (!context.onBlockInserted) throw new Error('Missing queued message receipt')
        await testDb.transaction((tx) =>
          context.onBlockInserted!(tx, createId('conversation_message'))
        )
        throw new Error('publish failed after commit')
      })
      applyAction.mockResolvedValueOnce({ label: 'closed' })

      const progress = await read()
      progress.pending([wf])
      const run = await runWorkflow(wf, ctx(), { conversationId, progress })

      expect(run?.state).toBe('done')
      expect(applyAction).toHaveBeenCalledTimes(2)
      expect(applyAction.mock.calls[1]![0]).toMatchObject({ type: 'close' })
      const events = await testDb
        .select()
        .from(workflowRunEvents)
        .where(eq(workflowRunEvents.runId, run!.id))
      expect(events.map((e) => e.kind)).not.toContain('action_failed:send_block')
    })

    it('interrupts a resumed run after a committed webhook when a later action fails', async () => {
      const conversationId = await seedConversation()
      const wf = await createWorkflow({
        name: 'Wait, webhook, then close',
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          nodes: [
            { id: 't', type: 'trigger' },
            { id: 'w', type: 'wait', seconds: 60 },
            {
              id: 'hook',
              type: 'action',
              action: { type: 'send_webhook', url: 'https://example.test/hook' },
            },
            { id: 'close', type: 'action', action: { type: 'close' } },
          ],
          edges: [
            { from: 't', to: 'w' },
            { from: 'w', to: 'hook' },
            { from: 'hook', to: 'close' },
          ],
        },
      })
      await setWorkflowStatus(wf.id, 'live')
      const waiting = await runWorkflow(wf, ctx(), { conversationId })
      expect(waiting?.state).toBe('waiting')

      applyAction.mockResolvedValueOnce({ label: 'webhook sent' })
      applyAction.mockRejectedValueOnce(new Error('close failed'))

      const resumed = await resumeWorkflowRun(waiting!.id)
      expect(resumed?.state).toBe('interrupted')
      expect(applyAction).toHaveBeenCalledTimes(2)
      expect(applyAction.mock.calls[0]![0]).toMatchObject({ type: 'send_webhook' })

      const retried = await resumeWorkflowRun(waiting!.id)
      expect(retried).toBeNull()
      expect(applyAction).toHaveBeenCalledTimes(2)

      const events = await testDb
        .select()
        .from(workflowRunEvents)
        .where(eq(workflowRunEvents.runId, waiting!.id))
      expect(events.map((e) => e.kind).sort()).toEqual(
        ['started', 'waiting', 'action_failed:close'].sort()
      )
    })
  })
})
