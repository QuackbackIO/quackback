/** A new webhook must start with the next event. Old subscriptions must
 * still receive a queued event when dispatch resumes after a restart. */
import { toUuid, type WebhookId } from '@quackback/ids'
import { widgetStartConversation } from '../../support/automation'
import { supportDb } from '../../support/db'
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

for (const timing of ['real time', 'one microsecond either side'] as const)
  test(
    'webhooks start with new events on restart (' + timing + ')',
    async ({ request, page, playwright, baseURL, marker, newTeammate }) => {
      const kind = 'conversation.status_changed'
      const sql = supportDb()
      await app.start(request, { pauseEvents: true })
      const admin = await newTeammate({ roleKey: 'admin' })
      const inbox = await admin.api(playwright)
      const api = await playwright.request.newContext({
        baseURL,
        extraHTTPHeaders: {
          authorization: 'Bearer ' + createSupportApiKey(admin.email),
          [CLIENT_IP_HEADER]: clientIpFor(marker),
          connection: 'close',
        },
      })
      const hooks: (Awaited<ReturnType<typeof subscribe>> & { channel: string })[] = []
      const add = async (name: string) => {
        const channel = marker + '-' + name
        const h = { ...(await subscribe(api, channel, [kind])), channel }
        hooks.push(h)
        return h
      }
      async function close(subject: string) {
        const chat = await widgetStartConversation(page, subject + ' ' + marker)
        await fnOk(inbox, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
        const [event] = await sql`SELECT e.event_id,j.status FROM events e JOIN job_queue j
      ON j.queue='event-dispatch' AND j.payload->>'eventId'=e.event_id
      WHERE e.type=${kind} AND e.entity_id=${chat}`
        expect(event?.status).toBe('pending')
        return { chat, id: event.event_id }
      }
      try {
        const before = await add('before')
        const old = await close('Refund received')
        const after = await add('after')
        const recent = await close('Order received')
        expect(recent.id).not.toBe(old.id)
        if (timing === 'one microsecond either side') {
          // PostgreSQL orders these instants even though a JavaScript Date
          // cannot distinguish all of them. Leave the event itself unchanged.
          const offsets =
            await sql`UPDATE webhooks w SET created_at = (e.context->>'writtenAt')::timestamptz +
        CASE WHEN w.id=${toUuid(before.id as WebhookId)}
        THEN -interval '1 microsecond' ELSE interval '1 microsecond' END
        FROM events e WHERE e.event_id=${old.id} AND w.id IN
        (${toUuid(before.id as WebhookId)},${toUuid(after.id as WebhookId)})
        RETURNING w.id, (EXTRACT(EPOCH FROM w.created_at - (e.context->>'writtenAt')::timestamptz) * 1000000)::int AS micros`
          expect(offsets).toHaveLength(2)
          expect(offsets).toEqual(
            expect.arrayContaining([
              { id: toUuid(before.id as WebhookId), micros: -1 },
              { id: toUuid(after.id as WebhookId), micros: 1 },
            ])
          )
        }
        await app.crash()
        await app.start(request)
        for (const [hook, chat] of [
          [before, old.chat],
          [before, recent.chat],
          [after, recent.chat],
        ] as const) {
          const receipts = await deliveriesOf(hook.channel, kind, chat, { timeoutMs: 20000 })
          expect(receipts).toHaveLength(1)
          expectSigned(receipts[0], hook.secret)
        }
        const routed =
          async () => sql`SELECT payload#>>'{event,id}' AS event, payload#>>'{config,webhookId}' AS destination, status
      FROM job_queue WHERE queue='events' AND payload->>'hookType'='webhook'
      AND payload#>>'{event,id}' IN (${old.id},${recent.id})`
        await expect
          .poll(
            async () => {
              const rows = await routed()
              return rows.length >= 3 && rows.every((row) => row.status === 'succeeded')
            },
            { timeout: 20000 }
          )
          .toBe(true)
        const rows = await routed()
        const matching = (event: string, hook: string) =>
          rows.filter((row) => row.event === event && row.destination === hook).length
        const result = {
          existingFirst: matching(old.id, before.id),
          existingSecond: matching(recent.id, before.id),
          newFirst: matching(old.id, after.id),
          newSecond: matching(recent.id, after.id),
        }
        if (result.newFirst) {
          const receipts = await deliveriesOf(after.channel, kind, old.chat)
          expect(receipts).toHaveLength(1)
          expectSigned(receipts[0], after.secret)
        }
        expect(result).toEqual({ existingFirst: 1, existingSecond: 1, newFirst: 0, newSecond: 1 })
      } finally {
        for (const h of hooks) await unsubscribe(api, h)
        await Promise.all([api.dispose(), inbox.dispose()])
      }
    }
  )
