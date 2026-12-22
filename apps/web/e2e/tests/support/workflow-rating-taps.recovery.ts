/** A lost response and a second tab must not turn a one-time survey into
 * a second message or undo the close. Use the real visitor and queue. */
import {
  doc,
  runEventKinds,
  runsFor,
  waitForRun,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { withSettings, WIDGET_BASELINE } from '../../support/isolated-settings'
import {
  apiAs,
  callFn,
  fnOk,
  mintCsatToken,
  seedPerson,
  startPortalConversation,
} from '../../support/sla-csat'
import { CSAT_FACES } from '../../../src/lib/shared/db-types'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

const survey: WorkflowSpec = {
  name: 'Check a refund answer',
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
      { id: 'urgent', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
    ],
    edges: [
      { from: 'start', to: 'rate' },
      { from: 'rate', to: 'urgent', branch: '2' },
    ],
  },
}

type Receipt = { message: { id: string; blockReply: { kind: string; rating: number } | null } }
for (const scenario of [
  'first tap',
  'retry',
  'two devices',
  'two scores',
  'score corrected',
  'typed face',
  'reopened',
  'closed reply policy',
  'other customer',
] as const)
  test(`one answer per survey (${scenario})`, async ({ newTeammate, marker, playwright }) => {
    const customer = await seedPerson(marker, 'customer')
    const visitor = await apiAs(playwright, customer)
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const sql = supportDb()
    try {
      await withWorkflows([survey], async ([id]) => {
        const { id: chat, uuid } = await startPortalConversation(visitor, customer, marker)
        await pollFor(
          'the opening message',
          async () =>
            (
              await sql`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
            AND payload#>>'{event,type}'='message.created' AND payload#>>'{event,data,message,conversationId}'=${chat}`
            )[0],
          { timeoutMs: 20000 }
        )
        await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
        await pollFor(
          'the close to finish dispatching',
          async () =>
            (
              await sql`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
            AND payload#>>'{event,type}'='conversation.status_changed' AND payload#>>'{event,data,conversation,id}'=${chat}`
            )[0],
          { timeoutMs: 20000 }
        )
        await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
        const run = await waitForRun(chat, id, 'waiting')
        const block = String(run.cursor.blockMessageId)
        const tap = (rating: 2 | 5) =>
          callFn<Receipt>(visitor, 'sendConversationMessageFn', {
            conversationId: chat,
            content: CSAT_FACES[rating - 1],
            blockReply: { kind: 'csat', inReplyToMessageId: block, rating },
          })
        const requests: ReturnType<typeof tap>[] = []
        if (scenario === 'two devices' || scenario === 'two scores') {
          // Queue both requests for the same chat before either can
          // commit. Keep the order explicit when the scores differ.
          await sql.begin(async (tx) => {
            await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
            await tx`SELECT id FROM conversations WHERE id=${uuid} FOR UPDATE`
            for (const rating of [2, scenario === 'two scores' ? 5 : 2] as const) {
              requests.push(tap(rating))
              await pollFor(
                'each tap to reach the chat lock',
                async () => {
                  const [n] =
                    await sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database()
                  AND wait_event_type='Lock' AND query ILIKE '%conversations%for%update%'`
                  return n?.n === requests.length ? true : undefined
                },
                { timeoutMs: 20000 }
              )
            }
          })
        } else requests.push(tap(2))
        const answers = await Promise.all(requests)
        await waitForRun(chat, id, 'done')
        if (scenario === 'score corrected') {
          const changed = await fnOk(visitor, 'recordCsatViaTokenFn', {
            token: mintCsatToken(chat, customer.principalId),
            rating: 5,
          })
          expect(changed).toMatchObject({ success: true })
        }
        if (scenario === 'retry' || scenario === 'score corrected') answers.push(await tap(2))
        if (scenario === 'closed reply policy') {
          await withSettings(
            { widget_config: { ...WIDGET_BASELINE, 'messenger.preventRepliesWhenClosed': true } },
            async () => {
              const plain = { conversationId: chat, content: CSAT_FACES[1] }
              const typed = await callFn(visitor, 'sendConversationMessageFn', plain)
              expect(typed).toMatchObject({ ok: false, code: 'CONVERSATION_CLOSED' })
              const badBlock = await callFn(visitor, 'sendConversationMessageFn', {
                ...plain,
                blockReply: {
                  kind: 'csat',
                  rating: 2,
                  inReplyToMessageId: answers[0].data.message.id,
                },
              })
              expect(badBlock).toMatchObject({ ok: false, code: 'CONVERSATION_CLOSED' })
              answers.push(await tap(2))
            }
          )
        }
        if (scenario === 'other customer') {
          const other = await seedPerson(marker + '-other', 'customer')
          const outsider = await apiAs(playwright, other)
          try {
            const attempt = await callFn<Receipt>(outsider, 'sendConversationMessageFn', {
              conversationId: chat,
              content: CSAT_FACES[1],
              blockReply: { kind: 'csat', rating: 2, inReplyToMessageId: block },
            })
            expect(attempt.ok).toBe(false)
            expect(attempt.data?.message).toBeUndefined()
            expect(attempt.error).not.toContain(answers[0].data.message.id)
          } finally {
            await outsider.dispose()
          }
        }
        const typed = scenario === 'typed face' || scenario === 'reopened'
        if (typed)
          await fnOk(visitor, 'sendConversationMessageFn', {
            conversationId: chat,
            content: scenario === 'reopened' ? 'I still need help.' : CSAT_FACES[1],
          })
        if (scenario === 'reopened') answers.push(await tap(2))
        const [row] =
          await sql`SELECT csat_rating,status,priority FROM conversations WHERE id=${uuid}`
        expect.soft(row).toMatchObject({
          csat_rating: scenario === 'score corrected' ? 5 : 2,
          status: typed ? 'open' : 'closed',
          priority: 'urgent',
        })
        const visitorReplies =
          await sql`SELECT metadata#>>'{blockReply,rating}' AS rating FROM conversation_messages
          WHERE conversation_id=${uuid} AND sender_type='visitor' AND content<>${marker} ORDER BY created_at,id`
        expect.soft(visitorReplies.map((v) => v.rating)).toEqual(typed ? ['2', null] : ['2'])
        const events = await sql`SELECT type FROM events WHERE entity_id=${chat}
          AND (type='conversation.csat_submitted' OR (type='message.created' AND payload#>>'{message,senderType}'='visitor'))`
        expect.soft(events.filter((e) => e.type === 'message.created')).toHaveLength(typed ? 3 : 2)
        expect.soft(events.filter((e) => e.type === 'conversation.csat_submitted')).toHaveLength(1)
        expect.soft(answers.every((a) => a.ok)).toBe(true)
        expect
          .soft(answers.map((a) => a.data?.message?.id))
          .toEqual(answers.map(() => answers[0].data.message.id))
        for (const a of answers)
          expect.soft(a.data?.message?.blockReply).toMatchObject({ kind: 'csat', rating: 2 })
        expect((await runEventKinds(run.id)).filter((k) => k === 'completed')).toHaveLength(1)
        expect(await runsFor(chat, id)).toHaveLength(1)
      })
    } finally {
      await visitor.dispose()
      await admin.dispose()
    }
  })
