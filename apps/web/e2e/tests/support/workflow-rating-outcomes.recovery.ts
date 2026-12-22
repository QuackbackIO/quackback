/** Compare the chat, the team timeline, and the AI outcome after the
 * customer submits or corrects a rating. Stop only the disposable local server. */
import {
  conversationRow,
  messagesOf,
  runsFor,
  waitForRun,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi, scriptAssistantOutcome } from '../../support/fake-ai-client'
import { expect, test as base } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { clearAllPresence } from '../../support/routing'
import {
  apiAs,
  fnOk,
  mintCsatToken,
  seedPerson,
  startPortalConversation,
} from '../../support/sla-csat'

const app = new RecoveryApp({ manualWorkflowSweep: true })
const rule = (name: string): WorkflowSpec => ({
  name,
  class: 'customer_facing',
  live: true,
  // Run this workflow manually. An unmatched opening rule puts subsequent
  // automatic turns through the real queue without answering a handoff itself.
  triggerType: 'conversation.created',
  triggerSettings: {
    audience: { field: 'person.email', op: 'contains', value: name + '-another-customer' },
  },
  graph: {
    nodes: [
      { id: 'start', type: 'trigger' },
      { id: 'answer', type: 'let_assistant_answer' },
      { id: 'hold', type: 'wait', seconds: 3600 },
      { id: 'review', type: 'action', action: { type: 'set_priority', priority: 'low' } },
    ],
    edges: [
      { from: 'start', to: 'answer' },
      { from: 'answer', to: 'hold' },
      { from: 'hold', to: 'review' },
    ],
  },
})

type Api = Awaited<ReturnType<typeof apiAs>>
type Survey = {
  workflowId: string
  chat: string
  uuid: string
  token: string
  admin: Api
  visitor: Api
  involvement: () => Promise<{ status: string; rating: number | null } | undefined>
}

async function waitForClose(chat: string) {
  const sql = supportDb()
  await pollFor(
    'close reaction to finish',
    async () =>
      (
        await sql`SELECT 1 FROM job_queue j JOIN events e ON j.payload->>'eventId'=e.event_id
    WHERE j.queue='event-reactions' AND j.status='succeeded' AND e.entity_id=${chat} AND e.type='conversation.status_changed'`
      )[0],
    { timeoutMs: 20000 }
  )
}

// Start every scenario with a real assistant answer and a resolved chat.
const test = base.extend<{ survey: Survey; pauseReactions: boolean }>({
  pauseReactions: false,
  survey: async ({ pauseReactions, marker, request, playwright, newTeammate }, use) => {
    await app.setup()
    try {
      await clearAllPresence()
      await app.start(request, { pauseReactions })
      const sql = supportDb()
      const person = await seedPerson(marker, 'customer')
      const visitor = await apiAs(playwright, person)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      try {
        await withWorkflows([rule(marker)], async ([workflowId]) => {
          const { id: chat, uuid } = await startPortalConversation(
            visitor,
            person,
            'Where is my refund? ' + marker
          )
          await pollFor(
            'the opening message',
            async () =>
              (
                await sql`SELECT id FROM job_queue WHERE queue='workflow-dispatch'
    AND status='succeeded' AND payload#>>'{event,data,message,conversationId}'=${chat}`
              )[0]
          )
          await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
          const answer = 'You can find the refund on your March invoice.'
          await fakeAi.script({ marker, reply: answer })
          await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId })
          const involvement = async () =>
            (
              await sql<
                { status: string; rating: number | null }[]
              >`SELECT status,rating FROM assistant_involvements
     WHERE conversation_id=${uuid} AND last_assistant_answer_at IS NOT NULL`
            )[0]
          await pollFor('AI response committed', involvement, { timeoutMs: 20000 })
          expect((await messagesOf(chat)).filter((m) => m.content === answer)).toHaveLength(1)
          await waitForRun(chat, workflowId, 'waiting', 20000)
          await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })

          if (!pauseReactions) await waitForClose(chat)
          const token = mintCsatToken(chat, person.principalId)
          await use({ workflowId, chat, uuid, token, admin, visitor, involvement })
        })
      } finally {
        await Promise.all([visitor.dispose(), admin.dispose(), fakeAi.clear(marker)])
      }
    } finally {
      await app.teardown()
    }
  },
})
function onConfirmation(marker: string): WorkflowSpec {
  return {
    name: 'Review an AI resolution ' + marker,
    class: 'background',
    live: true,
    triggerType: 'assistant.resolved',
    triggerSettings: { audience: { field: 'person.email', op: 'contains', value: marker } },
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'review', type: 'action', action: { type: 'set_priority', priority: 'high' } },
      ],
      edges: [{ from: 'start', to: 'review' }],
    },
  }
}

for (const phase of ['control', 'restart', 'write error']) {
  const scenario = phase === 'control' ? test : test.extend({ pauseReactions: true })
  scenario(
    `AI confirmation and the resolution workflow agree, ${phase}`,
    async ({ request, marker, survey }) => {
      const { chat, visitor, involvement } = survey
      const sql = supportDb()
      await withWorkflows([onConfirmation(marker)], async ([workflowId]) => {
        await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 5 })
        const [reaction] =
          await sql`SELECT j.id FROM job_queue j JOIN events e ON j.payload->>'eventId'=e.event_id
          WHERE j.queue='event-reactions' AND e.entity_id=${chat} AND e.type='conversation.csat_submitted'`
        expect(reaction).toBeTruthy()
        if (phase !== 'control') {
          await expect
            .poll(involvement, { timeout: 20000 })
            .toMatchObject({ status: 'active', rating: 5 })
          await pollFor(
            'rating reached workflow dispatch',
            async () =>
              (
                await sql`SELECT id FROM job_queue
          WHERE queue='workflow-dispatch' AND status='succeeded' AND payload#>>'{event,type}'='conversation.csat_submitted'
          AND payload#>>'{event,data,conversation,id}'=${chat}`
              )[0],
            { timeoutMs: 20000 }
          )
          // Hold only this survey's job until the local server has restarted.
          expect(
            await sql`UPDATE job_queue SET run_at=now()+interval '2 hours'
          WHERE id=${reaction.id} AND status='pending' RETURNING id`
          ).toHaveLength(1)
          await app.crash()
          await app.start(request)
          // The server can answer its health probe before the worker has drained its startup checks.
          await waitForClose(chat)
          await sql.begin(async (tx) => {
            await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
            await tx`LOCK TABLE events IN SHARE MODE`
            const [gate] = await tx`SELECT pg_backend_pid() AS pid`
            await sql`UPDATE job_queue SET run_at=now() WHERE id=${reaction.id} AND status='pending'`
            const writer = await pollFor(
              'confirmation event to reach the outbox',
              async () =>
                (
                  await sql`SELECT pid FROM pg_stat_activity
            WHERE datname=current_database() AND ${gate.pid}=ANY(pg_blocking_pids(pid))
            AND query ILIKE '%insert%events%' AND EXISTS (
              SELECT 1 FROM job_queue WHERE id=${reaction.id} AND status='running' AND attempts=1
            )`
                )[0],
              { timeoutMs: 20000 }
            )
            // A separate reader must never see the resolution without its event.
            expect.soft(await involvement()).toMatchObject({ status: 'active', rating: 5 })
            if (phase === 'restart') await app.crash()
            // A disconnected backend can remain blocked until the lock is released.
            const cancelled =
              await sql`SELECT pg_cancel_backend(pid) AS cancelled FROM pg_stat_activity WHERE datname=current_database()
            AND pid=${writer.pid} AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%events%'`
            if (phase === 'write error') expect(cancelled).toEqual([{ cancelled: true }])
            await pollFor('the blocked writer to exit', async () =>
              (
                await sql`SELECT pid FROM pg_stat_activity
            WHERE datname=current_database() AND pid=${writer.pid} AND ${gate.pid}=ANY(pg_blocking_pids(pid))`
              )[0]
                ? undefined
                : true
            )
          })
          if (phase === 'restart') {
            expect(
              await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
            WHERE id=${reaction.id} AND status='running' AND attempts=1 RETURNING id`
            ).toHaveLength(1)
            await app.start(request)
          }
        }
        const job = await pollFor(
          'resolution reaction to finish',
          async () =>
            (
              await sql`SELECT attempts FROM job_queue
          WHERE id=${reaction.id} AND status='succeeded'`
            )[0],
          { timeoutMs: 30000 }
        )
        expect.soft(job.attempts).toBe(phase === 'control' ? 1 : 2)
        await expect
          .poll(involvement, { timeout: 20000 })
          .toMatchObject({ status: 'resolved_confirmed', rating: 5 })
        // A worker may die after commit but before acknowledging its job.
        // Deliver the same saved reaction again, then count actual effects.
        if (phase === 'control') {
          await waitForRun(chat, workflowId, 'done', 20000)
          expect(
            await sql`UPDATE job_queue SET status='pending', finished_at=NULL, run_at=now()
            WHERE id=${reaction.id} AND status='succeeded' AND attempts=1 RETURNING id`
          ).toHaveLength(1)
          await pollFor(
            'repeat confirmation to finish',
            async () =>
              (
                await sql`SELECT id FROM job_queue WHERE id=${reaction.id} AND status='succeeded' AND attempts=2`
              )[0],
            { timeoutMs: 20000 }
          )
        }
        const outcomes =
          await sql`SELECT type FROM events WHERE type='assistant.resolved' AND payload->>'conversationId'=${chat}`
        expect.soft(outcomes).toHaveLength(1)
        if (outcomes.length) await waitForRun(chat, workflowId, 'done', 20000)
        expect.soft(await runsFor(chat, workflowId)).toMatchObject([{ state: 'done' }])
        expect.soft((await conversationRow(chat))?.priority).toBe('high')
      })
    }
  )
}

// Reaction jobs commit with the event. Wait for every one that was queued,
// including one that might otherwise overwrite a correct inline result.
async function ratingsSettled(chat: string) {
  const sql = supportDb()
  await pollFor(
    'all saved rating reactions to finish',
    async () => {
      const jobs =
        await sql`SELECT j.status FROM job_queue j JOIN events e ON j.payload->>'eventId'=e.event_id
      WHERE j.queue='event-reactions' AND e.entity_id=${chat}
      AND e.type IN ('conversation.csat_submitted','conversation.csat_changed')`
      return jobs.length && jobs.every((job) => job.status === 'succeeded') ? true : undefined
    },
    { timeoutMs: 30000 }
  )
}

// Open the same chat after a confirmed survey and let the worker handle a fresh
// message. Wait for the final automatic turn, including any deferrals.
async function askAgain(
  survey: Survey,
  marker: string,
  content: string,
  answer: string,
  handoff = false
) {
  const sql = supportDb()
  const { visitor, admin, chat } = survey
  await fakeAi.clear(marker)
  if (handoff) await scriptAssistantOutcome(marker, 'explicit_request')
  else await fakeAi.script({ marker, reply: answer })
  if ((await conversationRow(chat)).status === 'closed')
    await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'open' })
  const [last] =
    await sql`SELECT coalesce(max(id),0) AS id FROM job_queue WHERE queue='workflow-assistant-turn'
    AND payload->>'conversationId'=${chat}`
  await fnOk(visitor, 'sendConversationMessageFn', {
    conversationId: chat,
    content: content + ' ' + marker,
  })
  await pollFor(
    'the worker to handle the next question',
    async () => {
      const jobs = await sql`SELECT status FROM job_queue WHERE queue='workflow-assistant-turn'
      AND payload->>'conversationId'=${chat} AND id>${last.id}`
      return jobs.length > 0 && jobs.every((j) => j.status === 'succeeded') ? true : undefined
    },
    { timeoutMs: 30000 }
  )
}

async function confirmed(survey: Survey) {
  const { visitor, chat, involvement } = survey
  await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 5 })
  await expect
    .poll(involvement, { timeout: 20000 })
    .toMatchObject({ status: 'resolved_confirmed', rating: 5 })
  await ratingsSettled(chat)
}
const changeScore = (survey: Survey, rating: number) =>
  fnOk(survey.visitor, 'recordCsatViaTokenFn', { token: survey.token, rating })
const currentAnswers = ({ uuid }: Survey) =>
  supportDb()`SELECT status,rating FROM assistant_involvements WHERE conversation_id=${uuid} ORDER BY created_at,id`

for (const handoff of [true, false])
  for (const correct of [true, false]) {
    test(`only the latest AI involvement can resume (${handoff ? 'handoff' : 'active'}, ${correct ? 'correction' : 'unchanged'})`, async ({
      marker,
      survey,
    }) => {
      const { chat, admin } = survey
      await confirmed(survey)
      const next = handoff ? 'handed_off' : 'active'
      await askAgain(
        survey,
        marker,
        handoff ? 'Could a person check my refund?' : 'When do refunds arrive?',
        'It can take three days.',
        handoff
      )
      expect(await currentAnswers(survey)).toMatchObject([
        { status: 'resolved_confirmed' },
        { status: next },
      ])
      if (correct) {
        await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
        await changeScore(survey, 2)
        await ratingsSettled(chat)
        expect(await currentAnswers(survey)).toMatchObject([
          { status: 'resolved_assumed' },
          { status: next },
        ])
      }
      const reply = 'Please check the date in your bank app.'
      await askAgain(survey, marker, 'I still have a question about the bank.', reply)
      const publicReplies = (await messagesOf(chat)).filter((m) => m.content === reply)
      expect.soft(publicReplies).toHaveLength(handoff ? 0 : 1)
      expect
        .soft(await currentAnswers(survey))
        .toMatchObject([
          { status: correct ? 'resolved_assumed' : 'resolved_confirmed' },
          { status: next },
        ])
      if (handoff) {
        // A deliberate workflow step can ask the assistant to answer again.
        // It must start a fresh involvement and preserve the handoff.
        await fnOk(admin, 'runWorkflowManuallyFn', {
          conversationId: chat,
          workflowId: survey.workflowId,
        })
        await expect
          .poll(() => currentAnswers(survey), { timeout: 20000 })
          .toMatchObject([
            { status: correct ? 'resolved_assumed' : 'resolved_confirmed' },
            { status: 'handed_off' },
            { status: 'active' },
          ])
        await expect
          .poll(
            async () =>
              (await messagesOf(chat)).filter((m) => m.content === reply && !m.is_internal),
            { timeout: 20000 }
          )
          .toHaveLength(1)
      }
    })
  }

test('the most recent assumed resolution can still resume', async ({ survey, marker }) => {
  await confirmed(survey)
  await changeScore(survey, 2)
  await ratingsSettled(survey.chat)
  expect(await currentAnswers(survey)).toMatchObject([{ status: 'resolved_assumed' }])
  const response = 'Your bank can check that refund.'
  await askAgain(survey, marker, 'Can someone check my refund?', response)
  expect((await messagesOf(survey.chat)).filter((m) => m.content === response)).toHaveLength(1)
  expect(await currentAnswers(survey)).toMatchObject([{ status: 'active' }])
})
