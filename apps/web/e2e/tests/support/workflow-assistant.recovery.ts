/** The assistant's expiry is discovered by the sweep instead of a regular
 * timer. Interrupt the escalation while the message is still uncommitted. */
import { createId, toUuid } from '@quackback/ids'
import {
  doc,
  markerChain,
  messagesOf,
  runEventKinds,
  runsFor,
  waitForRun,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi } from '../../support/fake-ai-client'
import { expect, test } from '../../support/fixtures'
import { patchSettings } from '../../support/isolated-settings'
import { RecoveryApp } from '../../support/recovery-app'
import { sink } from '../../support/webhook-sink-client'
import { runSweep } from '../../support/sweeps'

const app = new RecoveryApp()
test.beforeEach(async ({ request }) => {
  await app.setup()
  await app.start(request, { pauseDispatch: true })
})
test.afterEach(() => app.teardown())

const followUp = 'I will pass this to our team.'
function step(marker: string, webhook: boolean): WorkflowSpec {
  return {
    name: marker,
    class: 'customer_facing',
    triggerType: 'message.created',
    live: true,
    graph: markerChain(
      marker,
      [
        { id: 'ai', type: 'let_assistant_answer' },
        { id: 'done', type: 'message', body: doc('Thanks for confirming.') },
        ...(webhook
          ? [
              {
                id: 'page',
                type: 'action',
                action: { type: 'send_webhook', url: sink.url(marker) },
              },
            ]
          : []),
        { id: 'next', type: 'message', body: doc(followUp) },
      ],
      [
        { from: 'ai', to: 'done' },
        { from: 'ai', to: webhook ? 'page' : 'next', branch: 'escalated' },
        ...(webhook ? [{ from: 'page', to: 'next' }] : []),
      ]
    ),
  }
}

async function expire(runId: string) {
  const sql = supportDb()
  const job = createId('job')
  await sql.begin(async (tx) => {
    const before = new Date(Date.now() - 1000).toISOString()
    const updated = await tx`UPDATE workflow_runs
      SET cursor=jsonb_set(cursor,'{expiresAt}',to_jsonb(${before}::text))
      WHERE id=${runId} AND state='waiting' AND cursor->>'waitKind'='assistant' RETURNING id`
    expect(updated).toHaveLength(1)
    await tx`INSERT INTO job_queue (job_id,queue,dedupe_key,payload,max_attempts)
      VALUES (${job},'workflow-sweep',${'workflow-sweep:' + job},jsonb_build_object('scheduledFor',now()),3)`
  })
}

// An automatic sweep can claim the wait just before the explicit one.
// While escalation is blocked, track the job that actually owns the run.
async function owningSweep(runId: string) {
  const jobs = await supportDb()`SELECT j.job_id FROM workflow_runs r
    JOIN job_queue j ON j.id=(r.cursor#>>'{checkpoint,jobId}')::bigint
    WHERE r.id=${runId} AND r.state='running'
      AND j.queue='workflow-sweep' AND j.status='running' AND j.attempts=1`
  expect(jobs).toHaveLength(1)
  return jobs[0].job_id as string
}

async function blockMessage(chat: string, runId: string, crash: boolean) {
  const sql = supportDb()
  const gate = await sql.reserve()
  try {
    await gate`BEGIN`
    await gate`SET LOCAL idle_in_transaction_session_timeout='60s'`
    const [lock] = await gate`SELECT pg_backend_pid() AS pid FROM conversations
     WHERE id=${toUuid(chat as `conversation_${string}`)} FOR NO KEY UPDATE`
    await expire(runId)
    await pollFor(
      'escalation before message commit',
      async () => {
        const [row] = await sql`SELECT pid FROM pg_stat_activity
       WHERE datname=current_database() AND ${lock.pid}=ANY(pg_blocking_pids(pid))
       AND query ILIKE '%update%conversations%last_message_preview%'`
        return row
      },
      { timeoutMs: 20_000 }
    )
    const job = await owningSweep(runId)
    if (crash) await app.crash()
    return job
  } finally {
    await gate`ROLLBACK`
    gate.release()
  }
}

async function blockWebhook(marker: string, runId: string) {
  await sink.respondWith(marker, 'hold')
  try {
    await expire(runId)
    const [delivery] = await sink.waitForDeliveries(marker)
    expect(delivery.status).toBeNull()
    const job = await owningSweep(runId)
    await app.crash()
    return job
  } finally {
    await sink.respondWith(marker, null)
  }
}

for (const fault of ['no crash', 'crash before posting', 'crash during webhook'] as const) {
  test(
    'an expired assistant wait survives a sweep with ' + fault,
    async ({ page, request, marker }) => {
      const sql = supportDb()
      const crash = fault !== 'no crash'
      const webhook = fault === 'crash during webhook'
      const answer = 'Try reconnecting your account.'
      await fakeAi.script({ marker, reply: answer })
      try {
        await withWorkflows([step(marker, webhook)], async ([id]) => {
          const chat = await widgetStartConversation(page, marker)
          // Enable AI for the workflow step only. Automatic widget answers
          // are disabled while receiving the opening message.
          await pollFor('opening dispatch to queue', async () => {
            const [row] = await sql`SELECT job_id FROM job_queue
         WHERE queue='workflow-dispatch' AND status='pending'
         AND payload->'event'->'data'->'message'->>'conversationId'=${chat}
         AND payload->'event'->'data'->'message'->>'senderType'='visitor'`
            return row
          })
          await app.crash()
          await patchSettings({
            widget_config: {
              'messenger.assistant.enabled': true,
              'messenger.assistant.respond': true,
            },
          })
          await app.start(request)
          const run = await waitForRun(chat, id, ['waiting', 'done', 'interrupted'], 20_000)
          expect(run.state).toBe('waiting')
          expect(run.cursor.waitKind).toBe('assistant')
          const text = async () =>
            (await messagesOf(chat)).filter((m) => !m.is_internal).map((m) => m.content)
          await expect.poll(text, { timeout: 30_000 }).toEqual([marker, answer])
          const job = webhook
            ? await blockWebhook(marker, run.id)
            : await blockMessage(chat, run.id, crash)
          if (crash) {
            expect(await text()).toEqual([marker, answer])
            expect((await runsFor(chat, id))[0].state).toBe('running')
            const claimed = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
         WHERE status='running' AND attempts=1 AND job_id=${job} RETURNING id`
            expect(claimed).toHaveLength(1)
            await app.start(request)
          }
          const successful = await pollFor(
            'sweep completed',
            async () => {
              const [jobRow] =
                await sql`SELECT attempts FROM job_queue WHERE job_id=${job} AND status='succeeded'`
              return jobRow
            },
            { timeoutMs: 20_000 }
          )
          expect(successful.attempts).toBe(crash ? 2 : 1)

          // A later pass beyond the stale-run deadline cannot substitute
          // for recovery, or deliver another copy of the escalation.
          await runSweep(request, 'workflow-sweep', { asOf: new Date(Date.now() + 60 * 60_000) })
          const events = await runEventKinds(run.id)
          expect.soft(events).not.toContain('swept_stale')
          expect.soft(events.filter((k) => k === 'swept_assistant_expired')).toHaveLength(1)
          if (webhook) {
            expect.soft(events).toContain('action_outcome_unknown:send_webhook')
            expect(await sink.deliveries(marker)).toHaveLength(1)
            expect(await text()).toEqual([marker, answer])
          } else {
            expect.soft(await text()).toEqual([marker, answer, followUp])
            expect.soft(events.filter((k) => k === 'block_sent')).toHaveLength(1)
            expect.soft(events.filter((k) => k === 'completed')).toHaveLength(1)
          }
          expect(await runsFor(chat, id)).toMatchObject([
            { id: run.id, state: webhook ? 'interrupted' : 'done' },
          ])
        })
      } finally {
        await fakeAi.clear(marker)
      }
    }
  )
}
