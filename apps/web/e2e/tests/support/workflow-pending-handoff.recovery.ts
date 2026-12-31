/** A teammate can close a chat after the handoff has committed but
 * before its workflow job has claimed the assistant wait. */
import type { APIRequestContext, Page } from '@playwright/test'
import { toUuid, type ConversationId } from '@quackback/ids'
import {
  conversationRow,
  runEventKinds,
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
import { clearAllPresence, createCustomer, customerSays } from '../../support/routing'
import { fnOk } from '../../support/sla-csat'
import { minutesFromNow, runSweep } from '../../support/sweeps'

const app = new RecoveryApp({ manualWorkflowSweep: true })

test.beforeEach(async ({ request }) => {
  await app.setup()
  await clearAllPresence()
  await app.start(request, { pauseDispatch: true })
})
test.afterEach(async ({ marker }) => {
  try {
    await fakeAi.clear(marker)
  } finally {
    await app.teardown()
  }
})

function branchOnAnswer(): WorkflowSpec {
  return {
    name: 'Prioritise invoices that need a teammate',
    live: true,
    class: 'customer_facing',
    triggerType: 'conversation.created',
    triggerSettings: { channels: ['messenger'] },
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'answer', type: 'let_assistant_answer' },
        { id: 'resolved', type: 'action', action: { type: 'set_priority', priority: 'low' } },
        { id: 'escalated', type: 'action', action: { type: 'set_priority', priority: 'high' } },
      ],
      edges: [
        { from: 'start', to: 'answer' },
        { from: 'answer', to: 'resolved' },
        { from: 'answer', branch: 'escalated', to: 'escalated' },
      ],
    },
  }
}

function onClose(kind: WorkflowSpec['class']): WorkflowSpec {
  return {
    name: 'Check ' + kind + ' at close',
    triggerType: 'conversation.status_changed',
    class: kind,
    live: true,
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'audit', type: 'action', action: { type: 'add_note', body: 'Close rule ' + kind } },
      ],
      edges: [{ from: 'start', to: 'audit' }],
    },
  }
}

type Session = { request: APIRequestContext; page: Page; admin: APIRequestContext; marker: string }
const transfer = 'assistant.handed_off'
const close = 'conversation.status_changed'

async function queueOpening({ request, page, admin, marker }: Session) {
  const sql = supportDb()
  await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
  await fnOk(admin, 'updateConversationRoutingFn', {
    enabled: false,
    strategy: 'auto_assign_active',
  })
  const chat = await widgetStartConversation(page, 'I cannot find last month’s invoice. ' + marker)
  await pollFor(
    'both opening events',
    async () => {
      const jobs = await sql`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch'
       AND status='pending' AND payload#>>'{event,data,conversation,id}'=${chat}
       AND (payload#>>'{event,type}'='conversation.created' OR payload#>>'{event,data,isFirstMessage}'='true')`
      return jobs.length === 2 ? true : null
    },
    { timeoutMs: 35000 }
  )
  await app.crash()
  await app.start(request, { pauseHooks: true })
  return chat
}

async function hook(chat: string, type: typeof transfer | typeof close) {
  return pollFor(
    type + ' recorded but not delivered',
    async () => {
      // Check the saved order directly, not when a worker enqueued the hook.
      const [row] = await supportDb()`SELECT j.job_id, e.id::text AS position, e.event_id
    FROM job_queue j JOIN events e ON j.payload#>>'{event,id}'=e.event_id
    WHERE j.queue='events' AND j.status='pending' AND j.payload->>'hookType'='workflow'
      AND e.entity_type='conversation' AND e.entity_id=${chat} AND e.type=${type}
      AND (e.type<>'conversation.status_changed' OR e.payload->>'newStatus'='closed')
    ORDER BY e.id DESC LIMIT 1`
      return (
        row && {
          job: String(row.job_id),
          position: BigInt(row.position),
          eventId: String(row.event_id),
        }
      )
    },
    { timeoutMs: 40000 }
  )
}
async function completed(eventId: string) {
  await pollFor(
    'workflow dispatch',
    async () =>
      (
        await supportDb()`
    SELECT 1 FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
      AND payload#>>'{event,id}'=${eventId}`
      )[0],
    { timeoutMs: 45000 }
  )
}

// A handoff decision is visible before the classifier finishes. In this
// window the Close outbox entry comes first, even though AI already
// handed the question to a person. Only the priority changes on either path.
for (const order of [
  'close before recovery',
  'close with two other rules',
  'classification first',
  'handoff hook first',
] as const) {
  test(
    'choose the handoff while classification was pending (' + order + ')',
    async ({ request, page, marker, newTeammate, playwright }) => {
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const sql = supportDb()
      const classify = 'Attribute "urgency"'
      const opening = 'Attributes to classify:'
      const attrs = await fnOk<
        {
          id: string
          key: string
          aiDetect: boolean
          options: { id: string; label: string }[] | null
        }[]
      >(admin, 'listConversationAttributesFn', {}, { method: 'GET' })
      const issue = attrs.find((a) => a.key === 'issue_type')!
      const extra = attrs.find((a) => a.key === 'urgency')!
      const bill = issue.options!.find((o) => o.label === 'Billing')!
      try {
        await fakeAi.clear(classify)
        await fakeAi.clear(opening)
        await fnOk(admin, 'updateConversationAttributeFn', { id: issue.id, aiDetect: true })
        await fnOk(admin, 'updateConversationAttributeFn', { id: extra.id, aiDetect: true })
        // An earlier chat can reach the inactivity sweep while this test
        // has a single classification response reserved for its handoff.
        const prior = order === 'close with two other rules' ? crypto.randomUUID() : null
        if (prior) {
          await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
          const visitor = await (await createCustomer(prior)).api(playwright)
          try {
            await fakeAi.script({ marker: prior, reply: 'Your receipt is in Billing.' })
            const { conversationId } = await customerSays(visitor, 'Where is my receipt? ' + prior)
            const uuid = toUuid(conversationId as ConversationId)
            await pollFor(
              'the other conversation to have an AI answer',
              async () =>
                (
                  await sql`SELECT id FROM assistant_involvements
                 WHERE conversation_id=${uuid} AND status='active'
                   AND last_assistant_answer_at IS NOT NULL`
                )[0],
              { timeoutMs: 20000 }
            )
          } finally {
            await fakeAi.clear(prior)
            await visitor.dispose()
          }
        }
        await fakeAi.script({ marker, status: 400 })
        await fakeAi.script({ marker: opening, json: { results: [] } })
        await fakeAi.script({
          marker: classify,
          alsoContains: marker,
          times: 1,
          holdClassification: true,
          json: {
            results: [{ key: 'issue_type', optionId: bill.id, reasoning: 'Invoice question' }],
          },
        })
        if (prior) {
          await runSweep(request, 'snooze-sweep', { asOf: minutesFromNow(12) })
          const used = await pollFor('the earlier chat to be classified', async () => {
            if (await fakeAi.isHeld(classify)) return classify
            const calls = await fakeAi.requests({ contains: prior, endpoint: 'chat' })
            return calls.find((call) => call.text.includes(classify))?.matched
          })
          expect(used, 'only the new chat should consume the held response').toBe(opening)
        }
        const competitors =
          order === 'close with two other rules'
            ? [onClose('background'), onClose('customer_facing')]
            : []
        await withWorkflows(
          [branchOnAnswer(), ...competitors],
          async ([id, independent, interactive]) => {
            const chat = await queueOpening({ request, page, admin, marker })
            expect((await waitForRun(chat, id, 'waiting')).cursor.waitKind).toBe('assistant')
            await fakeAi.waitForHeldAnswer(classify)
            const [job] =
              await sql`select id,job_id from job_queue where queue='assistant-handoff' and status='running'
      and payload->>'conversationId'=${chat} and payload->>'dispatched' is null`
            expect(job).toBeTruthy()
            const sent = async () =>
              sql`select event_id from events where entity_id=${chat} and type='assistant.handed_off'`
            expect(await sent()).toHaveLength(0)
            await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
            const closed = await hook(chat, close)
            const [closeJob] =
              await sql`select id from job_queue where queue='event-dispatch' and payload->>'eventId'=${closed.eventId}`
            expect(BigInt(job.id) < BigInt(closeJob.id)).toBeTruthy()
            const before = await conversationRow(chat)
            expect(before.status).toBe('closed')
            expect(before.resolved_at).toBeTruthy()
            if (order === 'close before recovery' || order === 'close with two other rules') {
              await app.crash()
              await fakeAi.releaseAnswer(classify)
              const held = await sql`update job_queue set locked_until=now()+interval '5 minutes'
          where job_id=${job.job_id} and status='running' returning id`
              expect(held).toHaveLength(1)
              await app.start(request)
              await completed(closed.eventId)
              if (order === 'close with two other rules') {
                // Only one workflow can talk to the customer. The separate
                // background rule must still be able to record the close.
                expect((await runsFor(chat, independent)).map((r) => r.state)).toEqual(['done'])
                expect(await runsFor(chat, interactive)).toHaveLength(0)
                const notes = (await messagesOf(chat)).filter(
                  (m) => m.is_internal && m.content.startsWith('Close rule ')
                )
                expect(notes.map((n) => n.content)).toEqual(['Close rule background'])
              }
              expect(await sent()).toHaveLength(0)
              expect.soft((await conversationRow(chat)).priority).not.toBe('low')
              const parked = await waitForRun(chat, id, undefined, 5000)
              expect.soft(parked.state).toBe('waiting')
              expect.soft(parked.cursor.waitKind).toBe('assistant')
              const woke = await sql`update job_queue set locked_until=now()-interval '1 minute'
          where job_id=${job.job_id} and status='running' returning id`
              expect(woke).toHaveLength(1)
              await app.crash()
              await app.start(request)
              const handoff = await pollFor(
                'handed off after restart',
                async () => (await sent())[0],
                { timeoutMs: 45000 }
              )
              await completed(String(handoff.event_id))
            } else {
              await fakeAi.releaseAnswer(classify)
              const handoff = await hook(chat, transfer)
              expect(handoff.position > closed.position).toBeTruthy()
              await app.crash()
              const [first, last] =
                order === 'handoff hook first' ? [handoff, closed] : [closed, handoff]
              const moved =
                await sql`update job_queue set run_at=now()+interval '15 minutes' where job_id=${last.job} and status='pending' returning id`
              expect(moved).toHaveLength(1)
              await app.start(request)
              await completed(first.eventId)
              expect.soft((await conversationRow(chat)).priority).not.toBe('low')
              if (order === 'classification first') {
                expect.soft((await waitForRun(chat, id, undefined, 5000)).state).toBe('waiting')
              }
              await sql`update job_queue set run_at=now() where job_id=${last.job}`
              await completed(last.eventId)
            }
            const final = await waitForRun(chat, id, 'done')
            const row = await conversationRow(chat)
            expect(await sent()).toHaveLength(1)
            expect(row.resolved_at).toEqual(before.resolved_at)
            expect(row.status).toBe('closed')
            expect.soft(row.priority).toBe('high')
            const trace = await runEventKinds(final.id)
            expect(trace.filter((k) => k === 'completed')).toHaveLength(1)
            expect(trace.filter((k) => k === 'block_engaged')).toHaveLength(1)
          }
        )
      } finally {
        await fakeAi.releaseAnswer(classify).catch(() => {})
        await fakeAi.clear(classify)
        await fakeAi.clear(opening)
        await fnOk(admin, 'updateConversationAttributeFn', {
          id: issue.id,
          aiDetect: issue.aiDetect,
        })
        await fnOk(admin, 'updateConversationAttributeFn', {
          id: extra.id,
          aiDetect: extra.aiDetect,
        })
        await admin.dispose()
      }
    }
  )
}

test('an ordinary Close still releases the slot for the next workflow', async ({
  request,
  page,
  marker,
  newTeammate,
  playwright,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  try {
    const answer = 'Find the invoice in your billing history.'
    await fakeAi.script({ marker, reply: answer })
    await withWorkflows(
      [branchOnAnswer(), onClose('background'), onClose('customer_facing')],
      async ([id, independent, interactive]) => {
        const chat = await queueOpening({ request, page, admin, marker })
        await pollFor(
          'the AI answer',
          async () => (await messagesOf(chat)).find((m) => m.content === answer),
          { timeoutMs: 25000 }
        )
        expect((await waitForRun(chat, id, 'waiting')).cursor.waitKind).toBe('assistant')
        await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
        const closed = await hook(chat, close)
        await app.crash()
        await app.start(request)
        await completed(closed.eventId)
        for (const workflow of [id, independent, interactive])
          expect((await runsFor(chat, workflow)).map((r) => r.state)).toEqual(['done'])
        expect((await conversationRow(chat)).priority).toBe('low')
        expect((await conversationRow(chat)).status).toBe('closed')
      }
    )
  } finally {
    await admin.dispose()
  }
})
