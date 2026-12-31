/**
 * Run only with playwright.workflow-recovery.config.ts. The test worker owns
 * the server for this database. Faults target its own jobs and runs. The
 * visitor send tests briefly gate outbox writes in this disposable database.
 * A fresh process has to recover using PostgreSQL.
 */
import type { APIRequestContext, Response } from '@playwright/test'
import { fromUuid, toUuid } from '@quackback/ids'
import {
  conversationRow,
  conversationWithMessage,
  doc,
  fireWaitJobsNow,
  markerChain,
  messagesOf,
  runEventKinds,
  runsFor,
  setWorkflowStatus,
  waitForRun,
  waitJobsOf,
  widgetStartConversation,
  widgetSend,
  withWorkflows,
  type Graph,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { runSweep } from '../../support/sweeps'
import {
  apiAs,
  callFn,
  createSlaPolicy,
  fnOk,
  seedPerson,
  slaEventsFor,
  slaStampOf,
  startPortalConversation,
} from '../../support/sla-csat'
import { crashAfterSkippedRating, loseTimelineWrite } from '../../support/timeline-write'
import { sink } from '../../support/webhook-sink-client'

const app = new RecoveryApp()
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

function reply(id: string, text: string) {
  return { id, type: 'message', body: doc(text) }
}

function timer(id: string) {
  return { id, type: 'wait', seconds: 3600 }
}

function workflow(marker: string, graph: Graph): WorkflowSpec {
  return {
    name: marker,
    class: 'customer_facing',
    triggerType: 'message.created',
    live: true,
    graph,
  }
}

async function parkedAt(conversation: string, workflowId: string, seq = 1) {
  return pollFor(
    `timer ${seq} of ${workflowId} to park and enqueue`,
    async () => {
      const [run] = await runsFor(conversation, workflowId)
      if (run?.state !== 'waiting' || run.cursor.waitSeq !== seq) return null
      const job = (await waitJobsOf(run.id)).find((j) => j.payload.waitSeq === seq)
      return job?.status === 'pending' ? run : null
    },
    { timeoutMs: 20_000 }
  )
}

async function transcript(conversation: string) {
  return (await messagesOf(conversation)).filter((m) => !m.is_internal).map((m) => m.content)
}

async function expectCompletedOnce(conversation: string, workflowId: string, runId: string) {
  await waitForRun(conversation, workflowId, 'done')
  await expect.poll(() => runEventKinds(runId)).toContain('completed')
  expect((await runEventKinds(runId)).filter((k) => k === 'completed')).toHaveLength(1)
  expect(await runsFor(conversation, workflowId)).toMatchObject([{ id: runId, state: 'done' }])
}

test('two restarts preserve the original graph and both timer positions', async ({
  page,
  marker,
  request,
}) => {
  const opening = `Please check ${marker}`
  const graph = markerChain(marker, [
    reply('one', 'Received'),
    timer('first'),
    reply('two', 'Still checking'),
    timer('second'),
    reply('three', 'Resolved'),
  ])
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const conversation = await widgetStartConversation(page, opening)
    const parked = await parkedAt(conversation, id)
    expect(parked.cursor).toMatchObject({ waitKind: 'timer', resumeNodeId: 'two' })

    await visitorDispatch(conversation)
    await app.crash()
    // Simulate editing away the rest of the graph while this run is parked.
    const replacement = markerChain(marker, [reply('new', 'Replacement')])
    const changed =
      await supportDb()`UPDATE workflows SET graph = ${JSON.stringify(replacement)}::jsonb
      WHERE id = ${parked.workflow_id} RETURNING id`
    expect(changed).toHaveLength(1)
    expect(await fireWaitJobsNow(parked.id)).toBe(1)
    await app.start(request)

    const next = await parkedAt(conversation, id, 2)
    expect(next.id).toBe(parked.id)
    expect(next.cursor).toMatchObject({ waitKind: 'timer', resumeNodeId: 'three' })
    expect(await transcript(conversation)).toEqual([opening, 'Received', 'Still checking'])
    await expect
      .poll(() => waitJobsOf(parked.id))
      .toMatchObject([{ status: 'succeeded' }, { status: 'pending' }])

    await app.crash()
    expect(await fireWaitJobsNow(parked.id)).toBe(1)
    await app.start(request)
    await expectCompletedOnce(conversation, id, parked.id)
    expect(await transcript(conversation)).toEqual([
      opening,
      'Received',
      'Still checking',
      'Resolved',
    ])
    const run = fromUuid('workflow_run', parked.id)
    await expect
      .poll(() => waitJobsOf(parked.id))
      .toMatchObject([
        { dedupe_key: `workflow-wait:${run}:1`, status: 'succeeded' },
        { dedupe_key: `workflow-wait:${run}:2`, status: 'succeeded' },
      ])
  })
})

async function waitForJob(jobId: string, status = 'succeeded') {
  return pollFor(
    `${jobId} to be ${status}`,
    async () => {
      const [row] =
        await supportDb()`SELECT status, attempts, lease_token FROM job_queue WHERE job_id = ${jobId}`
      return row?.status === status ? row : null
    },
    { timeoutMs: 15_000 }
  )
}

async function visitorDispatch(conversation: string, n = 1) {
  return pollFor('visitor dispatch to finish', async () => {
    const [row] = await supportDb()`SELECT job_id FROM job_queue
      WHERE queue = 'workflow-dispatch' AND status = 'succeeded'
        AND payload->'event'->'data'->'message'->>'conversationId' = ${conversation}
        AND payload->'event'->'data'->'message'->>'senderType' = 'visitor'
      ORDER BY created_at, id OFFSET ${n - 1} LIMIT 1`
    return row?.job_id as string | undefined
  })
}

async function injectTimer(runUuid: string, waitSeq?: number) {
  const runId = fromUuid('workflow_run', runUuid)
  const job = `e2e-${runId}-${waitSeq ?? 'legacy'}`
  const sql = supportDb()
  await sql`INSERT INTO job_queue (job_id, queue, dedupe_key, payload, status, run_at, max_attempts)
    VALUES (${job}, 'workflow-wait', ${job}, ${sql.json({ runId, waitSeq })}, 'pending', now(), 1)`
  await waitForJob(job)
}

test('a path back across a wait cannot repeat an earlier reply after a restart', async ({
  page,
  marker,
  request,
}) => {
  const graph = markerChain(marker, [
    reply('receipt', 'We have your request'),
    timer('check'),
    reply('update', 'Still checking'),
  ])
  // The save schema permits a path back to an earlier step. It must have
  // the same stop-on-revisit behavior across a wait as in a single walk.
  graph.edges.push({ from: 'update', to: 'receipt' })
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const conversation = await widgetStartConversation(page, marker)
    const parked = await parkedAt(conversation, id)
    await visitorDispatch(conversation)
    await app.crash()
    expect(await fireWaitJobsNow(parked.id)).toBe(1)
    await app.start(request)
    await expect
      .poll(async () => (await waitJobsOf(parked.id))[0]?.status, { timeout: 15_000 })
      .toBe('succeeded')
    expect(await transcript(conversation)).toEqual([
      marker,
      'We have your request',
      'Still checking',
    ])
    expect(await waitJobsOf(parked.id)).toHaveLength(1)
    await expectCompletedOnce(conversation, id, parked.id)
    expect(await runEventKinds(parked.id)).toContain('cycle_stopped')
  })
})

test('a timer after a button answer cannot ask the same question again', async ({
  page,
  marker,
  request,
}) => {
  const graph = markerChain(
    marker,
    [
      {
        id: 'question',
        type: 'reply_buttons',
        body: doc('What needs checking?'),
        options: [
          { key: 'invoice', label: 'Invoice' },
          { key: 'card', label: 'Card' },
        ],
        allowTyping: false,
      },
      timer('delay'),
      reply('update', 'Checking your invoice'),
    ],
    [
      { from: 'question', to: 'delay', branch: 'invoice' },
      { from: 'delay', to: 'update' },
      { from: 'update', to: 'question' },
    ]
  )
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const conversation = await widgetStartConversation(page, marker)
    await page.getByRole('button', { name: 'Invoice', exact: true }).click()
    const run = await parkedAt(conversation, id, 2)
    await visitorDispatch(conversation, 2)
    await app.crash()
    expect(await fireWaitJobsNow(run.id)).toBe(1)
    await app.start(request)
    await expect
      .poll(async () => (await waitJobsOf(run.id))[0]?.status, { timeout: 15_000 })
      .toBe('succeeded')
    expect(await transcript(conversation)).toEqual([
      marker,
      'What needs checking?\n[Invoice] [Card]',
      'Invoice',
      'Checking your invoice',
    ])
    await expectCompletedOnce(conversation, id, run.id)
  })
})

test('a legacy timer cannot release a later sequenced wait', async ({ page, marker }) => {
  const graph = markerChain(marker, [timer('first'), timer('second'), reply('resolved', 'Ready')])
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const conversation = await widgetStartConversation(page, marker)
    const run = await parkedAt(conversation, id)
    expect(await fireWaitJobsNow(run.id)).toBe(1)
    await parkedAt(conversation, id, 2)
    await injectTimer(run.id, 1)
    await injectTimer(run.id)
    expect(await runsFor(conversation, id)).toMatchObject([
      { id: run.id, state: 'waiting', cursor: { waitSeq: 2 } },
    ])
    expect(await transcript(conversation)).toEqual([marker])
    expect(await fireWaitJobsNow(run.id)).toBe(1)
    await expectCompletedOnce(conversation, id, run.id)
  })
})

for (const phase of ['loading the workflow', 'claiming the timer'] as const) {
  test(`a worker killed while ${phase} leaves the timer available for retry`, async ({
    page,
    marker,
    request,
  }) => {
    const graph = markerChain(marker, [timer('first'), reply('receipt', 'Processed')])
    await withWorkflows([workflow(marker, graph)], async ([id]) => {
      const conversation = await widgetStartConversation(page, marker)
      const run = await parkedAt(conversation, id)
      await visitorDispatch(conversation)
      const sql = supportDb()
      const [job] = await sql`SELECT job_id FROM job_queue WHERE queue = 'workflow-wait'
        AND payload->>'runId' = ${fromUuid('workflow_run', run.id)}`

      // Block the actual query on this isolated database. Waiting for the
      // job lease alone can kill the app before it has reached the query.
      const gate = await sql.reserve()
      try {
        await gate`BEGIN`
        await gate`SET LOCAL lock_timeout = '8s'`
        await gate`SET LOCAL idle_in_transaction_session_timeout = '30s'`
        const [lock] = await gate`SELECT pg_backend_pid() AS pid`
        if (phase === 'loading the workflow') {
          // A row lock would still allow the worker to read the workflow.
          await gate`LOCK TABLE workflows IN ACCESS EXCLUSIVE MODE`
        } else {
          await gate`SELECT id FROM workflow_runs WHERE id = ${run.id} FOR UPDATE`
        }
        expect(await fireWaitJobsNow(run.id)).toBe(1)
        const claim = await waitForJob(job.job_id, 'running')
        const query = phase === 'loading the workflow' ? '%workflows%' : '%workflow_runs%'
        await pollFor('the worker to block while ' + phase, async () => {
          const [blocked] = await sql`SELECT pid FROM pg_stat_activity
            WHERE datname = current_database() AND ${lock.pid} = ANY(pg_blocking_pids(pid))
              AND query ILIKE ${query}`
          return blocked
        })
        await app.crash()
        await gate`COMMIT`
        const expired = await sql`UPDATE job_queue SET locked_until = now() - interval '1 minute'
          WHERE job_id = ${job.job_id} AND lease_token = ${claim.lease_token} RETURNING id`
        expect(expired).toHaveLength(1)
      } finally {
        await gate`ROLLBACK`
        gate.release()
      }

      await app.start(request)
      expect((await waitForJob(job.job_id)).attempts).toBe(2)
      expect(await runsFor(conversation, id)).toMatchObject([{ id: run.id, state: 'done' }])
      await expectCompletedOnce(conversation, id, run.id)
      expect(await transcript(conversation)).toEqual([marker, 'Processed'])
    })
  })
}

test('the lease reaper retries a killed worker after the timer commits but before acknowledgement', async ({
  page,
  marker,
  request,
}) => {
  const graph = markerChain(marker, [timer('first'), reply('receipt', 'Processed')])
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const conversation = await widgetStartConversation(page, marker)
    const run = await parkedAt(conversation, id)
    await visitorDispatch(conversation)
    const sql = supportDb()
    const [job] = await sql`SELECT job_id FROM job_queue WHERE queue = 'workflow-wait'
      AND payload->>'runId' = ${fromUuid('workflow_run', run.id)}`

    // Hold the run so the worker can claim the job but cannot finish it.
    // Then hold just the acknowledgement until we have killed the worker.
    const gate = await sql.reserve()
    try {
      await gate`BEGIN`
      await gate`SELECT id FROM workflow_runs WHERE id = ${run.id} FOR UPDATE`
      expect(await fireWaitJobsNow(run.id)).toBe(1)
      const claim = await waitForJob(job.job_id, 'running')
      expect(claim.attempts).toBe(1)
      await sql.begin(async (tx) => {
        // Rotate the token so a completion already in PostgreSQL when the
        // process dies cannot commit after the row lock is released.
        const expired = await tx`UPDATE job_queue SET lease_token = gen_random_uuid(),
          locked_until = now() - interval '1 minute'
          WHERE job_id = ${job.job_id} AND lease_token = ${claim.lease_token} RETURNING id`
        expect(expired).toHaveLength(1)
        await gate`COMMIT`
        await pollFor('the action to commit', async () => {
          const [done] =
            await gate`SELECT id FROM workflow_runs WHERE id = ${run.id} AND state = 'done'`
          return done
        })
        await app.crash()
      })
    } finally {
      await gate`ROLLBACK`
      gate.release()
    }
    expect(await transcript(conversation)).toEqual([marker, 'Processed'])
    await app.start(request)
    expect((await waitForJob(job.job_id)).attempts).toBe(2)
    await expectCompletedOnce(conversation, id, run.id)
    expect(await transcript(conversation)).toEqual([marker, 'Processed'])
  })
})

test('a visitor can answer after a restart and only the selected path reaches the shared step', async ({
  page,
  marker,
  request,
}) => {
  const graph = markerChain(
    marker,
    [
      {
        id: 'ask',
        type: 'reply_buttons',
        body: doc('Which department?'),
        options: [
          { key: 'tech', label: 'Technical' },
          { key: 'bills', label: 'Billing' },
        ],
        allowTyping: false,
      },
      reply('tech', 'Technical support'),
      reply('bills', 'Billing support'),
      reply('common', 'What happened?'),
    ],
    [
      { from: 'ask', to: 'tech', branch: 'tech' },
      { from: 'ask', to: 'bills', branch: 'bills' },
      { from: 'tech', to: 'common' },
      { from: 'bills', to: 'common' },
    ]
  )
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const conversation = await widgetStartConversation(page, marker)
    const run = await waitForRun(conversation, id, 'waiting')
    expect(run.cursor).toMatchObject({ waitSeq: 1, waitKind: 'input' })
    expect(await waitJobsOf(run.id)).toEqual([])
    await expect(page.getByRole('button', { name: 'Billing', exact: true })).toBeVisible()
    await visitorDispatch(conversation)
    await app.crash()
    await app.start(request)
    await runSweep(request, 'workflow-sweep')
    expect(await waitJobsOf(run.id)).toEqual([])
    // Even an incorrectly delivered timer for the current sequence cannot answer a question.
    await injectTimer(run.id, 1)
    expect(await runsFor(conversation, id)).toMatchObject([
      { id: run.id, state: 'waiting', cursor: run.cursor },
    ])
    await page.getByRole('button', { name: 'Billing', exact: true }).click()
    await expectCompletedOnce(conversation, id, run.id)
    expect(await transcript(conversation)).toEqual([
      marker,
      'Which department?\n[Technical] [Billing]',
      'Billing',
      'Billing support',
      'What happened?',
    ])
  })
})

test('a paused workflow stays stopped when its timer fires after restart', async ({
  page,
  marker,
  request,
}) => {
  const graph = markerChain(marker, [timer('first'), reply('nudge', 'Still there?')])
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const conversation = await widgetStartConversation(page, marker)
    const run = await parkedAt(conversation, id)
    await visitorDispatch(conversation)
    await app.crash()
    setWorkflowStatus(id, 'paused')
    expect(await fireWaitJobsNow(run.id)).toBe(1)
    await app.start(request)
    await waitForRun(conversation, id, 'interrupted', 15_000)
    await expect.poll(() => waitJobsOf(run.id)).toMatchObject([{ status: 'succeeded' }])
    expect(await transcript(conversation)).toEqual([marker])
  })
})

test('a customer reply after restart cancels the nudge even when the old job arrives', async ({
  page,
  marker,
  request,
}) => {
  const graph = markerChain(marker, [timer('first'), reply('nudge', 'Still there?')])
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const conversation = await widgetStartConversation(page, marker)
    const run = await parkedAt(conversation, id)
    await visitorDispatch(conversation)
    await app.crash()
    await app.start(request)
    const answer = 'All sorted ' + run.id
    await widgetSend(page, answer)
    await waitForRun(conversation, id, 'interrupted', 15_000)
    expect(await fireWaitJobsNow(run.id)).toBe(1)
    await expect.poll(() => waitJobsOf(run.id)).toMatchObject([{ status: 'succeeded' }])
    expect(await transcript(conversation)).toEqual([marker, answer])
    expect(await runsFor(conversation, id)).toMatchObject([{ id: run.id, state: 'interrupted' }])
  })
})

test('concurrent deliveries of one timer can only advance the run once', async ({
  page,
  marker,
}) => {
  const graph = markerChain(marker, [
    timer('one'),
    reply('message', 'Ready'),
    timer('two'),
    reply('last', 'Done'),
  ])
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const conversation = await widgetStartConversation(page, marker)
    const run = await parkedAt(conversation, id)
    const [job] = await waitJobsOf(run.id)
    await supportDb().begin(async (tx) => {
      await tx`INSERT INTO job_queue (job_id, queue, payload, run_at, max_attempts)
        SELECT job_id || '-' || n, queue, payload, now(), 1 FROM job_queue CROSS JOIN generate_series(1,3) n
        WHERE queue = 'workflow-wait' AND dedupe_key = ${job.dedupe_key}`
      await tx`UPDATE job_queue SET run_at = now() WHERE queue = 'workflow-wait' AND dedupe_key = ${job.dedupe_key}`
    })
    await parkedAt(conversation, id, 2)
    await expect
      .poll(
        async () =>
          (await waitJobsOf(run.id)).filter(
            (j) => j.payload.waitSeq === 1 && j.status === 'succeeded'
          ).length
      )
      .toBe(4)
    expect(await transcript(conversation)).toEqual([marker, 'Ready'])
    expect(await fireWaitJobsNow(run.id)).toBe(1)
    await expectCompletedOnce(conversation, id, run.id)
    expect(await transcript(conversation)).toEqual([marker, 'Ready', 'Done'])
  })
})

test('pre-sequence jobs still resume pre-sequence timers', async ({ page, marker }) => {
  const graph = markerChain(marker, [timer('first'), reply('receipt', 'Received')])
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const conversation = await widgetStartConversation(page, marker)
    const run = await parkedAt(conversation, id)
    const sql = supportDb()
    const runId = fromUuid('workflow_run', run.id)
    await sql`UPDATE workflow_runs SET cursor = cursor - 'waitKind' - 'waitSeq' - 'waitStartedAt'
      WHERE id = ${run.id}`
    await sql`UPDATE job_queue SET payload = payload - 'waitSeq',
      dedupe_key = ${`workflow-wait:${runId}`}, run_at = now()
      WHERE queue = 'workflow-wait' AND payload->>'runId' = ${runId}`
    await expectCompletedOnce(conversation, id, run.id)
    expect(await transcript(conversation)).toEqual([marker, 'Received'])
  })
})

for (const loss of ['missing', 'failed', 'succeeded'] as const) {
  test(`the sweep replaces a ${loss} timer once and preserves the next wait`, async ({
    page,
    request,
    marker,
  }) => {
    const graph = markerChain(marker, [
      reply('receipt', 'Request received'),
      timer('first'),
      reply('one', 'First follow-up'),
      timer('second'),
      reply('two', 'Second follow-up'),
    ])
    // A repaired timer must still remember the steps taken before the lost job.
    graph.edges.push({ from: 'two', to: 'receipt' })
    await withWorkflows([workflow(marker, graph)], async ([id]) => {
      const conversation = await widgetStartConversation(page, marker)
      const run = await parkedAt(conversation, id)
      const [original] = await waitJobsOf(run.id)
      await visitorDispatch(conversation)
      await app.crash()
      const sql = supportDb()
      const lost =
        loss === 'missing'
          ? await sql`DELETE FROM job_queue WHERE queue = 'workflow-wait' AND dedupe_key = ${original.dedupe_key} RETURNING id`
          : await sql`UPDATE job_queue SET status = ${loss}, finished_at = now(), attempts = max_attempts
          WHERE queue = 'workflow-wait' AND dedupe_key = ${original.dedupe_key} RETURNING id`
      expect(lost).toHaveLength(1)
      await sql`UPDATE workflow_runs SET cursor = jsonb_set(cursor, '{waitStartedAt}', to_jsonb(now() - interval '2 hours'))
        WHERE id = ${run.id}`
      await app.start(request)
      await runSweep(request, 'workflow-sweep')
      const next = await parkedAt(conversation, id, 2)
      await runSweep(request, 'workflow-sweep')
      expect(next.cursor).toMatchObject({
        waitKind: 'timer',
        resumeNodeId: 'two',
        waitSeconds: 3600,
      })
      expect((await runEventKinds(run.id)).filter((k) => k === 'swept_rescheduled')).toHaveLength(1)
      await expect
        .poll(() => waitJobsOf(run.id))
        .toMatchObject([
          { status: 'succeeded', dedupe_key: original.dedupe_key },
          { status: 'pending', payload: { waitSeq: 2 } },
        ])
      expect(await transcript(conversation)).toEqual([
        marker,
        'Request received',
        'First follow-up',
      ])
      expect(await fireWaitJobsNow(run.id)).toBe(1)
      await expectCompletedOnce(conversation, id, run.id)
      expect(await transcript(conversation)).toEqual([
        marker,
        'Request received',
        'First follow-up',
        'Second follow-up',
      ])
    })
  })
}

// Redeliver the same timer after the worker died between actions. An
// already committed message must survive both the retry and a later sweep.
async function recoverStalledTimer(request: APIRequestContext, dedupeKey: string) {
  const sql = supportDb()
  const expired = await sql`UPDATE job_queue SET locked_until = now() - interval '1 minute'
    WHERE queue = 'workflow-wait' AND dedupe_key = ${dedupeKey} AND status = 'running' RETURNING job_id`
  expect(expired).toHaveLength(1)
  await app.start(request)
  expect((await waitForJob(expired[0].job_id)).attempts).toBe(2)
  await runSweep(request, 'workflow-sweep')
}

test('a crash between actions finishes the remaining steps without replaying the visible reply', async ({
  page,
  marker,
  request,
}) => {
  const sql = supportDb()
  const [tag] =
    await sql`INSERT INTO conversation_tags (id, name) VALUES (gen_random_uuid(), ${marker}) RETURNING id`
  try {
    const graph = markerChain(marker, [
      timer('first'),
      reply('one', 'Received'),
      {
        id: 'tag',
        type: 'action',
        action: { type: 'add_tag', tagId: fromUuid('conversation_tag', tag.id) },
      },
      reply('two', 'Tagged'),
    ])
    await withWorkflows([workflow(marker, graph)], async ([id]) => {
      const conversation = await widgetStartConversation(page, marker)
      const run = await parkedAt(conversation, id)
      await visitorDispatch(conversation)
      const [job] = await waitJobsOf(run.id)
      // The tag's foreign key check cannot pass this lock. Kill the app after
      // its first message commits and before the next action can finish.
      await sql.begin(async (tx) => {
        await tx`SELECT id FROM conversation_tags WHERE id = ${tag.id} FOR UPDATE`
        expect(await fireWaitJobsNow(run.id)).toBe(1)
        await expect
          .poll(() => transcript(conversation), { timeout: 15_000 })
          .toEqual([marker, 'Received'])
        await app.crash()
      })
      await recoverStalledTimer(request, job.dedupe_key)
      await expectCompletedOnce(conversation, id, run.id)
      expect(await transcript(conversation)).toEqual([marker, 'Received', 'Tagged'])
      const applied = await sql`SELECT conversation_id FROM conversation_tag_assignments
        WHERE conversation_id = ${toUuid(conversation as `conversation_${string}`)} AND conversation_tag_id = ${tag.id}`
      expect(applied).toHaveLength(1)
    })
  } finally {
    await sql`DELETE FROM conversation_tags WHERE id = ${tag.id}`
  }
})

/** Reconstruct the persisted state of a lost acknowledgement. The worker has
 * executed the job but died before recording success. Only while stopped. */
async function loseAcknowledgement(jobId: string) {
  const updated = await supportDb()`UPDATE job_queue
    SET status = 'running', lease_token = gen_random_uuid(),
        locked_until = now() - interval '1 minute', finished_at = NULL
    WHERE job_id = ${jobId} AND status = 'succeeded' AND attempts = 1
    RETURNING job_id`
  expect(updated).toHaveLength(1)
}

function bookingWorkflow(marker: string) {
  return workflow(
    marker,
    markerChain(marker, [
      timer('delay'),
      { id: 'notify', type: 'action', action: { type: 'send_webhook', url: sink.url(marker) } },
      reply('confirmed', 'Your booking is confirmed'),
    ])
  )
}

test('the Continue failure policy checkpoints a rejected webhook before the next message', async ({
  page,
  marker,
  request,
}) => {
  const graph = markerChain(marker, [
    timer('delay'),
    { id: 'audit', type: 'action', action: { type: 'send_webhook', url: sink.url(marker) } },
    reply('notice', 'A teammate will follow up.'),
  ])
  const rule = { ...workflow(marker, graph), triggerSettings: { onActionFailure: 'continue' } }
  await sink.respondWith(marker, 503)
  try {
    await withWorkflows([rule], async ([id]) => {
      const conversation = await widgetStartConversation(page, marker)
      const run = await parkedAt(conversation, id)
      await visitorDispatch(conversation)
      const [job] = await waitJobsOf(run.id)
      await supportDb().begin(async (tx) => {
        // Hold the message transaction until the failed action is durable.
        await tx`SELECT id FROM conversations WHERE id =
          ${toUuid(conversation as `conversation_${string}`)} FOR NO KEY UPDATE`
        expect(await fireWaitJobsNow(run.id)).toBe(1)
        await expect
          .poll(() => runEventKinds(run.id), { timeout: 15_000 })
          .toContain('action_failed:send_webhook')
        expect(await transcript(conversation)).toEqual([marker])
        await app.crash()
      })
      await recoverStalledTimer(request, job.dedupe_key)
      await expectCompletedOnce(conversation, id, run.id)
      expect(await transcript(conversation)).toEqual([marker, 'A teammate will follow up.'])
      expect(await sink.deliveries(marker)).toMatchObject([{ status: 503 }])
      expect((await runEventKinds(run.id)).filter((k) => k.startsWith('action_failed:'))).toEqual([
        'action_failed:send_webhook',
      ])
    })
  } finally {
    await sink.respondWith(marker, null)
  }
})

test('a crash while waiting for a webhook response leaves the booking unconfirmed', async ({
  page,
  marker,
  request,
}) => {
  await sink.respondWith(marker, 'hold')
  try {
    await withWorkflows([bookingWorkflow(marker)], async ([id]) => {
      const conversation = await widgetStartConversation(page, marker)
      const run = await parkedAt(conversation, id)
      await visitorDispatch(conversation)
      const [job] = await waitJobsOf(run.id)
      expect(await fireWaitJobsNow(run.id)).toBe(1)

      // The receiver has the full request, but the worker has no answer.
      const [delivery] = await sink.waitForDeliveries(marker)
      await app.crash()
      expect(delivery.status).toBeNull()
      await sink.respondWith(marker, null)
      await recoverStalledTimer(request, job.dedupe_key)
      expect(await runsFor(conversation, id)).toMatchObject([{ id: run.id, state: 'interrupted' }])
      expect(await runEventKinds(run.id)).toContain('action_outcome_unknown:send_webhook')
      expect(await sink.deliveries(marker)).toHaveLength(1)
      expect(await transcript(conversation)).toEqual([marker])
    })
  } finally {
    await sink.respondWith(marker, null)
  }
})

test('a webhook in flight on the last attempt stays unconfirmed after cleanup', async ({
  page,
  marker,
  request,
}) => {
  const sql = supportDb()
  await sink.respondWith(marker, 'hold')
  try {
    await withWorkflows([bookingWorkflow(marker)], async ([id]) => {
      const conversation = await widgetStartConversation(page, marker)
      const run = await parkedAt(conversation, id)
      await visitorDispatch(conversation)
      const [job] = await waitJobsOf(run.id)
      const expire = async (attempt: number) => {
        const [row] = await sql`UPDATE job_queue SET locked_until = now() - interval '1 minute'
          WHERE queue = 'workflow-wait' AND dedupe_key = ${job.dedupe_key} AND status = 'running'
            AND attempts = ${attempt} RETURNING job_id`
        expect(row).toBeTruthy()
        return row.job_id as string
      }
      // Exhaust the first two leases before the worker can leave the wait.
      // Keep the real attempt limit and let the reaper make each retry.
      for (const attempt of [1, 2]) {
        const gate = await sql.reserve()
        try {
          await gate`BEGIN`
          await gate`SET LOCAL idle_in_transaction_session_timeout='45s'`
          const [lock] =
            await gate`SELECT pg_backend_pid() AS pid FROM workflow_runs WHERE id = ${run.id} FOR UPDATE`
          if (attempt === 1) expect(await fireWaitJobsNow(run.id)).toBe(1)
          else await app.start(request)
          await pollFor(
            'worker blocked taking the wait',
            async () => {
              const [row] =
                await sql`SELECT pid FROM pg_stat_activity WHERE datname = current_database()
                  AND ${lock.pid} = ANY(pg_blocking_pids(pid)) AND query ILIKE '%workflow_runs%'`
              return row
            },
            { timeoutMs: 20_000 }
          )
          await app.crash()
          await expire(attempt)
        } finally {
          await gate`ROLLBACK`
          gate.release()
        }
        expect(await sink.deliveries(marker)).toHaveLength(0)
      }

      // The third worker dies after the remote side receives the request.
      await app.start(request)
      const [delivery] = await sink.waitForDeliveries(marker)
      await app.crash()
      expect(delivery.status).toBeNull()
      await sink.respondWith(marker, 200)
      const jobId = await expire(3)
      await app.start(request)
      expect((await waitForJob(jobId, 'failed')).attempts).toBe(3)
      const asOf = new Date(Date.now() + 2 * 60 * 60_000)
      await runSweep(request, 'workflow-sweep', { asOf })
      await runSweep(request, 'workflow-sweep', { asOf })
      expect(await runsFor(conversation, id)).toMatchObject([{ id: run.id, state: 'interrupted' }])
      expect(await transcript(conversation)).toEqual([marker])
      expect(await sink.deliveries(marker)).toHaveLength(1)
      const events = await runEventKinds(run.id)
      expect(events.filter((k) => k === 'swept_stale')).toHaveLength(1)
      expect(events.filter((k) => k === 'action_outcome_unknown:send_webhook')).toHaveLength(1)
    })
  } finally {
    await sink.respondWith(marker, null)
  }
})

for (const status of [200, 503]) {
  test(`a webhook returning ${status} after a timer is not sent again on job redelivery`, async ({
    page,
    marker,
    request,
  }) => {
    await sink.respondWith(marker, status)
    try {
      await withWorkflows([bookingWorkflow(marker)], async ([id]) => {
        const conversation = await widgetStartConversation(page, marker)
        const run = await parkedAt(conversation, id)
        await visitorDispatch(conversation)
        const runId = fromUuid('workflow_run', run.id)
        const [job] = await supportDb()`SELECT job_id FROM job_queue WHERE queue = 'workflow-wait'
          AND payload->>'runId' = ${runId}`
        expect(await fireWaitJobsNow(run.id)).toBe(1)
        await waitForJob(job.job_id)
        const [delivery] = await sink.waitForDeliveries(marker)
        expect(delivery.status).toBe(status)
        expect(delivery.headers['idempotency-key']).toBe(`workflow:${runId}:notify`)

        // The receiver is healthy again when the lease expires. A second call
        // could repeat a booking even if the first response was an error.
        await app.crash()
        await sink.respondWith(marker, null)
        await loseAcknowledgement(job.job_id)
        await app.start(request)
        expect((await waitForJob(job.job_id)).attempts).toBe(2)
        expect(await sink.deliveries(marker)).toHaveLength(1)

        if (status === 200) {
          await expectCompletedOnce(conversation, id, run.id)
          expect(await transcript(conversation)).toEqual([marker, 'Your booking is confirmed'])
        } else {
          expect(await runsFor(conversation, id)).toMatchObject([
            { id: run.id, state: 'interrupted' },
          ])
          expect(await runEventKinds(run.id)).toEqual([
            'started',
            'waiting',
            'action_failed:send_webhook',
          ])
          expect(await transcript(conversation)).toEqual([marker])
        }
      })
    } finally {
      await sink.respondWith(marker, null)
    }
  })
}

test('redelivering a completed dispatch does not send its message twice', async ({
  page,
  marker,
  request,
}) => {
  const opening = `Check ${marker}`
  const graph = markerChain(marker, [reply('receipt', 'We received your request')])
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const conversation = await widgetStartConversation(page, opening)
    const run = await waitForRun(conversation, id, 'done')
    const dispatch = await visitorDispatch(conversation)
    await app.crash()
    await loseAcknowledgement(dispatch)
    await app.start(request)
    expect((await waitForJob(dispatch)).attempts).toBe(2)
    expect(await transcript(conversation)).toEqual([opening, 'We received your request'])
    await expectCompletedOnce(conversation, id, run.id)
  })
})

test('redelivering a parked dispatch does not interrupt and restart its own run', async ({
  page,
  marker,
  request,
}) => {
  const opening = `Check ${marker}`
  const graph = markerChain(marker, [
    reply('receipt', 'We received your request'),
    timer('later'),
    reply('update', 'Ready'),
  ])
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const conversation = await widgetStartConversation(page, opening)
    const run = await parkedAt(conversation, id)
    const dispatch = await visitorDispatch(conversation)
    await app.crash()
    await loseAcknowledgement(dispatch)
    await app.start(request)
    expect((await waitForJob(dispatch)).attempts).toBe(2)
    expect(await runsFor(conversation, id)).toMatchObject([{ id: run.id, state: 'waiting' }])
    expect(await fireWaitJobsNow(run.id)).toBe(1)
    await expectCompletedOnce(conversation, id, run.id)
    expect(await transcript(conversation)).toEqual([opening, 'We received your request', 'Ready'])
  })
})

test('an older dispatch retry cannot cancel a later visitor request in the same thread', async ({
  page,
  marker,
  request,
}) => {
  const graph = markerChain(marker, [
    reply('receipt', 'Thank you'),
    timer('delay'),
    reply('follow', 'Here to help'),
  ])
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const opening = 'First ' + marker
    const second = 'I need a different change ' + marker
    const conversation = await widgetStartConversation(page, opening)
    const first = await parkedAt(conversation, id)
    const original = await visitorDispatch(conversation)
    await widgetSend(page, second)
    await visitorDispatch(conversation, 2)
    const [previous, current] = await runsFor(conversation, id)
    expect(previous).toMatchObject({ id: first.id, state: 'interrupted' })
    expect(current.state).toBe('waiting')

    await app.crash()
    await loseAcknowledgement(original)
    await app.start(request)
    expect((await waitForJob(original)).attempts).toBe(2)
    expect(await runsFor(conversation, id)).toMatchObject([
      { id: previous.id, state: 'interrupted' },
      { id: current.id, state: 'waiting' },
    ])
    expect(await fireWaitJobsNow(current.id)).toBe(1)
    await waitForRun(conversation, id, 'done')
    expect(await transcript(conversation)).toEqual([
      opening,
      'Thank you',
      second,
      'Thank you',
      'Here to help',
    ])
  })
})

test('a retried button answer preserves the timer reached by that answer', async ({
  page,
  marker,
  request,
}) => {
  const graph = markerChain(
    marker,
    [
      {
        id: 'ask',
        type: 'reply_buttons',
        body: doc('Remind you?'),
        options: [
          { key: 'yes', label: 'Yes' },
          { key: 'no', label: 'No' },
        ],
        allowTyping: false,
      },
      timer('later'),
      reply('remind', 'Reminder'),
      reply('cancel', 'Cancelled'),
    ],
    [
      { from: 'ask', to: 'later', branch: 'yes' },
      { from: 'ask', to: 'cancel', branch: 'no' },
      { from: 'later', to: 'remind' },
    ]
  )
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const conversation = await widgetStartConversation(page, marker)
    await visitorDispatch(conversation)
    await page.getByRole('button', { name: 'Yes', exact: true }).click()
    const run = await parkedAt(conversation, id, 2)
    const answered = await visitorDispatch(conversation, 2)
    await app.crash()
    await loseAcknowledgement(answered)
    await app.start(request)
    expect((await waitForJob(answered)).attempts).toBe(2)
    expect(await runsFor(conversation, id)).toMatchObject([
      { id: run.id, state: 'waiting', cursor: run.cursor },
    ])
    expect(await fireWaitJobsNow(run.id)).toBe(1)
    await expectCompletedOnce(conversation, id, run.id)
    expect(await transcript(conversation)).toEqual([
      marker,
      'Remind you?\n[Yes] [No]',
      'Yes',
      'Reminder',
    ])
  })
})

function backgroundNote(marker: string, text: string): WorkflowSpec {
  const graph = markerChain(marker, [
    { id: 'note', type: 'action', action: { type: 'add_note', body: text } },
  ])
  return { ...workflow(text + ' ' + marker, graph), class: 'background' }
}

test('a dispatch retry remembers the chosen customer workflow and each background sibling', async ({
  page,
  marker,
  request,
}) => {
  const customer = {
    ...workflow(marker, markerChain(marker, [reply('one', 'Original route')])),
    sortOrder: 1,
  }
  const fallback = {
    ...workflow('Other ' + marker, markerChain(marker, [reply('other', 'New route')])),
    sortOrder: 2,
  }
  await withWorkflows(
    [customer, fallback, backgroundNote(marker, 'Billing'), backgroundNote(marker, 'VIP')],
    async ([first, second, billing, vip]) => {
      const conversation = await widgetStartConversation(page, marker)
      const dispatch = await visitorDispatch(conversation)
      const original = await waitForRun(conversation, first, 'done')
      await app.crash()
      await supportDb()`UPDATE workflows SET sort_order = 3 WHERE id = ${original.workflow_id}`
      await loseAcknowledgement(dispatch)
      await app.start(request)
      expect((await waitForJob(dispatch)).attempts).toBe(2)
      expect(await transcript(conversation)).toEqual([marker, 'Original route'])
      expect(await runsFor(conversation, second)).toHaveLength(0)
      for (const id of [first, billing, vip])
        expect(await runsFor(conversation, id)).toMatchObject([{ state: 'done' }])
      expect(
        (await messagesOf(conversation))
          .filter((m) => m.is_internal)
          .map((m) => m.content)
          .sort()
      ).toEqual(['Billing', 'VIP'])
    }
  )
})

for (const stopBefore of ['customer', 'background'] as const) {
  test(`a real crash before the ${stopBefore} run starts only retries unfinished work`, async ({
    page,
    marker,
    request,
  }) => {
    const sql = supportDb()
    const customer = workflow(
      marker,
      markerChain(marker, [
        { id: 'p', type: 'action', action: { type: 'set_priority', priority: 'high' } },
        reply('receipt', 'Received'),
      ])
    )
    // The customer run changes priority before the note starts. Both rules
    // matched the original message when the conversation had no priority.
    const followUp = {
      ...backgroundNote(marker, 'Follow up'),
      graph: markerChain(marker, [
        {
          id: 'original',
          type: 'condition',
          condition: { field: 'conversation.priority', op: 'eq', value: 'none' },
        },
        { id: 'n', type: 'action', action: { type: 'add_note', body: 'Follow up' } },
      ]),
    }
    await withWorkflows([customer, followUp], async ([first, second]) => {
      const target = stopBefore === 'customer' ? first : second
      const { conversation, job } = await sql.begin(async (tx) => {
        // The new run references the workflow. Hold that foreign key until
        // the original worker is gone, so the run insert cannot commit.
        const workflowUuid = toUuid(target as `workflow_${string}`)
        await tx`SELECT id FROM workflows WHERE id = ${workflowUuid} FOR UPDATE`
        const conversation = await widgetStartConversation(page, marker)
        if (stopBefore === 'background') await waitForRun(conversation, first, 'done')
        const job = await pollFor('visitor dispatch in flight', async () => {
          const [row] = await sql`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch'
            AND status='running' AND payload->'event'->'data'->'message'->>'conversationId'=${conversation}
            AND payload->'event'->'data'->'message'->>'senderType'='visitor'`
          return row?.job_id as string | undefined
        })
        await app.crash()
        return { conversation, job }
      })
      expect(await runsFor(conversation, target)).toHaveLength(0)
      expect(await transcript(conversation)).toEqual(
        stopBefore === 'customer' ? [marker] : [marker, 'Received']
      )
      expect((await conversationRow(conversation)).priority).toEqual(
        stopBefore === 'customer' ? 'none' : 'high'
      )
      const expired = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
        WHERE job_id=${job} AND status='running' RETURNING id`
      expect(expired).toHaveLength(1)
      await app.start(request)
      expect((await waitForJob(job)).attempts).toBe(2)
      expect(await transcript(conversation)).toEqual([marker, 'Received'])
      expect(
        (await messagesOf(conversation)).filter((m) => m.is_internal && m.content === 'Follow up')
      ).toHaveLength(1)
      for (const id of [first, second])
        expect(await runsFor(conversation, id)).toMatchObject([{ state: 'done' }])
    })
  })
}

test('a dispatch retry does not enroll a workflow published after the original run', async ({
  page,
  marker,
  request,
}) => {
  const graph = markerChain(marker, [reply('receipt', 'Received')])
  await withWorkflows([workflow(marker, graph)], async ([first]) => {
    const conversation = await widgetStartConversation(page, marker)
    const dispatch = await visitorDispatch(conversation)
    const original = await waitForRun(conversation, first, 'done')
    await app.crash()
    await withWorkflows([backgroundNote(marker, 'New rule')], async ([late]) => {
      await loseAcknowledgement(dispatch)
      await app.start(request)
      expect((await waitForJob(dispatch)).attempts).toBe(2)
      expect(await runsFor(conversation, late)).toHaveLength(0)
      await expectCompletedOnce(conversation, first, original.id)
      await widgetSend(page, 'Another request ' + marker)
      await visitorDispatch(conversation, 2)
      expect(await runsFor(conversation, late)).toMatchObject([{ state: 'done' }])
    })
  })
})

test('a dispatch retry cannot match a rule using changes made by the same event', async ({
  page,
  marker,
  request,
}) => {
  const raise = {
    ...backgroundNote(marker, 'Raise priority'),
    graph: markerChain(marker, [
      { id: 'p', type: 'action', action: { type: 'set_priority', priority: 'high' } },
    ]),
  }
  const notify = {
    ...backgroundNote(marker, 'Escalate'),
    graph: markerChain(marker, [
      {
        id: 'priority',
        type: 'condition',
        condition: { field: 'conversation.priority', op: 'eq', value: 'high' },
      },
      { id: 'note', type: 'action', action: { type: 'add_note', body: 'Escalate' } },
    ]),
  }
  await withWorkflows([raise, notify], async ([first, second]) => {
    const conversation = await widgetStartConversation(page, marker)
    const dispatch = await visitorDispatch(conversation)
    const original = await waitForRun(conversation, first, 'done')
    expect((await conversationRow(conversation)).priority).toBe('high')
    expect(await runsFor(conversation, second)).toHaveLength(0)
    await app.crash()
    await loseAcknowledgement(dispatch)
    await app.start(request)
    expect((await waitForJob(dispatch)).attempts).toBe(2)
    await expectCompletedOnce(conversation, first, original.id)
    expect(await runsFor(conversation, second)).toHaveLength(0)
    // A genuinely new event does see the new priority.
    await widgetSend(page, 'Another request ' + marker)
    await visitorDispatch(conversation, 2)
    expect(await runsFor(conversation, second)).toMatchObject([{ state: 'done' }])
  })
})

test('a dispatch with no matching workflows stays finished when a rule goes live', async ({
  page,
  marker,
  request,
}) => {
  const draft = { ...workflow(marker, markerChain(marker, [reply('new', 'Welcome')])), live: false }
  // The event hook skips workspaces with no live workflows at all.
  // Activate an unrelated trigger, leaving message.created empty.
  const other = {
    ...backgroundNote('Unrelated ' + marker, 'Private'),
    triggerType: 'conversation.created',
  }
  await withWorkflows([draft, other], async ([id]) => {
    const conversation = await widgetStartConversation(page, marker)
    const job = await visitorDispatch(conversation)
    expect(await runsFor(conversation, id)).toHaveLength(0)
    await app.crash()
    setWorkflowStatus(id, 'live')
    await loseAcknowledgement(job)
    await app.start(request)
    expect((await waitForJob(job)).attempts).toBe(2)
    expect(await transcript(conversation)).toEqual([marker])
    await widgetSend(page, 'Follow up ' + marker)
    await visitorDispatch(conversation, 2)
    expect(await transcript(conversation)).toEqual([marker, 'Follow up ' + marker, 'Welcome'])
  })
})

// The front-door template starts on conversation.created, before it has a
// message body to match. The recovery suite owns this single-visitor database.
function frontDoor(marker: string): WorkflowSpec {
  return {
    name: marker,
    class: 'customer_facing',
    triggerType: 'conversation.created',
    triggerSettings: { channels: ['messenger'] },
    live: true,
    graph: {
      nodes: [
        { id: 'trigger', type: 'trigger' },
        reply('welcome', 'Welcome'),
        {
          id: 'menu',
          type: 'reply_buttons',
          body: doc('How can we help?'),
          options: [
            { key: 'billing', label: 'Billing' },
            { key: 'sales', label: 'Sales' },
          ],
          allowTyping: false,
        },
        reply('billing', 'Billing support'),
        reply('sales', 'Sales support'),
      ],
      edges: [
        { from: 'trigger', to: 'welcome' },
        { from: 'welcome', to: 'menu' },
        { from: 'menu', to: 'billing', branch: 'billing' },
        { from: 'menu', to: 'sales', branch: 'sales' },
      ],
    },
  }
}

// Hold only workflow dispatch. The outbox and relay still build the two real
// jobs from the widget request. Release them in either order after a restart.
for (const first of ['conversation.created', 'message.created'] as const) {
  test(`a new conversation keeps its menu when ${first} runs first`, async ({
    page,
    marker,
    request,
  }) => {
    await app.crash()
    await app.start(request, { pauseDispatch: true })
    const sql = supportDb()
    await withWorkflows(
      [frontDoor(marker), backgroundNote(marker, 'Opening message received')],
      async ([id, note]) => {
        const conversation = await widgetStartConversation(page, marker)
        const jobs = await pollFor('both opening events to reach dispatch', async () => {
          const rows = await sql<
            { job_id: string; type: string }[]
          >`SELECT job_id, payload->'event'->>'type' AS type
          FROM job_queue WHERE queue = 'workflow-dispatch' AND status = 'pending'
            AND payload->'event'->'data'->'conversation'->>'id' = ${conversation}
            AND (payload->'event'->>'type' = 'conversation.created'
              OR (payload->'event'->>'type' = 'message.created'
                AND payload->'event'->'data'->>'isFirstMessage' = 'true'))`
          return rows.length === 2 ? rows : null
        })
        const early = jobs.find((job) => job.type === first)!
        const late = jobs.find((job) => job.type !== first)!
        await sql`UPDATE job_queue SET run_at = now() + interval '1 hour' WHERE job_id = ${late.job_id}`
        await app.crash()
        await app.start(request)
        await waitForJob(early.job_id)
        if (first === 'conversation.created') {
          expect(await runsFor(conversation, id)).toMatchObject([{ state: 'waiting' }])
        } else {
          expect(await runsFor(conversation, id)).toEqual([])
        }
        await sql`UPDATE job_queue SET run_at = now() WHERE job_id = ${late.job_id}`
        await waitForJob(late.job_id)

        // The opener still triggers message rules. It cannot answer or cancel
        // the menu that was sent in response to the very same request.
        expect(await runsFor(conversation, note)).toMatchObject([{ state: 'done' }])
        const [run] = await runsFor(conversation, id)
        expect(run).toMatchObject({ state: 'waiting', cursor: { waitKind: 'input' } })
        await page.getByRole('button', { name: 'Billing', exact: true }).click()
        await expectCompletedOnce(conversation, id, run.id)
        expect(await transcript(conversation)).toEqual([
          marker,
          'Welcome',
          'How can we help?\n[Billing] [Sales]',
          'Billing',
          'Billing support',
        ])
      }
    )
  })
}

test('a later reply still cancels a new conversation timer', async ({ page, marker }) => {
  const welcome = frontDoor(marker)
  welcome.graph = {
    nodes: [{ id: 'trigger', type: 'trigger' }, timer('idle'), reply('ping', 'Still there?')],
    edges: [
      { from: 'trigger', to: 'idle' },
      { from: 'idle', to: 'ping' },
    ],
  }
  await withWorkflows([welcome], async ([id]) => {
    const conversation = await widgetStartConversation(page, marker)
    await visitorDispatch(conversation)
    const run = await waitForRun(conversation, id, ['waiting', 'interrupted'])
    expect(run.state).toBe('waiting')
    await widgetSend(page, 'I have a question')
    await visitorDispatch(conversation, 2)
    expect(await runsFor(conversation, id)).toMatchObject([{ id: run.id, state: 'interrupted' }])
  })
})

test('a workflow can collect a rating after its own Close event', async ({ page, marker }) => {
  const graph = markerChain(
    marker,
    [
      { id: 'close', type: 'action', action: { type: 'close' } },
      {
        id: 'rate',
        type: 'request_csat',
        body: doc('How did we do?'),
        allowTypingInterrupt: false,
      },
      { id: 'good', type: 'action', action: { type: 'set_priority', priority: 'low' } },
    ],
    [
      { from: 'close', to: 'rate' },
      { from: 'rate', to: 'good', branch: '4' },
    ]
  )
  const reminder = workflow(
    marker,
    markerChain(marker, [timer('idle'), reply('ping', 'Still there?')])
  )
  reminder.class = 'background'
  await withWorkflows([workflow(marker, graph), reminder], async ([id, other]) => {
    const conversation = await widgetStartConversation(page, marker)
    await visitorDispatch(conversation)
    await pollFor('the workflow close to finish dispatching', async () => {
      const [job] = await supportDb()`SELECT job_id FROM job_queue
        WHERE queue = 'workflow-dispatch' AND status = 'succeeded'
          AND payload->'event'->>'type' = 'conversation.status_changed'
          AND payload->'event'->'data'->>'newStatus' = 'closed'
          AND payload->'event'->'data'->'conversation'->>'id' = ${conversation}`
      return job
    })
    expect((await conversationRow(conversation)).status).toBe('closed')
    expect(await runsFor(conversation, other)).toMatchObject([{ state: 'interrupted' }])
    const [run] = await runsFor(conversation, id)
    expect(run).toMatchObject({
      state: 'waiting',
      cursor: { waitKind: 'input', resumeNodeId: 'rate' },
    })
    await page.getByRole('button', { name: 'Good', exact: true }).click()
    await page.getByRole('button', { name: 'Send feedback' }).click()
    await expectCompletedOnce(conversation, id, run.id)
    expect(await conversationRow(conversation)).toMatchObject({
      status: 'closed',
      csat_rating: 4,
      priority: 'low',
    })
  })
})

test('a timer interrupted during a webhook cannot send or close over the next workflow', async ({
  page,
  marker,
}) => {
  const start = 'Book a visit ' + marker
  const change = 'Change the dates ' + marker
  const first = workflow(
    marker,
    markerChain(start, [
      timer('delay'),
      { id: 'lookup', type: 'action', action: { type: 'send_webhook', url: sink.url(marker) } },
      reply('confirmed', 'Your booking is confirmed'),
      { id: 'close', type: 'action', action: { type: 'close' } },
    ])
  )
  const next = workflow(
    marker,
    markerChain(change, [reply('updated', 'Checking the new dates'), timer('later')])
  )

  await sink.respondWith(marker, 'hold')
  try {
    await withWorkflows([first, next], async ([oldId, newId]) => {
      const conversation = await widgetStartConversation(page, start)
      const old = await parkedAt(conversation, oldId)
      await visitorDispatch(conversation)
      expect(await fireWaitJobsNow(old.id)).toBe(1)

      // A real HTTP request is outstanding on the timer worker. The independent
      // dispatch worker handles a new customer request and gives it the slot.
      const [request] = await sink.waitForDeliveries(marker)
      expect(request.status).toBeNull()
      await widgetSend(page, change)
      const current = await parkedAt(conversation, newId)
      expect(await runsFor(conversation, oldId)).toMatchObject([
        { id: old.id, state: 'interrupted' },
      ])

      // Return success, not an error or timeout that would stop the old run anyway.
      await sink.respondWith(marker, 200)
      expect(await sink.deliveries(marker)).toMatchObject([{ seq: request.seq, status: 200 }])
      await expect.poll(async () => (await waitJobsOf(old.id))[0]?.status).toBe('succeeded')
      expect(await runEventKinds(old.id)).not.toContain('action_failed:send_webhook')
      expect.soft(await transcript(conversation)).toEqual([start, change, 'Checking the new dates'])
      expect.soft((await conversationRow(conversation)).status).toBe('open')
      expect(await runsFor(conversation, newId)).toMatchObject([
        { id: current.id, state: 'waiting' },
      ])
    })
  } finally {
    await sink.respondWith(marker, null)
  }
})

// The opening SLA and outbox commit with the message. The inbox reads
// tags after that commit, before the server releases the held events.
async function crashDuringVisitorSend(
  visitor: APIRequestContext,
  content: string,
  stage: 'outbox' | 'inbox',
  conversationId?: string
) {
  const sql = supportDb()
  const gate = await sql.reserve()
  try {
    await gate`BEGIN`
    await gate`SET LOCAL lock_timeout='5s'`
    await gate`SET LOCAL idle_in_transaction_session_timeout='30s'`
    if (stage === 'outbox') await gate`LOCK TABLE events IN SHARE MODE`
    else await gate`LOCK TABLE conversation_tag_assignments IN ACCESS EXCLUSIVE MODE`
    const [lock] = await gate`SELECT pg_backend_pid() as pid`
    const response = callFn(visitor, 'sendConversationMessageFn', {
      content,
      conversationId,
    }).catch(() => null)
    const pattern = stage === 'outbox' ? '%insert%events%' : '%select%conversation_tag_assignments%'
    await pollFor('visitor send to reach the ' + stage, async () => {
      const [waiter] = await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
      AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${pattern}`
      return waiter
    })
    await app.crash()
    return await response
  } finally {
    await gate`ROLLBACK`
    gate.release()
  }
}

for (const turn of ['opener', 'reply'] as const) {
  test(
    'visitor outbox rolls back an interrupted ' + turn,
    async ({ playwright, marker, request }) => {
      const sql = supportDb()
      const customer = await seedPerson(marker, 'customer')
      const visitor = await apiAs(playwright, customer)
      try {
        await withWorkflows([backgroundNote(marker, 'Review request')], async ([workflowId]) => {
          const conversation =
            turn === 'reply'
              ? await startPortalConversation(visitor, customer, 'Existing question')
              : null
          if (conversation) await visitorDispatch(conversation.id)
          const content = 'Where is my invoice? ' + marker
          const answer = await crashDuringVisitorSend(visitor, content, 'outbox', conversation?.id)
          expect.soft(answer?.ok, 'no acknowledgement before the outbox commit').not.toBe(true)
          await app.start(request)
          const messages = await sql`SELECT id FROM conversation_messages WHERE content=${content}`
          const events =
            await sql`SELECT id FROM events WHERE type='message.created' AND payload->'message'->>'content'=${content}`
          expect(events).toHaveLength(0)
          expect(messages, 'a visitor message cannot survive without its trigger').toHaveLength(0)
          if (conversation) {
            expect(await transcript(conversation.id)).toEqual(['Existing question'])
            expect(await runsFor(conversation.id, workflowId)).toHaveLength(0)
          }
        })
      } finally {
        await visitor.dispose()
      }
    }
  )
}

test('visitor outbox recovers a confirmed opening and answer before relay', async ({
  page,
  marker,
  request,
}) => {
  const sql = supportDb()
  async function pauseRelay() {
    await app.crash()
    await app.start(request, { pauseEvents: true })
  }
  function responseFor(text: string) {
    return page.waitForResponse(
      (r) => r.request().method() === 'POST' && !!r.request().postData()?.includes(text)
    )
  }
  async function confirmAndRestart(response: Response, chat: string, expected: number) {
    expect(response.ok()).toBe(true)
    expect(await response.text()).toContain(chat)
    await app.crash()
    // The database may still be finishing a COMMIT already sent by the
    // killed client. Keep the relay down until its input is observable.
    await expect
      .poll(async () => {
        const rows = await sql`SELECT e.type FROM events e
      JOIN job_queue j ON j.queue='event-dispatch' AND j.payload->>'eventId'=e.event_id
      WHERE e.payload->'conversation'->>'id'=${chat} AND j.status='pending'
      AND (e.type='conversation.created' OR (e.type='message.created' AND e.payload->'message'->>'senderType'='visitor'))`
        return rows.map((row) => row.type).sort()
      })
      .toEqual(expected === 2 ? ['conversation.created', 'message.created'] : ['message.created'])
    await app.start(request)
  }
  await withWorkflows(
    [frontDoor(marker), backgroundNote(marker, 'Opening received')],
    async ([menu, note]) => {
      await pauseRelay()
      const opened = responseFor(marker)
      const chat = await widgetStartConversation(page, marker)
      await confirmAndRestart(await opened, chat, 2)
      const run = await waitForRun(chat, menu, 'waiting')
      await waitForRun(chat, note, 'done')
      expect(await runsFor(chat, menu)).toHaveLength(1)
      expect(await runsFor(chat, note)).toHaveLength(1)
      const choice = page.getByRole('button', { name: 'Billing', exact: true })
      await expect(choice).toBeVisible()
      await pauseRelay()
      const replied = responseFor('billing')
      await choice.click()
      await confirmAndRestart(await replied, chat, 1)
      await expectCompletedOnce(chat, menu, run.id)
      expect(await transcript(chat)).toEqual([
        marker,
        'Welcome',
        'How can we help?\n[Billing] [Sales]',
        'Billing',
        'Billing support',
      ])
    }
  )
})

test('visitor outbox releases one menu if setup dies after commit', async ({
  playwright,
  newTeammate,
  marker,
  request,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const original = await fnOk<{ policyId: string | null }>(
    admin,
    'fetchDefaultSlaPolicyFn',
    undefined,
    { method: 'GET' }
  )
  const policy = await createSlaPolicy(admin, {
    name: 'Setup ' + marker,
    firstResponseTargetSecs: 3600,
  })
  const visitor = await apiAs(playwright, await seedPerson(marker, 'customer'))
  try {
    await fnOk(admin, 'updateDefaultSlaPolicyFn', { policyId: policy.id })
    await withWorkflows([frontDoor(marker)], async ([menu]) => {
      await crashDuringVisitorSend(visitor, marker, 'inbox')
      const chat = await conversationWithMessage(marker)
      const conversationUuid = toUuid(chat as `conversation_${string}`)
      expect((await slaStampOf(conversationUuid))?.policyId).toBe(policy.id)
      expect(await slaEventsFor({ conversationUuid }, 'applied')).toHaveLength(1)
      // Advance just the two relay jobs to the end of the setup hold.
      // There is no process left that can release them explicitly.
      const jobs = await supportDb()`UPDATE job_queue j SET run_at=now() FROM events e
       WHERE j.queue='event-dispatch' AND j.payload->>'eventId'=e.event_id
         AND e.payload->'conversation'->>'id'=${chat} AND e.type IN ('conversation.created','message.created')
         AND j.status='pending' AND j.attempts=0 AND j.run_at>now()
         AND j.run_at<=now()+interval '30 seconds' RETURNING e.type`
      expect(jobs.map((j) => j.type).sort()).toEqual(['conversation.created', 'message.created'])
      await app.start(request)
      await visitorDispatch(chat)
      await waitForRun(chat, menu, 'waiting')
      expect(await runsFor(chat, menu)).toHaveLength(1)
      expect(await transcript(chat)).toEqual([
        marker,
        'Welcome',
        'How can we help?\n[Billing] [Sales]',
      ])
    })
  } finally {
    await app.start(request)
    await fnOk(admin, 'updateDefaultSlaPolicyFn', original)
    await fnOk(admin, 'archiveSlaPolicyFn', { id: policy.id })
    await visitor.dispose()
  }
})

// A committed priority change can be followed by completion or another
// timer. Neither new state can be visible without its history.
for (const next of ['completed', 'waiting'] as const) {
  test(`the ${next} state and timeline survive a lost connection during the write`, async ({
    page,
    marker,
    request,
  }) => {
    const graph = markerChain(marker, [
      timer('first'),
      { id: 'raise', type: 'action', action: { type: 'set_priority', priority: 'high' } },
      ...(next === 'waiting' ? [timer('again'), reply('finish', 'Follow-up')] : []),
    ])
    await withWorkflows([workflow(marker, graph)], async ([id]) => {
      const chat = await widgetStartConversation(page, marker)
      const run = await parkedAt(chat, id)
      await visitorDispatch(chat)
      const sql = supportDb()
      const [job] = await sql`SELECT job_id FROM job_queue WHERE queue='workflow-wait'
        AND payload->>'runId'=${fromUuid('workflow_run', run.id)}`
      await loseTimelineWrite(
        app,
        async () => {
          expect(await fireWaitJobsNow(run.id)).toBe(1)
          await waitForJob(job.job_id, 'running')
        },
        async () => {
          expect((await conversationRow(chat)).priority).toBe('high')
          expect.soft(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'running' }])
        }
      )
      const expired = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
        WHERE job_id=${job.job_id} AND status='running' AND attempts=1 RETURNING id`
      expect(expired).toHaveLength(1)
      await app.start(request)
      expect((await waitForJob(job.job_id)).attempts).toBe(2)
      const events = await runEventKinds(run.id)
      expect
        .soft(events.filter((kind) => kind === 'waiting'))
        .toHaveLength(next === 'waiting' ? 2 : 1)
      expect
        .soft(events.filter((kind) => kind === 'completed'))
        .toHaveLength(next === 'completed' ? 1 : 0)
      const jobs = await waitJobsOf(run.id)
      expect(jobs.map((j) => j.status)).toEqual(
        next === 'waiting' ? ['succeeded', 'pending'] : ['succeeded']
      )
      if (next === 'waiting') {
        expect(await fireWaitJobsNow(run.id)).toBe(1)
        await expectCompletedOnce(chat, id, run.id)
        expect(await transcript(chat)).toEqual([marker, 'Follow-up'])
      }
    })
  })
}

test('a trailing timer records completion even with no following step', async ({
  page,
  marker,
}) => {
  const graph = markerChain(marker, [reply('one', 'Thanks'), timer('last')])
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const chat = await widgetStartConversation(page, marker)
    const run = await parkedAt(chat, id)
    await visitorDispatch(chat)
    expect(await fireWaitJobsNow(run.id)).toBe(1)
    await expect
      .poll(() => waitJobsOf(run.id), { timeout: 15000 })
      .toMatchObject([{ status: 'succeeded' }])
    expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'done' }])
    expect(await transcript(chat)).toEqual([marker, 'Thanks'])
    expect((await runEventKinds(run.id)).filter((k) => k === 'completed')).toHaveLength(1)
  })
})

test('a rejected second timer insert retries the park without repeating the reply', async ({
  page,
  marker,
}) => {
  const graph = markerChain(marker, [
    timer('first'),
    reply('message', 'Received'),
    timer('again'),
    reply('last', 'Follow-up'),
  ])
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const chat = await widgetStartConversation(page, marker)
    const run = await parkedAt(chat, id)
    await visitorDispatch(chat)
    const sql = supportDb()
    const runId = fromUuid('workflow_run', run.id)
    const [job] = await sql`SELECT job_id FROM job_queue WHERE queue='workflow-wait'
      AND payload->>'runId'=${runId}`
    // Reserve just the next timer's unique key. A different connection can
    // still read the run and observe the reply while the worker tries to park.
    const gate = await sql.reserve()
    try {
      await gate`BEGIN`
      await gate`SET LOCAL idle_in_transaction_session_timeout='60s'`
      const [lock] =
        await gate`INSERT INTO job_queue (job_id,queue,dedupe_key,payload,run_at,max_attempts)
        VALUES (${`e2e-timer-${runId}`},'workflow-wait',${`workflow-wait:${runId}:2`},'{}',now(),1)
        RETURNING pg_backend_pid() AS pid`
      expect(await fireWaitJobsNow(run.id)).toBe(1)
      const writer = await pollFor('the second timer insert to block', async () => {
        const [row] = await sql`SELECT pid FROM pg_stat_activity
          WHERE datname=current_database() AND ${lock.pid}=ANY(pg_blocking_pids(pid))
            AND query ILIKE '%insert into job_queue%'`
        return row
      })
      expect(await transcript(chat)).toEqual([marker, 'Received'])
      expect.soft(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'running' }])
      expect.soft((await runEventKinds(run.id)).filter((k) => k === 'waiting')).toHaveLength(1)
      const [cancelled] = await sql`SELECT pg_cancel_backend(pid) AS ok FROM pg_stat_activity
        WHERE datname=current_database() AND pid=${writer.pid}
          AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert into job_queue%'`
      expect(cancelled?.ok).toBe(true)
      await pollFor('the rejected timer to unblock', async () => {
        const [row] = await sql`SELECT pid FROM pg_stat_activity
          WHERE datname=current_database() AND pid=${writer.pid} AND ${lock.pid}=ANY(pg_blocking_pids(pid))`
        return row ? null : true
      })
    } finally {
      await gate`ROLLBACK`
      gate.release()
    }
    expect((await waitForJob(job.job_id)).attempts).toBe(2)
    expect((await parkedAt(chat, id, 2)).id).toBe(run.id)
    expect((await runEventKinds(run.id)).filter((k) => k === 'waiting')).toHaveLength(2)
    expect(await fireWaitJobsNow(run.id)).toBe(1)
    await expectCompletedOnce(chat, id, run.id)
    expect(await transcript(chat)).toEqual([marker, 'Received', 'Follow-up'])
  })
})

test('an expired input wait keeps its reason when a sweep restarts', async ({
  page,
  marker,
  request,
}) => {
  await withWorkflows([frontDoor(marker)], async ([id]) => {
    const chat = await widgetStartConversation(page, marker)
    const run = await waitForRun(chat, id, 'waiting')
    await visitorDispatch(chat)
    const sql = supportDb()
    const job = `e2e-expire-${run.id}`
    await loseTimelineWrite(
      app,
      async () => {
        await sql.begin(async (tx) => {
          const expired = await tx`UPDATE workflow_runs
          SET cursor=jsonb_set(cursor,'{expiresAt}',to_jsonb(now()-interval '1 minute'))
          WHERE id=${run.id} AND state='waiting' AND cursor->>'waitKind'='input' RETURNING id`
          expect(expired).toHaveLength(1)
          await tx`INSERT INTO job_queue(job_id,queue,dedupe_key,payload,max_attempts)
          VALUES (${job},'workflow-sweep',${job},jsonb_build_object('scheduledFor',now()),3)`
        })
        await waitForJob(job, 'running')
      },
      async () => {
        expect.soft(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'waiting' }])
      }
    )
    const expired = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
      WHERE job_id=${job} AND status='running' AND attempts=1 RETURNING id`
    expect(expired).toHaveLength(1)
    await app.start(request)
    expect((await waitForJob(job)).attempts).toBe(2)
    expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'interrupted' }])
    expect((await conversationRow(chat)).status).toBe('open')
    expect((await runEventKinds(run.id)).filter((k) => k === 'swept_expired')).toHaveLength(1)
  })
})

test('a reply button keeps its engagement when the worker dies during the next write', async ({
  page,
  playwright,
  newTeammate,
  marker,
  request,
}) => {
  await withWorkflows([frontDoor(marker)], async ([id]) => {
    const chat = await widgetStartConversation(page, marker)
    const run = await waitForRun(chat, id, 'waiting')
    await visitorDispatch(chat)
    const sql = supportDb()
    await loseTimelineWrite(
      app,
      async () => {
        await page.getByRole('button', { name: 'Billing', exact: true }).click()
      },
      async () => {
        expect.soft(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'waiting' }])
      }
    )
    const expired = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
      WHERE queue='workflow-dispatch' AND status='running' AND attempts=1
        AND payload->'event'->'data'->'message'->>'conversationId'=${chat}
        AND payload->'event'->'data'->'message'->>'senderType'='visitor'
      RETURNING job_id`
    expect(expired).toHaveLength(1)
    await app.start(request)
    expect((await waitForJob(expired[0].job_id)).attempts).toBe(2)
    await expectCompletedOnce(chat, id, run.id)
    expect((await transcript(chat)).filter((t) => t === 'Billing support')).toHaveLength(1)
    const events = await runEventKinds(run.id)
    expect(events.filter((k) => k === 'block_engaged')).toHaveLength(1)
    expect(events.indexOf('block_engaged')).toBeLessThan(events.indexOf('completed'))

    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    try {
      const timeline = await fnOk<{ kind: string }[]>(
        admin,
        'workflowRunTimelineFn',
        { runId: fromUuid('workflow_run', run.id) },
        { method: 'GET' }
      )
      expect(timeline.map((entry) => entry.kind)).toEqual([
        'started',
        'block_sent',
        'block_sent',
        'waiting',
        'block_engaged',
        'block_sent',
        'completed',
      ])
    } finally {
      await admin.dispose()
    }
  })
})

test('a skipped rating request appears once after restart before completion', async ({
  page,
  request,
  marker,
}) => {
  const graph = markerChain(
    marker,
    [
      timer('start'),
      {
        id: 'rate',
        type: 'request_csat',
        body: doc('How did we do?'),
        allowTypingInterrupt: false,
      },
      { id: 'low', type: 'action', action: { type: 'set_priority', priority: 'low' } },
    ],
    [
      { from: 'start', to: 'rate' },
      { from: 'rate', to: 'low', branch: '4' },
    ]
  )
  await withWorkflows([workflow(marker, graph)], async ([id]) => {
    const chat = await widgetStartConversation(page, marker)
    const run = await parkedAt(chat, id)
    await visitorDispatch(chat)
    const sql = supportDb()
    const [job] = await sql`SELECT job_id FROM job_queue WHERE queue='workflow-wait'
      AND payload->>'runId'=${fromUuid('workflow_run', run.id)}`
    await crashAfterSkippedRating(app, run.id, job.job_id)
    const leases = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
      WHERE job_id=${job.job_id} AND status='running' AND attempts=1 RETURNING id`
    expect(leases).toHaveLength(1)
    await app.start(request)
    expect((await waitForJob(job.job_id)).attempts).toBe(2)
    await expectCompletedOnce(chat, id, run.id)
    expect(await transcript(chat)).toEqual([marker])
    expect((await runEventKinds(run.id)).filter((k) => k === 'block_skipped')).toHaveLength(1)
  })
})
