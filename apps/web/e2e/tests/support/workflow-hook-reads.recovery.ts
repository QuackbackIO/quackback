/** Reads for a visitor must not queue behind unrelated webhook bookkeeping. */
import { toUuid, type WebhookId } from '@quackback/ids'
import type { APIRequestContext } from '@playwright/test'
import { supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { sink } from '../../support/webhook-sink-client'
import {
  CLIENT_IP_HEADER,
  clientIpFor,
  deliveriesOf,
  expectSigned,
  subscribe,
  unsubscribe,
  type Hook,
} from '../../support/webhooks'
import { createSupportApiKey } from '../../utils/db-helpers'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(() => app.setup())
test.afterEach(() => app.teardown())

// More reads than the ten application connections. A burst can make the
// driver pipeline a read behind one of the five waiting writes.
async function loadMessenger(request: APIRequestContext) {
  const loads = await Promise.allSettled(
    Array.from({ length: 14 }, async () => {
      const response = await request.get('/widget', {
        headers: { connection: 'close' },
        timeout: 8_000,
      })
      return response.status()
    })
  )
  return loads.map((item) =>
    item.status === 'fulfilled' ? item.value : String(item.reason).split('\n')[0]
  )
}

async function blockedBy(holder: number) {
  return supportDb()`SELECT pid FROM pg_stat_activity
    WHERE datname=current_database() AND ${holder}=ANY(pg_blocking_pids(pid))
    AND query ILIKE '%update "webhooks"%'
    ORDER BY pid`
}

for (const status of [200, 400]) {
  test(
    'Messenger loads while webhook statistics wait after HTTP ' + status,
    async ({ baseURL, request, marker, playwright, newTeammate }) => {
      await app.start(request, { defaultPolling: true, dbPoolMax: 10 })
      const person = await newTeammate({ roleKey: 'admin' })
      const api = await playwright.request.newContext({
        baseURL,
        extraHTTPHeaders: {
          authorization: 'Bearer ' + createSupportApiKey(person.email),
          [CLIENT_IP_HEADER]: clientIpFor(marker),
          connection: 'close',
        },
      })
      const sql = supportDb()
      let boardId: string | undefined
      const hooks: (Hook & { channel: string })[] = []
      let failed = false
      try {
        const board = await api.post('/api/v1/boards', {
          data: { name: 'Warehouse ' + marker.slice(-14) },
        })
        expect(board.status(), await board.text()).toBe(201)
        boardId = (await board.json()).data.id as string
        expect(boardId).toMatch(/^board_/)
        for (let i = 0; i < 5; i++) {
          const channel = marker + '-' + i
          const hook = await subscribe(api, channel, ['post.created'], [boardId])
          hooks.push({ ...hook, channel })
          expect(hook.boardIds).toEqual([boardId])
          await sink.respondWith(channel, status)
        }
        const ids = hooks.map((h) => toUuid(h.id as WebhookId))
        await sql`UPDATE webhooks SET failure_count=1,last_error='Earlier failure' WHERE id IN ${sql(ids)}`
        expect(await loadMessenger(request)).toEqual(Array(14).fill(200))
        const check = await sql.begin(async (tx) => {
          await tx`SET LOCAL idle_in_transaction_session_timeout='90s'`
          const held =
            await tx`SELECT pg_backend_pid() AS holder FROM webhooks WHERE id IN ${tx(ids)} FOR NO KEY UPDATE`
          expect(held).toHaveLength(5)
          const created = await api.post('/api/v1/posts', {
            data: {
              boardId,
              title: 'Delivery times ' + marker,
              content: 'Show order progress on the receipt.',
            },
          })
          expect(created.status(), await created.text()).toBe(201)
          const postId = (await created.json()).data.id as string
          expect(postId).toMatch(/^post_/)
          const holder = held[0].holder
          await expect
            .poll(async () => (await blockedBy(holder)).length, { timeout: 20_000 })
            .toBe(5)
          const workers = await blockedBy(holder)
          expect(workers).toHaveLength(5)
          const statuses = await loadMessenger(request)
          expect(await blockedBy(holder)).toEqual(workers)
          return { postId, statuses }
        })
        const success = status === 200
        await expect
          .poll(
            async () => [
              ...(await sql`SELECT status,attempts FROM job_queue
        WHERE queue = 'events' AND payload->>'hookType' = 'webhook'
        AND payload#>>'{event,data,post,id}' = ${check.postId}
        AND payload#>>'{config,webhookId}' IN ${sql(hooks.map((h) => h.id))}`),
            ],
            { timeout: 15_000 }
          )
          .toEqual(Array(5).fill({ status: success ? 'succeeded' : 'failed', attempts: 1 }))
        await expect
          .poll(
            async () => [
              ...(await sql`SELECT failure_count,last_error FROM webhooks WHERE id IN ${sql(ids)}`),
            ],
            { timeout: 15_000 }
          )
          .toEqual(
            Array(5).fill({
              failure_count: success ? 0 : 2,
              last_error: success ? null : 'HTTP 400',
            })
          )
        for (const hook of hooks) {
          const received = await deliveriesOf(hook.channel, 'post.created', check.postId)
          expect(received).toHaveLength(1)
          expectSigned(received[0], hook.secret)
        }
        expect(
          check.statuses,
          'All pages should load before releasing the five webhook writes'
        ).toEqual(Array(14).fill(200))
      } catch (error) {
        failed = true
        throw error
      } finally {
        try {
          const removed = await Promise.allSettled(hooks.map((hook) => unsubscribe(api, hook)))
          for (const result of removed) if (result.status === 'rejected') throw result.reason
          if (boardId) {
            const active =
              await sql`SELECT id FROM webhooks WHERE deleted_at IS NULL AND ${boardId}=ANY(board_ids)`
            expect(active).toHaveLength(0)
            expect((await api.delete('/api/v1/boards/' + boardId)).status()).toBe(204)
          }
        } catch (error) {
          if (!failed) throw error
          // Keep the first assertion visible if cleanup also failed.
          await test.info().attach('Cleanup error', { body: String(error) })
        } finally {
          await api.dispose()
        }
      }
    }
  )
}
