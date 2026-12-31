import { toUuid, type ConversationId } from '@quackback/ids'
import type { APIRequestContext } from '@playwright/test'
import { markerChain, runsFor, withWorkflows, type WorkflowSpec } from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { test, expect } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import {
  mintVisitor,
  resetIdentifyBudget,
  signSsoToken,
  visitorSend,
  widgetSecret,
} from '../../support/widget-portal'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request, { pauseDispatch: true }))
test.afterEach(() => app.crash())
test.afterAll(() => app.teardown())

async function signIn(request: APIRequestContext, previousToken: string, ssoToken: string) {
  const response = await request.post('/api/widget/identify', {
    data: { ssoToken, previousToken },
    headers: { authorization: 'Bearer ' + previousToken },
  })
  return response.status()
}

for (const stage of ['conversion first', 'sign-in first', 'after conversion'] as const) {
  test(
    'a visitor signs in around ticket conversion (' + stage + ')',
    async ({ request, marker, customerEmail }) => {
      test.setTimeout(130_000)
      const sql = supportDb()
      const rule: WorkflowSpec = {
        name: 'Convert the billing request',
        class: 'customer_facing',
        live: true,
        triggerType: 'message.created',
        graph: markerChain(marker, [
          { id: 'ticket', type: 'action', action: { type: 'convert_to_ticket' } },
        ]),
      }
      const visitor = await mintVisitor()
      await resetIdentifyBudget()
      const identity = signSsoToken(
        { id: 'billing-' + marker, email: customerEmail, name: 'Mina Patel' },
        await widgetSecret(request)
      )
      await withWorkflows([rule], async ([workflow]) => {
        const title = 'Please check my invoice. ' + marker
        const {
          conversation: { id: chat },
        } = await visitorSend(request, visitor.token, title)
        const uuid = toUuid(chat as ConversationId)
        const [beforeIdentity] =
          await sql`SELECT visitor_principal_id AS person FROM conversations WHERE id=${uuid}`
        const job = await pollFor(
          'the conversion to queue',
          async () => {
            const [row] =
              await sql`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch' AND status='pending'
          AND payload#>>'{event,type}'='message.created' AND payload#>>'{event,data,message,conversationId}'=${chat}`
            return row?.job_id as string | undefined
          },
          { timeoutMs: 25000 }
        )
        await sql`UPDATE job_queue SET run_at=now()+interval '2 hours' WHERE job_id=${job}`
        await app.crash()
        await app.start(request)
        const resume = async () => {
          expect(
            await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${job} AND status='pending' RETURNING id`
          ).toHaveLength(1)
        }
        // This suite owns its database and runs one test at a time. A
        // successful queue retry alone would not rule out a deadlock.
        const deadlocks = async () => {
          const [stats] = await sql`SELECT deadlocks::text AS total
            FROM pg_stat_database WHERE datname=current_database()`
          return stats.total
        }
        const beforeRace = await deadlocks()
        const identify = () => signIn(request, visitor.token, identity)
        let signedIn: Promise<number> | undefined
        if (stage === 'after conversion') {
          await resume()
          await pollFor(
            'a committed link',
            async () => {
              const [row] =
                await sql`SELECT id FROM workflow_runs WHERE conversation_id=${uuid} AND state='done'`
              return row
            },
            { timeoutMs: 30000 }
          )
          signedIn = identify()
        } else {
          // Pause the first transaction at its subscription write. Release it
          // only when the other transaction has also reached a contended row.
          await sql.begin(async (tx) => {
            await tx`SET LOCAL idle_in_transaction_session_timeout='70s'`
            const [gate] = await tx`SELECT pg_backend_pid() AS pid`
            await tx`LOCK TABLE ticket_subscriptions IN SHARE MODE`
            const first = stage === 'sign-in first'
            if (first) {
              // A queued start can also lock the message sender. Let it
              // finish and read the guest before racing the ticket write.
              // Rolling back to this savepoint leaves the subscription gate held.
              await tx`SAVEPOINT before_type_lookup`
              await tx`LOCK TABLE ticket_types IN ACCESS EXCLUSIVE MODE`
              await resume()
              await pollFor(
                'the conversion to select a ticket type',
                async () => {
                  const [row] =
                    await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
                  AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%select%ticket_types%'`
                  return row
                },
                { timeoutMs: 25000 }
              )
              signedIn = identify()
            } else await resume()
            const merging = '%delete from "ticket_subscriptions"%'
            const subscribing = '%insert into "ticket_subscriptions"%'
            const match = first ? merging : subscribing
            const writer = await pollFor(
              'the first writer to reach ' + stage,
              async () => {
                const [row] =
                  await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
              AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${match}`
                return row
              },
              { timeoutMs: 30000 }
            )
            if (first) await tx`ROLLBACK TO SAVEPOINT before_type_lookup`
            else signedIn = identify()
            // The second writer must have reached either the gate or the
            // row held by the first one before releasing the table lock.
            const other = first ? subscribing : merging
            const onChat = first
              ? '%select%visitor_principal_id%'
              : '%update "conversations" set%visitor_principal_id%'
            await pollFor(
              'the second writer to reach the subscription or the same chat',
              async () => {
                const [row] =
                  await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
              AND pid<>${writer.pid} AND wait_event_type='Lock'
              AND ((${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${other})
                OR (${writer.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${onChat}
                  AND EXISTS (SELECT 1 FROM pg_locks l WHERE l.pid=pg_stat_activity.pid
                    AND l.relation='conversations'::regclass AND l.granted)))`
                return row
              },
              { timeoutMs: 25000 }
            )
          })
        }
        expect(await signedIn, 'visitor identification').toBe(200)
        const status = await pollFor(
          'the conversion to finish',
          async () => {
            const [record] = await sql`SELECT status FROM job_queue WHERE job_id=${job}`
            return ['succeeded', 'failed'].includes(record?.status) ? record.status : undefined
          },
          { timeoutMs: 50000 }
        )
        const runs = await runsFor(chat, workflow)
        const ownership =
          await sql`SELECT u.email=${customerEmail} AND c.visitor_principal_id<>${beforeIdentity.person} AS identified,
          t.requester_principal_id=c.visitor_principal_id AS correct_requester,
          s.principal_id=c.visitor_principal_id AS correct_subscription
        FROM conversations c JOIN principal p ON p.id=c.visitor_principal_id JOIN "user" u ON u.id=p.user_id
        LEFT JOIN ticket_conversations l ON l.conversation_id=c.id LEFT JOIN tickets t ON t.id=l.ticket_id
        LEFT JOIN ticket_subscriptions s ON s.ticket_id=t.id AND s.reason='requester' WHERE c.id=${uuid}`
        expect.soft(status).toBe('succeeded')
        // Also catch an unlinked ticket or a duplicate on retry.
        expect.soft(await sql`SELECT id FROM tickets WHERE title=${title}`).toHaveLength(1)
        await expect
          .poll(
            async () =>
              (
                await sql`SELECT event_id FROM events WHERE type='ticket.created'
            AND payload#>>'{ticket,title}'=${title}`
              ).length,
            { timeout: 10000 }
          )
          .toBe(1)
        expect.soft(await deadlocks(), 'deadlocks during conversion').toBe(beforeRace)
        expect
          .soft(ownership, 'signed-in requester and subscription')
          .toEqual([{ identified: true, correct_requester: true, correct_subscription: true }])
        expect.soft(runs.map((r) => r.state)).toEqual(['done'])
      })
    }
  )
}
