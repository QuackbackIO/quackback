/** Handoff event ordering, lease loss and dispatch receipt on PostgreSQL. */
import { afterAll, afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { createId, type ConversationId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  assistantInvolvements,
  conversations,
  eq,
  principal,
  sql,
  jobQueue,
  workflowRuns,
  workflows,
} from '@/lib/server/db'
import { completeJob } from '@/lib/server/jobs/job-queue'
import { recoverExhaustedHandoffs, runAssistantHandoff } from '../assistant-handoff-queue'
import { claimHandoff, deliverHandoff } from './assistant-handoff-fixture'
import { setConversationAttribute } from '../../conversation-attributes/set-attribute.service'

const dispatchAssistantHandedOff = vi.fn()
const buildEventActor = vi.fn((a: { principalId: string; displayName?: string }) => ({
  type: 'service' as const,
  principalId: a.principalId,
  displayName: a.displayName,
}))
vi.mock('@/lib/server/events/dispatch', () => ({
  dispatchAssistantHandedOff: (...a: unknown[]) => dispatchAssistantHandedOff(...a),
  buildEventActor: (a: { principalId: string; displayName?: string }) => buildEventActor(a),
}))

const routeConversation = vi.fn()
vi.mock('../routing', () => ({
  routeConversation: (...a: unknown[]) => routeConversation(...a),
}))

const hasLiveWorkflowForTrigger = vi.fn(async () => false)
vi.mock('@/lib/server/domains/workflows/workflow.service', () => ({
  hasLiveWorkflowForTrigger: () => hasLiveWorkflowForTrigger(),
}))

const classifyConversationAttributes = vi.fn()
vi.mock('@/lib/server/domains/conversation-attributes/ai-classification.service', () => ({
  classifyConversationAttributes: (...a: unknown[]) => classifyConversationAttributes(...a),
}))

vi.mock('@/lib/server/domains/conversation-attributes/set-attribute.service', () => ({
  setConversationAttribute: vi.fn(async () => ({})),
}))
vi.mock('@/lib/server/domains/conversation-attributes/conversation-attribute.service', () => ({
  ensureAssistantEscalationReasonAttribute: vi.fn(async () => {}),
}))

vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
  publishTyping: vi.fn(),
}))

vi.mock('../conversation.query', () => ({
  conversationToDTO: vi.fn(async (c: { id: string }) => ({ id: c.id })),
  toMessageDTO: vi.fn((m: Record<string, unknown>) => m),
  authorFromInput: vi.fn(),
  resolveAuthor: vi.fn(),
}))

vi.mock('../conversation.webhooks', () => ({
  emitConversationCreated: vi.fn(),
  emitMessageCreated: vi.fn(),
  emitMessageNoteCreated: vi.fn(),
  emitMessageDeleted: vi.fn(),
  emitConversationStatusChanged: vi.fn(),
  emitConversationAssigned: vi.fn(),
  emitConversationPriorityChanged: vi.fn(),
  emitConversationCsatSubmitted: vi.fn(),
  emitConversationCsatCommentAdded: vi.fn(),
}))

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
const fixture = await createDbTestFixture()
let convId: ConversationId
const assistantAuthor = { principalId: createId('principal'), displayName: 'Assistant' }
afterEach(fixture.rollback)
afterAll(fixture.close)
beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  const [visitor] = await testDb
    .insert(principal)
    .values({ type: 'anonymous', role: 'user', createdAt: new Date() })
    .returning()
  const [chat] = await testDb
    .insert(conversations)
    .values({
      visitorPrincipalId: visitor.id,
      channel: 'messenger',
      status: 'open',
      customAttributes: {},
    })
    .returning()
  convId = chat.id
  dispatchAssistantHandedOff.mockReset()
  vi.clearAllMocks()
  routeConversation.mockResolvedValue({ assignedPrincipalId: null })
  classifyConversationAttributes.mockResolvedValue([])
  hasLiveWorkflowForTrigger.mockResolvedValue(false)
})

describe('assistant handoff event', () => {
  it('dispatches assistant.handed_off with the conversation id and reason', async () => {
    await deliverHandoff(convId, 'explicit_request', assistantAuthor)

    expect(dispatchAssistantHandedOff).toHaveBeenCalledTimes(1)
    const [actor, conversationId, reason] = dispatchAssistantHandedOff.mock.calls[0]
    expect(conversationId).toBe(convId)
    expect(reason).toBe('explicit_request')
    expect(actor).toEqual({
      type: 'service',
      principalId: assistantAuthor.principalId,
      displayName: assistantAuthor.displayName,
    })
    expect(buildEventActor).toHaveBeenCalledWith(
      expect.objectContaining({ principalId: assistantAuthor.principalId })
    )
  })

  it('builds the actor from the caller-supplied author without a principal lookup', async () => {
    const principalId = createId('principal')
    await deliverHandoff(convId, 'frustration', {
      principalId,
      displayName: undefined,
    })

    expect(dispatchAssistantHandedOff).toHaveBeenCalledTimes(1)
    expect(buildEventActor).toHaveBeenCalledWith(
      expect.objectContaining({ principalId, displayName: undefined })
    )
  })

  it('classifies attributes BEFORE dispatching the event, so a handoff-triggered workflow sees fresh values', async () => {
    const order: string[] = []
    classifyConversationAttributes.mockImplementation(async () => {
      order.push('classify')
      return []
    })
    dispatchAssistantHandedOff.mockImplementation(async () => {
      order.push('dispatch')
    })

    await deliverHandoff(convId, 'explicit_request', assistantAuthor)

    expect(classifyConversationAttributes).toHaveBeenCalledWith(convId, { trigger: 'handoff' })
    expect(order).toEqual(['classify', 'dispatch'])
  })

  it('defers the fallback to the worker when a live handoff workflow exists', async () => {
    hasLiveWorkflowForTrigger.mockResolvedValueOnce(true)
    await deliverHandoff(convId, 'explicit_request', assistantAuthor)
    expect(routeConversation).not.toHaveBeenCalled()
    expect(dispatchAssistantHandedOff).toHaveBeenCalledWith(
      expect.anything(),
      convId,
      'explicit_request',
      true,
      expect.objectContaining({ execute: expect.any(Function) }),
      { handoffRunId: null }
    )
  })

  // The run is on its second wait. `turn` is the question that started the
  // AI turn: 'other' belongs to a run that has already ended.
  it.each([
    ['the open AI question', 'waiting', 'assistant', null, 2],
    ['no question during a timer', 'waiting', 'timer', null, undefined],
    ['no question while a menu is open', 'waiting', 'input', null, undefined],
    ['no question while the run is between waits', 'running', 'assistant', null, undefined],
    ['the open question after a late earlier answer', 'waiting', 'assistant', 1, 2],
    ['the open question of a newer run', 'waiting', 'assistant', 'other', 2],
    ['a question that is still being parked', 'running', 'assistant', 3, 3],
    ['no question for a late answer between waits', 'running', 'assistant', 2, undefined],
  ] as const)('saves the transferred question: %s', async (_, state, waitKind, turn, saved) => {
    const [workflow] = await testDb
      .insert(workflows)
      .values({ name: 'Check a receipt', class: 'customer_facing', triggerType: 'x' })
      .returning()
    const [run] = await testDb
      .insert(workflowRuns)
      .values({
        workflowId: workflow.id,
        conversationId: convId,
        customerFacing: true,
        state,
        cursor: { waitKind, waitSeq: 2 },
      })
      .returning()
    const wait =
      turn === null
        ? undefined
        : turn === 'other'
          ? { runId: createId('workflow_run'), waitSeq: 1 }
          : { runId: run.id, waitSeq: turn }
    const job = await claimHandoff(convId, 'explicit_request', assistantAuthor, wait)
    const origin = saved ? { handoffRunId: run.id, handoffWaitSeq: saved } : { handoffRunId: null }
    expect(job.payload.origin).toEqual(origin)
    await runAssistantHandoff(job)
    expect(dispatchAssistantHandedOff.mock.calls[0]![5]).toEqual(origin)
  })

  it('never lets a classification failure block the handoff', async () => {
    classifyConversationAttributes.mockRejectedValue(new Error('classifier exploded'))

    await expect(
      deliverHandoff(convId, 'explicit_request', assistantAuthor)
    ).resolves.toBeUndefined()
    expect(dispatchAssistantHandedOff).toHaveBeenCalledTimes(1)
  })

  it('does not dispatch twice when the acknowledgement is lost', async () => {
    const job = await claimHandoff(convId, 'explicit_request', assistantAuthor)
    await runAssistantHandoff(job)
    // Retry even with the original in-memory payload and lease.
    await runAssistantHandoff(job)
    expect(dispatchAssistantHandedOff).toHaveBeenCalledTimes(1)
    expect(setConversationAttribute).toHaveBeenCalledTimes(1)
    expect(classifyConversationAttributes).toHaveBeenCalledTimes(1)
  })

  it('rolls back the receipt if saving the event fails', async () => {
    const job = await claimHandoff(convId, 'explicit_request', assistantAuthor)
    dispatchAssistantHandedOff.mockRejectedValueOnce(new Error('outbox unavailable'))
    await expect(runAssistantHandoff(job)).rejects.toThrow('outbox unavailable')
    await runAssistantHandoff(job)
    await runAssistantHandoff(job)
    expect(dispatchAssistantHandedOff).toHaveBeenCalledTimes(2)
  })

  it('does not acknowledge an expired lease before another worker claims it', async () => {
    const job = await claimHandoff(convId, 'explicit_request', assistantAuthor)
    classifyConversationAttributes.mockImplementationOnce(async () => {
      await testDb.execute(sql`UPDATE job_queue SET locked_until=clock_timestamp()-interval '1 second'
        WHERE job_id=${job.jobId}`)
      return []
    })
    // Completion accepts the running token until the reaper replaces it.
    await expect(runAssistantHandoff(job).then(() => completeJob(job))).rejects.toThrow('claim')
    expect(dispatchAssistantHandedOff).not.toHaveBeenCalled()
  })

  async function exhaustedJob() {
    const job = await claimHandoff(convId, 'explicit_request', assistantAuthor)
    await testDb.execute(sql`update job_queue set status='failed',attempts=max_attempts,
      lease_token=null, locked_until=null, last_error='lost last lease', finished_at=now()
      where job_id=${job.jobId}`)
    return job.jobId
  }

  it('recovers only the event, keeping the failed job even after a failed outbox write', async () => {
    hasLiveWorkflowForTrigger.mockResolvedValue(true)
    const [workflow] = await testDb
      .insert(workflows)
      .values({ name: 'Check a receipt', class: 'customer_facing', triggerType: 'x' })
      .returning()
    const [run] = await testDb
      .insert(workflowRuns)
      .values({
        workflowId: workflow.id,
        conversationId: convId,
        customerFacing: true,
        state: 'waiting',
        cursor: { waitKind: 'assistant', waitSeq: 2 },
      })
      .returning()
    const id = await exhaustedJob()
    const read = async () =>
      (await testDb.select().from(jobQueue).where(eq(jobQueue.jobId, id)))[0]!
    const failed = await read()
    expect(failed.payload).toEqual({
      conversationId: convId,
      involvementId: failed.dedupeKey,
      originalTeam: null,
      actor: expect.objectContaining({ principalId: assistantAuthor.principalId }),
      reason: 'explicit_request',
      deferRouting: true,
      origin: { handoffRunId: run.id, handoffWaitSeq: 2 },
    })
    dispatchAssistantHandedOff.mockRejectedValueOnce(new Error('outbox unavailable'))
    expect(await recoverExhaustedHandoffs()).toBe(0)
    expect(await read()).toEqual(failed)
    expect(await recoverExhaustedHandoffs()).toBe(1)
    expect(await recoverExhaustedHandoffs()).toBe(0)
    expect(await read()).toEqual({
      ...failed,
      payload: { ...(failed.payload as object), dispatched: true },
    })
    expect(dispatchAssistantHandedOff).toHaveBeenCalledTimes(2)
    expect(dispatchAssistantHandedOff).toHaveBeenLastCalledWith(
      expect.objectContaining({ principalId: assistantAuthor.principalId }),
      convId,
      'explicit_request',
      true,
      expect.anything(),
      { handoffRunId: run.id, handoffWaitSeq: 2 }
    )
    expect(routeConversation).not.toHaveBeenCalled()
    expect(setConversationAttribute).not.toHaveBeenCalled()
    expect(classifyConversationAttributes).not.toHaveBeenCalled()
  })

  it.each(['dispatched', 'other workspace', 'early failure', 'old transfer'] as const)(
    'leaves a failed handoff alone (%s)',
    async (scenario) => {
      const id = await exhaustedJob()
      const fields = {
        dispatched: sql`payload=payload||'{"dispatched":true}'::jsonb`,
        'other workspace': sql`workspace_key='another-workspace'`,
        'early failure': sql`attempts=max_attempts-1`,
        // A worker that comes back after a long stop fails the job only now.
        'old transfer': sql`created_at=now()-interval '25 hours', finished_at=now()`,
      }
      await testDb.execute(sql`update job_queue set ${fields[scenario]} where job_id=${id}`)
      expect(await recoverExhaustedHandoffs()).toBe(0)
      expect(dispatchAssistantHandedOff).not.toHaveBeenCalled()
    }
  )

  it('reaches every transfer around a full page that cannot be saved', async () => {
    const id = await exhaustedJob()
    // Five good jobs, thirty bad ones, then one more good job. The ids gain
    // a digit in between, so sorting them as text would skip the first five.
    const first = 999_999_999_995
    await testDb.execute(sql`insert into job_queue (id, job_id, queue, dedupe_key, payload, status,
        attempts, max_attempts, workspace_key, finished_at) overriding system value
      select ${first}::bigint + n, gen_random_uuid()::text, queue, 'copy-' || n,
        payload || jsonb_build_object('involvementId', 'copy-' || n,
          'reason', case when n between 5 and 34 then 'blocked' else 'explicit_request' end),
        status, attempts, max_attempts, workspace_key, finished_at
      from job_queue, generate_series(0, 35) n where job_id=${id}`)
    await testDb.delete(jobQueue).where(eq(jobQueue.jobId, id))
    dispatchAssistantHandedOff.mockImplementation(async (_actor, _chat, reason) => {
      if (reason === 'blocked') throw new Error('outbox unavailable')
    })
    expect(await recoverExhaustedHandoffs()).toBe(6)
    expect(dispatchAssistantHandedOff).toHaveBeenCalledTimes(36)
  })

  it('never dispatches on a lease replaced during classification', async () => {
    const job = await claimHandoff(convId, 'explicit_request', assistantAuthor)
    classifyConversationAttributes.mockImplementationOnce(async () => {
      await testDb.execute(
        sql`UPDATE job_queue set lease_token=gen_random_uuid() WHERE job_id=${job.jobId}`
      )
      return []
    })
    await expect(runAssistantHandoff(job)).rejects.toThrow('claim')
    expect(classifyConversationAttributes).toHaveBeenCalledTimes(1)
    expect(dispatchAssistantHandedOff).not.toHaveBeenCalled()
  })

  it.each(['closed', 'snoozed', 'later involvement'] as const)(
    'preserves the event without routing or classifying after %s',
    async (kind) => {
      const job = await claimHandoff(convId, 'explicit_request', assistantAuthor)
      if (kind !== 'later involvement') {
        await testDb.update(conversations).set({ status: kind }).where(eq(conversations.id, convId))
      } else {
        await testDb.insert(assistantInvolvements).values({
          conversationId: convId,
          triggeredBy: 'first_touch',
          status: 'handed_off',
          handoffReason: 'frustration',
          createdAt: sql`now()+interval '1 second'`,
        })
      }
      await runAssistantHandoff(job)
      expect(classifyConversationAttributes).not.toHaveBeenCalled()
      expect(routeConversation).not.toHaveBeenCalled()
      if (kind === 'later involvement') expect(setConversationAttribute).not.toHaveBeenCalled()
      expect(dispatchAssistantHandedOff).toHaveBeenCalledTimes(1)
    }
  )

  it('does not replay an identical reason on retry', async () => {
    const job = await claimHandoff(convId, 'explicit_request', assistantAuthor)
    await testDb
      .update(conversations)
      .set({
        customAttributes: {
          assistant_escalation_reason: {
            v: 'explicit_request',
            src: 'ai',
            at: new Date().toISOString(),
          },
        },
      })
      .where(eq(conversations.id, convId))
    await testDb.execute(sql`update job_queue set attempts=2 where job_id=${job.jobId}`)
    await runAssistantHandoff({ ...job, attempts: 2 })
    expect(setConversationAttribute).not.toHaveBeenCalled()
    expect(dispatchAssistantHandedOff).toHaveBeenCalledTimes(1)
  })
})
