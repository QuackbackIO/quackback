/** Slow webhook deliveries must leave room for an unrelated visitor when a slot is free. */
import { toUuid, type WebhookId } from '@quackback/ids'
import {
  doc,
  markerChain,
  runsFor,
  waitForRun,
  widgetExpectText,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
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

const kind = 'post.created'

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

async function waitingForStats(post: string) {
  const [row] = await supportDb()`SELECT count(*)::int AS held FROM job_queue j
    JOIN hook_deliveries d ON d.job_id = j.dedupe_key
    WHERE j.queue = 'events' AND j.status = 'running' AND d.outcome = 'completed'
    AND j.payload->>'hookType' = 'webhook'
    AND j.payload#>>'{event,data,post,id}' = ${post}`
  return row.held
}

async function visitorHandoff(chat: string) {
  const rows = await supportDb()`SELECT j.job_id, j.status, j.attempts, d.status AS dispatch
    FROM job_queue j LEFT JOIN job_queue d ON d.queue = 'workflow-dispatch'
    AND d.payload#>>'{event,id}' = j.payload#>>'{event,id}'
    WHERE j.queue='events' AND j.payload->>'hookType' = 'workflow'
    AND j.payload#>>'{event,data,message,conversationId}' = ${chat}
    AND j.payload#>>'{event,data,message,senderType}' = 'visitor'`
  expect(rows.length).toBeLessThanOrEqual(1)
  return rows[0]
}

async function timing(chat: string, releasedAt?: string) {
  const rows = await supportDb()`SELECT
    ceil(extract(epoch from (statement_timestamp() - src.run_at)) * 1000)::int AS menu_ready_ms,
    ceil(extract(epoch from (statement_timestamp() - ${releasedAt ?? null}::timestamptz)) * 1000)::int AS menu_release_ms,
    ceil(extract(epoch from (dispatch.finished_at - src.run_at)) * 1000)::int AS from_ready_ms,
    ceil(extract(epoch from (dispatch.finished_at - ${releasedAt ?? null}::timestamptz)) * 1000)::int AS from_release_ms,
    src.attempts AS event_attempts, dispatch.attempts AS dispatch_attempts
    FROM events e
    JOIN job_queue src ON src.queue='event-dispatch' AND src.payload->>'eventId'=e.event_id
    JOIN job_queue dispatch ON dispatch.queue='workflow-dispatch' AND dispatch.payload#>>'{event,id}'=e.event_id
    WHERE e.entity_id=${chat} AND e.type='message.created' AND e.payload#>>'{message,senderType}'='visitor'`
  expect(rows).toHaveLength(1)
  return rows[0]
}

async function confirmedWebhooks(post: string) {
  const [row] = await supportDb()`SELECT count(*)::int AS done FROM job_queue
    WHERE queue='events' AND status='succeeded' AND attempts=1
    AND payload->>'hookType'='webhook'
    AND payload#>>'{event,data,post,id}'=${post}`
  return row.done
}

for (const maxJobs of [undefined, 5]) {
  // Persist both workflow triggers, then restart. No producer is left to
  // wake the jobs by ID. Only normal polling can pick them up.
  const limit = maxJobs ? 'a five-job cap' : 'the default limit'
  test(`an idle worker polls a pending menu after restart with ${limit}`, async ({
    page,
    marker,
    request,
  }) => {
    await app.start(request, { pauseDispatch: true })
    await withWorkflows([menu(marker)], async ([id]) => {
      const visitor = await widgetStartConversation(page, marker)
      const states = async () => [
        ...(await supportDb()`SELECT j.job_id,j.status,j.attempts,e.type
          FROM events e JOIN job_queue j ON j.queue='workflow-dispatch' AND j.payload#>>'{event,id}'=e.event_id
          WHERE e.entity_id=${visitor} AND e.type IN ('conversation.created','message.created')
          AND (e.type='conversation.created' OR e.payload#>>'{message,senderType}'='visitor')
          AND j.run_at<=clock_timestamp() ORDER BY e.type`),
      ]
      await expect.poll(states, { timeout: 15000 }).toMatchObject([
        { type: 'conversation.created', status: 'pending', attempts: 0 },
        { type: 'message.created', status: 'pending', attempts: 0 },
      ])
      const waiting = await states()
      const expected = waiting.map((j) => ({ ...j, status: 'succeeded', attempts: 1 }))
      expect(await runsFor(visitor, id)).toHaveLength(0)
      await app.crash()
      await app.start(request, { maxJobs, defaultPolling: true })
      try {
        await expect.poll(states, { timeout: 12000 }).toEqual(expected)
      } finally {
        const description = JSON.stringify({ maxJobs: maxJobs ?? 'default', jobs: await states() })
        test.info().annotations.push({ type: 'opening events', description })
      }
      await waitForRun(visitor, id, 'waiting')
      await widgetExpectText(page, 'What do you need help with?', marker)
      await page.getByRole('button', { name: 'Orders', exact: true }).click()
      await waitForRun(visitor, id, 'done', 15000)
      await expect(page.getByText('Order support', { exact: true })).toBeVisible({ timeout: 12000 })
      expect(await runsFor(visitor, id)).toHaveLength(1)
    })
  })
}

for (const example of [4, 5, 6, 'capped'] as const) {
  const capped = example === 'capped'
  const count = capped ? 5 : example
  test(
    capped
      ? 'an unrelated visitor gets a working menu when one of five occupied slots is released'
      : 'an unrelated visitor gets a working menu with ' + count + ' slow webhooks',
    async ({ baseURL, page, request, marker, playwright, newTeammate }) => {
      await app.start(request, { maxJobs: capped ? 5 : undefined, defaultPolling: count === 5 })
      const person = await newTeammate({ roleKey: 'admin' })
      const api = await playwright.request.newContext({
        baseURL,
        extraHTTPHeaders: {
          authorization: 'Bearer ' + createSupportApiKey(person.email),
          [CLIENT_IP_HEADER]: clientIpFor(marker),
          connection: 'close',
        },
      })
      let boardId: string | undefined
      const capacity = Math.min(count, 5)
      const hooks: (Awaited<ReturnType<typeof subscribe>> & {
        channel: string
      })[] = []
      try {
        // The earlier chat used to load the widget before the locks.
        // Keep cold server startup out of the capacity check. The visitor
        // still opens Messenger and sends while the deliveries are held.
        expect((await request.get('/widget')).status()).toBe(200)

        // A status event left by a previous crash can be dispatched
        // after these hooks subscribe. Give each case a fresh board so
        // only its own post can fill a slot on a locked destination.
        const board = await api.post('/api/v1/boards', {
          data: { name: 'Orders ' + marker.slice(-14) },
        })
        expect(board.status(), await board.text()).toBe(201)
        boardId = (await board.json()).data.id as string
        expect(boardId).toMatch(/^board_/)

        for (let i = 0; i < count; i++) {
          const channel = marker + '-' + i
          const hook = await subscribe(api, channel, [kind], [boardId])
          hooks.push({ ...hook, channel })
          expect(hook.boardIds).toEqual([boardId])
        }
        await withWorkflows([menu(marker)], async ([id]) => {
          const sql = supportDb()
          const button = page.getByRole('button', {
            name: 'Orders',
            exact: true,
          })
          // Keep the real webhook jobs busy just after the receiver responds.
          // Only their statistics writes wait. No HTTP timeout or fake worker.
          const postId = await sql.begin(async (tx) => {
            await tx`SET LOCAL idle_in_transaction_session_timeout = '120s'`
            const ids = hooks.map((h) => toUuid(h.id as WebhookId))
            const locked = await tx`SELECT id FROM webhooks
              WHERE id IN ${tx(capped ? ids.slice(0, 4) : ids)} FOR NO KEY UPDATE`
            expect(locked).toHaveLength(capped ? 4 : count)
            if (capped) {
              // Roll back just this lock. Four real deliveries will still
              // be running when the visitor's menu reaches the widget.
              await tx`SAVEPOINT last_delivery`
              const fifth = await tx`SELECT id FROM webhooks WHERE id=${ids[4]} FOR NO KEY UPDATE`
              expect(fifth).toHaveLength(1)
            }
            const created = await api.post('/api/v1/posts', {
              data: {
                boardId,
                title: 'Order tracking ' + marker,
                content: 'Please show the status of an order.',
              },
            })
            expect(created.status(), await created.text()).toBe(201)
            const { data: post } = await created.json()
            expect(post.boardId).toBe(boardId)
            const sourceId = post.id as string
            expect(sourceId).toMatch(/^post_/)
            await expect.poll(() => waitingForStats(sourceId), { timeout: 15000 }).toBe(capacity)
            const visitor = await widgetStartConversation(page, marker)
            let releasedAt: string | undefined
            if (capped) {
              // The visitor's event must actually be queued with no slot available.
              // Give the real worker a full normal poll interval to claim it.
              // Unexpired leases from a crashed process do not use this pool.
              await expect
                .poll(
                  async () => {
                    const rows = await sql`SELECT j.status,j.attempts,
                  j.run_at + interval '1 second' <= clock_timestamp() AS ready,
                  (SELECT count(*)::int FROM job_queue
                   WHERE status='running' AND locked_by=(
                     SELECT locked_by FROM job_queue WHERE queue='events' AND status='running'
                     AND payload->>'hookType'='webhook' AND payload#>>'{event,data,post,id}'=${sourceId}
                     LIMIT 1)) AS running
                  FROM events e JOIN job_queue j ON j.queue='event-dispatch' AND j.payload->>'eventId'=e.event_id
                  WHERE e.entity_id=${visitor} AND e.type='message.created'
                  AND e.payload#>>'{message,senderType}'='visitor'`
                    return [...rows]
                  },
                  { timeout: 6000 }
                )
                .toEqual([{ status: 'pending', attempts: 0, ready: true, running: 5 }])
              expect(await waitingForStats(sourceId)).toBe(5)
              const [release] = await tx`SELECT clock_timestamp()::text AS at`
              releasedAt = release.at
              await tx`ROLLBACK TO SAVEPOINT last_delivery`
            }
            await expect
              .poll(() => visitorHandoff(visitor), {
                message: 'Dispatch should finish with the other deliveries still running',
                timeout: 12000,
                intervals: [100, 200, 300],
              })
              .toMatchObject({ status: 'succeeded', attempts: 1, dispatch: 'succeeded' })
            await expect(button).toBeVisible({ timeout: 12000 })
            const measured = await timing(visitor, releasedAt)
            test.info().annotations.push({
              type: 'queue timing',
              description: JSON.stringify({ count, capped, ...measured }),
            })
            expect(measured).toMatchObject({ event_attempts: 1, dispatch_attempts: 1 })
            expect(measured.from_ready_ms).toBeGreaterThanOrEqual(0)
            const elapsed = capped ? measured.from_release_ms : measured.from_ready_ms
            const visible = capped ? measured.menu_release_ms : measured.menu_ready_ms
            expect(elapsed).toBeGreaterThanOrEqual(0)
            expect(elapsed).toBeLessThanOrEqual(12000)
            expect(visible).toBeGreaterThanOrEqual(elapsed)
            expect(visible).toBeLessThanOrEqual(12000)
            await button.click()
            await waitForRun(visitor, id, 'done', 15000)
            await expect(page.getByText('Order support', { exact: true })).toBeVisible({
              timeout: 12000,
            })
            expect(await runsFor(visitor, id)).toHaveLength(1)
            expect(await waitingForStats(sourceId)).toBe(capped ? 4 : capacity)
            if (count > capacity) {
              const pending = await sql`SELECT job_id, attempts FROM job_queue
                WHERE queue='events' AND status='pending' AND payload->>'hookType'='webhook'
                AND payload#>>'{event,data,post,id}'=${sourceId}`
              expect(pending).toMatchObject([{ attempts: 0 }])
            }
            return sourceId
          })
          await expect.poll(() => confirmedWebhooks(postId), { timeout: 15000 }).toBe(count)
          for (const h of hooks) {
            const received = await deliveriesOf(h.channel, kind, postId)
            expect(received).toHaveLength(1)
            expectSigned(received[0], h.secret)
          }
        })
      } finally {
        try {
          const removed = await Promise.allSettled(hooks.map((hook) => unsubscribe(api, hook)))
          for (const result of removed) if (result.status === 'rejected') throw result.reason
          if (boardId) {
            // Deleting the only board would remove the subscription's filter.
            const active = await supportDb()`SELECT id FROM webhooks
              WHERE deleted_at IS NULL AND ${boardId}=ANY(board_ids)`
            expect(active).toHaveLength(0)
            const response = await api.delete('/api/v1/boards/' + boardId)
            expect(response.status()).toBe(204)
          }
        } finally {
          await api.dispose()
        }
      }
    }
  )
}
