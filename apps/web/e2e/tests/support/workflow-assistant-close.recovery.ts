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
        if (order === 'reopened before resume' || order === 'restart') {
          // Hold the claim until the new message commits.
          await sql.begin(async (tx) => {
            await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
            const [gate] = await tx`SELECT pg_backend_pid() AS pid FROM workflow_runs
              WHERE id=${run.id} AND state='waiting' FOR NO KEY UPDATE`
            await triggerClose()
            await pollFor(
              'closed before the assistant run can resume',
              async () => {
                const [waiting] =
                  await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
                AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%update%workflow_runs%'`
                return waiting
              },
              { timeoutMs: 20000 }
            )
            expect((await conversationRow(chat)).status).toBe('closed')
            await reopen()
            if (order === 'restart') await app.crash()
          })
          if (order === 'restart') {
            // Expire the abandoned lease instead of waiting for the production timeout.
            const lease = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
              WHERE status='running' AND queue='workflow-dispatch' AND payload#>>'{event,type}'=${statusEvent}
              AND payload#>>'{event,data,conversation,id}'=${chat} AND payload#>>'{event,data,newStatus}'='closed'`
            expect(lease.count).toBe(1)
            await app.start(request)
          }
        } else {
          if (order === 'reopened during step') await sink.respondWith(marker, 'hold')
          await triggerClose()
          await sink.waitForDeliveries(marker)
          expect((await conversationRow(chat)).status).toBe('closed')
          if (order === 'reopened during step') {
            await reopen()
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
        const [result] = await runsFor(chat, id)
        const quiet = order === 'quiet'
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
          .toHaveLength(quiet || order === 'reopened during step' ? 1 : 0)
        expect(events.n).toBe(quiet ? 2 : 1)
      })
    } finally {
      await sink.respondWith(marker, 200)
      await visitor.dispose()
      await admin.dispose()
      await fakeAi.clear(marker)
    }
  })
}
