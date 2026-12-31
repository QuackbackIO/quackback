/** Hold dispatch while a person handles an AI handoff. The original SLA,
 * its history and downstream actions must agree after the worker restarts. */
import type { APIRequestContext } from '@playwright/test'
import { fromUuid } from '@quackback/ids'
import {
  doc,
  waitForRun,
  fireWaitJobsNow,
  runEventKinds,
  runsFor,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi } from '../../support/fake-ai-client'
import { expect, test } from '../../support/fixtures'
import { withHandoffGate } from '../../support/handoff-gates'
import { RecoveryApp } from '../../support/recovery-app'
import {
  clearAllPresence,
  conversationState,
  createCustomer,
  customerSays,
} from '../../support/routing'
import {
  createSlaPolicy,
  fnOk,
  messagesOf,
  slaEventsFor,
  slaStampOf,
  uuidOf,
  waitForStamp,
} from '../../support/sla-csat'
import { minutesFromNow, runSweep } from '../../support/sweeps'
import { stopAfterWarningPlan } from '../../support/timer-claim'

const app = new RecoveryApp({ manualWorkflowSweep: true })

test.beforeEach(async ({ request, marker }) => {
  await app.setup()
  await clearAllPresence()
  await app.start(request, { pauseDispatch: true })
  await fakeAi.script({ marker, status: 400 })
})
test.afterEach(async ({ marker }) => {
  try {
    await fakeAi.clear(marker)
  } finally {
    await app.teardown()
  }
})

async function setUp(api: APIRequestContext, marker: string, nextResponseTargetSecs = 3600) {
  await fnOk(api, 'updateDefaultSlaPolicyFn', { policyId: null })
  await fnOk(api, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
  const routing = { enabled: false, strategy: 'auto_assign_active' }
  try {
    await fnOk(api, 'updateConversationRoutingFn', routing)
  } catch (error) {
    if (!String(error).includes('ECONNRESET')) throw error
    const saved = await fnOk<typeof routing>(api, 'fetchConversationRoutingFn', undefined, {
      method: 'GET',
    })
    if (saved.enabled !== routing.enabled || saved.strategy !== routing.strategy) throw error
  }
  return createSlaPolicy(api, {
    name: 'Handoff ' + marker,
    firstResponseTargetSecs: 7200,
    nextResponseTargetSecs,
    timeToCloseTargetSecs: 14400,
  })
}

function policyRule(policyId: string): WorkflowSpec {
  return {
    name: 'Handoff response time',
    live: true,
    triggerType: 'assistant.handed_off',
    class: 'background',
    graph: {
      nodes: [
        { type: 'trigger', id: 'start' },
        { type: 'action', id: 'clock', action: { type: 'apply_sla', policyId } },
      ],
      edges: [{ from: 'start', to: 'clock' }],
    },
  }
}

function handoff(chat: string, status: 'pending' | 'succeeded') {
  return pollFor(
    'handoff ' + status,
    async () => {
      const [job] =
        await supportDb()`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch' AND status=${status}
    AND payload#>>'{event,type}'='assistant.handed_off'
    AND payload#>>'{event,data,conversationId}'=${chat}`
      return job ? (job.job_id as string) : null
    },
    { timeoutMs: 30000 }
  )
}

// A lock on the conversation is relevant only once the worker is ready
// to stamp the policy or take a locking read of that same record.
async function blockedPolicyWrite(pid: number) {
  return pollFor(
    'the worker to reach the SLA write',
    async () => {
      const [blocked] = await supportDb()`SELECT pid FROM pg_stat_activity
      WHERE datname=current_database() AND ${pid}=ANY(pg_blocking_pids(pid))
        AND (query ILIKE '%update%conversations%set%sla_applied%'
          OR query ILIKE '%select%sla_applied%from%conversations%for update%')`
      return blocked
    },
    { timeoutMs: 20_000 }
  )
}

async function expectSingleHandoff(chat: string) {
  const jobs = await supportDb()`SELECT status FROM job_queue
    WHERE queue='workflow-dispatch' AND payload#>>'{event,type}'='assistant.handed_off'
    AND payload#>>'{event,data,conversationId}'=${chat}`
  expect(jobs).toEqual([{ status: 'succeeded' }])
}

const answer = 'You can download the receipt in Billing.'

test('a delayed handoff keeps a closed chat’s previous deadlines and applies to an open chat', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  test.setTimeout(150_000)
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  try {
    const policy = await setUp(admin, marker)
    const original = await createSlaPolicy(admin, {
      name: 'Default ' + marker,
      firstResponseTargetSecs: 3600,
      timeToCloseTargetSecs: 7200,
    })
    await fnOk(admin, 'updateDefaultSlaPolicyFn', { policyId: original.id })
    const rule = policyRule(policy.id)
    // Skipping the SLA must not skip a later, independent action.
    rule.graph.nodes.push({
      type: 'action',
      id: 'review',
      action: { type: 'set_priority', priority: 'high' },
    })
    rule.graph.edges.push({ from: 'clock', to: 'review' })
    await withWorkflows([rule], async ([workflowId]) => {
      const chats = []
      for (const state of ['open', 'answered', 'unanswered', 'reopened'] as const) {
        const visitor = await (await createCustomer(marker)).api(playwright)
        try {
          const { conversationId } = await customerSays(
            visitor,
            'I need a receipt ' + state + ' ' + marker
          )
          const uuid = uuidOf(conversationId)
          const event = await handoff(conversationId, 'pending')
          await waitForStamp(uuid, 'original policy', (s) => s.policyId === original.id)
          if (state === 'answered') {
            await fnOk(admin, 'sendAgentMessageFn', { conversationId, content: answer })
            await waitForStamp(uuid, 'reply recorded', (s) => !!s.firstResponseAt)
          }
          if (state !== 'open') {
            await fnOk(admin, 'setConversationStatusFn', { conversationId, status: 'closed' })
            await waitForStamp(uuid, 'close recorded', (s) => !!s.resolvedAt)
          }
          if (state === 'reopened')
            await fnOk(admin, 'setConversationStatusFn', { conversationId, status: 'open' })
          chats.push({
            state,
            conversationId,
            uuid,
            event,
            before: await slaStampOf(uuid),
            applications: await slaEventsFor({ conversationUuid: uuid }, 'applied'),
          })
        } finally {
          await visitor.dispose()
        }
      }
      await app.crash()
      await app.start(request)
      for (const { state, conversationId, uuid, event, before, applications } of chats) {
        expect(await handoff(conversationId, 'succeeded')).toBe(event)
        const run = await waitForRun(conversationId, workflowId, 'done')
        const closed = state === 'answered' || state === 'unanswered'
        expect
          .soft((await conversationState(conversationId)).status)
          .toBe(closed ? 'closed' : 'open')
        await expectSingleHandoff(conversationId)
        const [row] = await supportDb()`SELECT priority FROM conversations WHERE id=${uuid}`
        expect(row.priority, state).toBe('high')
        const current = await slaStampOf(uuid)
        if (closed) {
          expect.soft(current, state).toEqual(before)
          expect
            .soft(await slaEventsFor({ conversationUuid: uuid }, 'applied'), state)
            .toEqual(applications)
          expect.soft(await runEventKinds(run.id)).toContain('sla_skipped:closed')
        } else {
          expect.soft(current?.policyId, state).toBe(policy.id)
          expect.soft(await runEventKinds(run.id)).not.toContain('sla_skipped:closed')
        }
      }
      // An unmet deadline already running before Close still counts. The
      // closure itself must not breach, even if the sweep runs more than once.
      const asOf = minutesFromNow(245)
      await runSweep(request, 'sla-breach-sweep', { asOf })
      await runSweep(request, 'sla-breach-sweep', { asOf })
      for (const { state, uuid } of chats) {
        const target = { conversationUuid: uuid }
        expect
          .soft(await slaEventsFor(target, 'first_response_breached'), state)
          .toHaveLength(state === 'answered' ? 0 : 1)
        expect
          .soft(await slaEventsFor(target, 'resolution_breached'), state)
          .toHaveLength(state === 'answered' || state === 'unanswered' ? 0 : 1)
      }
    })
  } finally {
    await admin.dispose()
  }
})

test('a close committed while the worker is writing a deadline wins', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  const db = supportDb()
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const visitor = await (await createCustomer(marker)).api(playwright)
  try {
    const policy = await setUp(admin, marker)
    await withWorkflows([policyRule(policy.id)], async ([workflowId]) => {
      const { conversationId } = await customerSays(visitor, 'I cannot find my receipt. ' + marker)
      const uuid = uuidOf(conversationId)
      const job = await handoff(conversationId, 'pending')
      await db`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${job}`
      await app.crash()
      await app.start(request)
      expect(await slaStampOf(uuid)).toBeNull()
      // Admission has committed. Let the close take the row while the
      // worker still needs its policy, then wait for the real stamp write.
      await withHandoffGate('policy', job, async (tx, release) => {
        await tx`SET LOCAL idle_in_transaction_session_timeout='45s'`
        const [row] = await tx`UPDATE conversations SET status='closed'
      WHERE id=${uuid} RETURNING pg_backend_pid() AS pid`
        await release()
        await blockedPolicyWrite(row.pid)
      })
      expect(await handoff(conversationId, 'succeeded')).toBe(job)
      const [run] = await runsFor(conversationId, workflowId)
      expect(run.state).toBe('done')
      expect((await conversationState(conversationId)).status).toBe('closed')
      expect.soft(await slaStampOf(uuid)).toBeNull()
      expect.soft(await slaEventsFor({ conversationUuid: uuid }, 'applied')).toHaveLength(0)
      expect(await runEventKinds(run.id)).toContain('sla_skipped:closed')
    })
  } finally {
    await visitor.dispose()
    await admin.dispose()
  }
})

test('the handoff guard survives a wait but does not apply to an inbox start', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  const db = supportDb()
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const visitor = await (await createCustomer(marker)).api(playwright)
  try {
    const policy = await setUp(admin, marker)
    const wf = policyRule(policy.id)
    wf.class = 'customer_facing'
    wf.graph.nodes.push({ id: 'later', type: 'wait', seconds: 3600 })
    wf.graph.edges = [
      { from: 'start', to: 'later' },
      { from: 'later', to: 'clock' },
    ]
    await withWorkflows([wf], async ([workflowId]) => {
      const { conversationId } = await customerSays(visitor, 'I need a receipt. ' + marker)
      const uuid = uuidOf(conversationId)
      const job = await handoff(conversationId, 'pending')
      await fnOk(admin, 'setConversationStatusFn', { conversationId, status: 'closed' })
      // Dispatch Close first. A close after the handoff parks would simply
      // interrupt the wait and never exercise the resumed policy action.
      const close = (status: 'pending' | 'succeeded') =>
        pollFor(
          'the close to be ' + status,
          async () => {
            const [row] =
              await db`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch' AND status=${status}
      AND payload#>>'{event,type}'='conversation.status_changed'
      AND payload#>>'{event,data,conversation,id}'=${conversationId}`
            return row
          },
          { timeoutMs: 25000 }
        )
      await close('pending')
      await app.crash()
      await db`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${job}`
      await app.start(request)
      await close('succeeded')
      await db`UPDATE job_queue SET run_at=now() WHERE job_id=${job}`
      await handoff(conversationId, 'succeeded')
      const parked = await waitForRun(conversationId, workflowId, 'waiting')
      expect(await fireWaitJobsNow(parked.id)).toBe(1)
      await waitForRun(conversationId, workflowId, 'done')
      expect.soft(await slaStampOf(uuid)).toBeNull()
      expect.soft(await runEventKinds(parked.id)).toContain('sla_skipped:closed')

      // A teammate can still start the rule from the inbox.
      await fnOk(admin, 'updateWorkflowFn', { id: workflowId, graph: policyRule(policy.id).graph })
      const started = await fnOk(admin, 'runWorkflowManuallyFn', { conversationId, workflowId })
      expect(started).toMatchObject({ ok: true, state: 'done' })
      expect((await slaStampOf(uuid))?.policyId).toBe(policy.id)
      expect((await conversationState(conversationId)).status).toBe('closed')
    })
  } finally {
    await visitor.dispose()
    await admin.dispose()
  }
})

async function settleMessages(chat: string) {
  await afterMessages(chat)
  await expectSingleHandoff(chat)
}

async function afterMessages(chat: string) {
  const results = await pollFor(
    'message events for this chat',
    async () => {
      const outstanding = await supportDb()`SELECT j.queue,j.status FROM job_queue j JOIN events e
      ON e.event_id=coalesce(j.payload->>'eventId', j.payload#>>'{event,id}')
      WHERE j.queue IN ('event-dispatch','event-reactions','events','workflow-dispatch')
        AND e.type='message.created' AND e.entity_id=${chat} AND j.status<>'succeeded'`
      if (!outstanding.length || outstanding.some((r) => r.status === 'failed')) return outstanding
      return null
    },
    { timeoutMs: 40000 }
  )
  expect(results).toEqual([])
}

async function expectFollowUp(uuid: string) {
  const [row] = await supportDb()`SELECT max(created_at) AS question FROM conversation_messages
  WHERE conversation_id=${uuid} AND sender_type='visitor' AND is_internal=false`
  expect(row.question).toBeTruthy()
  const asked = new Date(row.question).getTime()
  const stamp = await slaStampOf(uuid)
  expect.soft(Date.parse(String(stamp?.nextResponseCycleAt))).toBe(asked)
  expect.soft(Date.parse(String(stamp?.nextResponseDueAt))).toBe(asked + 3_600_000)
}

test('a teammate reply while handoff was queued counts, and the next question still has a deadline', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  test.setTimeout(210_000)
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const visitors: APIRequestContext[] = []
  try {
    const policy = await setUp(admin, marker)
    const original = await createSlaPolicy(admin, {
      name: 'Original ' + marker,
      firstResponseTargetSecs: 10800,
      nextResponseTargetSecs: 7200,
      timeToCloseTargetSecs: 21600,
    })
    await withWorkflows([policyRule(policy.id)], async ([workflowId]) => {
      const chats = []
      for (const state of [
        'no policy',
        'same policy',
        'different policy',
        'new before',
        'new after',
        'private note',
        'late answer',
      ] as const) {
        if (state === 'same policy')
          await fnOk(admin, 'updateDefaultSlaPolicyFn', { policyId: policy.id })
        if (state === 'different policy')
          await fnOk(admin, 'updateDefaultSlaPolicyFn', { policyId: original.id })
        const visitor = await (await createCustomer(marker)).api(playwright)
        visitors.push(visitor)
        const { conversationId } = await customerSays(
          visitor,
          'Check this receipt ' + state + ' ' + marker
        )
        const uuid = uuidOf(conversationId)
        const event = await handoff(conversationId, 'pending')
        if (state === 'no policy') expect(await slaStampOf(uuid)).toBeNull()
        else
          await waitForStamp(
            uuid,
            'original policy',
            (s) => s.policyId === (state === 'same policy' ? policy.id : original.id)
          )
        if (state === 'private note') {
          await fnOk(admin, 'addConversationNoteFn', {
            conversationId,
            content: 'Check the account before responding.',
          })
        } else if (state !== 'late answer') {
          await fnOk(admin, 'sendAgentMessageFn', { conversationId, content: answer })
          if (state !== 'no policy')
            await waitForStamp(uuid, 'original first response', (s) => !!s.firstResponseAt)
        }
        if (state === 'new before') {
          await customerSays(visitor, 'Could I get the invoice too?', conversationId)
          await waitForStamp(uuid, 'existing follow-up deadline', (s) => !!s.nextResponseDueAt)
        }
        chats.push({ state, conversationId, uuid, event, visitor })
      }
      await app.crash()
      await app.start(request)
      for (const { conversationId, uuid, state, event, visitor } of chats) {
        expect(await handoff(conversationId, 'succeeded')).toBe(event)
        await waitForRun(conversationId, workflowId, 'done')
        if (state === 'late answer') {
          await fnOk(admin, 'sendAgentMessageFn', { conversationId, content: answer })
          await waitForStamp(uuid, 'late answer', (s) => !!s.firstResponseAt)
        }
        if (state === 'new after' || state === 'late answer')
          await customerSays(visitor, 'Can I add a tax number?', conversationId)
      }
      // Observe the ordinary reply path first. The following checks must not
      // depend on event delivery order or on an arbitrary processing delay.
      const control = chats.find((c) => c.state === 'late answer')!
      await waitForStamp(
        control.uuid,
        'a response cycle after handoff',
        (s) => !!s.nextResponseDueAt
      )
      for (const { conversationId } of chats) await settleMessages(conversationId)
      for (const { state, uuid } of chats) {
        const current = await slaStampOf(uuid)
        expect(current?.policyId, state).toBe(policy.id)
        expect(current?.timeToCloseDueAt, state).toBeTruthy()
        const first = !!current?.firstResponseDueAt && !current.firstResponseAt
        const next = !!current?.nextResponseDueAt && !current.nextResponseAt
        expect.soft(first, state + ' first reply').toBe(state === 'private note')
        expect
          .soft(next, state + ' follow-up')
          .toBe(['new before', 'new after', 'late answer'].includes(state))
        if (next) await expectFollowUp(uuid)
      }
      await runSweep(request, 'sla-breach-sweep', { asOf: minutesFromNow(123) })
      for (const { state, uuid } of chats) {
        const target = { conversationUuid: uuid }
        expect
          .soft(await slaEventsFor(target, 'first_response_breached'), state)
          .toHaveLength(state === 'private note' ? 1 : 0)
      }
    })
  } finally {
    await Promise.all(visitors.map((v) => v.dispose()))
    await admin.dispose()
  }
})

test('a teammate reply committed during the policy write still counts', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  test.setTimeout(180_000)
  const db = supportDb()
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const visitor = await (await createCustomer(marker)).api(playwright)
  try {
    const policy = await setUp(admin, marker)
    await withWorkflows([policyRule(policy.id)], async ([workflowId]) => {
      const { conversationId } = await customerSays(visitor, 'Can I download an invoice? ' + marker)
      const uuid = uuidOf(conversationId)
      const job = await handoff(conversationId, 'pending')
      await db`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${job}`
      await app.crash()
      await app.start(request)
      // Bootstrapping event delivery also writes to events. Let the worker
      // dispatch this chat's opening event before taking the fixture lock.
      await pollFor(
        'opening event processed',
        async () => {
          const [done] = await db`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch'
        AND payload#>>'{event,type}'='conversation.created'
        AND payload#>>'{event,data,conversation,id}'=${conversationId} AND status='succeeded'`
          return done
        },
        { timeoutMs: 30000 }
      )
      // Hold the agent's transaction at its event insert. The workflow reaches
      // the conversation row while the message is still private to its writer.
      const result = await withHandoffGate('policy', job, async (tx, release) => {
        await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
        await tx`LOCK TABLE events IN SHARE MODE`
        const [lock] = await tx`SELECT pg_backend_pid() AS pid`
        const saving = fnOk(admin, 'sendAgentMessageFn', { conversationId, content: answer }).then(
          () => ({ ok: true as const }),
          (error) => ({ ok: false as const, error })
        )
        const writer = await pollFor(
          'the reply to reach its event insert',
          async () => {
            const [p] = await db`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
       AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%events%'`
            return p
          },
          { timeoutMs: 15000 }
        )
        await release()
        await blockedPolicyWrite(writer.pid)
        // Return the in-flight promise without waiting on our own lock.
        return { saving }
      })
      const reply = await result.saving
      if (!reply.ok) throw reply.error
      expect(await handoff(conversationId, 'succeeded')).toBe(job)
      await waitForRun(conversationId, workflowId, 'done')
      await settleMessages(conversationId)
      const stamp = await slaStampOf(uuid)
      expect(stamp?.policyId).toBe(policy.id)
      expect(stamp?.timeToCloseDueAt).toBeTruthy()
      const [count] = await db`SELECT count(*)::int AS n FROM conversation_messages
    WHERE conversation_id=${uuid} AND content=${answer} AND is_internal=false`
      expect(count.n).toBe(1)
      expect.soft(!!stamp?.firstResponseDueAt && !stamp.firstResponseAt).toBe(false)
      await customerSays(visitor, 'Can I download another one?', conversationId)
      await settleMessages(conversationId)
      await expectFollowUp(uuid)
      await runSweep(request, 'sla-breach-sweep', { asOf: minutesFromNow(123) })
      expect(
        await slaEventsFor({ conversationUuid: uuid }, 'first_response_breached')
      ).toHaveLength(0)
    })
  } finally {
    await visitor.dispose()
    await admin.dispose()
  }
})

// Both writers start before the handoff but take their timestamp at insert.
// A customer question written after the handoff starts a new reply clock.
for (const later of ['teammate reply', 'customer question'] as const)
  test(`handoff reaches the chat before a pending ${later}`, async ({
    request,
    playwright,
    marker,
    newTeammate,
  }) => {
    test.setTimeout(180_000)
    const db = supportDb()
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const visitor = await (await createCustomer(marker)).api(playwright)
    try {
      const policy = await setUp(admin, marker)
      await withWorkflows([policyRule(policy.id)], async ([workflowId]) => {
        const { conversationId } = await customerSays(visitor, 'Where is the refund? ' + marker)
        const uuid = uuidOf(conversationId)
        const job = await handoff(conversationId, 'pending')
        await db`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${job}`
        await app.crash()
        await app.start(request, { gateMessageWrites: true })
        await pollFor(
          'the first message to finish dispatch',
          async () =>
            (
              await db`SELECT id FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
        AND payload#>>'{event,type}'='message.created' AND payload#>>'{event,data,message,conversationId}'=${conversationId}`
            )[0],
          { timeoutMs: 30000 }
        )
        const question = later === 'customer question'
        if (question) await fnOk(admin, 'sendAgentMessageFn', { conversationId, content: answer })
        const content = question ? 'And the second charge?' : answer
        const { sending, stamp } = await db.begin(async (tx) => {
          await tx`SET LOCAL idle_in_transaction_session_timeout='90s'`
          await tx`SELECT pg_advisory_xact_lock(2419, hashtext(${uuid}))`
          const [owner] = await tx`SELECT pg_backend_pid() AS pid`
          const sending = (
            question
              ? customerSays(visitor, content, conversationId)
              : fnOk(admin, 'sendAgentMessageFn', { conversationId, content })
          ).then(
            () => ({ ok: true as const }),
            (error) => ({ ok: false as const, error })
          )
          const writer = await pollFor(
            'the message transaction to begin before the handoff',
            async () =>
              (
                await db`SELECT xact_start FROM pg_stat_activity WHERE datname=current_database()
            AND ${owner.pid}=ANY(pg_blocking_pids(pid))
            AND wait_event='advisory'`
              )[0],
            { timeoutMs: 20000 }
          )
          await db`UPDATE job_queue SET run_at=now() WHERE job_id=${job}`
          expect(await handoff(conversationId, 'succeeded')).toBe(job)
          await waitForRun(conversationId, workflowId, 'done')
          const stamp = await slaStampOf(uuid)
          expect(stamp?.policyId).toBe(policy.id)
          expect(writer.xact_start.getTime()).toBeLessThan(Date.parse(String(stamp?.appliedAt)))
          expect(
            await tx`SELECT id FROM conversation_messages WHERE conversation_id=${uuid} AND content=${content}`
          ).toHaveLength(0)
          return { sending, stamp }
        })
        const sent = await sending
        if (!sent.ok) throw sent.error
        const [row] =
          await db`SELECT created_at FROM conversation_messages WHERE conversation_id=${uuid} AND content=${content}`
        const applied = Date.parse(String(stamp?.appliedAt))
        expect(row.created_at.getTime()).toBeGreaterThanOrEqual(applied)
        await settleMessages(conversationId)
        const result = await slaStampOf(uuid)
        const [first] =
          await db`SELECT created_at FROM conversation_messages WHERE conversation_id=${uuid} AND content=${answer}`
        expect.soft(result?.firstResponseAt).toBe(new Date(first.created_at).toISOString())
        if (question) await expectFollowUp(uuid)
        else expect(result?.nextResponseDueAt ?? null).toBeNull()
        await runSweep(request, 'sla-breach-sweep', { asOf: minutesFromNow(123) })
        expect
          .soft(await slaEventsFor({ conversationUuid: uuid }, 'first_response_breached'))
          .toHaveLength(0)
        expect
          .soft(await slaEventsFor({ conversationUuid: uuid }, 'next_response_breached'))
          .toHaveLength(question ? 1 : 0)
      })
    } finally {
      await visitor.dispose()
      await admin.dispose()
    }
  })

function warningAt(minutes: number): WorkflowSpec {
  return {
    name: 'Warn with ' + minutes + ' minutes left',
    class: 'background',
    triggerType: 'sla.approaching_breach',
    triggerSettings: { breachLeadMinutes: minutes },
    live: true,
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        {
          id: 'warn',
          type: 'action',
          action: { type: 'add_note', body: 'Due in ' + minutes + ' minutes' },
        },
      ],
      edges: [{ from: 'start', to: 'warn' }],
    },
  }
}

async function warningJob(
  chat: string,
  queue: 'workflow-dispatch' | 'workflow-sla-warning',
  status: string
) {
  return pollFor(
    queue + ' warning ' + status,
    async () => {
      const [job] = await supportDb()`SELECT job_id FROM job_queue
        WHERE queue=${queue} AND status=${status}
        AND payload#>>'{event,type}'='sla.approaching_breach'
        AND payload#>>'{event,data,conversationId}'=${chat}
        AND payload#>>'{event,data,clock}'='next_response'`
      return job?.job_id as string | undefined
    },
    { timeoutMs: 25000 }
  )
}

// Lock the rule until the worker has saved the group but has not yet
// checked the clock for this rule. The deadline and warning receipt
// come from the real sweep and the inbox snooze.
for (const order of [
  'no snooze',
  'resumed',
  'still snoozed',
  'restart',
  'restart only',
  'after first rule',
  'after first rule and restart',
  'after first rule, still snoozed and restart',
  'customer selection',
] as const) {
  test(
    'a conversation warning snoozed between plan and start (' + order + ')',
    async ({ request, playwright, marker, newTeammate }) => {
      test.setTimeout(225000)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const visitor = await (await createCustomer(marker)).api(playwright)
      try {
        const policy = await setUp(admin, marker, 1800)
        await fnOk(admin, 'updateDefaultSlaPolicyFn', { policyId: policy.id })

        const first: WorkflowSpec[] = order.startsWith('after first rule')
          ? [{ ...warningAt(45), name: 'Refund triage', class: 'customer_facing' }]
          : []
        const exclusive = order === 'customer selection'
        // On this retry the snooze itself hides the rule: it only accepts
        // an open conversation.
        const hidden = order === 'after first rule, still snoozed and restart'
        const start: WorkflowSpec = exclusive
          ? { ...warningAt(45), class: 'customer_facing', sortOrder: 1 }
          : {
              ...warningAt(45),
              triggerSettings: {
                breachLeadMinutes: 45,
                ...(hidden
                  ? { audience: { field: 'conversation.status', op: 'eq', value: 'open' } }
                  : {}),
              },
            }
        if (exclusive) first.push({ ...warningAt(60), class: 'customer_facing', sortOrder: 2 })
        await withWorkflows(
          [policyRule(policy.id), start, warningAt(15), ...first],
          async ([apply, early, late, additional]) => {
            const firstRule = exclusive ? undefined : additional
            const { conversationId: chat } = await customerSays(
              visitor,
              'Where is my receipt? ' + marker
            )
            const uuid = uuidOf(chat)
            const event = await handoff(chat, 'pending')
            await waitForStamp(uuid, 'default policy', (s) => s.policyId === policy.id)
            await fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content: answer })
            await waitForStamp(uuid, 'answer', (s) => !!s.firstResponseAt)
            await customerSays(visitor, 'Can I change my billing address?', chat)
            const original = await waitForStamp(
              uuid,
              'customer question',
              (s) => !!s.nextResponseDueAt
            )

            const sql = supportDb()
            await runSweep(request, 'workflow-sweep')
            const warning = await warningJob(chat, 'workflow-dispatch', 'pending')
            const snooze = async () => {
              await fnOk(admin, 'snoozeConversationFn', {
                conversationId: chat,
                until: minutesFromNow(60).toISOString(),
              })
              await waitForStamp(uuid, 'snooze', (s) => !!s.pausedAt)
            }
            const resume = async () => {
              await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'open' })
              await waitForStamp(
                uuid,
                'resume',
                (s) => !s.pausedAt && s.nextResponseDueAt !== original.nextResponseDueAt
              )
            }

            // The default policy already owns this question. Keep the handoff
            // out of the way until both warnings have had a chance to run.
            expect(
              await sql`UPDATE job_queue SET run_at=now()+interval '3 hours'
             WHERE job_id=${event} AND status='pending' RETURNING id`
            ).toHaveLength(1)
            await app.crash()
            const restart =
              order === 'restart' ||
              order === 'restart only' ||
              order === 'after first rule and restart' ||
              hidden
            const stillSnoozed = order === 'still snoozed' || hidden
            const shifted = order !== 'no snooze' && order !== 'restart only'
            const saved = async () =>
              (
                await sql`SELECT status,attempts,payload->'progress' AS progress
              FROM job_queue WHERE job_id=${warning}`
              )[0]
            await sql.begin(async (tx) => {
              await tx`SET LOCAL idle_in_transaction_session_timeout='115s'`
              const [lock] = await tx`SELECT pg_backend_pid() AS pid FROM workflows
                WHERE id=${uuidOf(early)} FOR UPDATE`
              await app.start(request)
              const writer = await pollFor(
                'a planned warning blocked on the first rule',
                async () => {
                  const [row] =
                    await sql`select pid from pg_stat_activity where datname=current_database()
                 and ${lock.pid}=any(pg_blocking_pids(pid)) and query ilike '%workflows%'`
                  return row
                },
                { timeoutMs: 45000 }
              )
              if (firstRule) await waitForRun(chat, firstRule, 'done')
              const before = await saved()
              expect(before.status).toBe('running')
              expect(before.progress.warningLeads[early]).toBe(45)
              expect(before.progress.warningLeads[late]).toBeUndefined()
              expect(await runsFor(chat, early)).toHaveLength(0)
              if (firstRule) {
                expect(Object.keys(before.progress.remaining)).toEqual([early])
                expect(before.progress.runs).toHaveLength(1)
              }
              if (shifted) {
                await snooze()
                if (!stillSnoozed) await resume()
              }
              if (restart) {
                await app.crash()
                // A server connection can outlive the worker while it waits
                // for a database lock. Release only this test's blocked query.
                await sql`SELECT pg_cancel_backend(pid) FROM pg_stat_activity
                   WHERE datname=current_database() AND pid=${writer.pid}
                   AND ${lock.pid}=ANY(pg_blocking_pids(pid))`
                await pollFor('blocked start to disconnect', async () =>
                  (
                    await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
                    AND pid=${writer.pid}`
                  ).length
                    ? null
                    : true
                )
              }
            })
            if (restart) {
              expect(
                await sql`update job_queue set locked_until=now()-interval '1 minute' where
               job_id=${warning} and status='running' returning id`
              ).toHaveLength(1)
              await app.start(request)
            }
            await expect
              .poll(async () => (await saved()).status, { timeout: 45000 })
              .toBe('succeeded')
            if (stillSnoozed) {
              expect(await runsFor(chat, early)).toHaveLength(0)
              await resume()
            }
            const current = await slaStampOf(uuid)
            const due = Date.parse(String(current!.nextResponseDueAt))
            expect(current!.nextResponseCycleAt).toBe(original.nextResponseCycleAt)
            if (shifted) expect(due).toBeGreaterThan(Date.parse(String(original.nextResponseDueAt)))
            expect(await runsFor(chat, late)).toHaveLength(0)
            const asOf = new Date(due - 14 * 60000)
            await runSweep(request, 'workflow-sweep', { asOf })
            await waitForRun(chat, late, 'done')
            await runSweep(request, 'workflow-sweep', { asOf })
            const one = await runsFor(chat, early)
            const two = await runsFor(chat, late)
            const final = await saved()
            const events = await sql`select event_id from events where type='sla.approaching_breach'
             and payload->>'conversationId'=${chat}`
            if (firstRule) {
              const firstRuns = await runsFor(chat, firstRule)
              expect(firstRuns).toHaveLength(1)
              expect(firstRuns[0].state).toBe('done')
            }
            if (exclusive) expect(await runsFor(chat, additional)).toHaveLength(0)
            expect(events).toHaveLength(1)
            expect(two).toHaveLength(1)
            expect.soft(one, '45 minute warning').toHaveLength(1)
            expect.soft(final.progress?.skippedWarnings?.[early]).toBeUndefined()
            expect(
              await sql`update job_queue set run_at=now() where job_id=${event} and status='pending' returning id`
            ).toHaveLength(1)
            expect(await handoff(chat, 'succeeded')).toBe(event)
            await waitForRun(chat, apply, 'done')
          }
        )
      } finally {
        await fnOk(admin, 'updateDefaultSlaPolicyFn', { policyId: null })
        await visitor.dispose()
        await admin.dispose()
      }
    }
  )
}

// Snooze while the public warning is already queued but before the
// dispatcher has selected any workflows or created any private timers.
for (const order of [
  'before handoff',
  'after handoff',
  'without reapplying',
  'while still snoozed',
  'no snooze',
  'on retry',
  'on retry after a second snooze',
  'on retry during a second snooze',
  'after the scanner beats the pause reaction',
  'with a whole snooze queued',
  'with the second snooze queued',
  'while parked after the scanner beats the pause reaction',
] as const) {
  test(
    'a queued conversation warning survives resume ' + order,
    async ({ request, playwright, marker, newTeammate }) => {
      test.setTimeout(150000)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const visitor = await (await createCustomer(marker)).api(playwright)
      try {
        const policy = await setUp(admin, marker, 1800)
        await fnOk(admin, 'updateDefaultSlaPolicyFn', { policyId: policy.id })
        const backlog = order.endsWith('snooze queued')
        const again = order === 'with the second snooze queued'
        const holdReactions = backlog || order.endsWith('scanner beats the pause reaction')
        const paused = order === 'while still snoozed' || order.startsWith('while parked')
        // Both rules are due on resume. The shorter lead has first choice.
        const firstWindow: WorkflowSpec[] = paused
          ? [
              { ...warningAt(45), class: 'customer_facing', sortOrder: 1 },
              { ...warningAt(60), class: 'customer_facing', sortOrder: 2 },
            ]
          : [warningAt(45)]
        await withWorkflows(
          [policyRule(policy.id), firstWindow[0], warningAt(15), ...firstWindow.slice(1)],
          async ([apply, early, late, second]) => {
            const { conversationId: chat } = await customerSays(
              visitor,
              'Where is my receipt? ' + marker
            )
            const uuid = uuidOf(chat)
            const event = await handoff(chat, 'pending')
            await waitForStamp(uuid, 'default policy', (s) => s.policyId === policy.id)
            await fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content: answer })
            await waitForStamp(uuid, 'answer', (s) => !!s.firstResponseAt)
            await customerSays(visitor, 'Can I change my billing address?', chat)
            const original = await waitForStamp(
              uuid,
              'customer question',
              (s) => !!s.nextResponseDueAt
            )
            const sql = supportDb()
            let deadline = Date.parse(String(original.nextResponseDueAt))
            let pausedAt: Date | null = null
            const checkClock = async () => {
              expect(await slaStampOf(uuid)).toMatchObject({
                nextResponseCycleAt: original.nextResponseCycleAt,
                nextResponseDueAt: new Date(deadline).toISOString(),
                pausedAt: pausedAt?.toISOString() ?? null,
              })
            }
            // Measure each pause from the status events, independently of the SLA ledger.
            const changedAt = async (status: string) => {
              const [change] = await sql`SELECT occurred_at, payload->>'newStatus' AS status
                FROM events WHERE entity_id=${chat} AND type='conversation.status_changed'
                ORDER BY id DESC LIMIT 1`
              expect(change.status).toBe(status)
              return change.occurred_at as Date
            }
            const snooze = async () => {
              await fnOk(admin, 'snoozeConversationFn', {
                conversationId: chat,
                until: minutesFromNow(60).toISOString(),
              })
              pausedAt = await changedAt('snoozed')
              await checkClock()
            }
            const resume = async () => {
              expect(await runsFor(chat, early)).toHaveLength(0)
              await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'open' })
              const elapsed = (await changedAt('open')).getTime() - pausedAt!.getTime()
              expect(elapsed).toBeGreaterThan(0)
              deadline += elapsed
              pausedAt = null
              await checkClock()
            }

            if (holdReactions) {
              await app.crash()
              await app.start(request, { pauseDispatch: true, pauseReactions: true })
            }
            // The scanner skips paused clocks. With a whole snooze queued,
            // it can first claim the warning at the shifted deadline on resume.
            if (backlog) {
              await snooze()
              await runSweep(request, 'workflow-sweep')
              expect(
                await sql`SELECT id FROM events WHERE type='sla.approaching_breach'
                AND payload->>'conversationId'=${chat}`
              ).toHaveLength(0)
              await resume()
            }
            await runSweep(request, 'workflow-sweep')
            const warning = await warningJob(chat, 'workflow-dispatch', 'pending')
            const [queued] = await sql`SELECT payload#>>'{event,data,dueAt}' AS due
              FROM job_queue WHERE job_id=${warning}`
            expect(queued.due).toBe(new Date(deadline).toISOString())

            const retry = order.startsWith('on retry')
            const stillPaused = order === 'on retry during a second snooze'
            const reapply = !retry && !holdReactions && order !== 'without reapplying' && !paused
            if (order === 'before handoff' || !reapply) {
              if (!backlog || again) await snooze()
              if (holdReactions) {
                const changes = again ? 3 : backlog ? 2 : 1
                const reactions = () => sql`SELECT j.status FROM events e JOIN job_queue j
                  ON e.event_id=j.payload->>'eventId'
                  WHERE j.queue='event-reactions' AND e.entity_id=${chat}
                  AND e.type='conversation.status_changed'
                  AND (e.payload->>'newStatus'='snoozed' OR e.payload->>'previousStatus'='snoozed')`
                await expect.poll(reactions).toEqual(Array(changes).fill({ status: 'pending' }))
                await runSweep(request, 'workflow-sweep')
                expect(await warningJob(chat, 'workflow-dispatch', 'pending')).toBe(warning)
                await app.crash()
                await app.start(request, { pauseDispatch: true })
                await expect
                  .poll(reactions, { timeout: 20000 })
                  .toEqual(Array(changes).fill({ status: 'succeeded' }))
                await checkClock()
              }
              if (!paused && (!backlog || again)) await resume()
            }
            const held = reapply ? warning : event
            expect(
              await sql`UPDATE job_queue SET run_at=now()+interval '2 hours'
            WHERE job_id=${held} AND status='pending' RETURNING id`
            ).toHaveLength(1)
            await app.crash()
            if (retry) {
              await stopAfterWarningPlan(app, request, warning, early, 45)
              expect(await runsFor(chat, early)).toHaveLength(0)
              if (order !== 'on retry') {
                await app.start(request, { pauseDispatch: true })
                await snooze()
                if (!stillPaused) await resume()
                await app.crash()
              }
            }
            await app.start(request)
            const release = async () => {
              expect(
                await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${held}
              AND status='pending' RETURNING id`
              ).toHaveLength(1)
            }
            if (reapply) {
              expect(await handoff(chat, 'succeeded')).toBe(event)
              await waitForRun(chat, apply, 'done')
              if (order === 'after handoff') {
                await snooze()
                await resume()
              }
              await release()
            }
            expect(await warningJob(chat, 'workflow-dispatch', 'succeeded')).toBe(warning)
            if (paused || stillPaused) {
              expect(await runsFor(chat, early)).toHaveLength(0)
              expect(
                await sql`SELECT id FROM job_queue WHERE queue='workflow-dispatch'
                AND status='pending' AND payload#>>'{event,data,conversationId}'=${chat}
                AND payload#>>'{event,type}'='sla.approaching_breach'`
              ).toHaveLength(1)
              await app.crash()
              await app.start(request)
              await resume()
              await waitForRun(chat, early, 'done')
            }
            await checkClock()
            expect(await runsFor(chat, early)).toMatchObject([{ state: 'done' }])
            expect(await runsFor(chat, late)).toHaveLength(0)
            await warningJob(chat, 'workflow-sla-warning', 'pending')
            // A leased timer may itself move when it discovers the snooze.
            const asOf = new Date(deadline - 14 * 60_000)
            await runSweep(request, 'workflow-sweep', { asOf })
            await warningJob(chat, 'workflow-sla-warning', 'succeeded')
            await runSweep(request, 'workflow-sweep', { asOf })
            await waitForRun(chat, late, 'done')
            expect(await runsFor(chat, late)).toHaveLength(1)
            expect(
              await sql`SELECT event_id FROM events WHERE type='sla.approaching_breach'
            AND payload->>'conversationId'=${chat}`
            ).toHaveLength(1)
            if (retry) {
              const [job] = await sql`SELECT attempts FROM job_queue WHERE job_id=${warning}`
              expect(job.attempts).toBe(2)
            }
            if (paused) expect(await runsFor(chat, second)).toHaveLength(0)
            expect(await runsFor(chat, early)).toHaveLength(1)
            const notes = (await messagesOf(uuid))
              .filter((m) => m.content?.startsWith('Due in '))
              .map((m) => m.content)
            expect(notes).toEqual(['Due in 45 minutes', 'Due in 15 minutes'])
            if (!reapply) {
              await release()
              expect(await handoff(chat, 'succeeded')).toBe(event)
            }
          }
        )
      } finally {
        await fnOk(admin, 'updateDefaultSlaPolicyFn', { policyId: null })
        await visitor.dispose()
        await admin.dispose()
      }
    }
  )
}

// Change only which job the worker can lease first. The original event,
// the policy write and the follow-up warning all use the production queues.
for (const order of [
  'before warning dispatch',
  'between the two leads',
  'during a snooze',
  'before a snooze',
  'after both leads',
] as const) {
  test(
    'handoff preserves both warnings when applied ' + order,
    async ({ request, playwright, marker, newTeammate }) => {
      test.setTimeout(150000)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const visitor = await (await createCustomer(marker)).api(playwright)
      try {
        const policy = await setUp(admin, marker, 1800)
        await fnOk(admin, 'updateDefaultSlaPolicyFn', { policyId: policy.id })
        await withWorkflows(
          [policyRule(policy.id), warningAt(45), warningAt(15)],
          async ([apply, early, late]) => {
            const { conversationId: chat } = await customerSays(
              visitor,
              'Where is my receipt? ' + marker
            )
            const uuid = uuidOf(chat)
            const event = await handoff(chat, 'pending')
            await waitForStamp(uuid, 'original clock', (s) => s.policyId === policy.id)
            await fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content: answer })
            await waitForStamp(uuid, 'first answer', (s) => !!s.firstResponseAt)
            await customerSays(visitor, 'Can I change the billing address?', chat)
            const original = await waitForStamp(uuid, 'follow-up', (s) => !!s.nextResponseDueAt)
            await runSweep(request, 'workflow-sweep')
            const warning = await warningJob(chat, 'workflow-dispatch', 'pending')
            const held = order === 'before warning dispatch' ? warning : event
            const sql = supportDb()
            expect(
              await sql`UPDATE job_queue SET run_at=now()+interval '2 hours'
          WHERE job_id=${held} AND status='pending' RETURNING job_id`
            ).toHaveLength(1)
            await app.crash()
            await app.start(request)

            const changePause = async (pause: boolean) => {
              if (pause)
                await fnOk(admin, 'snoozeConversationFn', {
                  conversationId: chat,
                  until: minutesFromNow(60).toISOString(),
                })
              else
                await fnOk(admin, 'setConversationStatusFn', {
                  conversationId: chat,
                  status: 'open',
                })
              return waitForStamp(uuid, 'clock pause ' + pause, (s) => !!s.pausedAt === pause)
            }
            const applied = async () => {
              expect(await handoff(chat, 'succeeded')).toBe(event)
              await waitForRun(chat, apply, 'done')
              const current = await slaStampOf(uuid)
              expect(current?.appliedAt).not.toBe(original.appliedAt)
              expect(current?.nextResponseCycleAt).toBe(original.nextResponseCycleAt)
              if (order !== 'during a snooze')
                expect(current?.nextResponseDueAt).toBe(original.nextResponseDueAt)
            }
            const firstDispatch = async () => {
              expect(await warningJob(chat, 'workflow-dispatch', 'succeeded')).toBe(warning)
            }
            const release = async () => {
              expect(
                await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${held}
            AND status='pending' RETURNING job_id`
              ).toHaveLength(1)
            }
            if (order === 'before warning dispatch') {
              await applied()
              await release()
              await firstDispatch()
            } else {
              await firstDispatch()
              await waitForRun(chat, early, 'done')
              await warningJob(chat, 'workflow-sla-warning', 'pending')
              if (order === 'during a snooze') await changePause(true)
              if (order !== 'after both leads') {
                await release()
                await applied()
              }
            }
            expect.soft(await runsFor(chat, early), '45 minute warning').toHaveLength(1)
            expect(await runsFor(chat, late), '30 minutes left').toHaveLength(0)
            let due = Date.parse(String(original.nextResponseDueAt))
            if (order === 'before a snooze') await changePause(true)
            if (order === 'during a snooze' || order === 'before a snooze') {
              const active = await changePause(false)
              const adjusted = Date.parse(String(active.nextResponseDueAt))
              expect(adjusted).toBeGreaterThan(due)
              const pending = await warningJob(chat, 'workflow-sla-warning', 'pending')
              const [timer] = await sql`SELECT run_at FROM job_queue WHERE job_id=${pending}`
              expect
                .soft(new Date(timer.run_at).getTime(), 'follow-up timer')
                .toBe(adjusted - 15 * 60_000)
              due = adjusted
            }
            const asOf = new Date(due - 14 * 60_000)
            await runSweep(request, 'workflow-sweep', { asOf })
            await warningJob(chat, 'workflow-sla-warning', 'succeeded')
            if (order === 'after both leads') {
              await release()
              await applied()
            }
            await runSweep(request, 'workflow-sweep', { asOf })
            expect.soft(await runsFor(chat, late), '15 minute warning').toHaveLength(1)
            const notes = (await messagesOf(uuid))
              .map((m) => m.content)
              .filter((body) => body?.startsWith('Due in '))
            expect.soft(notes).toEqual(['Due in 45 minutes', 'Due in 15 minutes'])
            expect(
              await sql`SELECT event_id FROM events WHERE type='sla.approaching_breach'
          AND payload->>'conversationId'=${chat}`
            ).toHaveLength(1)
          }
        )
      } finally {
        await fnOk(admin, 'updateDefaultSlaPolicyFn', { policyId: null })
        await visitor.dispose()
        await admin.dispose()
      }
    }
  )
}

async function withdraw(admin: APIRequestContext, uuid: string, body: string) {
  const [row] = await supportDb()`SELECT id FROM conversation_messages
    WHERE conversation_id=${uuid} AND content=${body} AND deleted_at IS NULL`
  expect(row).toBeTruthy()
  await fnOk(admin, 'deleteConversationMessageFn', {
    messageId: fromUuid('conversation_msg', row.id),
  })
  const [deleted] =
    await supportDb()`SELECT deleted_at FROM conversation_messages WHERE id=${row.id}`
  expect(deleted.deleted_at).toBeTruthy()
}

// A crash is only a way to reorder delivery. Let dispatch finish its
// leases first so that unrelated jobs aren't waiting for crash recovery.
async function drainBeforeStop(holdReactions: boolean, finishDispatch = false) {
  await pollFor(
    'event workers to finish',
    async () => {
      const [busy] = await supportDb()`SELECT queue FROM job_queue
      WHERE (queue IN ('event-dispatch','events') OR (queue='event-reactions' AND NOT ${holdReactions})
        OR (queue='workflow-dispatch' AND ${finishDispatch}))
      AND status IN ('pending','running') AND run_at<=now()`
      return busy ? null : true
    },
    // An earlier test may have killed a worker. Its one-minute lease
    // must expire before the queue runs that job again.
    { timeoutMs: 75000 }
  )
  await app.crash()
}

// Message creation uses the database clock. Keep the real withdrawal,
// application and queue order, but simulate a database clock just ahead
// of the worker on both copies of the timestamp. Reactions are paused.
async function moveRemovedMessageAhead(uuid: string, content: string, appliedAt: string) {
  const ahead = new Date(Date.parse(appliedAt) + 1).toISOString()
  await supportDb().begin(async (tx) => {
    const messages = await tx`UPDATE conversation_messages SET created_at=${ahead}
     WHERE conversation_id=${uuid} AND content=${content} AND deleted_at<=${appliedAt}
     RETURNING id`
    expect(messages).toHaveLength(1)
    const id = fromUuid('conversation_msg', messages[0].id)
    const held =
      await tx`UPDATE events e SET payload=jsonb_set(e.payload,'{message,createdAt}',to_jsonb(${ahead}::text))
     FROM job_queue j WHERE j.queue='event-reactions' AND j.status='pending'
       AND e.event_id=j.payload->>'eventId' AND e.type='message.created'
       AND e.payload#>>'{message,id}'=${id}
     RETURNING e.payload#>>'{message,createdAt}' AS created`
    expect(held).toEqual([{ created: ahead }])
  })
}

for (const timing of [
  'before application',
  'after application',
  'after application with a faster database clock',
] as const) {
  test(
    'handoff checks removed messages when reactions finish ' + timing,
    async ({ request, playwright, marker, newTeammate }) => {
      test.setTimeout(210_000)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const delayed = timing !== 'before application'
      const visitors: APIRequestContext[] = []
      try {
        const policy = await setUp(admin, marker)
        await withWorkflows([policyRule(policy.id)], async ([workflow]) => {
          const chats = []
          for (const state of [
            'removed answer',
            'removed question',
            'visible answer',
            'visible question',
            'already settled',
          ] as const) {
            const visitor = await (await createCustomer(marker)).api(playwright)
            visitors.push(visitor)
            const { conversationId } = await customerSays(
              visitor,
              'Please check my invoice. ' + marker
            )
            const event = await handoff(conversationId, 'pending')
            const uuid = uuidOf(conversationId)
            expect(await slaStampOf(uuid)).toBeNull()
            chats.push({ visitor, conversationId, uuid, event, state })
          }
          // Hold reactions independently of the handoff job. A delayed
          // message event must agree with the conversation at application.
          if (delayed) {
            await drainBeforeStop(false)
            await app.start(request, { pauseDispatch: true, pauseReactions: true })
          }
          const question = 'Can I add a tax number?'
          for (const { visitor, conversationId, uuid, state } of chats) {
            await fnOk(admin, 'sendAgentMessageFn', { conversationId, content: answer })
            if (state === 'removed answer') await withdraw(admin, uuid, answer)
            if (state === 'removed question' || state === 'visible question') {
              await customerSays(visitor, question, conversationId)
              if (state === 'removed question') await withdraw(admin, uuid, question)
            }
          }
          await drainBeforeStop(delayed)
          await app.start(request, { pauseReactions: delayed })
          for (const { state, conversationId, uuid, event } of chats) {
            expect(await handoff(conversationId, 'succeeded')).toBe(event)
            await waitForRun(conversationId, workflow, 'done')
            const stamp = await slaStampOf(uuid)
            expect(stamp?.policyId).toBe(policy.id)
            if (
              timing === 'after application with a faster database clock' &&
              (state === 'removed question' || state === 'removed answer')
            ) {
              await moveRemovedMessageAhead(
                uuid,
                state === 'removed question' ? question : answer,
                stamp!.appliedAt
              )
            }
            if (state === 'already settled') {
              expect(stamp?.firstResponseAt).toBeTruthy()
              await withdraw(admin, uuid, answer)
            }
          }
          if (delayed) {
            // Only reactions are paused now. A message dispatch can still
            // hold a lease after the workflow has finished.
            await drainBeforeStop(true, true)
            await app.start(request)
          }
          for (const { conversationId } of chats) await settleMessages(conversationId)
          await runSweep(request, 'sla-breach-sweep', { asOf: minutesFromNow(123) })
          for (const { state, uuid } of chats) {
            const stamp = await slaStampOf(uuid)
            expect
              .soft(!!stamp?.firstResponseAt, state + ' first answer')
              .toBe(state !== 'removed answer')
            expect
              .soft(!!stamp?.nextResponseDueAt, state + ' follow-up')
              .toBe(state === 'visible question')
            const subject = { conversationUuid: uuid }
            expect
              .soft(await slaEventsFor(subject, 'first_response_breached'), state + ' first breach')
              .toHaveLength(state === 'removed answer' ? 1 : 0)
            expect
              .soft(await slaEventsFor(subject, 'next_response_breached'), state + ' next breach')
              .toHaveLength(state === 'visible question' ? 1 : 0)
          }
        })
      } finally {
        await Promise.all(visitors.map((v) => v.dispose()))
        await admin.dispose()
      }
    }
  )
}

// Stop the withdrawal inside the delete transaction before it locks the chat.
test('handoff checks the reply visible while its withdrawal waits', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  test.setTimeout(160_000)
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const visitor = await (await createCustomer(marker)).api(playwright)
  const sql = supportDb()
  try {
    const policy = await setUp(admin, marker)
    await withWorkflows([policyRule(policy.id)], async ([flow]) => {
      const { conversationId } = await customerSays(visitor, 'My receipt is missing. ' + marker)
      const uuid = uuidOf(conversationId)
      const id = await handoff(conversationId, 'pending')
      expect(
        await sql`UPDATE job_queue SET run_at=now()+interval '1 hour'
     WHERE job_id=${id} AND status='pending' RETURNING job_id`
      ).toHaveLength(1)
      await drainBeforeStop(false)
      await app.start(request, { pauseReactions: true, gateMessageWrites: true })
      await fnOk(admin, 'sendAgentMessageFn', { conversationId, content: answer })
      await customerSays(visitor, 'Could you update the tax number too?', conversationId)
      const reply = 'The corrected invoice is attached.'
      await fnOk(admin, 'sendAgentMessageFn', { conversationId, content: reply })
      await pollFor(
        'three delayed message reactions',
        async () => {
          const [jobs] = await sql`SELECT count(*)::int AS n FROM job_queue j JOIN events e
       ON e.event_id=coalesce(j.payload->>'eventId',j.payload#>>'{event,id}')
       WHERE j.queue='event-reactions' AND e.type='message.created'
       AND e.entity_id=${conversationId} AND j.status='pending'`
          return jobs.n >= 3 ? jobs : null
        },
        { timeoutMs: 20_000 }
      )
      const { removal } = await sql.begin(async (tx) => {
        await tx`SET LOCAL idle_in_transaction_session_timeout='65s'`
        await tx`SELECT pg_advisory_xact_lock(2419,hashtext(${uuid}))`
        const [owner] = await tx`SELECT pg_backend_pid() AS pid FROM conversation_messages
          WHERE conversation_id=${uuid} AND content=${reply} FOR UPDATE`
        // Resolve the request only after releasing the lock. Capture a rejection
        // here as well so it cannot escape while the policy worker runs.
        const removal = withdraw(admin, uuid, reply).then(
          () => true,
          (e) => String(e)
        )
        await pollFor(
          'withdrawal to reach its first lock',
          async () =>
            (
              await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
        AND ${owner.pid}=ANY(pg_blocking_pids(pid))
        AND (query ILIKE '%pg_advisory_xact_lock_shared%'
          OR query ILIKE '%update%conversation_messages%deleted_at%')`
            )[0],
          { timeoutMs: 18_000 }
        )
        expect(
          await sql`UPDATE job_queue SET run_at=now()
      WHERE job_id=${id} AND status='pending' RETURNING job_id`
        ).toHaveLength(1)
        expect(await handoff(conversationId, 'succeeded')).toBe(id)
        await waitForRun(conversationId, flow, 'done')
        const current = await slaStampOf(uuid)
        expect(current?.firstResponseAt).toBeTruthy()
        expect(current?.nextResponseDueAt ?? null).toBeNull()
        return { removal }
      })
      expect(await removal).toBe(true)
      await drainBeforeStop(true, true)
      await app.start(request)
      await settleMessages(conversationId)
      await runSweep(request, 'sla-breach-sweep', { asOf: minutesFromNow(125) })
      const after = await slaStampOf(uuid)
      expect.soft(after?.nextResponseDueAt ?? null).toBeNull()
      expect
        .soft(await slaEventsFor({ conversationUuid: uuid }, 'next_response_breached'))
        .toHaveLength(0)

      await customerSays(visitor, 'Can I change the address on the next invoice?', conversationId)
      await settleMessages(conversationId)
      await expectFollowUp(uuid)
    })
  } finally {
    await Promise.all([admin.dispose(), visitor.dispose()])
  }
})

// The same handoff can reach Apply SLA again. Withdrawing an answer after
// it counted must not turn a settled question into an overdue one.
for (const remove of [
  'first reply',
  'follow-up reply',
  'neither',
  'latest question',
  'reply and latest question',
] as const) {
  test(
    'repeating the same handoff SLA after withdrawing ' + remove,
    async ({ request, playwright, marker, newTeammate }) => {
      test.setTimeout(145_000)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const visitor = await (await createCustomer(marker)).api(playwright)
      const sql = supportDb()
      try {
        const policy = await setUp(admin, marker)
        const rule = policyRule(policy.id)
        for (const [from, id] of [
          ['clock', 'second'],
          ['second', 'third'],
        ]) {
          const wait = 'before-' + id
          rule.graph.nodes.push(
            { id: wait, type: 'wait', seconds: 7200 },
            { id, type: 'action', action: { type: 'apply_sla', policyId: policy.id } }
          )
          rule.graph.edges.push({ from, to: wait }, { from: wait, to: id })
        }
        await withWorkflows([rule], async ([flow]) => {
          const { conversationId: chat } = await customerSays(
            visitor,
            'Where is my receipt? ' + marker
          )
          const uuid = uuidOf(chat)
          const job = await handoff(chat, 'pending')
          const follow = 'I corrected your tax number.'
          await fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content: answer })
          if (remove !== 'first reply') {
            await customerSays(visitor, 'Can you correct the tax number?', chat)
            await fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content: follow })
          }
          const second = remove === 'latest question' || remove === 'reply and latest question'
          const later = 'When will my refund arrive?'
          if (second) await customerSays(visitor, later, chat)
          // Drain the message dispatches before parking the workflow. A genuine
          // message delivered during its wait can interrupt the timer.
          await sql`UPDATE job_queue SET run_at=now()+interval '2 hours' WHERE job_id=${job}`
          await drainBeforeStop(false)
          await app.start(request)
          await pollFor(
            'earlier messages to dispatch',
            async () => {
              const rows = await sql`SELECT status FROM job_queue WHERE queue='workflow-dispatch'
        AND payload#>>'{event,type}'='message.created'
        AND payload#>>'{event,data,message,conversationId}'=${chat}`
              return rows.length >= (remove === 'first reply' ? 2 : second ? 5 : 4) &&
                rows.every((j) => j.status === 'succeeded')
                ? true
                : null
            },
            { timeoutMs: 30000 }
          )
          expect(
            await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${job} AND status='pending' RETURNING job_id`
          ).toHaveLength(1)
          expect(await handoff(chat, 'succeeded')).toBe(job)
          const run = await waitForRun(chat, flow, 'waiting')
          await settleMessages(chat)
          const initial = await slaStampOf(uuid)
          expect(initial?.responsesSince).toBeTruthy()
          expect(initial?.firstResponseAt).toBeTruthy()
          expect(!!initial?.nextResponseDueAt && !initial.nextResponseAt).toBe(second)
          if (second) await withdraw(admin, uuid, later)
          if (remove !== 'neither' && remove !== 'latest question')
            await withdraw(admin, uuid, remove === 'first reply' ? answer : follow)
          let last = initial!.appliedAt
          for (const final of [false, true]) {
            expect(await fireWaitJobsNow(run.id)).toBe(1)
            if (final) await waitForRun(chat, flow, 'done')
            else
              await expect
                .poll(
                  async () => (await runEventKinds(run.id)).filter((k) => k === 'waiting').length,
                  { timeout: 30_000 }
                )
                .toBe(2)
            const current = await slaStampOf(uuid)
            expect(current?.responsesSince).toBe(initial?.responsesSince)
            expect(Date.parse(current!.appliedAt)).toBeGreaterThan(Date.parse(last))
            last = current!.appliedAt
            expect.soft(current?.firstResponseAt).toBe(initial?.firstResponseAt)
            expect.soft(!current?.nextResponseDueAt || !!current.nextResponseAt).toBe(true)
          }
          await runSweep(request, 'sla-breach-sweep', { asOf: minutesFromNow(125) })
          const subject = { conversationUuid: uuid }
          expect.soft(await slaEventsFor(subject, 'first_response_breached')).toHaveLength(0)
          expect(await slaEventsFor(subject, 'next_response_breached')).toHaveLength(0)
        })
      } finally {
        await visitor.dispose()
        await admin.dispose()
      }
    }
  )
}

for (const step of ['public update', 'delayed update reaction', 'internal note'] as const) {
  test(
    'handoff starts the follow-up clock only for a visitor, even with a workflow ' + step,
    async ({ request, playwright, marker, newTeammate }) => {
      test.setTimeout(160_000)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const visitors: APIRequestContext[] = []
      try {
        const policy = await setUp(admin, marker)
        const rule = policyRule(policy.id)
        const delayed = step === 'delayed update reaction'
        const text = 'The team has received your request.'
        rule.class = 'customer_facing'
        rule.graph.nodes.splice(
          1,
          0,
          step !== 'internal note'
            ? { id: 'update', type: 'message', body: doc(text) }
            : { id: 'update', type: 'action', action: { type: 'add_note', body: text } }
        )
        rule.graph.edges = [
          { from: 'start', to: 'update' },
          { from: 'update', to: 'clock' },
        ]
        await withWorkflows([rule], async ([workflow]) => {
          const chats = []
          for (const followUp of [false, true]) {
            const visitor = await (await createCustomer(marker)).api(playwright)
            visitors.push(visitor)
            const { conversationId } = await customerSays(visitor, 'Where is my invoice? ' + marker)
            const event = await handoff(conversationId, 'pending')
            const uuid = uuidOf(conversationId)
            await fnOk(admin, 'sendAgentMessageFn', { conversationId, content: answer })
            if (followUp)
              await customerSays(visitor, 'Can I add my company number?', conversationId)
            chats.push({ conversationId, event, uuid, followUp })
          }
          await drainBeforeStop(false)
          await app.start(request, { pauseReactions: delayed })
          for (const { conversationId, event } of chats) {
            expect(await handoff(conversationId, 'succeeded')).toBe(event)
            await waitForRun(conversationId, workflow, 'done')
          }
          if (delayed) {
            // Hold just the message reactions through policy application.
            // Finish the other dispatch jobs before stopping the worker.
            await drainBeforeStop(true, true)
            for (const { conversationId } of chats) {
              expect(
                await supportDb()`SELECT j.job_id FROM job_queue j JOIN events e
                 ON e.event_id=coalesce(j.payload->>'eventId',j.payload#>>'{event,id}')
                 WHERE j.queue='event-reactions' AND j.status='pending'
                   AND e.type='message.created' AND e.entity_id=${conversationId}
                   AND e.payload#>>'{message,content}'=${text}`
              ).toHaveLength(1)
            }
            await app.start(request)
          }
          for (const { conversationId, uuid, followUp } of chats) {
            await settleMessages(conversationId)
            const updates = (await messagesOf(uuid)).filter((m) => m.content === text)
            expect(updates).toHaveLength(1)
            expect(updates[0].is_internal).toBe(step === 'internal note')
            const stamp = await slaStampOf(uuid)
            expect(stamp?.policyId).toBe(policy.id)
            expect(stamp?.firstResponseAt).toBeTruthy()
            if (followUp) await expectFollowUp(uuid)
            else expect.soft(stamp?.nextResponseDueAt, 'no customer question').toBeFalsy()
          }
          await runSweep(request, 'sla-breach-sweep', { asOf: minutesFromNow(63) })
          for (const { uuid, followUp } of chats) {
            const events = await slaEventsFor({ conversationUuid: uuid }, 'next_response_breached')
            expect
              .soft(events, followUp ? 'unanswered customer question' : 'no customer question')
              .toHaveLength(followUp ? 1 : 0)
          }
        })
      } finally {
        await Promise.all(visitors.map((v) => v.dispose()))
        await admin.dispose()
      }
    }
  )
}

// An update written *after* the first application can already have a clock.
// Reapplying the same handoff must neither lose it nor fire its warning twice.
for (const pauseReactions of [false, true]) {
  for (const followUp of [false, true]) {
    test(
      'reapplying a handoff policy keeps the running clock ' +
        (followUp ? 'after a question' : 'without a question') +
        (pauseReactions ? ' with a pending reaction' : ''),
      async ({ request, playwright, marker, newTeammate }) => {
        test.setTimeout(160_000)
        const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
        const visitor = await (await createCustomer(marker)).api(playwright)
        try {
          const sql = supportDb()
          const policy = await setUp(admin, marker, 1800)
          const rule = policyRule(policy.id)
          rule.class = 'customer_facing'
          const text = 'The statement will be ready on Monday.'
          rule.graph.nodes.push(
            { id: 'update', type: 'message', body: doc(text) },
            { id: 'wait', type: 'wait', seconds: 7200 },
            { id: 'again', type: 'action', action: { type: 'apply_sla', policyId: policy.id } }
          )
          rule.graph.edges.push(
            { from: 'clock', to: 'update' },
            { from: 'update', to: 'wait' },
            { from: 'wait', to: 'again' }
          )
          await withWorkflows(
            [rule, warningAt(45), warningAt(15)],
            async ([workflow, early, late]) => {
              const { conversationId: chat } = await customerSays(
                visitor,
                'Where is my invoice? ' + marker
              )
              const uuid = uuidOf(chat)
              const event = await handoff(chat, 'pending')
              await fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content: answer })
              if (followUp) await customerSays(visitor, 'Could I see my statement as well?', chat)
              expect(
                await sql`UPDATE job_queue SET run_at=now()+interval '2 hours'
           WHERE job_id=${event} AND status='pending' RETURNING job_id`
              ).toHaveLength(1)
              await drainBeforeStop(false)
              await app.start(request, { pauseReactions })
              await pollFor(
                'preceding messages to reach the workflow worker',
                async () => {
                  const jobs =
                    await sql`SELECT status FROM job_queue WHERE queue='workflow-dispatch'
            AND payload#>>'{event,type}'='message.created'
            AND payload#>>'{event,data,message,conversationId}'=${chat}`
                  return jobs.length >= (followUp ? 3 : 2) &&
                    jobs.every((j) => j.status === 'succeeded')
                    ? true
                    : null
                },
                { timeoutMs: 30000 }
              )
              expect(
                await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${event} AND status='pending' RETURNING job_id`
              ).toHaveLength(1)
              expect(await handoff(chat, 'succeeded')).toBe(event)
              const pending = await waitForRun(chat, workflow, 'waiting')
              if (!pauseReactions) await settleMessages(chat)
              const [posted] = await sql`SELECT created_at FROM conversation_messages
            WHERE conversation_id=${uuid} AND content=${text} AND NOT is_internal`
              expect(posted).toBeTruthy()
              if (pauseReactions) {
                // Reapplying the same policy while the later update is still
                // queued should give the same clock as processing it first.
                const initial = await slaStampOf(uuid)
                expect(initial!.responsesSince).toBeTruthy()
                expect(!!initial!.nextResponseDueAt).toBe(followUp)
                expect(posted.created_at.getTime()).toBeGreaterThanOrEqual(
                  Date.parse(initial!.appliedAt)
                )
                await pollFor(
                  'update reaction is pending',
                  async () =>
                    (
                      await sql`SELECT j.id FROM job_queue j JOIN events e ON e.event_id=coalesce(j.payload->>'eventId', j.payload#>>'{event,id}') WHERE e.entity_id=${chat} AND e.type='message.created' AND j.queue='event-reactions' AND j.status='pending'`
                    )[0],
                  { timeoutMs: 16000 }
                )
                expect(await fireWaitJobsNow(pending.id)).toBe(1)
                await waitForRun(chat, workflow, 'done')
                const again = await slaStampOf(uuid)
                expect(again!.responsesSince).toBe(initial!.responsesSince)
                expect(Date.parse(again!.appliedAt)).toBeGreaterThan(+posted.created_at)
                await drainBeforeStop(true, true)
                await app.start(request)
                await settleMessages(chat)
                const last = await slaStampOf(uuid)
                const target = posted.created_at.getTime() + 1800000
                expect.soft(Date.parse(String(again!.nextResponseDueAt))).toBe(target)
                expect.soft(Date.parse(String(last!.nextResponseDueAt))).toBe(target)
                await runSweep(request, 'sla-breach-sweep', { asOf: minutesFromNow(35) })
                expect(
                  await slaEventsFor({ conversationUuid: uuid }, 'next_response_breached')
                ).toHaveLength(1)
                return
              }
              const initial = await waitForStamp(
                uuid,
                'normal later update',
                (s) => s.nextResponseCycleAt === posted.created_at.toISOString()
              )
              expect(Date.parse(initial.appliedAt)).toBeLessThanOrEqual(posted.created_at.getTime())
              await runSweep(request, 'workflow-sweep')
              await waitForRun(chat, early, 'done')
              await warningJob(chat, 'workflow-sla-warning', 'pending')
              const marked = await waitForStamp(
                uuid,
                'the first warning',
                (s) => !!s.nextResponseWarningFiredAt
              )
              expect(await fireWaitJobsNow(pending.id)).toBe(1)
              await waitForRun(chat, workflow, 'done')
              const current = await slaStampOf(uuid)
              expect(current?.appliedAt).not.toBe(initial.appliedAt)
              expect(initial.responsesSince).toBeTruthy()
              expect(current?.responsesSince).toBe(initial.responsesSince)

              expect.soft(current?.nextResponseCycleAt).toBe(initial.nextResponseCycleAt)
              expect.soft(current?.nextResponseDueAt).toBe(initial.nextResponseDueAt)
              expect
                .soft(current?.nextResponseWarningFiredAt)
                .toBe(marked.nextResponseWarningFiredAt)
              expect(await runsFor(chat, late)).toHaveLength(0)
              const asOf = new Date(Date.parse(String(marked.nextResponseDueAt)) - 14 * 60000)
              await runSweep(request, 'workflow-sweep', { asOf })
              await warningJob(chat, 'workflow-sla-warning', 'succeeded')
              expect.soft(await runsFor(chat, early)).toHaveLength(1)
              expect.soft(await runsFor(chat, late)).toHaveLength(1)
              expect
                .soft(
                  await sql`SELECT event_id FROM events WHERE type='sla.approaching_breach'
          AND payload->>'conversationId'=${chat}`
                )
                .toHaveLength(1)
            }
          )
        } finally {
          await admin.dispose()
          await visitor.dispose()
        }
      }
    )
  }
}

for (const order of ['before', 'overlap', 'after'] as const) {
  test(
    'a handoff sees the committed automatic update ' + order,
    async ({ request, playwright, marker, newTeammate }) => {
      test.setTimeout(146000)
      const db = supportDb()
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const visitor = await (await createCustomer(marker)).api(playwright)
      try {
        const policy = await setUp(admin, marker)
        const body = 'The refund team will review this shortly.'
        const update: WorkflowSpec = {
          name: 'Refund update',
          triggerType: 'conversation.priority_changed',
          live: true,
          class: 'customer_facing',
          graph: {
            nodes: [
              { id: 'start', type: 'trigger' },
              { id: 'update', type: 'message', body: doc(body) },
            ],
            edges: [{ from: 'start', to: 'update' }],
          },
        }
        await withWorkflows([policyRule(policy.id), update], async ([rule, send]) => {
          const { conversationId: chat } = await customerSays(
            visitor,
            'I am waiting for an invoice. ' + marker
          )
          const uuid = uuidOf(chat)
          const job = await handoff(chat, 'pending')
          await db`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${job}`
          await fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content: answer })
          await drainBeforeStop(false)
          await app.start(request, { gateMessageWrites: order === 'overlap' })
          await afterMessages(chat)
          const sendUpdate = async () => {
            await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: send })
            await waitForRun(chat, send, 'done')
            await afterMessages(chat)
          }
          const apply = async () => {
            await db`UPDATE job_queue SET run_at=now() WHERE job_id=${job}`
            expect(await handoff(chat, 'succeeded')).toBe(job)
            await waitForRun(chat, rule, 'done')
            const stamp = await slaStampOf(uuid)
            expect(stamp?.policyId).toBe(policy.id)
            expect(stamp?.firstResponseAt).toBeTruthy()
            return stamp!
          }
          if (order === 'before') {
            await sendUpdate()
            await apply()
          }
          if (order === 'after') {
            await apply()
            await sendUpdate()
          }
          if (order === 'overlap') {
            // Start the update first, but let the policy take the chat lock.
            const result = await db.begin(async (tx) => {
              await tx`SET LOCAL idle_in_transaction_session_timeout='75s'`
              await tx`SELECT pg_advisory_xact_lock(2419, hashtext(${uuid}))`
              const [owner] = await tx`SELECT pg_backend_pid() AS pid`
              const sending = sendUpdate().then(
                () => ({ ok: true as const }),
                (error) => ({ ok: false as const, error })
              )
              const writer = await pollFor(
                'automated update to begin before the handoff',
                async () =>
                  (
                    await db`SELECT xact_start FROM pg_stat_activity WHERE datname=current_database()
            AND ${owner.pid}=ANY(pg_blocking_pids(pid))
            AND wait_event='advisory'`
                  )[0],
                { timeoutMs: 14500 }
              )
              const at = await apply()
              expect(writer.xact_start.getTime()).toBeLessThan(Date.parse(at.appliedAt))
              expect(at.nextResponseDueAt ?? null).toBeNull()
              expect(
                await tx`SELECT id FROM conversation_messages WHERE conversation_id=${uuid} AND content=${body}`
              ).toHaveLength(0)
              return { sending }
            })
            const sent = await result.sending
            if (!sent.ok) throw sent.error
          }
          await expectSingleHandoff(chat)
          const rows =
            await db`SELECT created_at FROM conversation_messages WHERE conversation_id=${uuid} AND content=${body} AND sender_type='agent' AND NOT is_internal`
          expect(rows).toHaveLength(1)
          const stamp = await slaStampOf(uuid)
          const time = new Date(rows[0].created_at).getTime()
          const difference = time - Date.parse(stamp!.appliedAt)
          if (order === 'overlap') expect(difference).toBeGreaterThanOrEqual(0)
          expect.soft(!!stamp?.nextResponseDueAt).toBe(order !== 'before')
          if (order !== 'before')
            expect.soft(Date.parse(String(stamp?.nextResponseDueAt))).toBe(time + 3600000)
          await runSweep(request, 'sla-breach-sweep', { asOf: minutesFromNow(123) })
          expect(
            await slaEventsFor({ conversationUuid: uuid }, 'next_response_breached')
          ).toHaveLength(order === 'before' ? 0 : 1)
        })
      } finally {
        await Promise.all([visitor.dispose(), admin.dispose()])
      }
    }
  )
}

// A workflow update may briefly own the default policy's response
// clock. The handoff should restore the original customer question,
// even when its warning or breach was already recorded.
for (const scenario of ['warning', 'breach'] as const) {
  for (const reactions of ['before', 'after'] as const) {
    test(
      'restore the visitor ' +
        scenario +
        ' after an update processed ' +
        reactions +
        ' policy application',
      async ({ request, playwright, marker, newTeammate }) => {
        test.setTimeout(200_000)
        const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
        const visitor = await (await createCustomer(marker)).api(playwright)
        try {
          const sql = supportDb()
          const policy = await setUp(admin, marker, 1800)
          await fnOk(admin, 'updateDefaultSlaPolicyFn', { policyId: policy.id })
          const delayed = reactions === 'after'
          const text = 'We have passed your request to the billing team.'
          const rule = policyRule(policy.id)
          rule.class = 'customer_facing'
          rule.graph.nodes.splice(
            1,
            0,
            { id: 'update', type: 'message', body: doc(text) },
            { id: 'wait', type: 'wait', seconds: 7200 }
          )
          rule.graph.edges = [
            { from: 'start', to: 'update' },
            { from: 'update', to: 'wait' },
            { from: 'wait', to: 'clock' },
          ]
          await withWorkflows(
            [rule, warningAt(45), warningAt(15)],
            async ([workflow, early, late]) => {
              const { conversationId: chat } = await customerSays(
                visitor,
                'Where is my receipt? ' + marker
              )
              const uuid = uuidOf(chat)
              const event = await handoff(chat, 'pending')
              await waitForStamp(uuid, 'workspace policy', (s) => s.policyId === policy.id)
              await fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content: answer })
              await waitForStamp(uuid, 'first response', (s) => !!s.firstResponseAt)
              await customerSays(visitor, 'Can I have a VAT receipt?', chat)
              const q = await waitForStamp(uuid, 'new question', (s) => !!s.nextResponseDueAt)
              const breaches = () =>
                slaEventsFor({ conversationUuid: uuid }, 'next_response_breached')
              const sweep = () =>
                runSweep(request, 'sla-breach-sweep', { asOf: minutesFromNow(35) })
              const warnAt = new Date(Date.parse(String(q.nextResponseDueAt)) - 14 * 60000)
              if (scenario === 'breach') {
                await sweep()
                expect(await breaches()).toHaveLength(1)
              } else {
                await runSweep(request, 'workflow-sweep')
                await warningJob(chat, 'workflow-dispatch', 'pending')
              }
              const once = await slaStampOf(uuid)
              expect(once?.nextResponseCycleAt).toBeTruthy()
              expect(
                scenario === 'breach'
                  ? once?.nextResponseBreachedAt
                  : once?.nextResponseWarningFiredAt
              ).toBeTruthy()
              expect(
                await sql`UPDATE job_queue SET run_at=now()+interval '2 hours' WHERE job_id=${event} AND status='pending' RETURNING id`
              ).toHaveLength(1)
              await drainBeforeStop(false)
              await app.start(request, { pauseReactions: delayed })
              await afterMessages(chat)
              if (scenario === 'warning') {
                await waitForRun(chat, early, 'done')
                await warningJob(chat, 'workflow-sla-warning', 'pending')
              }
              expect(
                await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${event} AND status='pending' RETURNING id`
              ).toHaveLength(1)
              expect(await handoff(chat, 'succeeded')).toBe(event)
              const pending = await waitForRun(chat, workflow, 'waiting')
              const [posted] =
                await sql`SELECT id,created_at FROM conversation_messages WHERE conversation_id=${uuid} AND content=${text} AND NOT is_internal`
              expect(posted.created_at.getTime()).toBeGreaterThan(
                Date.parse(String(q.nextResponseCycleAt))
              )
              if (delayed) {
                await pollFor(
                  'workflow update waiting for its reaction',
                  async () =>
                    (
                      await sql`SELECT j.id FROM job_queue j JOIN events e ON e.event_id=coalesce(j.payload->>'eventId',j.payload#>>'{event,id}') WHERE j.queue='event-reactions' AND j.status='pending' AND e.type='message.created' AND e.entity_id=${chat} AND e.payload#>>'{message,content}'=${text}`
                    )[0],
                  { timeoutMs: 20000 }
                )
              } else {
                await settleMessages(chat)
                await waitForStamp(
                  uuid,
                  'automatic update moved the current cycle',
                  (s) => s.nextResponseCycleAt === posted.created_at.toISOString()
                )
              }
              expect(await fireWaitJobsNow(pending.id)).toBe(1)
              await waitForRun(chat, workflow, 'done')
              if (delayed) {
                await drainBeforeStop(true, true)
                await app.start(request)
              }
              await settleMessages(chat)
              const current = await slaStampOf(uuid)
              expect(current?.policyId).toBe(policy.id)
              expect(current?.appliedAt).not.toBe(q.appliedAt)
              expect.soft(current?.nextResponseCycleAt).toBe(q.nextResponseCycleAt)
              expect.soft(current?.nextResponseDueAt).toBe(q.nextResponseDueAt)
              if (scenario === 'breach') {
                expect.soft(current?.nextResponseBreachedAt).toBe(once?.nextResponseBreachedAt)
                await sweep()
                expect.soft(await breaches(), 'one recorded breach for the visitor').toHaveLength(1)
              } else {
                await runSweep(request, 'workflow-sweep', { asOf: warnAt })
                await warningJob(chat, 'workflow-sla-warning', 'succeeded')
                await runSweep(request, 'workflow-sweep', { asOf: warnAt })
                expect.soft(await runsFor(chat, early), 'initial warning').toHaveLength(1)
                expect.soft(await runsFor(chat, late), 'later warning').toHaveLength(1)
                expect
                  .soft(
                    await sql`SELECT id FROM events WHERE type='sla.approaching_breach' AND payload->>'conversationId'=${chat} AND payload->>'clock'='next_response'`,
                    'one warning event'
                  )
                  .toHaveLength(1)
              }
            }
          )
        } finally {
          await fnOk(admin, 'updateDefaultSlaPolicyFn', { policyId: null })
          await visitor.dispose()
          await admin.dispose()
        }
      }
    )
  }
}

// Park the message dispatch separately. The policy timer must run before
// that dispatch can interrupt it. Only the reaction order varies here.
for (const order of [
  'reply processed',
  'reply pending',
  'visible reply pending',
  'follow-up settled',
] as const) {
  test(
    'a repeated handoff policy credits the reply (' + order + ')',
    async ({ request, playwright, marker, newTeammate }) => {
      test.setTimeout(145_000)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const visitor = await (await createCustomer(marker)).api(playwright)
      const sql = supportDb()
      try {
        const policy = await setUp(admin, marker)
        const rule = policyRule(policy.id)
        rule.graph.nodes.push(
          { id: 'later', type: 'wait', seconds: 7200 },
          { id: 'again', type: 'action', action: { type: 'apply_sla', policyId: policy.id } }
        )
        rule.graph.edges.push({ from: 'clock', to: 'later' }, { from: 'later', to: 'again' })
        await withWorkflows([rule], async ([flow]) => {
          const { conversationId: chat } = await customerSays(
            visitor,
            'Where is my receipt? ' + marker
          )
          const uuid = uuidOf(chat)
          const subject = { conversationUuid: uuid }
          const job = await handoff(chat, 'pending')
          await sql`UPDATE job_queue SET run_at=now()+interval '2 hours' WHERE job_id=${job}`
          await drainBeforeStop(false)
          await app.start(request)
          await pollFor('the opening message to dispatch', async () => {
            const [row] = await sql`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch'
            AND payload#>>'{event,type}'='message.created'
            AND payload#>>'{event,data,message,conversationId}'=${chat}
            AND status='succeeded'`
            return row
          })
          expect(
            await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${job} AND status='pending' RETURNING job_id`
          ).toHaveLength(1)
          expect(await handoff(chat, 'succeeded')).toBe(job)
          const run = await waitForRun(chat, flow, 'waiting')
          await settleMessages(chat)
          const first = await slaStampOf(uuid)
          expect(first?.responsesSince).toBeTruthy()
          expect(!first?.firstResponseAt).toBe(true)
          const delayed = order === 'reply pending' || order === 'visible reply pending'
          await drainBeforeStop(false, true)
          await app.start(request, { pauseDispatch: true, pauseReactions: delayed })
          await fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content: answer })
          const [reply] = await sql`SELECT created_at FROM conversation_messages
          WHERE conversation_id=${uuid} AND content=${answer}`
          const replyAt = new Date(reply.created_at).toISOString()
          if (order === 'follow-up settled') {
            await waitForStamp(uuid, 'first reply', (s) => !!s.firstResponseAt)
            await customerSays(visitor, 'Is the tax number correct?', chat)
            await waitForStamp(uuid, 'first follow-up', (s) => !!s.nextResponseDueAt)
            const tax = 'The tax number is correct.'
            await fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content: tax })
            await waitForStamp(uuid, 'first follow-up settled', (s) => !!s.nextResponseAt)
            expect(await slaEventsFor(subject, 'next_response_met')).toHaveLength(1)
            const later = 'When is the next invoice?'
            await customerSays(visitor, later, chat)
            await waitForStamp(
              uuid,
              'second follow-up',
              (s) => !!s.nextResponseDueAt && !s.nextResponseAt
            )
            await withdraw(admin, uuid, later)
            await withdraw(admin, uuid, tax)
          } else {
            if (order !== 'visible reply pending') await withdraw(admin, uuid, answer)
            if (delayed) {
              await pollFor('held reply reaction', async () => {
                const [job] = await sql`SELECT j.status FROM job_queue j JOIN events e
                ON e.event_id=coalesce(j.payload->>'eventId',j.payload#>>'{event,id}')
                WHERE j.queue='event-reactions' AND e.entity_id=${chat}
                  AND e.type='message.created' AND j.status='pending'`
                return job
              })
              expect(!(await slaStampOf(uuid))?.firstResponseAt).toBe(true)
            } else await waitForStamp(uuid, 'first reply', (s) => !!s.firstResponseAt)
          }
          expect(await fireWaitJobsNow(run.id)).toBe(1)
          await waitForRun(chat, flow, 'done')
          const repeated = await slaStampOf(uuid)
          expect(repeated?.responsesSince).toBe(first?.responsesSince)
          expect(Date.parse(repeated!.appliedAt)).toBeGreaterThan(Date.parse(first!.appliedAt))
          await drainBeforeStop(delayed)
          await app.start(request)
          await settleMessages(chat)
          const current = await slaStampOf(uuid)
          expect.soft(current?.firstResponseAt).toBe(replyAt)
          expect.soft(!current?.nextResponseDueAt || !!current.nextResponseAt).toBe(true)
          await runSweep(request, 'sla-breach-sweep', { asOf: minutesFromNow(125) })
          expect.soft(await slaEventsFor(subject, 'first_response_breached')).toHaveLength(0)
          expect.soft(await slaEventsFor(subject, 'next_response_breached')).toHaveLength(0)
          if (order === 'follow-up settled')
            expect(await slaEventsFor(subject, 'next_response_met')).toHaveLength(1)
        })
      } finally {
        await visitor.dispose()
        await admin.dispose()
      }
    }
  )
}
