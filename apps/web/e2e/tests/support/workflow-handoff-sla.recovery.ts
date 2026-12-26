/** Hold dispatch while a person handles an AI handoff. The original SLA,
 * its history and downstream actions must agree after the worker restarts. */
import type { APIRequestContext } from '@playwright/test'
import {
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
  await fnOk(api, 'updateConversationRoutingFn', { enabled: false, strategy: 'auto_assign_active' })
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
      // The worker can read an open chat until we commit. Let it attempt
      // the write before releasing the row, with no sleep-based ordering.
      await db.begin(async (tx) => {
        await tx`SET LOCAL idle_in_transaction_session_timeout='45s'`
        const [row] = await tx`UPDATE conversations SET status='closed'
      WHERE id=${uuid} RETURNING pg_backend_pid() AS pid`
        await db`UPDATE job_queue SET run_at=now() WHERE job_id=${job}`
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
  await expectSingleHandoff(chat)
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
      const result = await db.begin(async (tx) => {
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
        await db`UPDATE job_queue SET run_at=now() WHERE job_id=${job}`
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

// The reverse order of the lock test above. A message's timestamp belongs
// to the transaction that sent it. It can become visible after the SLA.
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
        await app.start(request)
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
          await tx`LOCK TABLE conversation_messages IN SHARE MODE`
          const [owner] = await tx`SELECT pg_backend_pid() AS pid`
          const sending = (
            question
              ? customerSays(visitor, content, conversationId)
              : fnOk(admin, 'sendAgentMessageFn', { conversationId, content })
          ).then(
            () => ({ ok: true as const }),
            (error) => ({ ok: false as const, error })
          )
          await pollFor(
            'the message to reach the insert',
            async () =>
              (
                await db`SELECT a.pid FROM pg_stat_activity a JOIN pg_locks l USING (pid)
            WHERE a.datname=current_database() AND ${owner.pid}=ANY(pg_blocking_pids(a.pid))
            AND l.relation='conversation_messages'::regclass AND l.mode='RowExclusiveLock' AND NOT l.granted
            AND a.query ILIKE '%insert%conversation_messages%'`
              )[0],
            { timeoutMs: 20000 }
          )
          await db`UPDATE job_queue SET run_at=now() WHERE job_id=${job}`
          expect(await handoff(conversationId, 'succeeded')).toBe(job)
          await waitForRun(conversationId, workflowId, 'done')
          const stamp = await slaStampOf(uuid)
          expect(stamp?.policyId).toBe(policy.id)
          expect(
            await tx`SELECT id FROM conversation_messages WHERE conversation_id=${uuid} AND content=${content}`
          ).toHaveLength(0)
          return { sending, stamp }
        })
        const sent = await sending
        if (!sent.ok) throw sent.error
        const [row] =
          await db`SELECT created_at FROM conversation_messages WHERE conversation_id=${uuid} AND content=${content}`
        expect(new Date(row.created_at).getTime()).toBeLessThan(
          Date.parse(String(stamp?.appliedAt))
        )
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
        const beforePause = backlog || order.endsWith('scanner beats the pause reaction')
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
            if (beforePause) {
              // The snooze status is visible while the SLA still has the
              // pre-snooze deadline. Scan inside this gap, using real time.
              await app.crash()
              await app.start(request, { pauseDispatch: true, pauseReactions: true })
              await fnOk(admin, 'snoozeConversationFn', {
                conversationId: chat,
                until: minutesFromNow(60).toISOString(),
              })
              await pollFor(
                'the queued pause reaction',
                async () =>
                  (
                    await supportDb()`SELECT j.id FROM events e JOIN job_queue j
                  ON e.event_id=j.payload->>'eventId'
                  WHERE j.status='pending' AND j.queue='event-reactions'
                  AND e.entity_id=${chat} AND e.type='conversation.status_changed'
                  AND e.payload->>'newStatus'='snoozed'`
                  )[0]
              )
              if (backlog) {
                await fnOk(admin, 'setConversationStatusFn', {
                  conversationId: chat,
                  status: 'open',
                })
                if (again)
                  await fnOk(admin, 'snoozeConversationFn', {
                    conversationId: chat,
                    until: minutesFromNow(60).toISOString(),
                  })
                const changes = again ? 3 : 2
                await pollFor('all status updates queued', async () => {
                  const rows = await supportDb()`SELECT j.id FROM events e JOIN job_queue j
                    ON e.event_id=j.payload->>'eventId'
                    WHERE j.status='pending' AND j.queue='event-reactions'
                    AND e.entity_id=${chat} AND e.type='conversation.status_changed'
                    AND e.payload->>'newStatus' IN ('snoozed','open')`
                  return rows.length === changes ? true : null
                })
                expect((await slaStampOf(uuid))?.nextResponseDueAt).toBe(original.nextResponseDueAt)
              }
              expect((await slaStampOf(uuid))?.pausedAt).toBeFalsy()
            }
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
            const retry = order.startsWith('on retry')
            const stillPaused = order === 'on retry during a second snooze'
            const reapply = !retry && !beforePause && order !== 'without reapplying' && !paused
            if (order === 'before handoff' || !reapply) {
              if (beforePause) {
                await app.crash()
                await app.start(request, { pauseDispatch: true })
                if (backlog) {
                  await waitForStamp(
                    uuid,
                    'completed pause recorded',
                    (s) =>
                      Boolean(s.pausedAt) === again &&
                      s.nextResponseDueAt !== original.nextResponseDueAt
                  )
                } else await waitForStamp(uuid, 'pause recorded', (s) => !!s.pausedAt)
              } else await snooze()
              if (!paused && (!backlog || again)) await resume()
            }
            const held = reapply ? warning : event
            const sql = supportDb()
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
            const current = await slaStampOf(uuid)
            expect(current?.nextResponseCycleAt).toBe(original.nextResponseCycleAt)
            const deadline = Date.parse(String(current?.nextResponseDueAt))
            if (order !== 'no snooze')
              expect(deadline).toBeGreaterThan(Date.parse(String(original.nextResponseDueAt)))
            expect.soft(await runsFor(chat, early), 'first warning').toHaveLength(1)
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
              expect(await runsFor(chat, early)).toHaveLength(1)
            }
            if (paused) {
              expect(await runsFor(chat, second)).toHaveLength(0)
              expect(await runsFor(chat, early)).toHaveLength(1)
            }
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
