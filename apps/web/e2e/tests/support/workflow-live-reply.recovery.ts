/** Check a single connected Messenger tab and an agent's inbox stream.
 * Cancel only the inbox details read once the reply and event are durable.
 * Reloading or polling the transcript would hide a missing live message. */
import { fromUuid, toUuid, type ConversationId } from '@quackback/ids'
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
import { openInbox } from '../../support/access-streams'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { sink } from '../../support/webhook-sink-client'
import {
  CLIENT_IP_HEADER,
  bodyOf,
  clientIpFor,
  expectSigned,
  subscribe,
  unsubscribe,
} from '../../support/webhooks'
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
    authors: replies.map((m) => m.principal_id && fromUuid('principal', m.principal_id)),
    events: events.map((e) => e.id),
  }
}

for (const mode of ['control', 'reply', 'menu'] as const) {
  test(
    'live Messenger delivery after saving a workflow ' + mode,
    async ({ baseURL, request, page, marker, playwright, newTeammate }) => {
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
      let inbox: Awaited<ReturnType<typeof openInbox>> | undefined
      const hook = await subscribe(api, marker, ['message.created'])
      const sql = supportDb()
      const menu = mode === 'menu'
      const question = menu
        ? 'Which order do you need help with?'
        : 'Our team is checking your order.'
      const graph = menu
        ? markerChain(
            marker,
            [
              {
                id: 'ask',
                type: 'reply_buttons',
                body: doc(question),
                options: [
                  { key: 'current', label: 'Current order' },
                  { key: 'earlier', label: 'Earlier order' },
                ],
                allowTyping: false,
              },
              { id: 'finish', type: 'action', action: { type: 'close' } },
              { id: 'other', type: 'action', action: { type: 'close' } },
            ],
            [
              { from: 'ask', to: 'finish', branch: 'current' },
              { from: 'ask', to: 'other', branch: 'earlier' },
            ]
          )
        : markerChain(marker, [{ id: 'ack', type: 'message', body: doc(question) }])
      const workflow: WorkflowSpec = {
        name: marker,
        live: true,
        class: 'customer_facing',
        triggerType: 'message.created',
        triggerSettings: { frequencyCap: { type: 'once' } },
        graph,
      }
      try {
        await withWorkflows([workflow], async ([id]) => {
          const chat = await widgetStartConversation(page, marker)
          await acknowledged(chat, hook.id, 'visitor')
          const job = await pollFor('the visitor dispatch', async () => {
            const [row] = await sql`UPDATE job_queue SET run_at=now()+interval '1 hour'
            WHERE queue='workflow-dispatch' AND status='pending'
            AND payload#>>'{event,data,message,conversationId}'=${chat}
            AND payload#>>'{event,data,message,senderType}'='visitor' RETURNING job_id`
            return row
          })
          // Unload the first widget before restart. Its reconnect can
          // otherwise race the next document and count as a second stream.
          await page.goto('about:blank')
          await app.crash()
          await app.start(request)
          const cdp = await page.context().newCDPSession(page)
          await cdp.send('Network.enable')
          const frames: string[] = []
          const senders: unknown[] = []
          cdp.on('Network.eventSourceMessageReceived', ({ data }) => {
            if (!data.includes(question)) return
            const f = JSON.parse(data)
            if (
              f.kind === 'message' &&
              f.conversationId === chat &&
              f.message.senderType === 'agent'
            ) {
              frames.push(f.message.id)
              senders.push(f.message.author?.principalId)
            }
          })
          let streams = 0
          page.on('response', (r) => {
            const url = new URL(r.url())
            if (
              url.pathname === '/api/chat/stream' &&
              url.searchParams.get('conversationId') === chat &&
              r.ok()
            )
              streams++
          })
          await page.goto('/widget')
          await page.getByRole('button', { name: /^(?:\d+ unread )?Messages$/ }).click()
          await page.getByText(marker).first().click({ timeout: 14000 })
          await expect(page.getByText(marker, { exact: true })).toBeVisible()
          await expect.poll(() => streams, { timeout: 12000 }).toBe(1)
          inbox = await openInbox(teammate)
          const release = () => sql`UPDATE job_queue SET run_at=now() WHERE job_id=${job.job_id}`
          if (mode === 'control') await release()
          else {
            // First let the workflow resolve its conditions. Block only the
            // presentation read made immediately after the reply commits.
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
                await tx`LOCK TABLE conversation_tag_assignments IN ACCESS EXCLUSIVE MODE`
                const [hold] = await tx`SELECT pg_backend_pid() AS pid`
                await unlock()
                const statement = '%select%conversation_tag_assignments%'
                const reader = await blocked(hold.pid, statement)
                const saved = await receipts(chat)
                expect(saved.messages).toHaveLength(1)
                expect(saved.events).toEqual(saved.messages)
                const [cancelled] =
                  await sql`SELECT pg_cancel_backend(pid) AS ok FROM pg_stat_activity
                WHERE datname=current_database() AND pid=${reader.pid}
                AND ${hold.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${statement}`
                expect(cancelled.ok).toBe(true)
                await pollFor('the selected inbox read to stop', async () => {
                  const [active] = await sql`SELECT pid FROM pg_stat_activity
                  WHERE datname=current_database() AND pid=${reader.pid} AND ${hold.pid}=ANY(pg_blocking_pids(pid))`
                  return active ? null : true
                })
              })
            } finally {
              await unlock()
            }
          }
          await pollFor('the original queue job to finish', async () => {
            const [row] =
              await sql`SELECT id FROM job_queue WHERE job_id=${job.job_id} AND status='succeeded'`
            return row
          })
          const saved = await receipts(chat)
          expect(saved.messages).toHaveLength(1)
          expect(saved.events).toEqual(saved.messages)
          await acknowledged(chat, hook.id, 'agent')
          const delivered = (await sink.deliveries(marker)).filter((d) => d.body.includes(question))
          expect(delivered).toHaveLength(1)
          expectSigned(delivered[0], hook.secret)
          expect(bodyOf(delivered[0])).toMatchObject({
            data: { message: { id: saved.messages[0], conversationId: chat } },
          })
          const message = page.getByText(question, { exact: true })
          await expect.soft(message).toBeVisible({ timeout: 8000 })
          expect(streams).toBe(1)
          expect.soft(frames).toEqual(saved.messages)
          expect(saved.authors[0]).toBeTruthy()
          expect.soft(senders).toEqual(saved.authors)
          const frame = await inbox.waitFor((e) => e.data.message?.id === saved.messages[0])
          expect(frame.data.conversationId).toBe(chat)
          expect(frame.data.message).toMatchObject({ author: { principalId: saved.authors[0] } })
          expect(!!frame.data.conversationUpdated).toBe(mode === 'control')
          if (menu) {
            const choice = page.getByRole('button', { name: 'Current order', exact: true })
            await choice.click()
            await expect(choice).toHaveCount(0)
            expect(
              (await messagesOf(chat)).filter((m) => m.content === 'Current order')
            ).toHaveLength(1)
          }
          const [run] = await runsFor(chat, id)
          await waitForRun(chat, id, 'done', 12000)
          expect((await runEventKinds(run.id)).filter((k) => k === 'block_sent')).toHaveLength(1)
          expect(await receipts(chat)).toEqual(saved)
          expect(frames).toEqual(saved.messages)
          expect(
            (await sink.deliveries(marker)).filter((d) => d.body.includes(question))
          ).toHaveLength(1)
          await cdp.detach()
        })
      } finally {
        inbox?.close()
        await unsubscribe(api, hook)
        await api.dispose()
      }
    }
  )
}
