/** Slow deliveries for one chat must not hold another visitor's workflow. */
import { toUuid, type WebhookId } from '@quackback/ids'
import {
  doc,
  markerChain,
  runsFor,
  waitForRun,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { fnOk } from '../../support/sla-csat'
import {
  CLIENT_IP_HEADER,
  clientIpFor,
  deliveriesOf,
  expectSigned,
  subscribe,
  unsubscribe,
} from '../../support/webhooks'
import { createSupportApiKey } from '../../utils/db-helpers'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(() => app.setup())
test.afterEach(() => app.teardown())

const kind = 'conversation.status_changed'

function menu(marker: string): WorkflowSpec {
  return {
    name: 'Order help ' + marker,
    class: 'customer_facing',
    triggerType: 'message.created',
    live: true,
    graph: markerChain(
      marker,
      [
        {
          id: 'ask',
          type: 'reply_buttons',
          body: doc('What do you need help with?'),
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
    ),
  }
}

async function waitingForStats(chat: string) {
  const [row] = await supportDb()`SELECT count(*)::int AS held FROM job_queue j
    JOIN hook_deliveries d ON d.job_id = j.dedupe_key
    WHERE j.queue = 'events' AND j.status = 'running' AND d.outcome = 'completed'
    AND j.payload->>'hookType' = 'webhook'
    AND j.payload#>>'{event,data,conversation,id}' = ${chat}`
  return row.held
}

async function visitorHandoff(chat: string) {
  const [row] = await supportDb()`SELECT j.job_id, j.status, j.attempts, d.status AS dispatch
    FROM job_queue j LEFT JOIN job_queue d ON d.queue = 'workflow-dispatch'
    AND d.payload#>>'{event,id}' = j.payload#>>'{event,id}'
    WHERE j.queue='events' AND j.payload->>'hookType' = 'workflow'
    AND j.payload#>>'{event,data,message,conversationId}' = ${chat}
    AND j.payload#>>'{event,data,message,senderType}' = 'visitor'`
  return row
}

for (const count of [4, 5, 6]) {
  test(
    'an unrelated visitor gets a working menu with ' + count + ' slow webhooks',
    async ({ baseURL, browser, page, request, marker, playwright, newTeammate }) => {
      await app.start(request)
      const person = await newTeammate({ roleKey: 'admin' })
      const admin = await person.api(playwright)
      const api = await playwright.request.newContext({
        baseURL,
        extraHTTPHeaders: {
          authorization: 'Bearer ' + createSupportApiKey(person.email),
          [CLIENT_IP_HEADER]: clientIpFor(marker),
          connection: 'close',
        },
      })
      const guest = await browser.newPage({ baseURL })
      const capacity = Math.min(count, 5)
      const hooks: (Awaited<ReturnType<typeof subscribe>> & {
        channel: string
      })[] = []
      try {
        const first = await widgetStartConversation(page, 'Earlier request ' + marker.slice(-12))
        for (let i = 0; i < count; i++) {
          const channel = marker + '-' + i
          hooks.push({ ...(await subscribe(api, channel, [kind])), channel })
        }
        await withWorkflows([menu(marker)], async ([id]) => {
          const sql = supportDb()
          const button = guest.getByRole('button', {
            name: 'Orders',
            exact: true,
          })
          // Keep the real webhook jobs busy just after the receiver responds.
          // Only their statistics writes wait. No HTTP timeout or fake worker.
          const chat = await sql.begin(async (tx) => {
            await tx`SET LOCAL idle_in_transaction_session_timeout = '60s'`
            const locked = await tx`SELECT id FROM webhooks
            WHERE id IN ${tx(hooks.map((h) => toUuid(h.id as WebhookId)))} FOR NO KEY UPDATE`
            expect(locked).toHaveLength(count)
            await fnOk(admin, 'setConversationStatusFn', {
              conversationId: first,
              status: 'closed',
            })
            await expect.poll(() => waitingForStats(first), { timeout: 15000 }).toBe(capacity)
            const visitor = await widgetStartConversation(guest, marker)
            const job = await pollFor('the new visitor’s workflow hook', () =>
              visitorHandoff(visitor)
            )
            await expect
              .configure({ soft: true })
              .poll(() => visitorHandoff(visitor), {
                message: 'Dispatch should finish while the earlier deliveries are still running',
                timeout: 12000,
              })
              .toMatchObject({
                job_id: job.job_id,
                status: 'succeeded',
                attempts: 1,
                dispatch: 'succeeded',
              })
            const atCheck = await visitorHandoff(visitor)

            if (atCheck.dispatch === 'succeeded') await expect(button).toBeVisible()
            expect(await waitingForStats(first)).toBe(capacity)
            if (count > capacity) {
              const pending = await sql`SELECT job_id, attempts FROM job_queue
                WHERE queue='events' AND status='pending' AND payload->>'hookType'='webhook'
                AND payload#>>'{event,data,conversation,id}'=${first}`
              expect(pending).toMatchObject([{ attempts: 0 }])
            }
            return visitor
          })
          await expect.poll(() => waitingForStats(first), { timeout: 15000 }).toBe(0)
          for (const h of hooks) {
            const received = await deliveriesOf(h.channel, kind, first)
            expect(received).toHaveLength(1)
            expectSigned(received[0], h.secret)
          }
          await expect(button).toBeVisible({ timeout: 20000 })
          await button.click()
          await waitForRun(chat, id, 'done', 15000)
          await expect(guest.getByText('Order support', { exact: true })).toBeVisible()
          expect(await runsFor(chat, id)).toHaveLength(1)
        })
      } finally {
        for (const hook of hooks) await unsubscribe(api, hook)
        await Promise.all([guest.close(), admin.dispose(), api.dispose()])
      }
    }
  )
}
