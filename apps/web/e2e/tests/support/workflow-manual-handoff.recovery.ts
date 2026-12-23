/** A manual AI wait belongs to the new question. A handoff from an
 * earlier exchange still has its own workflows to start. */
import {
  conversationRow,
  doc,
  messagesOf,
  runsFor,
  waitForRun,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi } from '../../support/fake-ai-client'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { fnOk } from '../../support/sla-csat'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request, { pauseDispatch: true }))
test.afterEach(() => app.crash())
test.afterAll(() => app.teardown())

// Wait for the actual queued event. The order of job execution is
// controlled separately from the order in which the events were saved.
async function queued(
  chat: string,
  type: 'assistant.handed_off' | 'conversation.created' | 'conversation.status_changed'
) {
  return pollFor(
    type,
    async () => {
      const [job] = await supportDb()<
        { job_id: string; sequence: string }[]
      >`SELECT j.job_id,e.id::text AS sequence
      FROM job_queue j JOIN events e ON e.event_id=j.payload#>>'{event,id}'
      WHERE j.queue='workflow-dispatch' AND j.status='pending'
      AND e.entity_id=${chat} AND e.type=${type}
      AND (e.type<>'conversation.status_changed' OR e.payload->>'newStatus'='closed')`
      return job
    },
    { timeoutMs: 30000 }
  )
}

async function dispatched(job: string) {
  await pollFor(
    'dispatch of ' + job,
    async () => {
      const [row] =
        await supportDb()`SELECT 1 FROM job_queue WHERE job_id=${job} AND status='succeeded'`
      return row
    },
    { timeoutMs: 40000 }
  )
}

for (const order of [
  'handoff first',
  'close first',
  'only the older close',
  'only the older handoff',
  'new handoff',
] as const) {
  test(
    'a manual receipt check after an earlier handoff (' + order + ')',
    async ({ request, page, marker, playwright, newTeammate }) => {
      test.setTimeout(150_000)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const deploy = (enabled: boolean) =>
        fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled, respond: enabled })
      const onlyTransfer = order === 'only the older handoff'
      const prior = onlyTransfer || order === 'handoff first' || order === 'close first'
      const fresh = order === 'new handoff'
      const answer = 'Your payment receipt is in your billing settings.'
      // Nothing is rated in this test. Only the teammate can start the check.
      const check: WorkflowSpec = {
        name: 'Find a receipt',
        live: true,
        class: 'customer_facing',
        triggerType: 'conversation.csat_submitted',
        graph: {
          nodes: [
            { id: 'start', type: 'trigger' },
            { id: 'ask', type: 'let_assistant_answer', instructions: 'Find the latest receipt' },
            { id: 'resolved', type: 'action', action: { type: 'set_priority', priority: 'low' } },
            { id: 'human', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          ],
          edges: [
            { from: 'start', to: 'ask' },
            { from: 'ask', to: 'resolved' },
            { from: 'ask', to: 'human', branch: 'escalated' },
          ],
        },
      }
      const onHandoff: WorkflowSpec = {
        name: 'Log the transfer',
        live: true,
        class: 'background',
        triggerType: 'assistant.handed_off',
        graph: {
          nodes: [
            { id: 'start', type: 'trigger' },
            {
              id: 'note',
              type: 'action',
              action: { type: 'add_note', body: 'A teammate was requested.' },
            },
          ],
          edges: [{ from: 'start', to: 'note' }],
        },
      }
      try {
        await deploy(prior)
        if (prior) await fakeAi.script({ marker, status: 400 })
        await withWorkflows([check, onHandoff], async ([id, logId]) => {
          const chat = await widgetStartConversation(
            page,
            'Can you check a charge on my card? ' + marker
          )
          const change = (status: 'open' | 'closed') =>
            fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status })
          const earlier = prior ? await queued(chat, 'assistant.handed_off') : null
          if (!prior) await queued(chat, 'conversation.created')
          // A later status change would also advance the manual cutoff.
          if (!onlyTransfer) await change('closed')
          const close = onlyTransfer ? null : await queued(chat, 'conversation.status_changed')
          if (close) await change('open')

          await fakeAi.clear(marker)
          await fakeAi.script(fresh ? { marker, status: 400 } : { marker, reply: answer })
          await deploy(true)
          await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
          const waiting = await waitForRun(chat, id, 'waiting')
          expect(waiting.cursor.waitKind).toBe('assistant')
          const through = BigInt(String(waiting.cursor.manualThroughEvent))
          if (close) expect(BigInt(close.sequence)).toBeLessThanOrEqual(through)
          if (onlyTransfer) expect(through).toBe(BigInt(earlier!.sequence))
          if (earlier) expect(BigInt(earlier.sequence)).toBeLessThanOrEqual(through)
          const next = fresh ? await queued(chat, 'assistant.handed_off') : null
          if (next) expect(BigInt(next.sequence)).toBeGreaterThan(through)
          else
            await pollFor(
              'the new answer',
              async () => (await messagesOf(chat)).find((m) => m.content === answer),
              { timeoutMs: 30000 }
            )

          await app.crash()
          const sql = supportDb()
          const transferFirst = onlyTransfer || order === 'handoff first'
          const first = transferFirst ? earlier! : close!
          const second = transferFirst ? close : (earlier ?? next)
          if (second)
            expect(
              await sql`UPDATE job_queue SET run_at=now()+interval '15 minutes' WHERE job_id=${second.job_id} AND status='pending' RETURNING id`
            ).toHaveLength(1)
          await app.start(request)
          await dispatched(first.job_id)
          expect.soft((await conversationRow(chat)).priority).toBe('none')
          if (second) {
            expect(
              await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${second.job_id} AND status='pending' RETURNING id`
            ).toHaveLength(1)
            await dispatched(second.job_id)
          }
          const runs = await runsFor(chat, id)
          expect.soft((await conversationRow(chat)).priority).toBe(fresh ? 'urgent' : 'none')
          expect.soft(runs).toMatchObject([{ id: waiting.id, state: fresh ? 'done' : 'waiting' }])
          expect
            .soft((await runsFor(chat, logId)).map((r) => r.state))
            .toEqual(prior || fresh ? ['done'] : [])
          if (!fresh) {
            await change('closed')
            if (runs[0]?.state === 'waiting') await waitForRun(chat, id, 'done')
            expect.soft((await conversationRow(chat)).priority).toBe('low')
          }
        })
      } finally {
        await app.start(request)
        await fakeAi.clear(marker)
        await deploy(false)
        await admin.dispose()
      }
    }
  )
}
