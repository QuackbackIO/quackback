/**
 * Run only with playwright.workflow-recovery.config.ts. The test worker owns
 * the server for this database. Each fault touches just the run or job that
 * belongs to this test. A fresh process has to recover using PostgreSQL.
 */
import { fromUuid } from '@quackback/ids'
import {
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

async function visitorDispatch(conversation: string) {
  return pollFor('visitor dispatch to finish', async () => {
    const [row] = await supportDb()`SELECT job_id FROM job_queue
      WHERE queue = 'workflow-dispatch' AND status = 'succeeded'
        AND payload->'event'->'data'->'message'->>'conversationId' = ${conversation}
        AND payload->'event'->'data'->'message'->>'senderType' = 'visitor'
      ORDER BY created_at DESC LIMIT 1`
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
      timer('first'),
      reply('one', 'First follow-up'),
      timer('second'),
      reply('two', 'Second follow-up'),
    ])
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
      expect(await transcript(conversation)).toEqual([marker, 'First follow-up'])
      expect(await fireWaitJobsNow(run.id)).toBe(1)
      await expectCompletedOnce(conversation, id, run.id)
      expect(await transcript(conversation)).toEqual([
        marker,
        'First follow-up',
        'Second follow-up',
      ])
    })
  })
}

test('a crash between actions releases the stale run without replaying the visible reply', async ({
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
      const [expired] = await sql`UPDATE job_queue SET locked_until = now() - interval '1 minute'
        WHERE queue = 'workflow-wait' AND dedupe_key = ${job.dedupe_key} AND status = 'running' RETURNING job_id`
      await app.start(request)
      expect((await waitForJob(expired.job_id)).attempts).toBe(2)
      await runSweep(request, 'workflow-sweep')
      expect(await runsFor(conversation, id)).toMatchObject([{ id: run.id, state: 'running' }])
      // Only this run is stale. Let the production sweep release its slot.
      await sql`UPDATE workflow_runs SET started_at = now() - interval '3 hours',
        cursor = cursor || jsonb_build_object('resumedAt', now() - interval '20 minutes',
                                            'waitStartedAt',now() - interval '3 hours')
        WHERE id = ${run.id}`
      await runSweep(request, 'workflow-sweep')
      expect(await runsFor(conversation, id)).toMatchObject([{ id: run.id, state: 'interrupted' }])
      expect(await runEventKinds(run.id)).toContain('swept_stale')
      expect(await transcript(conversation)).toEqual([marker, 'Received'])
    })
  } finally {
    await sql`DELETE FROM conversation_tags WHERE id = ${tag.id}`
  }
})
