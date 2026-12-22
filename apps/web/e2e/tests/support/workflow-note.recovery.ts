/** The internal note, its event and progress must agree on either side
 * of a worker crash. The next action is the only customer-visible reply. */
import { toUuid, type ConversationId } from '@quackback/ids'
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
import { RecoveryApp } from '../../support/recovery-app'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(async ({ request }) => {
  await app.setup()
  await app.start(request, { pauseDispatch: true })
})
test.afterEach(() => app.teardown())

async function blocked(pid: number, statement: string, writer?: number) {
  return pollFor(
    'the note worker to reach ' + statement,
    async () => {
      const [waiting] = await supportDb()`SELECT pid FROM pg_stat_activity
      WHERE datname=current_database() AND ${pid}=ANY(pg_blocking_pids(pid))
      AND pid=coalesce(${writer ?? null}::int,pid) AND query ILIKE ${statement}`
      return waiting
    },
    { timeoutMs: 20000 }
  )
}

async function notes(chat: string) {
  const records = (await messagesOf(chat)).filter((m) => m.is_internal)
  const events = await supportDb()`SELECT id FROM events
    WHERE type='message.note_created' AND entity_id=${chat}`
  return { notes: records.map((m) => m.content), events: events.length }
}

for (const { title, afterCommit, crash } of [
  {
    title: 'a crash before an internal note commits recovers one note and the next reply',
    afterCommit: false,
    crash: true,
  },
  {
    title: 'a crash after an internal note commits recovers one note and the next reply',
    afterCommit: true,
    crash: true,
  },
  {
    title: 'an internal note event write failure rolls the note back and stops the reply',
    afterCommit: false,
    crash: false,
  },
  {
    title: 'an inbox read failure after an internal note commits still allows the next reply',
    afterCommit: true,
    crash: false,
  },
]) {
  test(title, async ({ request, page, marker }) => {
    const note = 'Billing review ' + marker
    const answer = 'I’ve asked our billing team to check.'
    const workflow: WorkflowSpec = {
      name: marker,
      class: 'customer_facing',
      triggerType: 'message.created',
      triggerSettings: { frequencyCap: { type: 'once' } },
      live: true,
      graph: markerChain(marker, [
        { id: 'internal', type: 'action', action: { type: 'add_note', body: note } },
        { id: 'confirm', type: 'message', body: doc(answer) },
      ]),
    }
    const sql = supportDb()
    await withWorkflows([workflow], async ([id]) => {
      const chat = await widgetStartConversation(page, marker)
      const job = await pollFor('visitor message dispatch', async () => {
        const [row] = await sql`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch'
          AND status='pending' AND payload#>>'{event,data,message,conversationId}'=${chat}
          AND payload#>>'{event,data,message,senderType}'='visitor'`
        return row
      })
      await app.crash()
      const gate = await sql.reserve()
      let held = true
      let runId: string
      const release = async () => {
        if (!held) return
        held = false
        try {
          await gate`ROLLBACK`
        } finally {
          gate.release()
        }
      }
      try {
        await gate`BEGIN`
        await gate`SET LOCAL idle_in_transaction_session_timeout='60s'`
        const [lock] = await gate`SELECT pg_backend_pid() AS pid FROM conversations
          WHERE id=${toUuid(chat as ConversationId)} FOR NO KEY UPDATE`
        await app.start(request)
        const writer = await blocked(lock.pid, '%update%conversations%updated_at%')
        runId = (await waitForRun(chat, id, 'running')).id
        expect(await notes(chat)).toEqual({ notes: [], events: 0 })
        if (crash && !afterCommit) {
          await app.crash()
        } else {
          // The event is written in the note transaction. The inbox only
          // reads tags for its response once that transaction has committed.
          const statement = afterCommit
            ? '%select%conversation_tag_assignments%'
            : '%insert%events%'
          await sql.begin(async (tx) => {
            await tx`SET LOCAL lock_timeout='9s'`
            if (afterCommit)
              await tx`LOCK TABLE conversation_tag_assignments IN ACCESS EXCLUSIVE MODE`
            else await tx`LOCK TABLE events IN SHARE MODE`
            const [hold] = await tx`SELECT pg_backend_pid() AS pid`
            await release()
            const pending = await blocked(hold.pid, statement, afterCommit ? undefined : writer.pid)
            expect
              .soft(await notes(chat))
              .toEqual(afterCommit ? { notes: [note], events: 1 } : { notes: [], events: 0 })
            if (crash) {
              await app.crash()
              return
            }
            const [stopped] = await sql`SELECT pg_cancel_backend(pid) AS ok FROM pg_stat_activity
              WHERE pid=${pending.pid} AND datname=current_database() AND ${hold.pid}=ANY(pg_blocking_pids(pid))
              AND query ILIKE ${statement}`
            expect(stopped.ok).toBe(true)
            await pollFor('query to leave lock queue', async () => {
              const [wait] =
                await sql`SELECT pid FROM pg_stat_activity WHERE pid=${pending.pid} AND datname=current_database() AND ${hold.pid}=ANY(pg_blocking_pids(pid))`
              return wait ? null : true
            })
          })
        }
      } finally {
        await release()
      }
      if (crash) {
        expect(await runsFor(chat, id)).toMatchObject([{ id: runId, state: 'running' }])
        const expired = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
        WHERE job_id=${job.job_id} AND status='running' AND attempts=1 RETURNING id`
        expect(expired).toHaveLength(1)
        await app.start(request)
        await pollFor(
          'original job to finish on retry',
          async () => {
            const [row] = await sql`SELECT id FROM job_queue WHERE job_id=${job.job_id}
          AND attempts=2 AND status='succeeded'`
            return row
          },
          { timeoutMs: 25000 }
        )
      } else {
        await waitForRun(chat, id, ['done', 'interrupted'], 20000)
      }
      const rolledBack = !crash && !afterCommit
      expect
        .soft(await runsFor(chat, id))
        .toMatchObject([{ id: runId, state: rolledBack ? 'interrupted' : 'done' }])
      const history = await runEventKinds(runId)
      expect.soft(history).not.toContain('action_outcome_unknown:add_note')
      if (rolledBack) expect.soft(history).toContain('action_failed:add_note')
      expect.soft(history.filter((k) => k === 'completed')).toHaveLength(rolledBack ? 0 : 1)
      expect
        .soft(await notes(chat))
        .toEqual(rolledBack ? { notes: [], events: 0 } : { notes: [note], events: 1 })
      expect
        .soft((await messagesOf(chat)).filter((m) => !m.is_internal).map((m) => m.content))
        .toEqual(rolledBack ? [marker] : [marker, answer])
    })
  })
}
