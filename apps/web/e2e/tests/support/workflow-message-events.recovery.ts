/** A workflow reply goes to both the widget and message.created subscribers.
 * Interrupt the event write, then recover the original dispatch on a real worker. */
import { fromUuid, toUuid, type ConversationId } from '@quackback/ids'
import {
  doc,
  markerChain,
  messagesOf,
  runEventKinds,
  runsFor,
  waitForRun,
  widgetSend,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { sink } from '../../support/webhook-sink-client'
import {
  CLIENT_IP_HEADER,
  bodyOf,
  clientIpFor,
  deliveriesOf,
  expectSigned,
  subscribe,
  unsubscribe,
} from '../../support/webhooks'
import { widgetTab } from '../../support/widget-portal'
import { createSupportApiKey } from '../../utils/db-helpers'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(() => app.setup())
test.afterEach(() => app.teardown())

function blocked(pid: number, statement: string) {
  return pollFor(
    'the workflow to block on ' + statement,
    async () => {
      const [row] =
        await supportDb()`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
   AND ${pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${statement}`
      return row
    },
    { timeoutMs: 20000 }
  )
}

/** A receiver can see the HTTP request just before the worker commits its
 * acknowledgement. Keep that independent race out of these tests. */
function acknowledged(chat: string, endpoint: string, sender: 'agent' | 'visitor') {
  return pollFor(
    sender + ' webhook acknowledgement',
    async () => {
      const jobs = await supportDb()`SELECT status FROM job_queue WHERE queue='events'
    AND payload->>'hookType'='webhook' AND payload#>>'{config,webhookId}'=${endpoint}
    AND payload#>>'{event,data,message,conversationId}'=${chat}
    AND payload#>>'{event,data,message,senderType}'=${sender}`
      if (!jobs.some((job) => job.status === 'succeeded')) return null
      expect(jobs).toHaveLength(1)
      return true
    },
    { timeoutMs: 20000 }
  )
}

async function receipts(chat: string) {
  const events = await supportDb()`SELECT payload#>>'{message,id}' AS id FROM events
   WHERE type='message.created' AND entity_id=${chat} AND payload#>>'{message,senderType}'='agent'`
  const replies = (await messagesOf(chat)).filter((m) => m.sender_type === 'agent')
  return {
    messages: replies.map((m) => fromUuid('conversation_msg', m.id)),
    events: events.map((e) => e.id),
  }
}

for (const [phase, name] of [
  ['event', 'a crash during the message event recovers one workflow reply and one signed webhook'],
  ['inbox', 'a crash after the reply commits preserves the same message event on retry'],
  ['reject', 'a rejected message event leaves the workflow reply unposted'],
  ['control', 'an uninterrupted workflow reply emits one signed message event'],
] as const) {
  test(name, async ({ baseURL, request, page, marker, playwright, newTeammate }) => {
    await app.start(request, { pauseDispatch: true })
    const teammate = await newTeammate({ roleKey: 'admin' })
    const api = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: {
        authorization: 'Bearer ' + createSupportApiKey(teammate.email),
        [CLIENT_IP_HEADER]: clientIpFor(marker),
        connection: 'close',
      },
    })
    const text = 'Our team has your request.'
    const rule: WorkflowSpec = {
      name: marker,
      class: 'customer_facing',
      triggerType: 'message.created',
      live: true,
      triggerSettings: { frequencyCap: { type: 'once' } },
      graph: markerChain(marker, [{ id: 'receipt', type: 'message', body: doc(text) }]),
    }
    const sql = supportDb()
    const hook = await subscribe(api, marker, ['message.created'])
    try {
      await withWorkflows([rule], async ([id]) => {
        const chat = await widgetStartConversation(page, marker)
        const [opening] = await deliveriesOf(marker, 'message.created', chat)
        expectSigned(opening, hook.secret)
        await acknowledged(chat, hook.id, 'visitor')
        const job = await pollFor('visitor message dispatch', async () => {
          const [row] = await sql`UPDATE job_queue SET run_at=now()+interval '1 hour'
       WHERE queue='workflow-dispatch' AND status='pending'
       AND payload#>>'{event,data,message,conversationId}'=${chat}
       AND payload#>>'{event,data,message,senderType}'='visitor' RETURNING job_id`
          return row
        })
        await app.crash()
        // Stop the next crash at the workflow boundary. A hook must not claim
        // the new event before the process dies (its lease is independent).
        await app.start(request, { pauseEvents: phase === 'event' || phase === 'inbox' })
        const release = () => sql`UPDATE job_queue SET run_at=now() WHERE job_id=${job.job_id}`
        const reject = phase === 'reject'
        const afterCommit = phase === 'inbox'
        if (phase === 'control') await release()
        else {
          // Let matching and tag reads finish. Then stop at the event INSERT
          // or at the inbox read immediately after the message commits.
          const gate = await sql.reserve()
          let open = true
          const unlock = async () => {
            if (!open) return
            open = false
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
       WHERE id=${toUuid(chat as ConversationId)} FOR SHARE`
            await release()
            await blocked(
              lock.pid,
              '%select%last_message_preview%from%conversations%for no key update%'
            )
            await sql.begin(async (tx) => {
              await tx`SET LOCAL lock_timeout='9s'`
              if (!afterCommit) await tx`LOCK TABLE events IN SHARE MODE`
              else await tx`LOCK TABLE conversation_tag_assignments IN ACCESS EXCLUSIVE MODE`
              const [hold] = await tx`SELECT pg_backend_pid() AS pid`
              await unlock()
              const statement = afterCommit
                ? '%select%conversation_tag_assignments%'
                : '%insert%events%'
              const writer = await blocked(hold.pid, statement)
              const saved = await receipts(chat)
              if (reject) {
                const [cancelled] =
                  await sql`SELECT pg_cancel_backend(pid) AS ok FROM pg_stat_activity
       WHERE datname=current_database() AND pid=${writer.pid} AND ${hold.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${statement}`
                expect(cancelled.ok).toBe(true)
                await pollFor('the cancelled write to release its lock', async () => {
                  const [row] =
                    await sql`SELECT pid FROM pg_stat_activity WHERE pid=${writer.pid} AND datname=current_database() AND ${hold.pid}=ANY(pg_blocking_pids(pid))`
                  return row ? null : true
                })
              } else await app.crash()
              expect.soft(saved.messages).toHaveLength(afterCommit ? 1 : 0)
              expect.soft(saved.events).toEqual(saved.messages)
            })
          } finally {
            await unlock()
          }
          if (!reject) {
            // Leave before the retry sends the reply so it stays unread.
            if (phase === 'event') await page.goto('about:blank')
            // The old implementation could finish the job before writing its event.
            await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
       WHERE job_id=${job.job_id} AND status='running'`
            await app.start(request)
          }
        }
        await pollFor(
          'original dispatch to succeed',
          async () => {
            const [row] =
              await sql`SELECT id FROM job_queue WHERE job_id=${job.job_id} AND status='succeeded'`
            return row
          },
          { timeoutMs: 25000 }
        )
        const run = await waitForRun(chat, id, ['done', 'interrupted'])
        expect(await runsFor(chat, id)).toHaveLength(1)
        const history = await runEventKinds(run.id)
        // Reconnect with the original visitor. Read the stored thread even
        // if the process was killed before publishing its realtime update.
        if (phase === 'event') {
          await page.goto('/widget')
          await expect(page.getByRole('button', { name: /^\d+ unread Messages$/ })).toBeVisible({
            timeout: 15_000,
          })
        } else {
          await page.reload()
        }
        await widgetTab(page, 'Messages').click({ timeout: 15_000 })
        await page.getByText(marker).or(page.getByText(text)).first().click()
        await expect(page.getByText(marker, { exact: true })).toBeVisible()
        const reply = page.getByText(text, { exact: true })
        const saved = await receipts(chat)
        if (reject) {
          await expect(reply).toHaveCount(0)
          expect.soft(run.state).toBe('interrupted')
          expect.soft(history).toContain('action_failed:send_block')
          expect.soft(history).not.toContain('block_sent')
          expect.soft(saved).toEqual({ messages: [], events: [] })
          expect((await sink.deliveries(marker)).filter((d) => d.body.includes(text))).toHaveLength(
            0
          )
          // The failed send still counted as a start. A second matching
          // message from this visitor must respect the once-only cap.
          expect(history.filter((k) => k === 'started')).toHaveLength(1)
          expect(run.subject_principal_id).not.toBeNull()
          const followUp = marker + ' again'
          await widgetSend(page, followUp)
          await pollFor('second visitor message to finish dispatch', async () => {
            const [row] = await sql`SELECT job_id FROM job_queue
              WHERE queue='workflow-dispatch' AND status='succeeded'
              AND payload#>>'{event,data,message,conversationId}'=${chat}
              AND payload#>>'{event,data,message,senderType}'='visitor'
              AND payload#>>'{event,data,message,content}'=${followUp}`
            return row
          })
          expect(await runsFor(chat, id)).toHaveLength(1)
          expect(await receipts(chat)).toEqual({ messages: [], events: [] })
          return
        }
        expect(run.state).toBe('done')
        expect(history.filter((k) => k === 'block_sent')).toHaveLength(1)
        expect(saved.messages).toHaveLength(1)
        await expect(reply).toBeVisible()
        expect(saved.events).toEqual(saved.messages)
        await acknowledged(chat, hook.id, 'agent')
        const delivered = (await sink.deliveries(marker)).filter((d) => d.body.includes(text))
        expect(delivered).toHaveLength(1)
        expectSigned(delivered[0], hook.secret)
        expect(await receipts(chat)).toEqual(saved)
        expect(bodyOf(delivered[0])).toMatchObject({
          type: 'message.created',
          data: {
            isFirstMessage: false,
            message: {
              id: saved.messages[0],
              senderType: 'agent',
              conversationId: chat,
              content: text,
            },
          },
        })
      })
    } finally {
      await unsubscribe(api, hook)
      await api.dispose()
    }
  })
}
