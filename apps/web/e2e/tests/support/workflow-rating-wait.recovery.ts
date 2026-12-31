/** A second workflow can watch a survey already shown in the chat. Only
 * the visitor submits the rating, including when it beats the new wait. */
import type { APIRequestContext } from '@playwright/test'
import { fromUuid, toUuid, type ConversationId } from '@quackback/ids'
import {
  conversationRow,
  messagesOf,
  doc,
  runEventKinds,
  runsFor,
  waitForRun,
  waitJobsOf,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import {
  apiAs,
  callFn,
  fnOk,
  mintCsatToken,
  seedPerson,
  startPortalConversation,
} from '../../support/sla-csat'
import { runSweep } from '../../support/sweeps'
import { sink } from '../../support/webhook-sink-client'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

function survey(marker: string, followUp: boolean): WorkflowSpec {
  return {
    name: (followUp ? 'Escalate ' : 'Survey ') + marker,
    class: 'customer_facing',
    triggerType: 'assistant.handed_off',
    live: true,
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        ...(followUp
          ? [
              {
                id: 'check',
                type: 'action',
                action: { type: 'send_webhook', url: sink.url(marker) },
              },
            ]
          : []),
        {
          id: 'rate',
          type: 'request_csat',
          body: doc('How did we do?'),
          allowTypingInterrupt: false,
        },
        { id: 'urgent', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
      ],
      edges: [
        ...(followUp
          ? [
              { from: 'start', to: 'check' },
              { from: 'check', to: 'rate' },
            ]
          : [{ from: 'start', to: 'rate' }]),
        { from: 'rate', to: 'urgent', branch: '2' },
      ],
    },
  }
}

async function dispatched(chat: string, type: string) {
  await pollFor(
    type + ' to finish dispatching',
    async () => {
      const [row] = await supportDb()`SELECT job_id FROM job_queue
        WHERE queue='workflow-dispatch' AND status='succeeded' AND payload->'event'->>'type'=${type}
          AND (payload->'event'->'data'->'conversation'->>'id'=${chat}
            OR payload->'event'->'data'->'message'->>'conversationId'=${chat})`
      return row
    },
    { timeoutMs: 20000 }
  )
}

async function rateDuringSave(
  run: string,
  marker: string,
  answer: { send: () => Promise<unknown>; dispatched: () => Promise<void> },
  crash: boolean,
  rating: number
) {
  const sql = supportDb()
  const gate = await sql.reserve()
  try {
    let lock!: { pid: number }
    // The wait locks the chat before its run. Let the visitor take the chat
    // first, after the workflow has seen that no score is on file. The pool
    // has two connections, so watch from the one that will hold the run.
    let sent: Promise<unknown> | undefined
    await sql.begin(async (outbox) => {
      await outbox`SET LOCAL lock_timeout='10s'`
      await outbox`SET LOCAL idle_in_transaction_session_timeout='30s'`
      await outbox`LOCK TABLE events IN SHARE MODE`
      const [block] = await outbox`SELECT pg_backend_pid() AS pid`
      sent = answer.send()
      sent.catch(() => {})
      const writer = await pollFor('the rating to reach its outbox', async () => {
        const [row] = await gate`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND ${block.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%events%'`
        return row
      })
      await sink.respondWith(marker, 200)
      await pollFor('the rating wait to queue behind the visitor', async () => {
        const [row] = await gate`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
          AND ${writer.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%conversations%for share%'`
        return row
      })
      // The workflow has saved every step before the wait. Now hold its run.
      await gate`BEGIN`
      await gate`SET LOCAL idle_in_transaction_session_timeout='60s'`
      ;[lock] = await gate<{ pid: number }[]>`SELECT pg_backend_pid() AS pid FROM workflow_runs
        WHERE id=${run} FOR NO KEY UPDATE`
    })
    await sent
    await pollFor('the rating wait to reach the run', async () => {
      const [row] = await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%update%workflow_runs%'`
      return row
    })
    // The visitor's event has already been acknowledged before we let the
    // workflow enter 'waiting'. There will be no second delivery.
    await answer.dispatched()
    if (!crash) return

    // Queue a second lock behind the blocked UPDATE. Stop the worker once
    // the wait commits, before any separate claim can consume the rating.
    return await sql.begin(async (tx) => {
      await tx`SET LOCAL lock_timeout='20s'`
      const [next] = await tx`SELECT pg_backend_pid() AS pid`
      const saved =
        tx`SELECT state, cursor FROM workflow_runs WHERE id=${run} FOR NO KEY UPDATE`.execute()
      await pollFor('the second lock to queue behind the wait', async () => {
        const [row] = await gate`SELECT 1 WHERE cardinality(pg_blocking_pids(${next.pid}))>0`
        return row
      })
      await gate`COMMIT`
      const [parked] = await saved
      await app.crash()
      expect(parked.state).toBe('waiting')
      expect(parked.cursor.ratingOnFile).toBe(rating)
      return parked.cursor.waitSeq as number
    })
  } finally {
    await gate`ROLLBACK`
    gate.release()
  }
}

// Stop only after the event relay has handed the change to the paused
// workflow queue. Otherwise a crash can leave the relay on its own lease.
async function waitForChange(
  chat: string,
  change: 'open' | 'closed' | 'correction',
  status: 'pending' | 'succeeded' = 'pending'
) {
  const type = change === 'correction' ? 'conversation.csat_changed' : 'conversation.status_changed'
  await pollFor(
    `${change} to be ${status}`,
    async () => {
      const [row] = await supportDb()`SELECT 1 FROM job_queue
      WHERE queue='workflow-dispatch' AND status=${status}
        AND payload#>>'{event,type}'=${type}
        AND payload#>>'{event,data,conversation,id}'=${chat}
        AND (${change === 'correction'} OR payload#>>'{event,data,newStatus}'=${change})`
      return row
    },
    { timeoutMs: 20000 }
  )
}

const followUpText = 'Sorry the refund is still outstanding.'
const outageCases = [
  'expired while queued',
  'expired on old queue',
  'reopened',
  'closed again',
  'close dispatched before retry',
  'corrected',
  'corrected down',
  'same close again',
  'correction during escalation',
  'correction during decline',
  'assistant declines first',
  'restart after decline',
  'restart after fallback reopen',
  'correction during reply',
  'correction during reopen',
  'next question',
  'reopen then assistant declines',
  'exhausted',
] as const
type Outage = (typeof outageCases)[number]

// The answer and job were committed before the crash. Move just the
// abandonment clock for expiry. In stale chat cases let the worker go first.
async function afterOutage(
  timing: Outage,
  request: APIRequestContext,
  admin: APIRequestContext,
  chat: string,
  workflow: string,
  run: string,
  correct: (rating: number) => Promise<void>
) {
  const sql = supportDb()
  const id = fromUuid('workflow_run', run)
  const [saved] =
    await sql`UPDATE workflow_runs SET cursor=jsonb_set(cursor,'{expiresAt}',to_jsonb(now()+interval '1 minute'))
      WHERE id=${run} AND state='waiting' RETURNING cursor->>'expiresAt' AS deadline`
  const first = await conversationRow(chat)
  expect((first.csat_submitted_at as Date).getTime()).toBeLessThan(Date.parse(saved.deadline))
  if (timing === 'exhausted') {
    const jobs =
      await sql`UPDATE job_queue SET status='failed', attempts=max_attempts, finished_at=now(),
      locked_by=NULL,lease_token=NULL,locked_until=NULL WHERE queue='workflow-rating' AND payload->>'runId'=${id}`
    expect(jobs.count).toBe(1)
  }
  await app.start(request, { pauseWaits: true, pauseRatings: true, pauseDispatch: true })
  const reclosed = timing === 'closed again' || timing === 'close dispatched before retry'
  if (timing === 'reopened' || reclosed) {
    await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'open' })
    await waitForChange(chat, 'open')
    if (reclosed) {
      await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
      await waitForChange(chat, 'closed')
      const nextClose = (await conversationRow(chat)).resolved_at as Date
      expect(nextClose.getTime()).toBeGreaterThan((first.resolved_at as Date).getTime())
    }
  }
  if (timing === 'same close again') {
    // A retry is not a new resolution. Compare the database timestamps
    // directly so even a loss of sub-millisecond precision is caught.
    const snapshot = async () => {
      const [current] = await sql`SELECT resolved_at::text AS resolved,
        (SELECT count(*)::int FROM events WHERE entity_id=${chat}
          AND type='conversation.status_changed') AS changes,
        (SELECT count(*)::int FROM conversation_messages WHERE conversation_id=${String(first.id)}
          AND metadata#>>'{systemEvent,kind}'='chat_ended') AS notices
        FROM conversations WHERE id=${String(first.id)}`
      return current
    }
    const original = await snapshot()
    expect(original.resolved).toBeTruthy()
    await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
    expect.soft(await snapshot()).toEqual(original)
    expect.soft((await conversationRow(chat)).resolved_at).toEqual(first.resolved_at)
  }
  if (timing === 'corrected' || timing === 'corrected down') {
    await correct(timing === 'corrected' ? 5 : 2)
    await waitForChange(chat, 'correction')
    expect((await conversationRow(chat)).csat_submitted_at).toEqual(first.csat_submitted_at)
  }
  const kinds = await runEventKinds(run)
  expect(kinds.filter((k) => k === 'block_engaged')).toHaveLength(1)
  // Sweep twice. An accepted answer must not be treated as an abandoned chat.
  if (
    timing === 'expired while queued' ||
    timing === 'expired on old queue' ||
    timing === 'exhausted'
  ) {
    for (let i = 0; i < 2; i++)
      await runSweep(request, 'workflow-sweep', {
        asOf: new Date(Date.parse(saved.deadline) + 60000),
      })
  }
  if (timing !== 'exhausted') {
    expect.soft(await runsFor(chat, workflow)).toMatchObject([{ id: run, state: 'waiting' }])
    expect.soft(await runEventKinds(run)).toEqual(kinds)
  }
  await app.crash()
  const concurrent = timing.startsWith('correction during ')
  const declinedBeforeCrash = timing === 'restart after decline'
  if (declinedBeforeCrash || timing === 'restart after fallback reopen') {
    // The fallback plan has been saved. Stop before its tag commits,
    // either at the first step or after a deliberate Reopen.
    await sql.begin(async (tx) => {
      await tx`SET LOCAL idle_in_transaction_session_timeout='45s'`
      const [gate] = await tx`SELECT pg_backend_pid() AS pid`
      await tx`LOCK TABLE conversation_tag_assignments IN SHARE MODE`
      await app.start(request)
      const worker = await pollFor(
        'the fallback to try to apply its tag',
        async () => {
          const [blocked] =
            await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%conversation_tag_assignments%'
          AND EXISTS(SELECT 1 FROM workflow_runs WHERE id=${run} AND state='running'
            AND cursor#>>'{checkpoint,next}'=${declinedBeforeCrash ? '0' : '1'})`
          return blocked
        },
        { timeoutMs: 20000 }
      )
      await app.crash()
      // PostgreSQL can finish a blocked write even after its client dies.
      await sql`SELECT pg_cancel_backend(pid) FROM pg_stat_activity
        WHERE datname=current_database() AND pid=${worker.pid}
        AND ${gate.pid}=ANY(pg_blocking_pids(pid))`
    })
    const tagged = async () =>
      (
        await sql`SELECT conversation_tag_id FROM conversation_tag_assignments
      WHERE conversation_id=${String(first.id)}`
      ).length
    expect(await tagged()).toBe(0)
    if (declinedBeforeCrash) {
      await app.start(request, { pauseRatings: true })
      await correct(5)
      await dispatched(chat, 'conversation.csat_changed')
      await app.crash()
    }
    const expired = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
      WHERE queue='workflow-rating' AND payload->>'runId'=${id} AND status='running'`
    expect(expired.count).toBe(1)
    await app.start(request)
    await expect
      .poll(async () => (await waitJobsOf(run)).map((j) => j.status), { timeout: 20000 })
      .toEqual(['succeeded'])
    expect.soft(await tagged()).toBe(declinedBeforeCrash ? 0 : 1)
  } else if (concurrent) {
    // Stand the customer's correction in front of the worker on the
    // conversation row. Both see the first score until we release it.
    const delayed = await sql`UPDATE job_queue SET run_at=now()+interval '1 hour', status='pending',
      lease_token=NULL,locked_by=NULL,locked_until=NULL
      WHERE queue='workflow-rating' AND payload->>'runId'=${id} AND status IN ('pending','running')`
    expect(delayed.count).toBe(1)
    const declining = timing === 'correction during decline'
    await app.start(request, { gateMessageWrites: declining })
    const releaseWorker = async () => {
      const released = await sql`UPDATE job_queue SET run_at=now()
          WHERE queue='workflow-rating' AND payload->>'runId'=${id} AND status='pending'`
      expect(released.count).toBe(1)
    }
    let correction: Promise<void> | undefined
    try {
      await sql.begin(async (tx) => {
        await tx`SET LOCAL idle_in_transaction_session_timeout='45s'`
        // The decline checks the transcript under the parent lock. Let it
        // save the fallback, then stop the priority write before its lock.
        const queueCorrection = async () => {
          const [gate] =
            await tx`SELECT pg_backend_pid() AS pid FROM conversations WHERE id=${String(first.id)} FOR NO KEY UPDATE`
          correction = correct(5)
          return pollFor(
            'the customer correction to queue',
            async () => {
              const [blocked] =
                await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
            AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%csat_rating%for update%'`
              return blocked
            },
            { timeoutMs: 15000 }
          )
        }
        const queueDuringDecline = async () => {
          const uuid = String(first.id)
          const [lock] =
            await tx`SELECT pg_backend_pid() AS pid, pg_advisory_lock(2419,hashtext(${uuid}))`
          try {
            await releaseWorker()
            await pollFor(
              'the saved fallback to reach its first write',
              async () => {
                const [blocked] = await sql`SELECT 1 FROM pg_stat_activity
                WHERE datname=current_database() AND query ILIKE '%pg_advisory_xact_lock_shared%'
                  AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND EXISTS (SELECT 1 FROM workflow_runs
                    WHERE id=${run} AND state='running' AND cursor#>>'{checkpoint,next}'='0')`
                return blocked
              },
              { timeoutMs: 17000 }
            )
            return await queueCorrection()
          } finally {
            await tx`SELECT pg_advisory_unlock(2419,hashtext(${uuid}))`
          }
        }
        const writer = declining ? await queueDuringDecline() : await queueCorrection()
        if (!declining) await releaseWorker()
        await pollFor(
          'the rating worker to queue behind the correction',
          async () => {
            const [blocked] = await sql`SELECT 1 FROM pg_stat_activity
              WHERE datname=current_database() AND ${writer.pid}=ANY(pg_blocking_pids(pid))
              AND query ILIKE '%conversations%'
              AND EXISTS (SELECT 1 FROM workflow_runs WHERE id=${run} AND state='running'
                AND cursor#>>'{checkpoint,next}'=${timing === 'correction during decline' ? '0' : '1'})`
            return blocked
          },
          { timeoutMs: 17000 }
        )
      })
    } finally {
      await correction
    }
    await dispatched(chat, 'conversation.csat_changed')
  } else {
    // Exercise both winners. The same close must have one explanation
    // whether the interrupt or the queued follow-up sees it first.
    if (timing === 'close dispatched before retry') {
      await app.start(request, { pauseWaits: true, pauseRatings: true })
      await waitForRun(chat, workflow, 'interrupted')
      await waitForChange(chat, 'closed', 'succeeded')
      await app.crash()
    }
    await app.start(request, { pauseDispatch: timing === 'closed again' })
  }
  const finished = timing === 'exhausted' ? 'failed' : 'succeeded'
  await expect
    .poll(async () => (await waitJobsOf(run)).map((j) => j.status), { timeout: 20000 })
    .toEqual([finished])
  if (timing === 'next question') {
    await runSweep(request, 'workflow-sweep')
    const [next] = await runsFor(chat, workflow)
    expect(next.state).toBe('waiting')
    expect(next.cursor).toMatchObject({ waitKind: 'input', waitSeq: 2, blockKind: 'buttons' })
    expect(next.cursor).not.toHaveProperty('ratingOnFile')
    expect(await runEventKinds(run)).toEqual([...kinds, 'block_sent', 'waiting'])
    return
  }
  const corrected =
    timing === 'corrected' || timing === 'corrected down' || concurrent || declinedBeforeCrash
  if (timing === 'correction during reply')
    expect.soft((await messagesOf(chat)).filter((m) => m.content === followUpText)).toHaveLength(0)
  const stale = corrected || reclosed || timing === 'reopened'
  const skip = stale || timing === 'exhausted'
  const reason =
    timing === 'exhausted' ? 'rating_job_unavailable' : stale ? 'rating_superseded' : 'completed'
  const current = await conversationRow(chat)
  expect.soft(current.csat_rating).toBe(corrected && timing !== 'corrected down' ? 5 : 2)
  expect
    .soft(current.status)
    .toBe(
      timing === 'reopened' ||
        timing === 'reopen then assistant declines' ||
        timing === 'restart after fallback reopen'
        ? 'open'
        : 'closed'
    )
  expect.soft(current.priority).toBe(skip ? first.priority : 'urgent')
  if (timing === 'closed again') {
    await app.crash()
    await app.start(request)
    await waitForChange(chat, 'closed', 'succeeded')
  }
  if (timing === 'corrected' || timing === 'corrected down')
    await dispatched(chat, 'conversation.csat_changed')
  expect.soft(await runEventKinds(run)).toEqual([...kinds, reason])
  expect(await runsFor(chat, workflow)).toMatchObject([
    { id: run, state: skip ? 'interrupted' : 'done' },
  ])
}

for (const timing of [
  ...outageCases,
  'before',
  'after',
  'during',
  'restart',
  'older worker',
  'older queue',
  'paused waits',
] as const) {
  test(`a rating on an existing survey (${timing})`, async ({
    marker,
    newTeammate,
    playwright,
    request,
  }) => {
    const sql = supportDb()
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const customer = await seedPerson(marker, 'customer')
    const visitor = await apiAs(playwright, customer)
    const fallback =
      timing === 'restart after decline' || timing === 'restart after fallback reopen'
    const [tag] = fallback
      ? await sql`INSERT INTO conversation_tags (id, name) VALUES (gen_random_uuid(), ${marker}) RETURNING id`
      : []
    try {
      const watchRule = survey(marker, true)
      if (
        timing === 'correction during reply' ||
        timing === 'correction during reopen' ||
        timing === 'next question'
      ) {
        const next = watchRule.graph.nodes.findIndex((n) => n.id === 'urgent')
        watchRule.graph.nodes[next] =
          timing === 'next question'
            ? {
                id: 'urgent',
                type: 'reply_buttons',
                body: doc('Would you like a callback?'),
                options: [{ key: 'yes', label: 'Yes' }],
                allowTyping: true,
              }
            : timing === 'correction during reply'
              ? { id: 'urgent', type: 'message', body: doc(followUpText) }
              : { id: 'urgent', type: 'action', action: { type: 'reopen' } }
      }
      if (
        timing === 'correction during decline' ||
        timing === 'assistant declines first' ||
        fallback
      ) {
        await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: false, respond: false })
        watchRule.graph.nodes.push({ id: 'assistant', type: 'let_assistant_answer' })
        watchRule.graph.edges = [
          ...watchRule.graph.edges.filter((edge) => edge.from !== 'rate'),
          { from: 'rate', to: 'assistant', branch: '2' },
          {
            from: 'assistant',
            to: tag ? (timing === 'restart after decline' ? 'tag' : 'open') : 'urgent',
            branch: 'escalated',
          },
        ]
        if (tag) {
          watchRule.graph.nodes.push({
            id: 'tag',
            type: 'action',
            action: { type: 'add_tag', tagId: fromUuid('conversation_tag', tag.id) },
          })
          watchRule.graph.edges.push({ from: 'tag', to: 'urgent' })
          if (timing === 'restart after fallback reopen') {
            watchRule.graph.nodes.push({ id: 'open', type: 'action', action: { type: 'reopen' } })
            watchRule.graph.edges.push({ from: 'open', to: 'tag' })
          }
        }
      }
      if (timing === 'reopen then assistant declines') {
        // A disabled assistant immediately takes the escalated edge.
        // The workflow itself reopened the conversation on the same turn.
        await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: false, respond: false })
        watchRule.graph.nodes.push(
          { id: 'open', type: 'action', action: { type: 'reopen' } },
          { id: 'assistant', type: 'let_assistant_answer' }
        )
        watchRule.graph.edges = [
          ...watchRule.graph.edges.filter((edge) => edge.from !== 'rate'),
          { from: 'rate', to: 'open', branch: '2' },
          { from: 'open', to: 'assistant' },
          { from: 'assistant', to: 'urgent', branch: 'escalated' },
        ]
      }
      await withWorkflows([survey(marker, false), watchRule], async ([ask, watch]) => {
        const { id: conversationId, uuid } = await startPortalConversation(
          visitor,
          customer,
          marker
        )
        await dispatched(conversationId, 'message.created')
        await sql`UPDATE conversations SET status='closed', resolved_at=now() WHERE id=${uuid}`
        const start = (workflowId: string) =>
          fnOk<{ state: string }>(admin, 'runWorkflowManuallyFn', { conversationId, workflowId })
        const comment = 'I still need help with my order.'
        const initial = timing === 'corrected down' ? 5 : 2
        const answer = {
          send: () => fnOk(visitor, 'submitCsatFn', { conversationId, rating: initial, comment }),
          dispatched: () => dispatched(conversationId, 'conversation.csat_submitted'),
        }

        // Expire the first workflow, leaving its unanswered survey in the transcript.
        expect((await start(ask)).state).toBe('waiting')
        const original = await waitForRun(conversationId, ask, 'waiting')
        expect(original.cursor.blockMessageId).toBeTruthy()
        await sql`UPDATE workflow_runs SET cursor=jsonb_set(cursor,'{expiresAt}',to_jsonb(now()-interval '1 minute'))
          WHERE id=${original.id} AND state='waiting'`
        await runSweep(request, 'workflow-sweep')
        expect(await runsFor(conversationId, ask)).toMatchObject([{ state: 'interrupted' }])

        if (timing === 'before') {
          // A score on file before the step runs still takes its branch immediately.
          await answer.send()
          await answer.dispatched()
          expect((await start(watch)).state).toBe('done')
        } else if (timing === 'after') {
          expect((await start(watch)).state).toBe('waiting')
          await answer.send()
          await answer.dispatched()
        } else {
          await sink.respondWith(marker, 'hold')
          const pending = start(watch).catch(() => null)
          await sink.waitForDeliveries(marker)
          const run = await waitForRun(conversationId, watch, 'running')
          const restart = timing !== 'during'
          const waitSeq = await rateDuringSave(run.id, marker, answer, restart, initial)
          const result = await pending
          if (restart) {
            expect(await runEventKinds(run.id)).toEqual([
              'started',
              'block_skipped',
              'waiting',
              'block_engaged',
            ])
            const jobs = await waitJobsOf(run.id)
            expect(jobs).toMatchObject([{ payload: { waitSeq } }])
            const runId = fromUuid('workflow_run', run.id)
            if (timing === 'older queue' || timing === 'expired on old queue') {
              // An existing saved job uses the original timer queue.
              await sql`UPDATE job_queue SET queue='workflow-wait'
                WHERE queue='workflow-rating' AND payload->>'runId'=${runId}`
            }
            await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
              WHERE queue IN ('workflow-wait','workflow-rating') AND status='running'
                AND payload->>'runId'=${runId}`
            const outage = outageCases.find((item) => item === timing)
            if (outage) {
              await afterOutage(
                outage,
                request,
                admin,
                conversationId,
                watch,
                run.id,
                async (rating) => {
                  // Use the same save as the public rating page, with no email sent.
                  const result = await fnOk(visitor, 'recordCsatViaTokenFn', {
                    token: mintCsatToken(conversationId, customer.principalId),
                    rating,
                  })
                  expect(result).toMatchObject({ success: true })
                }
              )
              expect(await sink.waitForDeliveries(marker)).toHaveLength(1)
              return
            }
            if (timing === 'older worker') {
              // Simulate the older set of queues. Prove the timer worker is
              // polling with a stale timer for the already interrupted run.
              const control = fromUuid('workflow_run', original.id)
              await sql`INSERT INTO job_queue (job_id,queue,workspace_key,payload,run_at,max_attempts)
                SELECT gen_random_uuid()::text,'workflow-wait',workspace_key,
                  jsonb_build_object('runId',${control}::text,'waitSeq',1),now(),3
                FROM job_queue WHERE payload->>'runId'=${runId} AND queue IN ('workflow-wait','workflow-rating')`
              await app.start(request, { pauseRatings: true })
              try {
                await expect
                  .poll(async () => (await waitJobsOf(original.id)).map((job) => job.status), {
                    timeout: 15000,
                  })
                  .toEqual(['succeeded'])
                expect(await waitJobsOf(run.id)).toMatchObject([{ queue: 'workflow-rating' }])
                expect(await runsFor(conversationId, watch)).toMatchObject([{ state: 'waiting' }])
              } finally {
                await app.crash()
              }
            }
            if (timing === 'paused waits') {
              await app.start(request, { pauseWaits: true })
              try {
                await runSweep(request, 'workflow-sweep')
                expect(await runsFor(conversationId, watch)).toMatchObject([{ state: 'waiting' }])
                expect(await runEventKinds(run.id)).not.toContain('completed')
              } finally {
                await app.crash()
              }
            }
            // No repair sweep or second submission should be needed.
            await app.start(request)
          } else {
            expect(result).not.toBeNull()
          }
        }
        await expect
          .poll(() => runsFor(conversationId, watch), { timeout: 15000 })
          .toMatchObject([{ state: 'done' }])
        const [finished] = await runsFor(conversationId, watch)
        expect(await conversationRow(conversationId)).toMatchObject({
          csat_rating: 2,
          csat_comment: comment,
          priority: 'urgent',
        })
        expect(await runEventKinds(finished.id)).toEqual([
          'started',
          'block_skipped',
          ...(timing === 'before' ? [] : ['waiting', 'block_engaged']),
          'completed',
        ])
        const queued = timing !== 'before' && timing !== 'after'
        await expect
          .poll(async () => (await waitJobsOf(finished.id)).map((job) => job.status))
          .toEqual(queued ? ['succeeded'] : [])
        expect(await sink.waitForDeliveries(marker)).toHaveLength(1)
      })
    } finally {
      if (tag) await sql`DELETE FROM conversation_tags WHERE id=${tag.id}`
      await sink.respondWith(marker, 200)
      await visitor.dispose()
      await admin.dispose()
    }
  })
}

const deadlineCases = [
  'direct',
  'watching',
  'in chat',
  'earlier block',
  'corrected',
  'corrected down',
  'reopened',
] as const
type DeadlineAnswer = (typeof deadlineCases)[number]

function inChat(source: DeadlineAnswer) {
  return source === 'in chat' || source === 'earlier block'
}

for (const source of deadlineCases) {
  const changesScore = source === 'corrected' || source === 'corrected down'
  const superseded = changesScore || source === 'reopened'
  for (const order of ['sweep first', 'event first'] as const) {
    for (const offset of superseded ? [0] : [-1, 0, 1]) {
      test(`rating saved ${offset}ms from the deadline (${source}, ${order})`, async ({
        request,
        marker,
        newTeammate,
        playwright,
      }) => {
        const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
        const customer = await seedPerson(marker, 'customer')
        const visitor = await apiAs(playwright, customer)
        try {
          const rules = [survey(marker, false)]
          if (source === 'watching' || source === 'earlier block')
            rules.push({ ...survey(marker, false), name: 'Watch ' + marker })
          await withWorkflows(rules, async ([first, watch]) => {
            const { id: chat, uuid } = await startPortalConversation(visitor, customer, marker)
            await dispatched(chat, 'message.created')
            await supportDb()`UPDATE conversations SET status='closed',resolved_at=now() WHERE id=${uuid}`
            const start = async (workflowId: string) => {
              await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId })
              return waitForRun(chat, workflowId, 'waiting')
            }
            const original = await start(first)
            expect(original.cursor.blockMessageId).toBeTruthy()
            if (watch) {
              // The second rule is waiting for a survey visible from this close.
              await supportDb()`UPDATE workflow_runs SET cursor=jsonb_set(cursor,'{expiresAt}',to_jsonb(now()-interval '1 minute'))
                WHERE id=${original.id} AND state='waiting'`
              await runSweep(request, 'workflow-sweep')
              expect(await runsFor(chat, first)).toMatchObject([{ state: 'interrupted' }])
            }
            const run = watch ? await start(watch) : original
            if (watch) expect(run.cursor.watchesRating).toBe(true)
            const before = await runEventKinds(run.id)
            expect(before).toContain('waiting')
            await app.crash()
            await app.start(request, { pauseDispatch: true, pauseWaits: true })
            const queued = await saveRating(
              visitor,
              chat,
              source,
              String(original.cursor.blockMessageId)
            )
            const submitted = (await conversationRow(chat)).csat_submitted_at as Date
            expect(Date.parse(queued.submitted)).toBe(submitted.getTime())
            // Move only the deadline. The actual visitor, rating and event
            // retain the timestamp assigned by the server.
            const cutoff = new Date(submitted.getTime() - offset).toISOString()
            const parked =
              await supportDb()`UPDATE workflow_runs SET cursor=jsonb_set(cursor,'{expiresAt}',to_jsonb(${cutoff}::text))
                WHERE id=${run.id} AND state='waiting'`
            expect(parked.count).toBe(1)
            if (changesScore) {
              // Use the public correction handler so the original event and
              // the current score intentionally disagree. No mail is sent.
              const result = await fnOk(visitor, 'recordCsatViaTokenFn', {
                token: mintCsatToken(chat, customer.principalId),
                rating: source === 'corrected' ? 5 : 2,
              })
              expect(result).toMatchObject({ success: true })
              await waitForChange(chat, 'correction')
            }
            if (source === 'reopened')
              await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'open' })
            const expire = () =>
              runSweep(request, 'workflow-sweep', { asOf: new Date(submitted.getTime() + 60000) })
            if (order === 'sweep first') await expire()
            await app.crash()
            await app.start(request)
            if (inChat(source)) await finishReply(queued.job_id, chat)
            await dispatched(chat, 'conversation.csat_submitted')
            await expire()
            const accepted = offset <= 0 && !superseded
            await expect
              .poll(async () => (await runsFor(chat, watch ?? first))[0]?.state, { timeout: 15000 })
              .toMatch(/^(interrupted|done)$/)
            const after = await conversationRow(chat)
            expect.soft(after.csat_rating).toBe(source === 'corrected' ? 5 : 2)
            expect.soft(after.csat_submitted_at).toEqual(submitted)
            expect.soft(after.status).toBe(source === 'reopened' ? 'open' : 'closed')
            expect.soft(after.priority).toBe(accepted ? 'urgent' : 'none')
            expect
              .soft(await runEventKinds(run.id))
              .toEqual([
                ...before,
                ...(superseded
                  ? ['block_engaged', 'rating_superseded']
                  : accepted
                    ? ['block_engaged', 'completed']
                    : ['rating_after_deadline']),
              ])
            expect(await runsFor(chat, watch ?? first)).toMatchObject([
              { id: run.id, state: accepted ? 'done' : 'interrupted' },
            ])
            if (watch)
              expect(await runsFor(chat, first)).toMatchObject([
                { id: original.id, state: 'interrupted' },
              ])
          })
        } finally {
          await admin.dispose()
          await visitor.dispose()
        }
      })
    }
  }
}

// The widget's in-thread reply generates both a message and a rating event.
// Hold the rating event so the message worker gets the first attempt.
async function saveRating(
  visitor: APIRequestContext,
  chat: string,
  source: DeadlineAnswer,
  block: string
) {
  const sql = supportDb()
  if (inChat(source)) {
    await fnOk(visitor, 'sendConversationMessageFn', {
      conversationId: chat,
      content: 'Bad',
      blockReply: { kind: 'csat', inReplyToMessageId: block, rating: 2 },
    })
  } else {
    const rating = source === 'corrected down' ? 5 : 2
    await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating })
    await fnOk(visitor, 'submitCsatFn', {
      conversationId: chat,
      rating,
      comment: 'The refund is still missing.',
    })
  }
  const queued = await pollFor(
    'queued rating',
    async () => {
      const [row] = await sql`SELECT job_id,payload->'event'->'data'->>'submittedAt' AS submitted
        FROM job_queue WHERE status='pending' AND queue='workflow-dispatch'
          AND payload->'event'->>'type'='conversation.csat_submitted'
          AND payload->'event'->'data'->'conversation'->>'id'=${chat}`
      return row
    },
    { timeoutMs: 15000 }
  )
  if (inChat(source)) {
    await sql`UPDATE job_queue SET run_at=now()+interval '2 hours' WHERE job_id=${queued.job_id}`
    await pollFor(
      'reply to be queued',
      async () => {
        const [row] =
          await sql`SELECT 1 FROM job_queue WHERE status='pending' AND queue='workflow-dispatch'
          AND payload#>>'{event,type}'='message.created'
          AND payload#>>'{event,data,message,conversationId}'=${chat}
          AND payload#>>'{event,data,message,blockReplyKind}'='csat'`
        return row
      },
      { timeoutMs: 15000 }
    )
  }
  return queued
}

async function finishReply(jobId: string, chat: string) {
  const sql = supportDb()
  await pollFor(
    'reply to finish before the score event',
    async () => {
      const [row] =
        await sql`SELECT 1 FROM job_queue WHERE status='succeeded' AND queue='workflow-dispatch'
          AND payload#>>'{event,type}'='message.created'
          AND payload#>>'{event,data,message,conversationId}'=${chat}
          AND payload#>>'{event,data,message,blockReplyKind}'='csat'`
      return row
    },
    { timeoutMs: 20000 }
  )
  const released =
    await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${jobId} AND status='pending'`
  expect(released.count).toBe(1)
}

// Older servers committed the visitor message and its outbox job before
// saving the rating. Recreate that upgrade boundary on this isolated chat
// without requiring a second server build in CI. No worker has seen either
// event yet. Keep the real message, metadata and pending message event.
async function restoreLegacyRatingReply(chat: string, uuid: string) {
  const sql = supportDb()
  await sql.begin(async (tx) => {
    const [row] =
      await tx`SELECT csat_rating,csat_comment FROM conversations WHERE id=${uuid} FOR UPDATE`
    expect(row).toMatchObject({ csat_rating: 2, csat_comment: null })
    const reactions = await tx`SELECT event_id FROM events WHERE entity_id=${chat}
      AND type='conversation.csat_submitted'`
    expect(reactions).toHaveLength(1)
    const jobs = await tx`DELETE FROM job_queue WHERE payload->>'eventId'=${reactions[0].event_id}
      AND status='pending' AND attempts=0 RETURNING queue`
    expect(jobs.map((j) => j.queue).sort()).toEqual(['event-dispatch', 'event-reactions'])
    const removed =
      await tx`DELETE FROM events WHERE entity_id=${chat} AND event_id=${reactions[0].event_id}`
    expect(removed.count).toBe(1)
    const notes = await tx`DELETE FROM conversation_messages WHERE conversation_id=${uuid}
      AND is_internal AND metadata#>>'{systemEvent,kind}'='csat_submitted'`
    expect(notes.count).toBe(1)
    const cleared =
      await tx`UPDATE conversations SET csat_rating=NULL,csat_submitted_at=NULL,updated_at=last_message_at
      WHERE id=${uuid} AND NOT EXISTS(SELECT 1 FROM assistant_involvements WHERE conversation_id=${uuid})
      AND (SELECT count(*) FROM conversation_messages WHERE conversation_id=${uuid}
      AND metadata#>>'{blockReply,kind}'='csat')=1 RETURNING csat_rating, csat_submitted_at`
    expect(cleared).toMatchObject([{ csat_rating: null, csat_submitted_at: null }])
  })
}

for (const recovery of ['before expiry', 'after expiry', 'earlier close', 'same close'] as const)
  test(`recover a reply saved before the score on an older server (${recovery})`, async ({
    marker,
    request,
    playwright,
    newTeammate,
  }) => {
    const customer = await seedPerson(marker, 'customer')
    const visitor = await apiAs(playwright, customer)
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const sql = supportDb()
    try {
      const rules = [survey(marker, false)]
      const watching = recovery === 'earlier close' || recovery === 'same close'
      if (watching) rules.push(survey('watch ' + marker, false))
      await withWorkflows(rules, async ([id, watch]) => {
        const { id: chat, uuid } = await startPortalConversation(visitor, customer, marker)
        await dispatched(chat, 'message.created')
        await sql`UPDATE conversations SET status='closed',resolved_at=now() WHERE id=${uuid}`
        await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
        const run = await waitForRun(chat, id, 'waiting')
        const kinds = await runEventKinds(run.id)
        const block = String(run.cursor.blockMessageId)

        await app.crash()
        await app.start(request, {
          pauseEvents: true,
          pauseReactions: true,
          pauseRatings: true,
          pauseWaits: true,
          pauseDispatch: true,
        })
        try {
          await fnOk(visitor, 'sendConversationMessageFn', {
            conversationId: chat,
            content: 'Bad',
            blockReply: { kind: 'csat', inReplyToMessageId: block, rating: 2 },
          })
        } finally {
          await app.crash()
        }
        await restoreLegacyRatingReply(chat, uuid)
        const late = recovery === 'after expiry'
        if (late) {
          const [answer] = await sql`SELECT created_at FROM conversation_messages
            WHERE conversation_id=${uuid} AND metadata#>>'{blockReply,kind}'='csat'`
          const cutoff = new Date(answer.created_at.getTime() - 1).toISOString()
          await sql`UPDATE workflow_runs SET cursor=jsonb_set(cursor,'{expiresAt}',to_jsonb(${cutoff}::text))
          WHERE id=${run.id} AND state='waiting'`
        }
        const stale = recovery === 'earlier close'
        // Keep the original event until a second workflow starts waiting.
        const paused =
          await sql`UPDATE job_queue j SET run_at=now()+interval '1 hour' FROM events e WHERE j.queue='event-dispatch'
        AND j.payload->>'eventId'=e.event_id AND e.entity_id=${chat} AND e.type='message.created'
        AND e.payload#>>'{message,blockReplyKind}'='csat' AND j.status='pending' AND j.attempts=0 RETURNING job_id`
        expect(paused).toHaveLength(1)
        const [held] = paused
        await app.start(request)
        if (watch) {
          await sql`UPDATE workflow_runs SET cursor=jsonb_set(cursor,'{expiresAt}',to_jsonb(now()-interval '1 minute'))
                  WHERE id=${run.id} AND state='waiting'`
          await runSweep(request, 'workflow-sweep')
          expect(await runsFor(chat, id)).toMatchObject([{ state: 'interrupted' }])
          if (stale) {
            for (const status of ['open', 'closed']) {
              await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status })
            }
            await pollFor('the new close to finish', async () => {
              const [r] =
                await sql`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
             AND payload#>>'{event,type}'='conversation.status_changed' AND payload#>>'{event,data,conversation,id}'=${chat}
             AND payload#>>'{event,data,newStatus}'='closed'`
              return r
            })
          }
          await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: watch })
        }
        const watcher = watch ? await waitForRun(chat, watch, 'waiting') : null
        if (watcher) expect(watcher.cursor.watchesRating).toBe(true)
        const before = watcher ? await runEventKinds(watcher.id) : kinds
        const sent =
          await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${held.job_id} AND status='pending'`
        expect(sent.count).toBe(1)
        await pollFor(
          'the held answer to be processed',
          async () => {
            const [job] =
              await sql`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
          AND payload#>>'{event,type}'='message.created'
          AND payload#>>'{event,data,message,conversationId}'=${chat}
          AND payload#>>'{event,data,message,blockReplyKind}'='csat'`
            return job
          },
          { timeoutMs: 20000 }
        )
        if (watcher && watch) {
          expect.soft((await conversationRow(chat)).csat_rating).toBe(stale ? null : 2)
          expect.soft((await conversationRow(chat)).priority).toBe(stale ? 'none' : 'urgent')
          expect
            .soft(await runEventKinds(watcher.id))
            .toEqual(stale ? before : [...before, 'block_engaged', 'completed'])
          expect(await runsFor(chat, watch)).toMatchObject([
            { id: watcher.id, state: stale ? 'waiting' : 'done' },
          ])
          return
        }
        expect
          .soft(await conversationRow(chat))
          .toMatchObject({ csat_rating: 2, status: 'closed', priority: late ? 'none' : 'urgent' })
        const expected = [...kinds, 'block_engaged', late ? 'rating_after_deadline' : 'completed']
        expect.soft(await runEventKinds(run.id)).toEqual(expected)
        expect(await runsFor(chat, id)).toMatchObject([
          { id: run.id, state: late ? 'interrupted' : 'done' },
        ])
        await dispatched(chat, 'conversation.csat_submitted')
        expect(await runEventKinds(run.id)).toEqual(expected)
      })
    } finally {
      await visitor.dispose()
      await admin.dispose()
    }
  })

for (const recovery of [
  'before expiry',
  'at expiry',
  'after expiry',
  'sweep first',
  'sweep during save',
] as const)
  test(`a crash after the in-chat answer preserves the score (${recovery})`, async ({
    marker,
    request,
    playwright,
    newTeammate,
  }) => {
    const customer = await seedPerson(marker, 'customer')
    const visitor = await apiAs(playwright, customer)
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const sql = supportDb()
    try {
      await withWorkflows([survey(marker, false)], async ([id]) => {
        const { id: chat, uuid } = await startPortalConversation(visitor, customer, marker)
        await dispatched(chat, 'message.created')
        await sql`UPDATE conversations SET status='closed',resolved_at=now() WHERE id=${uuid}`
        await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
        const run = await waitForRun(chat, id, 'waiting')
        const kinds = await runEventKinds(run.id)
        const block = String(run.cursor.blockMessageId)

        // Do not let either dispatch run before inspecting what committed.
        await app.crash()
        await app.start(request, {
          pauseEvents: true,
          pauseDispatch: true,
          pauseReactions: true,
          pauseRatings: true,
          pauseWaits: true,
        })
        // Line up a second writer behind the answer. It sees exactly what
        // committed with the message and holds off a separate score write.
        const gate = await sql.reserve()
        try {
          await gate`BEGIN`
          await gate`SET LOCAL lock_timeout='10s'`
          await gate`SET LOCAL idle_in_transaction_session_timeout='30s'`
          await gate`LOCK TABLE events IN SHARE MODE`
          const [first] = await gate`SELECT pg_backend_pid() AS pid`
          if (recovery === 'after expiry') {
            // The author foreign key waits after the insert has its timestamp.
            // Keep the score observably later than the message.
            await gate`SAVEPOINT hold_insert`
            await gate`SELECT 1 FROM principal WHERE id=(
              SELECT visitor_principal_id FROM conversations WHERE id=${uuid}
            ) FOR UPDATE`
          }
          const response = callFn(visitor, 'sendConversationMessageFn', {
            conversationId: chat,
            content: 'Bad',
            blockReply: { kind: 'csat', inReplyToMessageId: block, rating: 2 },
          }).catch(() => null)
          if (recovery === 'after expiry') {
            await pollFor('the answer insert to wait', async () => {
              const [row] =
                await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
                AND ${first.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%conversation_messages%'
                AND query_start < clock_timestamp()-interval '100 milliseconds'`
              return row
            })
            await gate`ROLLBACK TO hold_insert`
          }
          const writer = await pollFor('the answer to reach its outbox', async () => {
            const [waiter] =
              await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
            AND ${first.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%events%'`
            return waiter
          })
          if (recovery === 'sweep during save') {
            // The visitor holds the chat lock but the event is still pending.
            // Let the real timeout worker try to read this score now.
            const [wait] =
              await sql`UPDATE workflow_runs SET cursor=jsonb_set(cursor,'{expiresAt}',to_jsonb(now()+interval '1 minute'))
              WHERE id=${run.id} AND state='waiting' RETURNING cursor->>'expiresAt' AS deadline`
            const asOf = new Date(Date.parse(wait.deadline) + 1000)
            const sweep = runSweep(request, 'workflow-sweep', { asOf })
            try {
              const blocked = await pollFor(
                'the expiry sweep to lock the chat behind the answer writer',
                async () => {
                  const [row] =
                    await sql`SELECT query FROM pg_stat_activity WHERE datname=current_database()
                    AND ${writer.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%from%conversations%'`
                  return row
                },
                { timeoutMs: 5000 }
              )
              expect(blocked.query).toMatch(/for no key update/i)
            } finally {
              await gate`COMMIT`
              await Promise.all([sweep, response])
            }
            await app.crash()
            expect(await runsFor(chat, id)).toMatchObject([
              { id: run.id, state: 'waiting', cursor: { ratingOnFile: 2 } },
            ])
            expect(await runEventKinds(run.id)).toEqual([...kinds, 'block_engaged'])
            await app.start(request)
            await waitForRun(chat, id, 'done')
            await dispatched(chat, 'conversation.csat_submitted')
            await expect
              .poll(() => waitJobsOf(run.id))
              .toMatchObject([{ queue: 'workflow-rating', status: 'succeeded' }])
            await runSweep(request, 'workflow-sweep', { asOf })
            const scores = await sql`SELECT payload->'rating' AS rating FROM events
              WHERE entity_id=${chat} AND type='conversation.csat_submitted'`
            expect(scores).toEqual([{ rating: 2 }])
            expect(await conversationRow(chat)).toMatchObject({
              csat_rating: 2,
              priority: 'urgent',
              status: 'closed',
            })
            expect(await runEventKinds(run.id)).toEqual([...kinds, 'block_engaged', 'completed'])
            return
          }
          await sql.begin(async (tx) => {
            await tx`SET LOCAL lock_timeout='15s'`
            await tx`SET LOCAL idle_in_transaction_session_timeout='30s'`
            const [second] = await tx`SELECT pg_backend_pid() AS pid`
            const locked =
              tx`SELECT csat_rating,csat_submitted_at FROM conversations WHERE id=${uuid} FOR NO KEY UPDATE`.execute()
            await pollFor('the chat lock to queue behind the message', async () => {
              const [row] =
                await gate`SELECT 1 WHERE ${writer.pid}=ANY(pg_blocking_pids(${second.pid}))`
              return row
            })
            await gate`COMMIT`
            const [before] = await locked
            await app.crash()
            await response
            // See what another writer can observe at the very first commit.
            expect(before.csat_rating).toBe(2)
            expect(before.csat_submitted_at).toBeInstanceOf(Date)
            const saved = await tx`SELECT type FROM events WHERE entity_id=${chat} AND (
              type='conversation.csat_submitted' OR
              (type='message.created' AND payload#>>'{message,blockReplyKind}'='csat')) ORDER BY type`
            expect(saved.map((row) => row.type)).toEqual([
              'conversation.csat_submitted',
              'message.created',
            ])
            const notes =
              await tx`SELECT metadata#>>'{systemEvent,rating}' AS rating FROM conversation_messages
              WHERE conversation_id=${uuid} AND is_internal AND metadata#>>'{systemEvent,kind}'='csat_submitted'`
            expect(notes.map((row) => row.rating)).toEqual(['2'])
          })
        } finally {
          await gate`ROLLBACK`
          gate.release()
        }
        const recorded = await conversationRow(chat)
        expect(recorded.csat_rating).toBe(2)
        const replies = await sql`SELECT created_at FROM conversation_messages
            WHERE conversation_id=${uuid} AND metadata#>>'{blockReply,kind}'='csat'`
        expect(replies).toHaveLength(1)
        const late = recovery === 'after expiry'
        const answered = recorded.csat_submitted_at as Date
        expect(answered).toBeInstanceOf(Date)
        const deadline = answered.getTime() + (late ? -1 : recovery === 'at expiry' ? 0 : 1)
        // Even an earlier message can't make a late save eligible.
        if (late) expect(replies[0].created_at.getTime()).toBeLessThanOrEqual(deadline)
        const cutoff = new Date(deadline).toISOString()
        await sql`UPDATE workflow_runs SET cursor=jsonb_set(cursor,'{expiresAt}',to_jsonb(${cutoff}::text))
          WHERE id=${run.id} AND state='waiting'`
        const expire = () =>
          runSweep(request, 'workflow-sweep', { asOf: new Date(answered.getTime() + 60000) })
        if (recovery === 'sweep first') {
          await app.start(request, {
            pauseEvents: true,
            pauseDispatch: true,
            pauseWaits: true,
            pauseRatings: true,
            pauseReactions: true,
          })
          await expire()
          expect(await runEventKinds(run.id)).toEqual([...kinds, 'block_engaged'])
          await app.crash()
        }
        if (late) {
          // Force the message to arrive on its own. Its earlier timestamp
          // must not win, even when neither rating job has seen the score.
          const held = await sql`UPDATE job_queue j SET run_at=now()+interval '1 hour' FROM events e
            WHERE j.payload->>'eventId'=e.event_id AND e.entity_id=${chat} AND e.type='conversation.csat_submitted'
            AND j.queue IN ('event-dispatch', 'event-reactions') AND j.status='pending' AND j.attempts=0
            RETURNING j.queue`
          expect(held.map((j) => j.queue).sort()).toEqual(['event-dispatch', 'event-reactions'])
        }
        const queued =
          await sql`UPDATE job_queue j SET run_at=now() FROM events e WHERE j.queue='event-dispatch'
        AND j.payload->>'eventId'=e.event_id AND e.entity_id=${chat} AND e.type='message.created'
        AND e.payload#>>'{message,blockReplyKind}'='csat' AND j.status='pending' AND j.attempts=0`
        expect(queued.count).toBe(1)
        await app.start(request)
        await pollFor(
          'the held answer to be processed',
          async () => {
            const [job] =
              await sql`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
          AND payload#>>'{event,type}'='message.created'
          AND payload#>>'{event,data,message,conversationId}'=${chat}
          AND payload#>>'{event,data,message,blockReplyKind}'='csat'`
            return job
          },
          { timeoutMs: 20000 }
        )
        if (late) {
          expect(await runEventKinds(run.id)).toEqual(kinds)
          const released = await sql`UPDATE job_queue j SET run_at=now() FROM events e
            WHERE j.payload->>'eventId'=e.event_id AND e.entity_id=${chat} AND e.type='conversation.csat_submitted'
            AND j.queue IN ('event-dispatch', 'event-reactions') AND j.status='pending' AND j.attempts=0`
          expect(released.count).toBe(2)
        }
        await expire()
        await expect
          .poll(async () => (await runsFor(chat, id))[0].state)
          .toMatch(/^(done|interrupted)$/)
        expect.soft(await conversationRow(chat)).toMatchObject({
          csat_rating: 2,
          csat_submitted_at: answered,
          status: 'closed',
          priority: late ? 'none' : 'urgent',
        })
        const expected = [
          ...kinds,
          ...(late ? ['rating_after_deadline'] : ['block_engaged', 'completed']),
        ]
        expect.soft(await runEventKinds(run.id)).toEqual(expected)
        expect(await runsFor(chat, id)).toMatchObject([
          { id: run.id, state: late ? 'interrupted' : 'done' },
        ])
        await expire()
        expect.soft(await runEventKinds(run.id)).toEqual(expected)
        await dispatched(chat, 'conversation.csat_submitted')
        const published = await sql`SELECT event_id FROM events WHERE entity_id=${chat}
          AND type='conversation.csat_submitted'`
        expect(published).toHaveLength(1)
        const notes = await sql`SELECT id FROM conversation_messages WHERE conversation_id=${uuid}
          AND is_internal AND metadata#>>'{systemEvent,kind}'='csat_submitted'`
        expect(notes).toHaveLength(1)
      })
    } finally {
      await visitor.dispose()
      await admin.dispose()
    }
  })

// A failed write must also leave a way to retry on the visitor's screen.
test('the widget accepts one rating after its first send fails', async ({
  page,
  playwright,
  marker,
  newTeammate,
}) => {
  const sql = supportDb()
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  try {
    await withWorkflows([survey(marker, false)], async ([id]) => {
      const chat = await widgetStartConversation(page, marker)
      const uuid = toUuid(chat as ConversationId)
      await dispatched(chat, 'message.created')
      await sql`UPDATE conversations SET status='closed',resolved_at=now() WHERE id=${uuid}`
      await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
      const run = await waitForRun(chat, id, 'waiting')
      const face = page.getByRole('button', { name: 'Bad', exact: true })
      await expect(face).toBeVisible({ timeout: 20000 })
      await sql.begin(async (tx) => {
        await tx`SET LOCAL idle_in_transaction_session_timeout='45s'`
        await tx`LOCK TABLE events IN SHARE MODE`
        const [gate] = await tx`SELECT pg_backend_pid() AS pid`
        await face.click()
        await pollFor(
          'the failed rating send',
          async () => {
            const [stopped] = await sql`SELECT pg_cancel_backend(pid) AS ok FROM pg_stat_activity
            WHERE datname=current_database() AND ${gate.pid}=ANY(pg_blocking_pids(pid))
            AND query ILIKE '%insert%events%'`
            return stopped?.ok || undefined
          },
          { timeoutMs: 20000 }
        )
      })
      await expect(face).toBeEnabled({ timeout: 15000 })
      expect((await conversationRow(chat)).csat_rating).toBeNull()
      expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'waiting' }])
      expect(
        await sql`SELECT id FROM conversation_messages WHERE conversation_id=${uuid}
        AND metadata#>>'{blockReply,kind}'='csat'`
      ).toHaveLength(0)
      await face.click()
      await expect(page.getByText('Anything we could improve?')).toBeVisible({ timeout: 15000 })
      await waitForRun(chat, id, 'done')
      await dispatched(chat, 'conversation.csat_submitted')
      expect((await conversationRow(chat)).csat_rating).toBe(2)
      expect(
        await sql`SELECT id FROM conversation_messages WHERE conversation_id=${uuid}
        AND metadata#>>'{blockReply,kind}'='csat'`
      ).toHaveLength(1)
      expect(
        await sql`SELECT id FROM events WHERE entity_id=${chat} AND type='conversation.csat_submitted'`
      ).toHaveLength(1)
    })
  } finally {
    await admin.dispose()
  }
})
