/** A second workflow can watch a survey already shown in the chat. Only
 * the visitor submits the rating, including when it beats the new wait. */
import { fromUuid } from '@quackback/ids'
import {
  conversationRow,
  doc,
  runEventKinds,
  runsFor,
  waitForRun,
  waitJobsOf,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { apiAs, fnOk, seedPerson, startPortalConversation } from '../../support/sla-csat'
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
  answer: () => Promise<void>,
  crash: boolean
) {
  const sql = supportDb()
  const gate = await sql.reserve()
  try {
    await gate`BEGIN`
    await gate`SET LOCAL idle_in_transaction_session_timeout='60s'`
    const [lock] = await gate`SELECT pg_backend_pid() AS pid FROM workflow_runs
      WHERE id=${run} FOR NO KEY UPDATE`
    await sink.respondWith(marker, 200)
    await pollFor('the rating wait to reach the run', async () => {
      const [row] = await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%update%workflow_runs%'`
      return row
    })
    // The visitor's event has already been acknowledged before we let the
    // workflow enter 'waiting'. There will be no second delivery.
    await answer()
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
      expect(parked.cursor.ratingOnFile).toBe(2)
      return parked.cursor.waitSeq as number
    })
  } finally {
    await gate`ROLLBACK`
    gate.release()
  }
}

for (const timing of [
  'before',
  'after',
  'during',
  'restart',
  'older worker',
  'older queue',
  'paused waits',
] as const) {
  test(`one escalation for a rating on an existing survey (${timing})`, async ({
    marker,
    newTeammate,
    playwright,
    request,
  }) => {
    const sql = supportDb()
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const customer = await seedPerson(marker, 'customer')
    const visitor = await apiAs(playwright, customer)
    try {
      await withWorkflows([survey(marker, false), survey(marker, true)], async ([ask, watch]) => {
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
        const answer = async () => {
          await fnOk(visitor, 'submitCsatFn', { conversationId, rating: 2, comment })
          await dispatched(conversationId, 'conversation.csat_submitted')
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
          await answer()
          expect((await start(watch)).state).toBe('done')
        } else if (timing === 'after') {
          expect((await start(watch)).state).toBe('waiting')
          await answer()
        } else {
          await sink.respondWith(marker, 'hold')
          const pending = start(watch).catch(() => null)
          await sink.waitForDeliveries(marker)
          const run = await waitForRun(conversationId, watch, 'running')
          const restart = timing !== 'during'
          const waitSeq = await rateDuringSave(run.id, marker, answer, restart)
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
            if (timing === 'older queue') {
              // An existing saved job uses the original timer queue.
              await sql`UPDATE job_queue SET queue='workflow-wait'
                WHERE queue='workflow-rating' AND payload->>'runId'=${runId}`
            }
            await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
              WHERE queue IN ('workflow-wait','workflow-rating') AND status='running'
                AND payload->>'runId'=${runId}`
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
      await sink.respondWith(marker, 200)
      await visitor.dispose()
      await admin.dispose()
    }
  })
}
