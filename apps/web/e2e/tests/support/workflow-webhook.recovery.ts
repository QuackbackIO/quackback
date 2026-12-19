/** Standard outgoing webhooks have their own queue and delivery receipts.
 * Exercise a status change with both a workflow and a signed webhook. */
import { toUuid, type WebhookId } from '@quackback/ids'
import {
  messagesOf,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { fnOk } from '../../support/sla-csat'
import { sink } from '../../support/webhook-sink-client'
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
const kind = 'conversation.status_changed'
test.beforeEach(() => app.setup())
test.afterEach(() => app.teardown())

async function delivery(chat: string) {
  const [row] = await supportDb()`SELECT j.job_id, j.status, j.attempts, j.last_error,
      j.payload#>>'{event,id}' AS event_id, coalesce(j.dedupe_key,j.job_id) AS receipt, d.outcome
      FROM job_queue j LEFT JOIN hook_deliveries d ON d.job_id=coalesce(j.dedupe_key,j.job_id)
      WHERE j.queue='events' AND j.payload->>'hookType'='webhook'
      AND j.payload#>>'{event,data,conversation,id}'=${chat} AND j.payload#>>'{event,type}'=${kind}`
  return row
}

async function waitForDelivery(
  chat: string,
  state: 'pending' | 'completed' | 'settled',
  timeoutMs = 25000
) {
  return pollFor(
    'the webhook to reach ' + state,
    async () => {
      const job = await delivery(chat)
      if (!job) return null
      if (state === 'settled')
        return job.attempts >= 2 && ['succeeded', 'failed'].includes(job.status) ? job : null
      return (state === 'pending' ? job.status === 'pending' : job.outcome === 'completed')
        ? job
        : null
    },
    { timeoutMs }
  )
}

// Delivery is at-least-once (docs/webhooks/conversation-events.md): a send
// interrupted by a crash is sent again with the same event id.
for (const [phase, name] of [
  ['preparing', 'a crash before a webhook request retries one signed delivery'],
  ['sending', 'a webhook interrupted while sending is sent again after restart'],
  [
    'sending, restarted within the lease',
    'a webhook interrupted while sending is sent again once its claim goes stale',
  ],
  ['confirmed', 'a confirmed webhook survives a crash before queue acknowledgement'],
] as const) {
  test(name, async ({ baseURL, request, page, marker, playwright, newTeammate }) => {
    const preparing = phase === 'preparing'
    const uncertain = phase.startsWith('sending')
    await app.start(request, { pauseHooks: preparing })
    const teammate = await newTeammate({ roleKey: 'admin' })
    const actor = await teammate.api(playwright)
    const api = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: {
        authorization: 'Bearer ' + createSupportApiKey(teammate.email),
        [CLIENT_IP_HEADER]: clientIpFor(marker),
        connection: 'close',
      },
    })
    const rule: WorkflowSpec = {
      name: 'After close ' + marker,
      triggerType: kind,
      class: 'background',
      live: true,
      graph: {
        nodes: [
          { id: 'start', type: 'trigger' },
          { id: 'notify', type: 'action', action: { type: 'add_note', body: 'Close recorded' } },
        ],
        edges: [{ from: 'start', to: 'notify' }],
      },
    }
    const sql = supportDb()
    const hook = await subscribe(api, marker, [kind])
    const webhookId = toUuid(hook.id as WebhookId)
    try {
      await withWorkflows([rule], async () => {
        const chat = await widgetStartConversation(page, marker)
        const close = () =>
          fnOk(actor, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
        if (preparing) {
          // Let the relay resolve the target. Stop the hook at its first
          // read of the endpoint, before it could submit an HTTP request.
          await close()
          const pending = await waitForDelivery(chat, 'pending')
          await sql`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${pending.job_id}`
          await app.crash()
          await app.start(request)
          await sql.begin(async (tx) => {
            await tx`SET LOCAL lock_timeout='10s'`
            await tx`LOCK TABLE webhooks IN ACCESS EXCLUSIVE MODE`
            const [lock] = await tx`SELECT pg_backend_pid() AS pid`
            await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${pending.job_id}`
            await pollFor(
              'the endpoint read to block',
              async () => {
                const [row] =
                  await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
              AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%select%webhooks%'`
                return row
              },
              { timeoutMs: 15000 }
            )
            expect(await sink.deliveries(marker)).toHaveLength(0)
            await app.crash()
          })
        } else if (uncertain) {
          await sink.respondWith(marker, 'hold')
          await close()
          const [first] = await deliveriesOf(marker, kind, chat, { timeoutMs: 20000 })
          expectSigned(first, hook.secret)
          await app.crash()
          await sink.respondWith(marker, null)
        } else {
          // The receipt has been written. Hold the endpoint statistics
          // update so the queue has not acknowledged the job yet.
          await sql.begin(async (tx) => {
            await tx`SELECT id FROM webhooks WHERE id=${webhookId} FOR NO KEY UPDATE`
            await close()
            await waitForDelivery(chat, 'completed')
            await app.crash()
          })
        }
        const job = await delivery(chat)
        expect(job).toMatchObject({ status: 'running', attempts: 1 })
        if (phase === 'sending') {
          // The queue only reruns a crashed job after its lease expires, so
          // the send claim is at least that old by then.
          await sql`UPDATE hook_deliveries SET processed_at=now()-interval '2 minutes' WHERE job_id=${job.receipt}`
        }
        // Both workers can have outstanding claims for this close.
        await sql`UPDATE job_queue SET locked_until=now()-interval '1 second'
        WHERE status='running' AND queue IN ('events','workflow-dispatch')
          AND payload#>>'{event,data,conversation,id}'=${chat} AND payload#>>'{event,type}'=${kind}`
        await app.start(request)
        // A claim younger than the events lease (60s) is retried once it goes stale.
        const settled = await waitForDelivery(chat, 'settled', uncertain ? 100000 : 25000)
        await pollFor(
          'the independent close action',
          async () => (await messagesOf(chat)).find((m) => m.content === 'Close recorded'),
          { timeoutMs: 25000 }
        )
        expect((await messagesOf(chat)).filter((m) => m.content === 'Close recorded')).toHaveLength(
          1
        )
        const deliveries = await sink.deliveries(marker)
        expect.soft(deliveries.length).toBe(uncertain ? 2 : 1)
        for (const d of deliveries) expectSigned(d, hook.secret)
        // Receivers deduplicate on the event id, which every send repeats.
        expect(new Set(deliveries.map((d) => (JSON.parse(d.body) as { id: string }).id))).toEqual(
          new Set([settled.event_id])
        )
        expect(settled).toMatchObject({ status: 'succeeded', outcome: 'completed' })
        const [endpoint] =
          await sql`SELECT status,last_error,failure_count FROM webhooks WHERE id=${webhookId}`
        expect(endpoint).toMatchObject({ status: 'active', failure_count: 0, last_error: null })
      })
    } finally {
      await sink.respondWith(marker, null)
      await unsubscribe(api, hook)
      await Promise.all([api.dispose(), actor.dispose()])
    }
  })
}
