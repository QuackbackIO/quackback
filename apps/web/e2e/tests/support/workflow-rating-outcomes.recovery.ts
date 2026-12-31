/** Compare the chat, the team timeline, and the AI outcome after the
 * customer submits or corrects a rating. Stop only the disposable local server. */
import { fromUuid } from '@quackback/ids'
import {
  createIncident,
  createService,
  postUpdate,
  deleteMadeIncidents,
  must,
} from '../../product/status'
import {
  doc,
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
import { makeBoard, makePost } from '../../product/feedback-admin'
import { RecoveryApp } from '../../support/recovery-app'
import { clearAllPresence } from '../../support/routing'
import {
  apiAs,
  fnOk,
  mintCsatToken,
  seedPerson,
  startPortalConversation,
} from '../../support/sla-csat'
import {
  bodyOf,
  clientIpFor,
  CLIENT_IP_HEADER,
  deliveriesOf,
  expectSigned,
  subscribe,
  unsubscribe,
} from '../../support/webhooks'
import { createSupportApiKey } from '../../utils/db-helpers'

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
const test = base.extend<{ survey: Survey; pauseReactions: boolean; holdAfterAnswer: boolean }>({
  pauseReactions: false,
  holdAfterAnswer: true,
  survey: async (
    { pauseReactions, holdAfterAnswer, marker, request, playwright, newTeammate },
    use
  ) => {
    await app.setup()
    try {
      await clearAllPresence()
      await app.start(request, {
        pauseReactions,
        gateMessageWrites: pauseReactions && !holdAfterAnswer,
      })
      const sql = supportDb()
      const person = await seedPerson(marker, 'customer')
      const visitor = await apiAs(playwright, person)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      try {
        const workflow = rule(marker)
        // A second manual start needs the first workflow to have finished.
        if (!holdAfterAnswer) {
          workflow.graph.nodes = workflow.graph.nodes.filter(
            (n) => n.id !== 'hold' && n.id !== 'review'
          )
          workflow.graph.edges = workflow.graph.edges.filter((e) => e.from === 'start')
        }
        await withWorkflows([workflow], async ([workflowId]) => {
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
              )[0],
            { timeoutMs: 20000 }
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

          if (!holdAfterAnswer) await waitForRun(chat, workflowId, 'done', 20000)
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

for (const delivery of ['first rating', 'correction', 'control'] as const) {
  test(`a revived assistant does not confirm the same survey twice (${delivery})`, async ({
    marker,
    survey,
  }) => {
    const { chat, involvement } = survey
    const sql = supportDb()
    await confirmed(survey)
    await changeScore(survey, 2)
    await expect
      .poll(involvement, { timeout: 20000 })
      .toMatchObject({ status: 'resolved_assumed', rating: 2 })
    await changeScore(survey, 5)
    await expect
      .poll(involvement, { timeout: 20000 })
      .toMatchObject({ status: 'resolved_assumed', rating: 5 })
    await ratingsSettled(chat)
    const reply = 'Your bank can confirm the date.'
    await askAgain(survey, marker, 'How can I confirm the date?', reply)
    expect((await messagesOf(chat)).filter((m) => m.content === reply)).toHaveLength(1)
    expect(await currentAnswers(survey)).toMatchObject([{ status: 'active' }])
    if (delivery !== 'control') {
      const kind =
        delivery === 'correction' ? 'conversation.csat_changed' : 'conversation.csat_submitted'
      const retried = await sql`UPDATE job_queue SET status='pending',finished_at=NULL,run_at=now()
       WHERE queue='event-reactions' AND status='succeeded' AND payload->>'eventId' IN
         (SELECT event_id FROM events WHERE entity_id=${chat} AND type=${kind} AND payload->>'rating'='5') RETURNING id`
      expect(retried).toHaveLength(1)
      await ratingsSettled(chat)
    }
    const events =
      await sql`SELECT id FROM events WHERE type='assistant.resolved' AND entity_id=${chat}`
    expect.soft(events).toHaveLength(1)
    expect.soft(await currentAnswers(survey)).toMatchObject([{ status: 'active' }])
  })
}
// Hold the row until both requests are waiting. The next message can have
// an earlier transaction timestamp while still following the saved rating.
async function queueReturnBehindScore(survey: Survey) {
  const sql = supportDb()
  const { chat, uuid, visitor } = survey
  let score: Promise<unknown> | undefined
  let question: Promise<unknown> | undefined
  const startedAt = await sql.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='55s'`
    const [gate] =
      await tx`SELECT pg_backend_pid() AS pid FROM conversations WHERE id=${uuid} FOR UPDATE`
    score = fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 5 })
    const rating = await pollFor(
      'the rating waiting for the chat',
      async () =>
        (
          await sql`
      SELECT pid FROM pg_stat_activity WHERE datname=current_database()
      AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%conversations%for update%'`
        )[0],
      { timeoutMs: 20000 }
    )
    question = fnOk(visitor, 'sendConversationMessageFn', {
      conversationId: chat,
      content: 'Can you help with the other refund?',
    })
    const writer = await pollFor(
      'the visitor message waiting behind the rating',
      async () =>
        (
          await sql`
      SELECT xact_start FROM pg_stat_activity WHERE datname=current_database() AND pid<>${rating.pid}
      AND (${gate.pid}=ANY(pg_blocking_pids(pid)) OR ${rating.pid}=ANY(pg_blocking_pids(pid)))
      AND (query ILIKE '%conversation_messages%' OR query ILIKE '%conversations%')`
        )[0],
      { timeoutMs: 20000 }
    )
    return writer.xact_start
  })
  await Promise.all([score, question])
  const [order] = await sql`SELECT ${startedAt}::timestamptz<=c.csat_submitted_at AS started_before,
    m.created_at > notice.created_at AS follows_rating,
    (SELECT max(id) FROM events WHERE type='message.created' AND payload#>>'{message,conversationId}'=${chat} AND payload#>>'{message,senderType}'='visitor')
      > (SELECT id FROM events WHERE type='conversation.csat_submitted' AND entity_id=${chat}) AS saved_after
    FROM conversations c JOIN conversation_messages m ON m.conversation_id=c.id
    JOIN conversation_messages notice ON notice.conversation_id=c.id
      AND notice.metadata#>>'{systemEvent,kind}'='csat_submitted'
    WHERE c.id=${uuid} AND m.content='Can you help with the other refund?'`
  expect(order).toMatchObject({ started_before: true, follows_rating: true, saved_after: true })
}

const delayedRating = test.extend({ pauseReactions: true, holdAfterAnswer: false })
for (const later of [
  'no new work',
  'teammate reopened',
  'visitor',
  'deleted visitor message',
  'overlap',
  'AI answer',
  'correction',
  'correction without new work',
  'rating button',
] as const) {
  delayedRating(
    `a late rating belongs to its own answer (${later})`,
    async ({ request, marker, survey }) => {
      const { visitor, admin, chat, involvement, workflowId } = survey
      const rating = later === 'correction' || later === 'correction without new work' ? 2 : 5
      if (later === 'overlap') await queueReturnBehindScore(survey)
      else if (later === 'rating button') {
        const prompt: WorkflowSpec = {
          name: 'Ask about the answer ' + marker,
          class: 'customer_facing',
          triggerType: 'assistant.handed_off',
          live: true,
          graph: {
            nodes: [
              { id: 'start', type: 'trigger' },
              {
                id: 'rate',
                type: 'request_csat',
                body: doc('How did we do?'),
                allowTypingInterrupt: false,
              },
              { id: 'thanks', type: 'message', body: doc('Thanks for rating your answer!') },
            ],
            edges: [
              { from: 'start', to: 'rate' },
              { from: 'rate', to: 'thanks', branch: '5' },
            ],
          },
        }
        await withWorkflows([prompt], async ([id]) => {
          await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
          const run = await waitForRun(chat, id, 'waiting')
          await fnOk(visitor, 'sendConversationMessageFn', {
            conversationId: chat,
            content: 'Great',
            blockReply: {
              kind: 'csat',
              inReplyToMessageId: String(run.cursor.blockMessageId),
              rating: 5,
            },
          })
          await waitForRun(chat, id, 'done')
          expect(
            (await messagesOf(chat)).filter((m) => m.content === 'Thanks for rating your answer!')
          ).toHaveLength(1)
        })
      } else await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating })
      await expect.poll(involvement, { timeout: 20000 }).toMatchObject({ status: 'active', rating })
      if (later === 'correction without new work') await changeScore(survey, 5)
      if (later === 'visitor' || later === 'correction' || later === 'deleted visitor message') {
        await fnOk(visitor, 'sendConversationMessageFn', {
          conversationId: chat,
          content: 'I need help with another invoice.',
        })
        expect((await conversationRow(chat)).status).toBe('open')
        if (later === 'deleted visitor message') {
          const msg = (await messagesOf(chat)).find(
            (m) => m.content === 'I need help with another invoice.'
          )
          expect(msg).toBeDefined()
          await fnOk(admin, 'deleteConversationMessageFn', {
            messageId: fromUuid('conversation_msg', msg!.id),
          })
        }
        if (later === 'correction') {
          await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
          await changeScore(survey, 5)
        }
      }
      if (later === 'teammate reopened' || later === 'AI answer') {
        await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'open' })
        if (later === 'AI answer') {
          const reply = 'I found another invoice under your second subscription.'
          await fakeAi.clear(marker)
          await fakeAi.script({ marker, reply })
          await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId })
          await expect
            .poll(async () => (await messagesOf(chat)).filter((m) => m.content === reply), {
              timeout: 20000,
            })
            .toHaveLength(1)
          await pollFor(
            'AI to record the later answer',
            async () =>
              (
                await supportDb()`SELECT i.id FROM assistant_involvements i
            JOIN conversations c ON i.conversation_id=c.id WHERE c.id=${survey.uuid} AND i.last_assistant_answer_at>c.csat_submitted_at`
              )[0]
          )
          expect(await currentAnswers(survey)).toHaveLength(1)
        }
      }
      await app.crash()
      await app.start(request)
      await ratingsSettled(chat)
      const [saved] =
        await supportDb()`SELECT context,payload FROM events WHERE entity_id=${chat} AND type='conversation.csat_submitted'`
      // Only the opening customer message and the direct AI answer.
      expect(saved.context).toMatchObject({ surveyMessageCount: 2 })
      expect(JSON.stringify(saved.payload)).not.toContain('surveyMessageCount')
      const shouldConfirm =
        later === 'no new work' ||
        later === 'teammate reopened' ||
        later === 'rating button' ||
        later === 'correction without new work'
      const events =
        await supportDb()`SELECT id FROM events WHERE type='assistant.resolved' AND entity_id=${chat}`
      expect.soft(events).toHaveLength(shouldConfirm ? 1 : 0)
      expect
        .soft(await currentAnswers(survey))
        .toMatchObject([{ status: shouldConfirm ? 'resolved_confirmed' : 'active' }])
      expect((await conversationRow(chat)).csat_rating).toBe(5)
    }
  )
}

for (const phase of ['later', 'overlap', 'before commit'] as const)
  delayedRating(
    phase === 'before commit'
      ? 'an answer interrupted before commit rolls back and a retry delivers it once'
      : `an earlier survey cannot confirm an AI answer saved just before a crash (${phase})`,
    async ({ request, marker, survey }) => {
      const overlap = phase === 'overlap'
      const { chat, uuid, admin, visitor, workflowId, involvement } = survey
      const sql = supportDb()
      if (!overlap) {
        await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 5 })
        await expect
          .poll(involvement, { timeout: 20000 })
          .toMatchObject({ status: 'active', rating: 5 })
        await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'open' })
      }
      const reply = 'Your second invoice is in the billing section.'
      await fakeAi.clear(marker)
      await fakeAi.script({ marker, reply })
      const snapshot =
        () => sql`SELECT c.last_message_at, c.last_message_preview, i.last_assistant_answer_at
        FROM conversations c JOIN assistant_involvements i ON i.conversation_id=c.id WHERE c.id=${uuid}`
      const answerEvents =
        () => sql`SELECT id FROM events WHERE type='message.created' AND entity_id=${chat}
          AND payload#>>'{message,content}'=${reply}`
      const publicAnswers = async () =>
        (await messagesOf(chat))
          .filter((m) => m.sender_type === 'agent' && !m.is_internal)
          .map((m) => m.content)
      const original = await snapshot()
      const priorAnswers = await publicAnswers()
      const startedAt = await sql.begin(async (tx) => {
        await tx`SET LOCAL idle_in_transaction_session_timeout='55s'`
        const [gate] =
          await tx`SELECT pg_backend_pid() AS pid FROM assistant_involvements WHERE conversation_id=${uuid} FOR UPDATE`
        let answerPid: number | undefined
        if (overlap) {
          // Begin the answer before the rating, then let the survey take the
          // chat lock first. Hold the answer before its lock and the
          // rating at its timeline insert, when it already owns the chat.
          let score: Promise<unknown> | undefined
          await sql.begin(async (barrier) => {
            await barrier`SET LOCAL idle_in_transaction_session_timeout='55s'`
            await barrier`SELECT pg_advisory_xact_lock(2419, hashtext(${uuid}))`
            await barrier`LOCK TABLE conversation_messages IN SHARE MODE`
            const [lock] = await barrier`SELECT pg_backend_pid() AS pid`
            await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId })
            const answer = await pollFor(
              'assistant answer waiting to be saved',
              async () => {
                await barrier`SELECT pg_stat_clear_snapshot()`
                return (
                  await barrier`
          SELECT pid FROM pg_stat_activity WHERE datname=current_database()
            AND wait_event='advisory' AND ${lock.pid}=ANY(pg_blocking_pids(pid))`
                )[0]
              },
              { timeoutMs: 20000 }
            )
            answerPid = answer.pid
            score = fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 5 })
            await pollFor(
              'rating waiting to save its timeline entry',
              async () =>
                (
                  await barrier`
          SELECT pid FROM pg_locks WHERE relation='conversation_messages'::regclass AND pid<>${answer.pid}
           AND mode='RowExclusiveLock' AND NOT granted AND ${lock.pid}=ANY(pg_blocking_pids(pid))`
                )[0],
              { timeoutMs: 20000 }
            )
          })
          await score
        } else await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId })
        // The message, its event and the answer time now share a commit.
        // The inline score writer can be ahead of us on the involvement.
        const writer = await pollFor(
          'the answer timestamp to wait on the involvement',
          async () =>
            (
              await sql`SELECT pid, xact_start FROM pg_stat_activity
          WHERE datname=current_database()
          AND EXISTS (SELECT FROM pg_locks WHERE pid=pg_stat_activity.pid
            AND relation='conversation_messages'::regclass AND mode='RowExclusiveLock' AND granted)
          AND EXISTS (SELECT FROM pg_locks WHERE pid=pg_stat_activity.pid
            AND relation='assistant_involvements'::regclass AND mode='RowExclusiveLock' AND granted)
          AND EXISTS (SELECT FROM unnest(pg_blocking_pids(pid)) AS b(blocker)
            WHERE blocker=${gate.pid} OR ${gate.pid}=ANY(pg_blocking_pids(blocker)))`
            )[0],
          { timeoutMs: 25000 }
        )
        if (overlap) expect(writer.pid).toBe(answerPid)
        expect((await messagesOf(chat)).filter((m) => m.content === reply)).toHaveLength(0)
        const [before] = await sql`SELECT last_assistant_answer_at <= csat_submitted_at AS old_time
          FROM assistant_involvements i JOIN conversations c ON i.conversation_id=c.id WHERE c.id=${uuid}`
        expect(before.old_time).toBe(true)
        if (phase === 'before commit') {
          await app.crash()
          // A disconnected backend can keep waiting until the gate opens.
          await sql`SELECT pg_cancel_backend(pid) FROM pg_stat_activity
            WHERE datname=current_database() AND usename=current_user AND pid=${writer.pid}
            AND ${gate.pid}=ANY(pg_blocking_pids(pid))`
          await pollFor('the answer writer to disconnect', async () =>
            (
              await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid=${writer.pid}`
            ).length
              ? undefined
              : true
          )
        }
        return writer.xact_start
      })
      const answers = () => sql`SELECT m.id, c.status, c.csat_rating,
        ${startedAt}::timestamptz < c.csat_submitted_at AS started_before,
        m.created_at >= c.csat_submitted_at AND m.created_at > notice.created_at AS saved_after,
        i.last_assistant_answer_at > c.csat_submitted_at AS new_time
        FROM conversations c JOIN conversation_messages m ON m.conversation_id=c.id
        JOIN assistant_involvements i ON i.conversation_id=c.id
        JOIN conversation_messages notice ON notice.conversation_id=c.id
          AND notice.metadata#>>'{systemEvent,kind}'='csat_submitted'
        WHERE c.id=${uuid} AND m.content=${reply} AND NOT m.is_internal AND m.deleted_at IS NULL`
      if (phase === 'before commit') {
        expect(await snapshot()).toEqual(original)
        expect(await publicAnswers()).toEqual(priorAnswers)
        expect(await answerEvents()).toHaveLength(0)
        await app.start(request)
        // The interrupted manual turn has no retry job. The visitor asks again.
        await askAgain(survey, marker, 'Where is my second invoice?', reply)
      }
      const saved = await pollFor('the answer to commit', async () => (await answers())[0], {
        timeoutMs: 20000,
      })
      if (phase !== 'before commit') await app.crash()
      expect(saved).toMatchObject({
        started_before: overlap,
        saved_after: true,
        new_time: true,
        status: 'open',
        csat_rating: 5,
      })
      expect(await answers()).toEqual([saved])
      if (phase !== 'before commit') await app.start(request)
      await ratingsSettled(chat)
      expect(await answers()).toEqual([saved])
      expect(await publicAnswers()).toEqual([...priorAnswers, reply])
      expect(await answerEvents()).toHaveLength(1)
      expect
        .soft(
          await sql`SELECT id FROM events WHERE type='assistant.resolved' AND entity_id=${chat}`
        )
        .toHaveLength(0)
      expect(await currentAnswers(survey)).toMatchObject([{ status: 'active', rating: 5 }])
      expect((await conversationRow(chat)).csat_rating).toBe(5)
    }
  )

// Hold just the saved reaction so the server can start normally. A
// failed report update must reject the job and leave it retryable.
async function interruptReaction(chat: string, request: Api) {
  const sql = supportDb()
  const [job] = await sql`UPDATE job_queue SET run_at=now()+interval '2 hours'
    WHERE queue='event-reactions' AND status='pending' AND payload->>'eventId' IN
    (SELECT event_id FROM events WHERE entity_id=${chat} AND type='conversation.csat_changed') RETURNING id`
  expect(job).toBeTruthy()
  await app.start(request)
  await sql.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='45s'`
    await tx`LOCK TABLE assistant_involvements IN SHARE MODE`
    const [gate] = await tx`SELECT pg_backend_pid() AS pid`
    await sql`UPDATE job_queue SET run_at=now() WHERE id=${job.id}`
    await pollFor(
      'the first reporting attempt',
      async () => {
        const [writer] = await sql`SELECT pg_cancel_backend(pid) AS cancelled FROM pg_stat_activity
        WHERE datname=current_database() AND ${gate.pid}=ANY(pg_blocking_pids(pid))
        AND query ILIKE '%update%assistant_involvements%' AND EXISTS
        (SELECT id FROM job_queue WHERE id=${job.id} AND status='running' AND attempts=1)`
        return writer?.cancelled ? true : undefined
      },
      { timeoutMs: 20000 }
    )
  })
  await pollFor(
    'a successful retry of the report',
    async () =>
      (
        await sql`SELECT 1 FROM job_queue WHERE id=${job.id} AND status='succeeded' AND attempts>=2`
      )[0],
    { timeoutMs: 20000 }
  )
}

// Hold both reaction and event dispatch jobs until the inline write has
// been interrupted. The restart must recover the score and fire the rule.
// Pausing at the source also avoids killing a downstream delivery mid-lease.
for (const [first, score] of [
  [null, 2],
  [null, 5],
  [5, 2],
  [2, 5],
] as const) {
  for (const phase of [
    'control',
    'restart',
    ...(first === 5 ? ['resubmit', 'teammate', 'write error'] : []),
  ]) {
    test(`AI rating reflects ${first === null ? 'an initial' : 'a change from ' + first + ' to'} ${score} (${phase})`, async ({
      request,
      survey,
    }) => {
      const sql = supportDb()
      const { chat, uuid, token, admin, visitor, involvement } = survey
      const submit = (rating: number) =>
        fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating })
      if (first !== null) {
        await submit(first)
        await expect.poll(involvement, { timeout: 20000 }).toMatchObject({
          status: first === 5 ? 'resolved_confirmed' : 'active',
          rating: first,
        })
        await pollFor(
          'the first score reaction',
          async () =>
            (
              await sql`SELECT 1 FROM job_queue j
      JOIN events e ON e.event_id=j.payload->>'eventId' WHERE j.queue='event-reactions'
      AND j.status='succeeded' AND e.entity_id=${chat} AND e.type='conversation.csat_submitted'`
            )[0],
          { timeoutMs: 20000 }
        )
      }
      const rate = () =>
        first === null
          ? submit(score)
          : fnOk(visitor, 'recordCsatViaTokenFn', { token, rating: score })
      const type = first === null ? 'conversation.csat_submitted' : 'conversation.csat_changed'
      if (phase === 'control') await rate()
      else {
        await app.crash()
        await app.start(request, { pauseReactions: true, pauseEvents: true })
        await sql.begin(async (tx) => {
          await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
          await tx`LOCK TABLE assistant_involvements IN SHARE MODE`
          const [gate] = await tx`SELECT pg_backend_pid() AS pid`
          const pending = rate().catch(() => null)
          const writer = await pollFor(
            'the AI report update',
            async () =>
              (
                await sql`SELECT pid FROM pg_stat_activity
        WHERE datname=current_database() AND ${gate.pid}=ANY(pg_blocking_pids(pid))
        AND query ILIKE '%update%assistant_involvements%'`
              )[0],
            { timeoutMs: 20000 }
          )
          expect((await conversationRow(chat)).csat_rating).toBe(score)
          await app.crash()
          // A blocked PostgreSQL backend may outlive its client. Cancel only
          // the statement we observed waiting on this test's lock.
          await sql`SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE datname=current_database()
         AND pid=${writer.pid} AND ${gate.pid}=ANY(pg_blocking_pids(pid))
         AND query ILIKE '%update%assistant_involvements%'`
          await pollFor('the report writer to stop', async () =>
            (
              await sql`SELECT pid FROM pg_stat_activity
        WHERE datname=current_database() AND pid=${writer.pid} AND ${gate.pid}=ANY(pg_blocking_pids(pid))`
            )[0]
              ? undefined
              : true
          )
          await pending
        })
        if (phase === 'teammate') {
          await app.start(request, { pauseReactions: true, pauseEvents: true })
          await fnOk(admin, 'sendAgentMessageFn', {
            conversationId: chat,
            content: 'I will track the refund with the bank.',
          })
          await app.crash()
        }
        if (phase === 'write error') await interruptReaction(chat, request)
        else await app.start(request)
        if (phase === 'resubmit') {
          await rate()
          await rate()
        }
      }
      await expect
        .poll(
          async () =>
            (
              await sql`SELECT id FROM job_queue WHERE queue='workflow-dispatch'
     AND status='succeeded' AND payload#>>'{event,type}'=${type}
     AND payload#>>'{event,data,conversation,id}'=${chat}`
            ).length,
          { timeout: 20000 }
        )
        .toBe(1)
      await ratingsSettled(chat)
      expect((await conversationRow(chat)).csat_rating).toBe(score)
      const notes = await sql`SELECT (metadata#>>'{systemEvent,rating}')::integer AS rating
     FROM conversation_messages WHERE conversation_id=${uuid} AND is_internal=true
     AND metadata#>>'{systemEvent,kind}'='csat_submitted' ORDER BY created_at,id`
      expect(notes.map((row) => row.rating)).toEqual(first === null ? [score] : [first, score])
      const status =
        score === 5 ? 'resolved_confirmed' : first === 5 ? 'resolved_assumed' : 'active'
      await expect.soft
        .poll(involvement, { timeout: 15000 })
        .toMatchObject({ status, rating: score })
      await expect
        .poll(
          async () =>
            (
              await sql`SELECT id FROM events WHERE type='assistant.resolved'
     AND payload->>'conversationId'=${chat}`
            ).length,
          { timeout: 10000 }
        )
        .toBe(first === 5 || score === 5 ? 1 : 0)
    })
  }
}
test('a late five-star job cannot confirm a corrected two-star answer', async ({
  request,
  survey,
}) => {
  const sql = supportDb()
  const { visitor, chat, involvement, token } = survey
  await app.crash()
  await app.start(request, { pauseReactions: true })
  await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 5 })
  await expect.poll(involvement, { timeout: 20000 }).toMatchObject({ status: 'active', rating: 5 })
  await fnOk(visitor, 'recordCsatViaTokenFn', { token, rating: 2 })
  await expect.poll(involvement, { timeout: 20000 }).toMatchObject({ status: 'active', rating: 2 })
  const jobs =
    await sql`SELECT j.id, e.type FROM job_queue j INNER JOIN events e ON j.payload->>'eventId'=e.event_id
      WHERE j.queue='event-reactions' AND j.status='pending' AND e.entity_id=${chat}
      AND e.type IN ('conversation.csat_submitted','conversation.csat_changed') ORDER BY e.id DESC`
  expect(jobs.map((j) => j.type)).toEqual([
    'conversation.csat_changed',
    'conversation.csat_submitted',
  ])
  await sql`UPDATE job_queue SET run_at=now()+interval '2 hours' WHERE id IN (${jobs[0].id},${jobs[1].id}) AND status='pending'`
  await app.crash()
  await app.start(request)
  for (const job of jobs) {
    await sql`UPDATE job_queue SET run_at=now() WHERE id=${job.id} AND status='pending'`
    await pollFor(
      'the delayed ' + job.type + ' reaction',
      async () =>
        (
          await sql`SELECT id FROM job_queue
        WHERE id=${job.id} AND status='succeeded'`
        )[0],
      { timeoutMs: 20000 }
    )
    expect(await involvement()).toMatchObject({ status: 'active', rating: 2 })
  }
  const outcomes =
    await sql`SELECT type FROM events WHERE type='assistant.resolved' AND payload->>'conversationId'=${chat}`
  expect(outcomes).toHaveLength(0)
})

// Race a saved correction against a job that has already read the 5/5.
// The final 2/5 must revoke that confirmation even when both writes succeed.
test('AI rating reflects a correction during the confirmation write', async ({
  request,
  survey,
}) => {
  const { chat, uuid, visitor, involvement, token } = survey
  const sql = supportDb()
  await app.crash()
  await app.start(request, { pauseReactions: true })
  await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 5 })
  await expect.poll(involvement, { timeout: 20000 }).toMatchObject({ status: 'active', rating: 5 })
  const [job] = await sql`UPDATE job_queue SET run_at=now()+interval '2 hours'
    WHERE queue='event-reactions' AND status='pending' AND payload->>'eventId' IN
    (SELECT event_id FROM events WHERE entity_id=${chat} AND type='conversation.csat_submitted') RETURNING id`
  expect(job).toBeTruthy()
  await app.crash()
  await app.start(request)
  let corrected: Promise<unknown> | undefined
  await sql.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
    await tx`SELECT id FROM assistant_involvements WHERE conversation_id=${uuid} FOR UPDATE`
    const [gate] = await tx`SELECT pg_backend_pid() AS pid`
    await sql`UPDATE job_queue SET run_at=now() WHERE id=${job.id}`
    const writer = await pollFor(
      'confirmation about to commit',
      async () =>
        (
          await sql`SELECT pid FROM pg_stat_activity
      WHERE datname=current_database() AND ${gate.pid}=ANY(pg_blocking_pids(pid))
      AND (query ILIKE '%update%assistant_involvements%' OR query ILIKE '%assistant_involvements%for update%')`
        )[0],
      { timeoutMs: 20000 }
    )
    corrected = fnOk(visitor, 'recordCsatViaTokenFn', { token, rating: 2 })
    await pollFor(
      'correction committed or queued behind confirmation',
      async () => {
        if ((await conversationRow(chat)).csat_rating === 2) {
          // On the unlocked path, the correction can return before the 5/5 is applied.
          await corrected
          return true
        }
        return (
          await sql`SELECT 1 FROM pg_stat_activity
        WHERE datname=current_database() AND ${writer.pid}=ANY(pg_blocking_pids(pid))
        AND query ILIKE '%conversations%'`
        )[0]
      },
      { timeoutMs: 20000 }
    )
  })
  await corrected
  await ratingsSettled(chat)
  expect((await conversationRow(chat)).csat_rating).toBe(2)
  await expect
    .poll(involvement, { timeout: 15000 })
    .toMatchObject({ status: 'resolved_assumed', rating: 2 })
  const confirmed =
    await sql`SELECT id FROM events WHERE type='assistant.resolved' AND entity_id=${chat}`
  expect(confirmed).toHaveLength(1)
})

// A workflow sends its prompt as the assistant, even when a teammate
// handled the question. A prompt must not claim credit for that answer.
const afterAnswer = test.extend({ holdAfterAnswer: false })
async function teammateAnswer({ chat, admin }: Survey) {
  const content = 'I checked the refund. It went back to the original card today.'
  await fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content })
  await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
  const reply = (await messagesOf(chat)).find((m) => m.content === content && !m.is_internal)
  if (!reply) throw new Error('Expected the public teammate reply')
  return fromUuid('conversation_msg', reply.id)
}

async function rateInChat({ chat, admin, visitor }: Survey, marker: string, rating: 2 | 5) {
  const prompt: WorkflowSpec = {
    name: 'Ask for a rating ' + marker,
    class: 'customer_facing',
    live: true,
    triggerType: 'assistant.handed_off',
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        {
          id: 'rate',
          type: 'request_csat',
          body: doc('How was your support?'),
          allowTypingInterrupt: false,
        },
      ],
      edges: [{ from: 'start', to: 'rate' }],
    },
  }
  // This tests who answered. Drain earlier replies and closes for this chat
  // before starting a survey so cancellation races are tested independently.
  const sql = supportDb()
  await pollFor(
    'earlier message and close workflows to finish dispatching',
    async () => {
      const jobs = await sql`SELECT j.status FROM events e
        LEFT JOIN job_queue j ON j.queue = 'workflow-dispatch'
          AND j.payload #>> '{event,id}' = e.event_id
        WHERE e.entity_id = ${chat}
          AND (e.type = 'message.created' OR
            (e.type = 'conversation.status_changed' AND e.payload->>'newStatus' = 'closed'))`
      return jobs.length && jobs.every((job) => job.status === 'succeeded') ? true : undefined
    },
    { timeoutMs: 30000 }
  )
  await withWorkflows([prompt], async ([id]) => {
    await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
    const run = await waitForRun(chat, id, 'waiting')
    expect(run.cursor.blockMessageId).toBeTruthy()
    await fnOk(visitor, 'sendConversationMessageFn', {
      conversationId: chat,
      content: rating === 2 ? 'Bad' : 'Great',
      blockReply: { kind: 'csat', inReplyToMessageId: String(run.cursor.blockMessageId), rating },
    })
    await ratingsSettled(chat)
    await waitForRun(chat, id, 'done')
  })
}

for (const last of [
  'teammate',
  'teammate after handoff',
  'note',
  'AI',
  'deleted reply',
  'link control',
] as const) {
  afterAnswer('a survey is not the last handler (' + last + ')', async ({ survey, marker }) => {
    const { admin, chat, involvement } = survey
    if (last === 'teammate after handoff') {
      await askAgain(survey, marker, 'I need a person to check this.', '', true)
      expect((await involvement())?.status).toBe('handed_off')
    }
    if (last === 'note') {
      await fnOk(admin, 'addConversationNoteFn', {
        conversationId: chat,
        content: 'Check the receipt date.',
      })
    } else if (last !== 'AI') {
      const messageId = await teammateAnswer(survey)
      if (last === 'deleted reply') await fnOk(admin, 'deleteConversationMessageFn', { messageId })
    }
    expect((await involvement())?.rating).toBeNull()
    if (last === 'link control') {
      await changeScore(survey, 2)
      await ratingsSettled(chat)
    } else await rateInChat(survey, marker, 2)
    expect((await conversationRow(chat)).csat_rating).toBe(2)
    const aiWasLast = last === 'AI' || last === 'note' || last === 'deleted reply'
    expect((await involvement())?.rating).toBe(aiWasLast ? 2 : null)
    await expectSurveyResponder(chat, aiWasLast ? 'assistant' : 'teammate')
  })
}

async function expectSurveyResponder(chat: string, expected: string) {
  const rows = await supportDb()`SELECT context->>'surveyLastResponder' AS responder,
    payload ? 'surveyLastResponder' AS exposed FROM events
    WHERE type='conversation.csat_submitted' AND entity_id=${chat}`
  expect(rows).toEqual([{ responder: expected, exposed: false }])
}

afterAnswer(
  'a signed survey webhook keeps the responder and message count private',
  async ({ survey, marker, newTeammate, playwright, baseURL }) => {
    const admin = await newTeammate({ roleKey: 'admin' })
    const api = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: {
        authorization: 'Bearer ' + createSupportApiKey(admin.email),
        [CLIENT_IP_HEADER]: clientIpFor(marker),
        connection: 'close',
      },
    })
    const event = 'conversation.csat_submitted'
    try {
      const hook = await subscribe(api, marker, [event])
      try {
        await changeScore(survey, 2)
        const [receipt] = await deliveriesOf(marker, event, survey.chat, { timeoutMs: 20000 })
        expectSigned(receipt, hook.secret)
        expect(bodyOf(receipt).data).toMatchObject({ rating: 2, conversation: { id: survey.chat } })
        await expectSurveyResponder(survey.chat, 'assistant')
        expect(receipt.body).not.toMatch(/surveyLastResponder|surveyMessageCount/)
      } finally {
        await unsubscribe(api, hook)
      }
    } finally {
      await api.dispose()
    }
  }
)

// Start the reply transaction before the customer saves a score. The rating
// must publish first and hold the conversation row through its private note.
async function publicReplyInFlight({ chat, admin, visitor, uuid }: Survey) {
  const sql = supportDb()
  const content = 'You should see the refund by Tuesday.'
  const sent: Promise<unknown>[] = []
  const start = (p: Promise<unknown>) => {
    sent.push(p)
    void p.catch(() => {})
  }
  let gate: { first_at: string; score_tx: string } | undefined
  try {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
      await tx`SELECT pg_advisory_xact_lock(2419, hashtext(${uuid}))`
      await tx`LOCK TABLE conversation_messages IN SHARE MODE`
      const [holder] = await tx`SELECT pg_backend_pid() AS pid`
      const wait = async (except: number) => {
        await tx`SELECT pg_stat_clear_snapshot()`
        return (
          await tx`SELECT a.pid FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
       WHERE l.relation='conversation_messages'::regclass AND mode='RowExclusiveLock' AND NOT granted
        AND a.datname=current_database()
        AND a.pid<>${except} AND ${holder.pid}=ANY(pg_blocking_pids(a.pid))`
        )[0]
      }
      start(fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content }))
      const pending = await pollFor(
        'the teammate transaction before its chat lock',
        async () => {
          await tx`SELECT pg_stat_clear_snapshot()`
          return (
            await tx`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND wait_event='advisory' AND ${holder.pid}=ANY(pg_blocking_pids(pid))`
          )[0]
        },
        { timeoutMs: 20000 }
      )
      start(fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 2 }))
      const saving = await pollFor('the timeline insert', () => wait(pending.pid), {
        timeoutMs: 20000,
      })
      const [observed] =
        await tx`SELECT a.xact_start::text AS first_at, b.backend_xid::text AS score_tx, a.xact_start < b.xact_start AS teammate_first FROM pg_stat_activity a
      CROSS JOIN pg_stat_activity b WHERE a.pid=${pending.pid} AND b.pid=${saving.pid}`
      expect(observed.teammate_first).toBe(true)
      expect(observed.score_tx).toBeTruthy()
      gate = { first_at: observed.first_at, score_tx: observed.score_tx }
    })
  } finally {
    await Promise.allSettled(sent)
  }
  await Promise.all(sent)
  expect(sent).toHaveLength(2)
  if (!gate) throw Error('Could not bind both writers')
  // The reply started first but was stamped after the rating committed.
  const rows = await sql`SELECT m.created_at>=c.csat_submitted_at AS saved_after,
     ${gate.first_at}::timestamptz<c.csat_submitted_at AS started_before,
     e.xmin::text=${gate.score_tx} AS survey_writer,
      c.status, c.csat_rating, e.context->'surveyMessageCount' AS witness
     FROM conversation_messages m JOIN conversations c ON m.conversation_id=c.id
     JOIN events e ON e.type='conversation.csat_submitted' AND e.entity_id=${chat}
     WHERE c.id=${uuid} AND m.content=${content}`
  expect(rows).toHaveLength(1)
  const order = rows[0]
  expect(order).toMatchObject({
    started_before: true,
    survey_writer: true,
    saved_after: true,
    status: 'open',
    csat_rating: 2,
    witness: 2,
  })
  await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
}

for (const when of ['before', 'after', 'overlap'] as const) {
  delayedRating(
    'credit the handler at submission after a correction (' + when + ')',
    async ({ request, marker, survey }) => {
      const { chat, visitor, involvement } = survey
      await withWorkflows([onConfirmation(marker)], async () => {
        // Stop the event queues before the rating to avoid killing a worker between its claim and acknowledgement.
        await app.crash()
        await app.start(request, {
          pauseReactions: true,
          pauseEvents: true,
          pauseHooks: true,
          gateMessageWrites: when === 'overlap',
        })
        if (when === 'overlap') await publicReplyInFlight(survey)
        else {
          if (when === 'before') await teammateAnswer(survey)
          await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 2 })
          if (when === 'after') await teammateAnswer(survey)
        }
        expect((await conversationRow(chat)).csat_rating).toBe(2)
        const credited = when !== 'before'
        expect.soft((await involvement())?.rating).toBe(credited ? 2 : null)
        await changeScore(survey, 5)
        expect((await conversationRow(chat)).csat_rating).toBe(5)
        expect.soft((await involvement())?.rating).toBe(credited ? 5 : null)
        await app.crash()
        await app.start(request)
        await ratingsSettled(chat)
        const after = await involvement()

        expect((await conversationRow(chat)).csat_rating).toBe(5)
        expect(after?.rating).toBe(credited ? 5 : null)
        expect(after?.status).toBe(credited ? 'resolved_confirmed' : 'active')
        await expectSurveyResponder(chat, credited ? 'assistant' : 'teammate')
      })
    }
  )
}

// A resolution starts workflows of its own. The customer can be happy
// with a teammate's help even when the original AI session is still open.
for (const path of [
  'link',
  'button',
  'corrected',
  'deleted before rating',
  'deleted after rating',
  'note only',
  'answered after rating',
] as const) {
  afterAnswer('a positive score checks who answered (' + path + ')', async ({ marker, survey }) => {
    const { admin, chat, involvement } = survey
    const initiallyAI = path === 'note only' || path === 'answered after rating'
    if (path === 'note only')
      await fnOk(admin, 'addConversationNoteFn', {
        conversationId: chat,
        content: 'Follow up with finance.',
      })
    const reply = initiallyAI ? null : await teammateAnswer(survey)
    if (path === 'deleted before rating')
      await fnOk(admin, 'deleteConversationMessageFn', { messageId: reply })
    const aiLast = initiallyAI || path === 'deleted before rating'
    expect((await involvement())?.status).toBe('active')
    await withWorkflows([onConfirmation(marker)], async ([id]) => {
      if (path === 'button') {
        await rateInChat(survey, marker, 5)
      } else {
        if (
          path === 'corrected' ||
          path === 'deleted after rating' ||
          path === 'answered after rating'
        ) {
          await changeScore(survey, 2)
          await ratingsSettled(chat)
          if (path === 'deleted after rating')
            await fnOk(admin, 'deleteConversationMessageFn', { messageId: reply })
          if (path === 'answered after rating') await teammateAnswer(survey)
        }
        await changeScore(survey, 5)
        await ratingsSettled(chat)
      }
      expect((await conversationRow(chat)).csat_rating).toBe(5)
      const events =
        await supportDb()`SELECT id FROM events WHERE type='assistant.resolved' AND entity_id=${chat}`
      if (events.length) await waitForRun(chat, id, 'done', 20000)
      expect.soft((await involvement())?.status).toBe(aiLast ? 'resolved_confirmed' : 'active')
      expect.soft(events).toHaveLength(aiLast ? 1 : 0)
      expect.soft(await runsFor(chat, id)).toHaveLength(aiLast ? 1 : 0)
      expect((await conversationRow(chat)).priority).toBe(aiLast ? 'high' : 'none')
    })
  })
}

for (const { via, last } of [
  { via: 'incident', last: 'assistant' },
  { via: 'tracker', last: 'assistant' },
  { via: 'no copy', last: 'assistant' },
  { via: 'direct reply', last: 'teammate' },
  { via: 'incident', last: 'teammate' },
  { via: 'tracker', last: 'teammate' },
  { via: 'no copy', last: 'none' },
  { via: 'incident', last: 'none' },
  { via: 'tracker', last: 'none' },
] as const) {
  afterAnswer(
    last === 'assistant' || via === 'direct reply'
      ? 'a rating after a broadcast or direct reply (' + via + ')'
      : 'a rating with a missing or superseded answer (' + last + ', ' + via + ')',
    async ({ survey, marker }) => {
      const { admin, chat, involvement } = survey
      if (last === 'teammate') await teammateAnswer(survey)
      if (last === 'none') {
        const answer = (await messagesOf(chat)).find(
          (m) =>
            m.sender_type === 'agent' &&
            !m.is_internal &&
            m.content === 'You can find the refund on your March invoice.'
        )
        if (!answer) throw new Error('Expected the assistant reply')
        await fnOk(admin, 'deleteConversationMessageFn', {
          messageId: fromUuid('conversation_msg', answer.id),
        })
        const [deleted] =
          await supportDb()`SELECT deleted_at FROM conversation_messages WHERE id=${answer.id}`
        expect(deleted?.deleted_at).toBeTruthy()
      }
      if (via === 'incident' || via === 'tracker') {
        await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'open' })
        const content = 'The invoice export is available again. ' + marker
        let componentId: string | undefined
        try {
          if (via === 'incident') {
            const service = await createService(admin, marker + ' Checkout')
            componentId = service.id
            const incident = await createIncident(admin, {
              title: marker + ' Checkout is unavailable',
              services: [[service.id, 'major_outage']],
              notifySubscribers: false,
            })
            await fnOk(admin, 'linkConversationToIncidentFn', {
              conversationId: chat,
              targetId: incident.id,
            })
            await fnOk(admin, 'setLinkedReplyFn', { targetId: incident.id, body: content })
            await postUpdate(admin, incident.id, 'resolved', marker + ' fixed', {
              notifySubscribers: false,
            })
          } else {
            const tracker = await fnOk<{ id: string }>(admin, 'createTicketFn', {
              type: 'tracker',
              title: marker + ' Export queue',
            })
            const ticket = await fnOk<{ id: string }>(admin, 'createTicketFn', {
              type: 'customer',
              title: marker + ' Invoice export',
              requesterPrincipalId: fromUuid(
                'principal',
                String((await conversationRow(chat)).visitor_principal_id)
              ),
              conversationId: chat,
            })
            await fnOk(admin, 'linkTicketToConversationFn', {
              ticketId: ticket.id,
              conversationId: chat,
            })
            await fnOk(admin, 'linkTicketToTrackerFn', {
              trackerTicketId: tracker.id,
              ticketId: ticket.id,
            })
            await fnOk(admin, 'sendTicketMessageFn', {
              ticketId: tracker.id,
              content,
              replyAll: true,
            })
          }
          const stamp = via === 'incident' ? 'statusIncidentLinkId' : 'repliedAllFromTicketId'
          const update = await pollFor(
            'the public copy in this chat',
            async () =>
              (await messagesOf(chat)).find((m) => m.metadata?.[stamp] && m.content === content),
            { timeoutMs: 20000 }
          )
          expect(update).toMatchObject({ sender_type: 'agent', is_internal: false })
          await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
        } finally {
          if (componentId) {
            await deleteMadeIncidents(admin)
            await must(admin, 'deleteStatusComponentFn', { id: componentId })
          }
        }
      }
      expect((await involvement())?.status).toBe('active')
      const credited = last === 'assistant'
      await withWorkflows([onConfirmation(marker)], async ([id]) => {
        await changeScore(survey, 5)
        await ratingsSettled(chat)
        expect((await conversationRow(chat)).csat_rating).toBe(5)
        const events =
          await supportDb()`SELECT id FROM events WHERE type='assistant.resolved' AND entity_id=${chat}`
        if (events.length) await waitForRun(chat, id, 'done', 20000)
        const result = await involvement()
        expect.soft(result?.rating).toBe(credited ? 5 : null)
        expect.soft(result?.status).toBe(credited ? 'resolved_confirmed' : 'active')
        expect.soft(events).toHaveLength(credited ? 1 : 0)
        expect.soft(await runsFor(chat, id)).toHaveLength(credited ? 1 : 0)
        expect.soft((await conversationRow(chat)).priority).toBe(credited ? 'high' : 'none')
        await expectSurveyResponder(chat, last)
      })
    }
  )
}

// Keep the customer survey real. Hold only the queue that delivers the
// outcome, so the workflow may start on either side of the same event.
const resolutionTest = test.extend({ holdAfterAnswer: false })
for (const order of ['on time', 'inbox reopen', 'workflow reopen', 'new resolution'] as const) {
  resolutionTest(
    'a manual AI wait checks a saved resolution (' + order + ')',
    async ({ survey, request, marker }) => {
      const { chat, admin, visitor } = survey
      const sql = supportDb()
      const check: WorkflowSpec = {
        name: 'Find a receipt',
        live: true,
        class: 'customer_facing',
        triggerType: 'conversation.created',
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
      if (order === 'workflow reopen') {
        // No later status event can advance the cutoff at manual start.
        check.graph.nodes.push({ id: 'reopen', type: 'action', action: { type: 'reopen' } })
        check.graph.edges[0] = { from: 'start', to: 'reopen' }
        check.graph.edges.push({ from: 'reopen', to: 'ask' })
      }
      const record = onConfirmation(marker)
      record.graph.nodes[1] = {
        id: 'review',
        type: 'action',
        action: { type: 'add_note', body: 'AI resolved a request.' },
      }
      async function rate() {
        await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 5 })
        return pollFor(
          'the saved AI resolution',
          async () =>
            (
              await sql<{ job_id: string }[]>`SELECT j.job_id FROM events e
       JOIN job_queue j ON j.payload#>>'{event,id}'=e.event_id
       WHERE e.entity_id=${chat} AND e.type='assistant.resolved'
       AND j.queue='workflow-dispatch' AND j.status='pending'`
            )[0],
          { timeoutMs: 35000 }
        )
      }
      async function deliver(job: string) {
        await app.crash()
        await app.start(request)
        await pollFor(
          'dispatch of the resolution',
          async () =>
            (await sql`SELECT 1 FROM job_queue WHERE job_id=${job} AND status='succeeded'`)[0],
          { timeoutMs: 40000 }
        )
      }
      await withWorkflows([check, record], async ([id, recordId]) => {
        await app.crash()
        await app.start(request, { pauseDispatch: true })
        const earlier = order === 'new resolution' ? null : await rate()
        if (earlier && order === 'on time') await deliver(earlier.job_id)
        if (order !== 'workflow reopen')
          await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'open' })
        const answer = 'Your latest receipt is in the invoices tab.'
        await fakeAi.clear(marker)
        await fakeAi.script({ marker, reply: answer })
        await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
        const waiting = await waitForRun(chat, id, 'waiting')
        expect(waiting.cursor.waitKind).toBe('assistant')
        await pollFor(
          'the new answer',
          async () => (await messagesOf(chat)).find((m) => m.content === answer),
          { timeoutMs: 30000 }
        )
        expect((await conversationRow(chat)).priority).toBe('none')
        if (!earlier) {
          // Save a new rating. Keep Close out of the way so only the AI
          // resolution can finish this wait.
          await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
          const latest = await rate()
          const held = await sql`UPDATE job_queue SET run_at=now()+interval '1 hour'
        WHERE queue='workflow-dispatch' AND status='pending'
        AND payload#>>'{event,type}'='conversation.status_changed'
        AND payload#>>'{event,data,conversation,id}'=${chat}
        AND payload#>>'{event,data,newStatus}'='closed' RETURNING id`
          expect(held).toHaveLength(1)
          try {
            await deliver(latest.job_id)
            expect((await runsFor(chat, id)).map((r) => r.state)).toEqual(['done'])
            expect((await conversationRow(chat)).priority).toBe('low')
          } finally {
            await sql`UPDATE job_queue SET run_at=now() WHERE id=${held[0].id}`
          }
        } else {
          if (order !== 'on time') await deliver(earlier.job_id)
          expect.soft(await runsFor(chat, id)).toMatchObject([{ id: waiting.id, state: 'waiting' }])
          expect.soft((await conversationRow(chat)).priority).toBe('none')
          await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
          await waitForRun(chat, id, 'done')
          expect((await conversationRow(chat)).priority).toBe('low')
        }
        expect((await runsFor(chat, recordId)).map((r) => r.state)).toEqual(['done'])
      })
    }
  )
}

for (const card of ['track', 'share'] as const) {
  for (const direct of [false, true]) {
    afterAnswer(
      'a survey after a feedback card (' + card + (direct ? ', teammate' : ', AI') + ')',
      async ({ survey, marker }) => {
        const { chat, admin, involvement, uuid } = survey
        if (direct) await teammateAnswer(survey)
        const board = await makeBoard(admin, marker)
        const post = {
          boardId: board.id,
          title: 'Make invoices available for download ' + marker,
          content: 'A download link would help.',
        }
        if (card === 'track') {
          await fnOk(admin, 'createPostFromConversationFn', { conversationId: chat, ...post })
        } else {
          const created = await makePost(admin, post)
          await fnOk(admin, 'sharePostFn', { conversationId: chat, postId: created.id })
        }
        const embed = await supportDb()`SELECT content FROM conversation_messages
        WHERE conversation_id=${uuid} AND sender_type='agent' AND NOT is_internal
        AND content_json::text LIKE '%quackbackEmbed%'`
        expect(embed).toEqual([{ content: '' }])
        await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
        expect((await involvement())?.status).toBe('active')
        await withWorkflows([onConfirmation(marker)], async ([id]) => {
          await changeScore(survey, 5)
          await ratingsSettled(chat)
          expect((await conversationRow(chat)).csat_rating).toBe(5)
          const events =
            await supportDb()`SELECT id FROM events WHERE type='assistant.resolved' AND entity_id=${chat}`
          if (events.length) await waitForRun(chat, id, 'done', 20000)
          expect.soft(await involvement()).toMatchObject({
            status: direct ? 'active' : 'resolved_confirmed',
            rating: direct ? null : 5,
          })
          expect.soft(events).toHaveLength(direct ? 0 : 1)
          expect.soft(await runsFor(chat, id)).toHaveLength(direct ? 0 : 1)
          expect.soft((await conversationRow(chat)).priority).toBe(direct ? 'none' : 'high')
          await expectSurveyResponder(chat, direct ? 'teammate' : 'assistant')
        })
      }
    )
  }
}
