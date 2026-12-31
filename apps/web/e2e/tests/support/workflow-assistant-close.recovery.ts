// A second workflow closes a chat while an inactivity reminder is waiting on AI.
// Only the reply after the close should stop the remaining reminder steps.
import { sink } from '../../support/webhook-sink-client'
import {
  doc,
  runEventKinds,
  conversationRow,
  runsFor,
  messagesOf,
  waitForRun,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi } from '../../support/fake-ai-client'
import { expect, test } from '../../support/fixtures'
import { minutesFromNow, runSweep } from '../../support/sweeps'
import { RecoveryApp } from '../../support/recovery-app'
import { clearAllPresence, customerSays } from '../../support/routing'
import { apiAs, fnOk, seedPerson, startPortalConversation } from '../../support/sla-csat'
const app = new RecoveryApp({ manualWorkflowSweep: true })
const statusEvent = 'conversation.status_changed'
test.beforeEach(async ({ request }) => {
  await app.setup()
  await clearAllPresence()
  await app.start(request)
})
test.afterEach(() => app.teardown())

async function dispatched(chat: string, type: string) {
  await pollFor(
    type + ' to dispatch',
    async () => {
      const [job] =
        await supportDb()`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
      AND payload#>>'{event,type}'=${type} AND (payload#>>'{event,data,conversation,id}'=${chat} OR payload#>>'{event,data,conversationId}'=${chat})`
      return job
    },
    { timeoutMs: 20000 }
  )
}

for (const order of [
  'quiet',
  'reopened before resume',
  'reopened during step',
  'restart',
  'restart after claim',
  'teammate reply',
  'private note',
] as const) {
  test(`a delayed assistant close respects a new customer reply (${order})`, async ({
    marker,
    playwright,
    newTeammate,
    request,
  }) => {
    const person = await seedPerson(marker, 'customer')
    const visitor = await apiAs(playwright, person)
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const sql = supportDb()

    const minutes = 14000
    const notice = 'We have closed your refund request.'
    const rule: WorkflowSpec = {
      name: marker,
      class: 'customer_facing',
      live: true,
      triggerType: 'conversation.teammate_unresponsive',
      triggerSettings: { inactivityMinutes: minutes },
      graph: {
        nodes: [
          { id: 'start', type: 'trigger' },
          { id: 'answer', type: 'let_assistant_answer' },
          { id: 'resolved', type: 'action', action: { type: 'set_priority', priority: 'low' } },
          { id: 'check', type: 'action', action: { type: 'send_webhook', url: sink.url(marker) } },
          { id: 'notice', type: 'message', body: doc(notice) },
          { id: 'end', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 'start', to: 'answer' },
          { from: 'answer', to: 'resolved' },
          { from: 'answer', to: 'check', branch: 'escalated' },
          { from: 'check', to: 'notice' },
          { from: 'notice', to: 'end' },
        ],
      },
    }
    const close: WorkflowSpec = {
      name: 'Close ' + marker,
      triggerType: 'conversation.priority_changed',
      class: 'background',
      live: true,
      graph: {
        nodes: [
          { id: 'start', type: 'trigger' },
          { id: 'close', type: 'action', action: { type: 'close' } },
        ],
        edges: [{ from: 'start', to: 'close' }],
      },
    }
    try {
      await withWorkflows([rule, close], async ([id]) => {
        const answer = 'Check the refund on the original invoice.'
        const enable = async () => {
          await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
          await fakeAi.script({ marker, reply: answer })
        }
        const { id: chat, uuid } = await startPortalConversation(
          visitor,
          person,
          'Where is the March refund? ' + marker
        )
        await dispatched(chat, 'conversation.created')
        await pollFor('opening message to dispatch', async () => {
          const [done] =
            await sql`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
            AND payload#>>'{event,type}'='message.created' AND payload#>>'{event,data,message,conversationId}'=${chat}`
          return done
        })
        await enable()
        const due = await sql`UPDATE conversations SET waiting_since=${minutesFromNow(-minutes - 2)}
            WHERE id=${uuid} AND waiting_since IS NOT NULL`
        expect(due.count).toBe(1)
        await runSweep(request, 'workflow-sweep')
        await expect
          .poll(async () => (await messagesOf(chat)).filter((m) => m.content === answer).length, {
            timeout: 20000,
          })
          .toBe(1)
        const run = await waitForRun(chat, id, 'waiting')
        expect(run.cursor.waitKind).toBe('assistant')

        await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: false, respond: false })
        const reopen = async () => {
          const fresh = await customerSays(
            visitor,
            'It is still missing. Please reopen my request.',
            chat
          )
          expect(fresh.conversationId).toBe(chat)
          expect((await conversationRow(chat)).status).toBe('open')
        }
        const triggerClose = () =>
          fnOk(admin, 'setConversationPriorityFn', { conversationId: chat, priority: 'high' })
        const afterClaim = order === 'restart after claim'
        if (order === 'reopened before resume' || order === 'restart' || afterClaim) {
          const hold = afterClaim ? await sql.reserve() : null
          const probe = hold ?? sql
          try {
            await sql.begin(async (tx) => {
              await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
              // The priority rule has no person/company conditions and skips this join.
              // Preparing the assistant resume always reads it, before locking the chat.
              if (!hold) await tx`LOCK TABLE companies IN ACCESS EXCLUSIVE MODE`
              const [gate] = await tx`SELECT pg_backend_pid() AS pid`
              if (hold)
                await tx`SELECT id FROM workflow_runs
                WHERE id=${run.id} AND state='waiting' FOR NO KEY UPDATE`
              await triggerClose()
              const blocked = await pollFor(
                'closed before the assistant run can resume',
                async () => {
                  const [waiting] =
                    await probe`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
                AND ${gate.pid}=ANY(pg_blocking_pids(pid))
                AND query ILIKE ${hold ? '%update%workflow_runs%' : '%from%principal%left join%user%left join%companies%'}
                AND EXISTS (SELECT 1 FROM workflow_runs WHERE id=${run.id} AND state='waiting')
                AND EXISTS (SELECT 1 FROM job_queue WHERE queue='workflow-dispatch'
                  AND status='running' AND locked_until>now() AND payload#>>'{event,type}'=${statusEvent}
                  AND payload#>>'{event,data,conversation,id}'=${chat} AND payload#>>'{event,data,newStatus}'='closed')`
                  return waiting
                },
                { timeoutMs: 20000 }
              )
              const [row] = await probe`SELECT status FROM conversations WHERE id=${uuid}`
              expect(row.status).toBe('closed')
              if (hold) {
                await hold`BEGIN`
                await hold`SET LOCAL idle_in_transaction_session_timeout='45s'`
                await hold`SET LOCAL lock_timeout='10s'`
                const [locker] = await hold`SELECT pg_backend_pid() AS pid`
                // A claim that already read messages keeps its read lock until commit.
                // Queue ahead of the first post-claim count before releasing the run.
                // Without that earlier read the table lock can be granted immediately.
                await Promise.all([
                  hold`LOCK TABLE conversation_messages IN ACCESS EXCLUSIVE MODE`,
                  pollFor('the transcript lock to be queued or granted', async () => {
                    const [lock] = await tx`SELECT 1 FROM pg_locks WHERE pid=${locker.pid}
                      AND relation='conversation_messages'::regclass AND mode='AccessExclusiveLock'
                      AND (granted OR ${blocked.pid}=ANY(pg_blocking_pids(pid)))`
                    return lock
                  }).then(() => tx.rollback()),
                ])
                return
              }
              await reopen()
              if (order === 'restart') await app.crash()
            })
            if (hold) {
              await waitForRun(chat, id, 'running')
              const [gate] = await hold`SELECT pg_backend_pid() AS pid`
              await pollFor(
                'the claimed run to read public replies',
                async () => {
                  const [read] =
                    await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
                AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%count(%conversation_messages%'`
                  return read
                },
                { timeoutMs: 16000 }
              )
              await app.crash()
            }
          } finally {
            if (hold) {
              try {
                await hold`ROLLBACK`
              } finally {
                hold.release()
              }
            }
          }
          if (afterClaim) {
            await app.start(request, { pauseDispatch: true })
            await reopen()
            await app.crash()
          }
          if (order === 'restart' || afterClaim) {
            // Expire the abandoned lease instead of waiting for the production timeout.
            const lease = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
              WHERE status='running' AND queue='workflow-dispatch' AND payload#>>'{event,type}'=${statusEvent}
              AND payload#>>'{event,data,conversation,id}'=${chat} AND payload#>>'{event,data,newStatus}'='closed'`
            expect(lease.count).toBe(1)
            await app.start(request)
          }
        } else {
          if (order !== 'quiet') await sink.respondWith(marker, 'hold')
          await triggerClose()
          await sink.waitForDeliveries(marker)
          if (order !== 'quiet') {
            expect((await conversationRow(chat)).status).toBe('closed')
            if (order === 'teammate reply')
              await fnOk(admin, 'sendAgentMessageFn', {
                conversationId: chat,
                content: 'I will review this refund today.',
              })
            else if (order === 'private note')
              await fnOk(admin, 'addConversationNoteFn', {
                conversationId: chat,
                content: 'Check the invoice.',
              })
            else await reopen()
            await sink.respondWith(marker, 200)
          }
        }
        await pollFor(
          'the close event to finish',
          async () => {
            const [finished] =
              await sql`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
            AND payload#>>'{event,type}'=${statusEvent} AND payload#>>'{event,data,conversation,id}'=${chat}
            AND payload#>>'{event,data,newStatus}'='closed'`
            return finished
          },
          { timeoutMs: 20000 }
        )
        const result = await pollFor(
          'the reminder to finish',
          async () => {
            const [row] = await runsFor(chat, id)
            return row?.state === 'done' || row?.state === 'interrupted' ? row : null
          },
          { timeoutMs: 16000 }
        )
        const quiet = order === 'quiet' || order === 'private note'
        expect
          .soft((await messagesOf(chat)).filter((m) => m.content === notice))
          .toHaveLength(quiet ? 1 : 0)
        expect.soft((await conversationRow(chat)).status).toBe(quiet ? 'closed' : 'open')
        expect.soft(result.state).toBe(quiet ? 'done' : 'interrupted')
        const [events] =
          await sql`SELECT count(*)::int AS n FROM events WHERE type='conversation.status_changed'
            AND entity_id=${chat} AND payload->>'newStatus'='closed'`
        expect
          .soft((await runEventKinds(run.id)).at(-1))
          .toBe(quiet ? 'completed' : 'silence_ended')
        expect
          .soft(await sink.deliveries(marker))
          .toHaveLength(
            quiet || order === 'reopened during step' || order === 'teammate reply' ? 1 : 0
          )
        expect(events.n).toBe(quiet ? 2 : 1)
        const [closeEvent] =
          await sql`SELECT payload,context FROM events WHERE type='conversation.status_changed'
            AND entity_id=${chat} AND payload->>'newStatus'='closed' ORDER BY id LIMIT 1`
        expect(closeEvent.payload).not.toHaveProperty('closeReplies')
        expect(closeEvent.context).toMatchObject({ closeReplies: 1 })
      })
    } finally {
      await sink.respondWith(marker, 200)
      await visitor.dispose()
      await admin.dispose()
      await fakeAi.clear(marker)
    }
  })
}
