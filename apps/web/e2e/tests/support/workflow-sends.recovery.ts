/** Kill the real app on either side of the commit that makes a workflow
 * reply visible. Only lock rows owned by this test. */
import { toUuid } from '@quackback/ids'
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
import { expect, test } from '../../support/fixtures'
import { crashDuringReply } from '../../support/reply-commit'
import { RecoveryApp } from '../../support/recovery-app'
import { runSweep } from '../../support/sweeps'

const app = new RecoveryApp()
test.beforeEach(async ({ request }) => {
  await app.setup()
  await app.start(request, { pauseDispatch: true })
})
test.afterEach(() => app.teardown())

function once(marker: string, menu: boolean): WorkflowSpec {
  return {
    name: marker,
    class: 'customer_facing',
    triggerType: 'message.created',
    triggerSettings: { frequencyCap: { type: 'once' } },
    live: true,
    graph: menu
      ? markerChain(
          marker,
          [
            {
              id: 'ask',
              type: 'reply_buttons',
              body: doc('Where can we help?'),
              options: [
                { key: 'orders', label: 'Orders' },
                { key: 'sales', label: 'Sales' },
              ],
              allowTyping: false,
            },
            { id: 'orders', type: 'message', body: doc('Order support') },
            { id: 'sales', type: 'message', body: doc('Sales support') },
          ],
          [
            { from: 'ask', to: 'orders', branch: 'orders' },
            { from: 'ask', to: 'sales', branch: 'sales' },
          ]
        )
      : markerChain(marker, [{ id: 'welcome', type: 'message', body: doc('Welcome') }]),
  }
}

function pendingVisitorDispatch(conversation: string) {
  const sql = supportDb()
  return pollFor('original dispatch to queue', async () => {
    const [row] = await sql`SELECT job_id FROM job_queue
          WHERE queue = 'workflow-dispatch' AND status = 'pending'
            AND payload->'event'->'data'->'message'->>'conversationId' = ${conversation}
            AND payload->'event'->'data'->'message'->>'senderType' = 'visitor'`
    return row?.job_id as string | undefined
  })
}

for (const [phase, when] of [
  ['welcome', 'before the first reply commits'],
  ['menu', 'after the buttons commit and before acknowledgement'],
  ['early', 'followed by a visitor answer before lease recovery'],
  ['answer', 'after the visitor answers the buttons'],
  ['downtime', 'followed by a long outage and a sweep'],
] as const) {
  test(`a crash ${when} recovers the same capped run`, async ({ page, request, marker }) => {
    const sql = supportDb()
    const menu = phase === 'menu' || phase === 'early'
    const answered = phase === 'answer'
    await withWorkflows([once(marker, menu || answered)], async ([workflowId]) => {
      const conversation = await widgetStartConversation(page, marker)
      if (answered) {
        // The widget can display the opening message before its dispatch
        // is queued. This fault targets the subsequent button answer.
        await pendingVisitorDispatch(conversation)
        await app.crash()
        await app.start(request)
        await waitForRun(conversation, workflowId, 'waiting')
        const choice = page.getByRole('button', { name: 'Orders', exact: true })
        await expect(choice).toBeVisible()
        await app.crash()
        await app.start(request, { pauseDispatch: true })
        await choice.click()
      }
      const cid = toUuid(conversation as `conversation_${string}`)
      const job = await pendingVisitorDispatch(conversation)
      await app.crash()

      // Allow the run, frequency cap and dispatch receipt to commit. Hold
      // only the chat lock in the reply's own transaction.
      const gate = await sql.reserve()
      try {
        await gate`BEGIN`
        await gate`SET LOCAL idle_in_transaction_session_timeout = '60s'`
        const [lock] = await gate`SELECT pg_backend_pid() AS pid FROM conversations
          WHERE id = ${cid} FOR SHARE`
        await app.start(request)
        const writer = await pollFor(
          'the reply transaction to lock the chat',
          async () => {
            const [blocked] =
              await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
            AND ${lock.pid} = ANY(pg_blocking_pids(pid)) AND query ILIKE '%select%last_message_preview%from%conversations%for no key update%'`
            return blocked
          },
          { timeoutMs: 15000 }
        )
        const run = await waitForRun(conversation, workflowId, 'running')
        expect(run.subject_principal_id).toBeTruthy()
        // Accepting the answer commits its history before the next reply.
        // The worker will die while that reply is still blocked.
        expect(await runEventKinds(run.id)).toEqual(
          answered ? ['started', 'block_sent', 'waiting', 'block_engaged'] : ['started']
        )
        expect(await messagesOf(conversation)).toHaveLength(answered ? 3 : 1)

        if (menu) {
          await sql.begin(async (tx) => {
            // Hold the acknowledgement so we can kill the app immediately
            // after the menu appears, regardless of the worker's speed.
            await tx`SET LOCAL lock_timeout = '8s'`
            // A submitted acknowledgement can outlive its worker. Rotate
            // the token inside this transaction before releasing the lock.
            const held = await tx`UPDATE job_queue SET lease_token = gen_random_uuid(),
              locked_until=now()+interval '15 minutes'
              WHERE job_id=${job} AND status='running' AND attempts=1 RETURNING id`
            expect(held).toHaveLength(1)
            await tx`SAVEPOINT timeline`
            // Originally the menu was visible while the block_sent FK
            // check was pending and no input wait existed.
            const [holder] = await tx`SELECT pg_backend_pid() AS pid FROM workflows
                 WHERE id=${run.workflow_id} FOR UPDATE`
            await gate`COMMIT`
            await pollFor('block_sent to reach the workflow', async () => {
              const [blocked] = await gate`SELECT pid FROM pg_stat_activity
                  WHERE datname=current_database() AND ${holder.pid} = ANY(pg_blocking_pids(pid))
                  AND query ILIKE '%insert%workflow_run_events%'`
              return blocked
            })
            const premature = await tx`SELECT id FROM conversation_messages
              WHERE conversation_id = ${cid} AND metadata->'block'->>'nodeId' = 'ask'`
            expect.soft(premature).toHaveLength(0)
            await tx`ROLLBACK TO SAVEPOINT timeline`
            await pollFor('the exact menu to be visible', async () => {
              const [posted] = await tx`SELECT id FROM conversation_messages
                WHERE conversation_id = ${cid} AND metadata->'block'->>'nodeId' = 'ask'`
              return posted
            })
            await app.crash()
          })
        } else {
          await crashDuringReply(app, gate, cid, writer.pid)
        }
      } finally {
        await gate`ROLLBACK`
        gate.release()
      }

      const [run] = await runsFor(conversation, workflowId)
      expect(run.state).toBe(menu ? 'waiting' : 'running')
      const before = await messagesOf(conversation)
      expect(before).toHaveLength(answered ? 3 : menu ? 2 : 1)
      if (phase === 'early') {
        // The retry is not available yet. An already visible menu must
        // accept the customer's answer without waiting for lease expiry.
        await app.start(request)
        await page.getByRole('button', { name: 'Orders', exact: true }).click()
        await waitForRun(conversation, workflowId, 'done', 15000)
      }
      const expired = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
        WHERE job_id=${job} AND status='running' AND attempts=1 RETURNING id`
      expect(expired).toHaveLength(1)
      if (phase === 'downtime') {
        // Recovery must still win if the stale-run sweep gets there first.
        await sql`UPDATE workflow_runs SET started_at = now() - interval '1 hour' WHERE id = ${run.id}`
        await app.start(request, { pauseDispatch: true })
        await runSweep(request, 'workflow-sweep')
        await app.crash()
        expect(await runsFor(conversation, workflowId)).toMatchObject([
          { id: run.id, state: 'running' },
        ])
      }
      await app.start(request)
      await pollFor(
        'the reaper to redeliver the original dispatch',
        async () => {
          const [row] = await sql`SELECT id FROM job_queue WHERE job_id=${job}
          AND status='succeeded' AND attempts=2`
          return row
        },
        { timeoutMs: 20000 }
      )

      const messages = await messagesOf(conversation)
      if (phase === 'menu') {
        expect(messages.map((m) => m.id)).toEqual(before.map((m) => m.id))
        expect(await runsFor(conversation, workflowId)).toMatchObject([
          { id: run.id, state: 'waiting', cursor: { waitKind: 'input', resumeNodeId: 'ask' } },
        ])
        await page.getByRole('button', { name: 'Orders', exact: true }).click()
        await waitForRun(conversation, workflowId, 'done', 15000)
      }
      if (menu || answered) {
        expect((await messagesOf(conversation)).map((m) => m.content)).toEqual([
          marker,
          'Where can we help?\n[Orders] [Sales]',
          'Orders',
          'Order support',
        ])
      } else {
        expect(messages.map((m) => m.content)).toEqual([marker, 'Welcome'])
      }
      expect(await runsFor(conversation, workflowId)).toMatchObject([{ id: run.id, state: 'done' }])
      expect((await runsFor(conversation, workflowId))[0].cursor).not.toHaveProperty('checkpoint')
      const events = await runEventKinds(run.id)
      expect(events.filter((k) => k === 'started')).toHaveLength(1)
      expect(events.filter((k) => k === 'completed')).toHaveLength(1)
      expect(events.filter((k) => k === 'block_sent')).toHaveLength(menu || answered ? 2 : 1)
      expect(events.filter((k) => k === 'waiting')).toHaveLength(menu || answered ? 1 : 0)
      expect(events.filter((k) => k === 'block_engaged')).toHaveLength(menu || answered ? 1 : 0)
    })
  })
}
