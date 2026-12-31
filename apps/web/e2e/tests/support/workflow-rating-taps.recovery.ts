/** A lost response and a second tab must not turn a one-time survey into
 * a second message or undo the close. Use the real visitor and queue. */
import type { APIRequestContext } from '@playwright/test'
import { fromUuid } from '@quackback/ids'
import {
  conversationRow,
  doc,
  markerChain,
  messagesOf,
  widgetStartConversation,
  runEventKinds,
  runsFor,
  waitForRun,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi } from '../../support/fake-ai-client'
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

// Isolate tap ordering from delayed message or close dispatch. The manual
// survey should start only after both earlier events have been processed.
async function closeBeforeSurvey(admin: APIRequestContext, chat: string) {
  const sql = supportDb()
  await pollFor(
    'the opening message',
    async () =>
      (
        await sql`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
            AND payload#>>'{event,type}'='message.created' AND payload#>>'{event,data,message,conversationId}'=${chat}`
      )[0],
    { timeoutMs: 45000 }
  )
  await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
  await pollFor(
    'the close to finish dispatching',
    async () =>
      (
        await sql`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
            AND payload#>>'{event,type}'='conversation.status_changed' AND payload#>>'{event,data,conversation,id}'=${chat}`
      )[0],
    { timeoutMs: 45000 }
  )
}

type Receipt = { message: { id: string; blockReply: { kind: string; rating: number } | null } }
for (const scenario of [
  'first tap',
  'retry',
  'two devices',
  'two scores',
  'score corrected',
  'typed face',
  'extra text',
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
        await closeBeforeSurvey(admin, chat)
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
        if (scenario === 'score corrected') {
          // A comment sent after a lost response carries the original
          // face, even when a link has since changed the score.
          const comment = 'Thanks for checking.'
          await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 2, comment })
          expect(
            (await sql`SELECT csat_comment FROM conversations WHERE id=${uuid}`)[0].csat_comment
          ).toBe(comment)
        }
        if (scenario === 'extra text') {
          const content = 'Can you look again?'
          const next = await fnOk<{
            message: { id: string; content: string; blockReply: unknown }
          }>(visitor, 'sendConversationMessageFn', {
            conversationId: chat,
            content,
            blockReply: { kind: 'csat', inReplyToMessageId: block, rating: 2 },
          })
          expect(next.message).toMatchObject({ content, blockReply: null })
          expect(next.message.id).not.toBe(answers[0].data.message.id)
        }
        const typed = scenario === 'typed face' || scenario === 'reopened'
        if (typed)
          await fnOk(visitor, 'sendConversationMessageFn', {
            conversationId: chat,
            content: scenario === 'reopened' ? 'I still need help.' : CSAT_FACES[1],
          })
        if (scenario === 'reopened') answers.push(await tap(2))
        const sentText = typed || scenario === 'extra text'
        const [row] =
          await sql`SELECT csat_rating,status,priority FROM conversations WHERE id=${uuid}`
        expect.soft(row).toMatchObject({
          csat_rating: scenario === 'score corrected' ? 5 : 2,
          status: sentText ? 'open' : 'closed',
          priority: 'urgent',
        })
        const visitorReplies =
          await sql`SELECT metadata#>>'{blockReply,rating}' AS rating FROM conversation_messages
          WHERE conversation_id=${uuid} AND sender_type='visitor' AND content<>${marker} ORDER BY created_at,id`
        expect.soft(visitorReplies.map((v) => v.rating)).toEqual(sentText ? ['2', null] : ['2'])
        const events = await sql`SELECT type FROM events WHERE entity_id=${chat}
          AND (type='conversation.csat_submitted' OR (type='message.created' AND payload#>>'{message,senderType}'='visitor'))`
        expect
          .soft(events.filter((e) => e.type === 'message.created'))
          .toHaveLength(sentText ? 3 : 2)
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

// Leave one real tap in transit while another tab records the answer.
// Both tabs should show the saved face and support the optional comment.
for (const deleted of [false, true])
  test(
    deleted
      ? 'a second widget tab cannot restore a deleted rating message'
      : 'the second widget tab shows the first saved rating',
    async ({ page, playwright, newTeammate, marker }) => {
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const second = await page.context().newPage()
      try {
        await withWorkflows([survey], async ([workflowId]) => {
          const chat = await widgetStartConversation(page, marker)
          await second.goto('/widget')
          await second.getByRole('button', { name: 'Messages', exact: true }).click()
          await second.getByText(marker).first().click()
          await expect(second.getByText(marker, { exact: true }).last()).toBeVisible({
            timeout: 15000,
          })
          await closeBeforeSurvey(admin, chat)
          await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId })
          const run = await waitForRun(chat, workflowId, 'waiting')
          const great = second.getByRole('button', { name: 'Great', exact: true })
          const bad = page.getByRole('button', { name: 'Bad', exact: true })
          for (const face of [bad, great]) await expect(face).toBeVisible({ timeout: 20000 })
          let release!: () => void
          const pending = new Promise<void>((resolve) => {
            release = resolve
          })
          let delayed = false
          await second.route('**/_serverFn/**', async (route) => {
            const data = route.request().postData()
            if (data?.includes('blockReply') && data.includes(String(run.cursor.blockMessageId))) {
              delayed = true
              await pending
            }
            await route.continue()
          })
          const received = second.waitForResponse(
            (res) => {
              const body = res.request().postData()
              return (
                !!body?.includes('blockReply') && body.includes(String(run.cursor.blockMessageId))
              )
            },
            { timeout: 45000 }
          )
          try {
            await great.click()
            await expect.poll(() => delayed).toBe(true)
            await bad.click()
            await waitForRun(chat, workflowId, 'done')
            expect((await conversationRow(chat)).csat_rating).toBe(2)
            if (deleted) {
              const first = (await messagesOf(chat)).find(
                (m) => m.sender_type === 'visitor' && m.content === CSAT_FACES[1]
              )!
              await fnOk(admin, 'deleteConversationMessageFn', {
                messageId: fromUuid('conversation_msg', first.id),
              })
              const [saved] =
                await supportDb()`SELECT deleted_at FROM conversation_messages WHERE id=${first.id}`
              expect(saved.deleted_at).not.toBeNull()
            }
          } finally {
            release()
          }
          const comment = second.getByRole('textbox', { name: 'Add a comment (optional)' })
          const result = await received
          if (deleted) {
            const body = await result.text()
            expect.soft(body).not.toContain(CSAT_FACES[1])
            expect.soft(body).not.toContain(CSAT_FACES[4])
            await expect.soft(great).toHaveCount(0)
            await expect.soft(comment).toHaveCount(0)
            expect
              .soft(await conversationRow(chat))
              .toMatchObject({ csat_rating: 2, status: 'closed' })
            const replies = (await messagesOf(chat)).filter((m) => m.sender_type === 'visitor')
            expect(replies.map((m) => m.content)).toEqual([marker, CSAT_FACES[1]])
            // Deleting the public answer must not trap the visitor in
            // a survey whose next tap the server will always reject.
            const editor = second.locator('.ProseMirror[contenteditable="true"]').last()
            await expect.soft(editor, 'the visitor can type after a rejected retry').toBeVisible({
              timeout: 10000,
            })
            await second.goto('/widget')
            await second.getByRole('button', { name: 'Messages', exact: true }).click()
            await second
              .getByText(/How did we do/)
              .first()
              .click({ timeout: 15000 })
            await expect(second.getByText(marker, { exact: true }).last()).toBeVisible({
              timeout: 15000,
            })
            await expect.soft(great).toHaveCount(0)
            await expect.soft(comment).toHaveCount(0)
            await expect.soft(second.getByText(CSAT_FACES[1], { exact: true })).toHaveCount(0)
            await expect(
              editor,
              'the visitor can still type after reopening Messenger'
            ).toBeVisible({
              timeout: 10000,
            })
            await editor.fill('I have another question.')
            await second.getByRole('button', { name: 'Send', exact: true }).click()
            await expect
              .poll(async () =>
                (await messagesOf(chat)).filter(
                  (m) => m.sender_type === 'visitor' && m.content === 'I have another question.'
                )
              )
              .toHaveLength(1)
            await expect.poll(async () => (await conversationRow(chat)).status).toBe('open')
            return
          }
          await expect(comment).toBeVisible({ timeout: 15000 })
          for (const tab of [page, second]) {
            await expect.soft(tab.getByText(CSAT_FACES[1], { exact: true })).toHaveCount(1)
            await expect.soft(tab.getByText(CSAT_FACES[4], { exact: true })).toHaveCount(0)
          }
          await comment.fill('Please check the second charge.')
          await second.getByRole('button', { name: 'Send feedback' }).click()
          await expect
            .poll(() => conversationRow(chat), { timeout: 15000 })
            .toMatchObject({
              csat_rating: 2,
              csat_comment: 'Please check the second charge.',
              status: 'closed',
            })
          const replies = (await messagesOf(chat)).filter((m) => m.sender_type === 'visitor')
          expect(replies.map((m) => m.content)).toEqual([marker, CSAT_FACES[1]])
          expect(await runsFor(chat, workflowId)).toHaveLength(1)
        })
      } finally {
        await second.close()
        await admin.dispose()
      }
    }
  )

const dispatchJob = async (chat: string, type: string, status: 'pending' | 'succeeded') =>
  pollFor(
    type + ' to be ' + status,
    async () =>
      (
        await supportDb()`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch'
    AND status=${status} AND payload#>>'{event,type}'=${type} AND
      (payload#>>'{event,data,conversation,id}'=${chat} OR payload#>>'{event,data,message,conversationId}'=${chat})
      ORDER BY created_at DESC`
      )[0],
    { timeoutMs: 45000 }
  )
// Recreate historical cursor shapes without changing the original event or
// its job. Only the saved boundary tells a retry whether this run saw it.
const cutoffs = ['missing', 'below', 'equal', 'above'] as const
type Cutoff = (typeof cutoffs)[number]
async function priorCursor(run: string, job: string, cutoff: Cutoff) {
  const sql = supportDb()
  const [row] = await sql`SELECT e.id::text as position FROM events e
    JOIN job_queue j ON j.payload#>>'{event,id}'=e.event_id WHERE j.job_id=${job}
    AND e.type='conversation.status_changed' AND e.payload->>'newStatus'='closed'`
  const position = BigInt(row.position) + (cutoff === 'below' ? -1n : cutoff === 'above' ? 1n : 0n)
  const updated = await sql`UPDATE workflow_runs SET cursor=CASE WHEN ${cutoff}='missing'
    THEN cursor-'manualThroughEvent'
    ELSE jsonb_set(cursor,'{manualThroughEvent}',to_jsonb(${position.toString()}::text)) END
    WHERE id=${run} AND state='waiting' RETURNING id`
  expect(updated).toHaveLength(1)
}

for (const timing of [
  'before',
  'delayed',
  'delayed with a second survey',
  'later',
  ...cutoffs,
] as const) {
  test(
    'a manual survey started after a close (' + timing + ')',
    async ({ marker, request, newTeammate, playwright }) => {
      // Control the order of delivery without changing the original event.
      await app.crash()
      await app.start(request, { pauseDispatch: true })
      const customer = await seedPerson(marker, 'customer')
      const visitor = await apiAs(playwright, customer)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const sql = supportDb()
      try {
        const onClose: WorkflowSpec = {
          name: 'Review the close',
          class: 'background',
          triggerType: 'conversation.status_changed',
          live: true,
          graph: {
            nodes: [
              { id: 'start', type: 'trigger' },
              {
                id: 'review',
                type: 'action',
                action: { type: 'add_note', body: 'Review the refund' },
              },
            ],
            edges: [{ from: 'start', to: 'review' }],
          },
        }
        const workflows = [survey, onClose]
        if (timing === 'delayed with a second survey') {
          workflows.push({
            ...survey,
            name: 'Survey on close',
            triggerType: 'conversation.status_changed',
          })
        }
        await withWorkflows(workflows, async ([id, rule, alternative]) => {
          const { id: chat } = await startPortalConversation(visitor, customer, marker)
          await dispatchJob(chat, 'message.created', 'pending')
          const change = (status: 'open' | 'closed') =>
            fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status })
          await change('closed')
          const close = await dispatchJob(chat, 'conversation.status_changed', 'pending')
          const held = timing !== 'before' && timing !== 'later'
          if (held)
            await sql`UPDATE job_queue SET run_at=now()+interval '15 minutes' WHERE job_id=${close.job_id}`
          await app.crash()
          await app.start(request)
          await dispatchJob(chat, 'message.created', 'succeeded')
          if (!held)
            expect(
              (await dispatchJob(chat, 'conversation.status_changed', 'succeeded')).job_id
            ).toBe(close.job_id)
          await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
          const parked = await waitForRun(chat, id, 'waiting')
          expect(parked.cursor.waitKind).toBe('input')
          const block = String(parked.cursor.blockMessageId)
          if (held && timing !== 'delayed' && timing !== 'delayed with a second survey') {
            await priorCursor(parked.id, close.job_id, timing)
          }
          if (held) {
            const woke =
              await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${close.job_id} AND status='pending' RETURNING job_id`
            expect(woke).toHaveLength(1)
            expect(
              (await dispatchJob(chat, 'conversation.status_changed', 'succeeded')).job_id
            ).toBe(close.job_id)
          }
          // The close still belongs to the status rule, even when it must
          // leave the newer survey alone.
          await waitForRun(chat, rule, 'done')
          // Only one survey can own the customer-facing slot.
          if (alternative) expect(await runsFor(chat, alternative)).toEqual([])
          expect(await runsFor(chat, rule)).toHaveLength(1)
          if (timing === 'missing' || timing === 'below') {
            await waitForRun(chat, id, 'interrupted')
            return
          }
          if (timing === 'later') {
            await change('open')
            await change('closed')
            await waitForRun(chat, id, 'interrupted')
            expect((await conversationRow(chat)).status).toBe('closed')
            return
          }
          const tap = await callFn<Receipt>(visitor, 'sendConversationMessageFn', {
            conversationId: chat,
            content: CSAT_FACES[1],
            blockReply: { kind: 'csat', inReplyToMessageId: block, rating: 2 },
          })
          expect(tap.ok).toBe(true)
          const run = await waitForRun(chat, id, ['interrupted', 'done'])
          const state = await conversationRow(chat)
          expect(state.csat_rating).toBe(2)
          expect.soft(run.state).toBe('done')
          expect(state.priority).toBe('urgent')
        })
      } finally {
        await visitor.dispose()
        await admin.dispose()
      }
    }
  )
}
test('a fresh close takes the slot of a waiting manual menu', async ({
  marker,
  newTeammate,
  playwright,
}) => {
  const customer = await seedPerson(marker, 'customer')
  const visitor = await apiAs(playwright, customer)
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  // A survey requires a closed chat. Use buttons to park on an open chat.
  const menu: WorkflowSpec = {
    name: 'Manual menu ' + marker,
    class: 'customer_facing',
    triggerType: 'assistant.handed_off',
    live: true,
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        {
          id: 'ask',
          type: 'reply_buttons',
          body: doc('How can we help?'),
          options: [
            { key: 'orders', label: 'Orders' },
            { key: 'sales', label: 'Sales' },
          ],
          allowTyping: false,
        },
        { id: 'orders', type: 'message', body: doc('Order support') },
        { id: 'sales', type: 'message', body: doc('Sales support') },
      ],
      edges: [
        { from: 'start', to: 'ask' },
        { from: 'ask', to: 'orders', branch: 'orders' },
        { from: 'ask', to: 'sales', branch: 'sales' },
      ],
    },
  }
  const other: WorkflowSpec = {
    name: 'Check back tomorrow',
    class: 'customer_facing',
    triggerType: 'conversation.status_changed',
    live: true,
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'later', type: 'wait', seconds: 3600 },
        { id: 'check', type: 'action', action: { type: 'set_priority', priority: 'high' } },
      ],
      edges: [
        { from: 'start', to: 'later' },
        { from: 'later', to: 'check' },
      ],
    },
  }
  try {
    await withWorkflows([menu, other], async ([id, onClose]) => {
      const { id: chat } = await startPortalConversation(visitor, customer, marker)
      await dispatchJob(chat, 'message.created', 'succeeded')
      await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
      expect((await waitForRun(chat, id, 'waiting')).cursor.waitKind).toBe('input')
      expect((await conversationRow(chat)).status).toBe('open')
      await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
      await dispatchJob(chat, 'conversation.status_changed', 'succeeded')
      await waitForRun(chat, id, 'interrupted')
      expect((await waitForRun(chat, onClose, 'waiting')).cursor.waitKind).toBe('timer')
    })
  } finally {
    await visitor.dispose()
    await admin.dispose()
  }
})

for (const mode of ['an earlier close', 'a fresh close', ...cutoffs] as const) {
  const earlier = mode !== 'a fresh close'
  test(
    'a manual AI wait receives ' + mode,
    async ({ request, page, marker, newTeammate, playwright }) => {
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const answer = 'Your payment receipt is in your billing settings.'
      const rule: WorkflowSpec = {
        name: 'Find a receipt',
        live: true,
        class: 'customer_facing',
        triggerType: 'assistant.handed_off',
        graph: {
          nodes: [
            { id: 'start', type: 'trigger' },
            { id: 'ask', type: 'let_assistant_answer', instructions: 'Look for a receipt' },
            { id: 'resolved', type: 'action', action: { type: 'set_priority', priority: 'low' } },
            {
              id: 'escalate',
              type: 'action',
              action: { type: 'set_priority', priority: 'urgent' },
            },
          ],
          edges: [
            { from: 'start', to: 'ask' },
            { from: 'ask', to: 'resolved' },
            { from: 'ask', to: 'escalate', branch: 'escalated' },
          ],
        },
      }
      try {
        await withWorkflows([rule], async ([id]) => {
          const chat = await widgetStartConversation(page, 'Where is my payment receipt? ' + marker)
          await dispatchJob(chat, 'message.created', 'succeeded')
          const change = (status: 'open' | 'closed') =>
            fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status })
          await app.crash()
          await app.start(request, { pauseDispatch: true })
          if (earlier) {
            await change('closed')
            await dispatchJob(chat, 'conversation.status_changed', 'pending')
            await change('open')
          }
          const sql = supportDb()
          const closeJob = async () =>
            (
              await sql`SELECT job_id,status FROM job_queue
          WHERE queue='workflow-dispatch' AND payload#>>'{event,type}'='conversation.status_changed'
          AND payload#>>'{event,data,newStatus}'='closed' AND payload#>>'{event,data,conversation,id}'=${chat}`
            )[0]
          await fakeAi.script({ marker, reply: answer })
          await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
          await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
          const waiting = await waitForRun(chat, id, 'waiting')
          expect(waiting.cursor.waitKind).toBe('assistant')
          await pollFor(
            'the AI to answer',
            async () => (await messagesOf(chat)).find((m) => m.content === answer),
            { timeoutMs: 30000 }
          )
          if (!earlier) await change('closed')
          await expect
            .poll(async () => (await closeJob())?.status, { timeout: 20000 })
            .toBe('pending')
          const saved = await closeJob()
          if (mode !== 'an earlier close' && mode !== 'a fresh close') {
            await priorCursor(waiting.id, saved.job_id, mode)
          }
          const protectedWait = earlier && mode !== 'below' && mode !== 'missing'
          await app.crash()
          await app.start(request)
          await expect
            .poll(async () => await closeJob(), { timeout: 25000 })
            .toMatchObject({ job_id: saved.job_id, status: 'succeeded' })
          expect.soft((await conversationRow(chat)).priority).toBe(protectedWait ? 'none' : 'low')
          expect(await runsFor(chat, id)).toMatchObject([
            { id: waiting.id, state: protectedWait ? 'waiting' : 'done' },
          ])
        })
      } finally {
        await fakeAi.clear(marker)
        await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: false, respond: false })
        await admin.dispose()
      }
    }
  )
}
// The original reply can still start a background rule. Only a genuinely
// later reply should interrupt a manual survey with a saved boundary.
for (const order of ['delayed', 'before survey', 'fresh', 'missing cutoff'] as const) {
  test(
    'a manual survey after a teammate reply (' + order + ')',
    async ({ request, marker, newTeammate, playwright }) => {
      const held = order === 'delayed' || order === 'missing cutoff'
      await app.crash()
      await app.start(request, { pauseDispatch: true })
      const customer = await seedPerson(marker, 'customer')
      const visitor = await apiAs(playwright, customer)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const sql = supportDb()
      const answer = 'I have refunded this charge.'
      const review = 'Check the refund with Billing.'
      const onReply: WorkflowSpec = {
        name: 'Review a refund',
        live: true,
        class: 'background',
        triggerType: 'message.created',
        graph: markerChain(answer, [
          { type: 'action', id: 'note', action: { type: 'add_note', body: review } },
        ]),
      }
      try {
        await withWorkflows([survey, onReply], async ([id]) => {
          const { id: chat } = await startPortalConversation(visitor, customer, marker)
          const opening = await dispatchJob(chat, 'message.created', 'pending')
          const send = () =>
            fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content: answer })
          const agentJob = (state: 'pending' | 'succeeded') =>
            pollFor(
              'the teammate reply to be ' + state,
              async () => {
                const [row] =
                  await sql`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch' AND status=${state}
            AND payload#>>'{event,type}'='message.created' AND payload#>>'{event,data,message,conversationId}'=${chat}
            AND payload#>>'{event,data,message,senderType}'='agent' AND payload#>>'{event,data,message,content}'=${answer}`
                return row?.job_id as string | undefined
              },
              { timeoutMs: 30000 }
            )
          if (order !== 'fresh') await send()
          const pending = order === 'fresh' ? null : await agentJob('pending')
          if (held)
            expect(
              await sql`UPDATE job_queue SET run_at=now()+interval '15 minutes'
           WHERE job_id=${pending} AND status='pending' RETURNING job_id`
            ).toHaveLength(1)
          await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
          await dispatchJob(chat, 'conversation.status_changed', 'pending')
          await app.crash()
          await app.start(request)
          await dispatchJob(chat, 'conversation.status_changed', 'succeeded')
          await pollFor(
            'the customer’s opening message to finish',
            async () => {
              const [sent] = await sql`SELECT job_id FROM job_queue
              WHERE job_id=${opening.job_id} AND status='succeeded'`
              return sent
            },
            { timeoutMs: 30_000 }
          )
          if (order === 'before survey') expect(await agentJob('succeeded')).toBe(pending)
          await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
          const parked = await waitForRun(chat, id, 'waiting')
          expect(parked.cursor.waitKind).toBe('input')
          if (order === 'missing cutoff') {
            const changed = await sql`UPDATE workflow_runs SET cursor=cursor-'manualThroughEvent'
               WHERE id=${parked.id} AND state='waiting' RETURNING id`
            expect(changed).toHaveLength(1)
          }
          const notes = async () =>
            (await messagesOf(chat)).filter((m) => m.is_internal && m.content === review)
          if (order !== 'before survey') expect(await notes()).toHaveLength(0)
          if (order === 'fresh') await send()
          if (held)
            expect(
              await sql`UPDATE job_queue SET run_at=now()
            WHERE job_id=${pending} AND status='pending' RETURNING job_id`
            ).toHaveLength(1)
          const msg = await agentJob('succeeded')
          if (pending) expect(msg).toBe(pending)
          const [event] =
            await sql`SELECT e.id::text AS position FROM events e JOIN job_queue j ON j.payload#>>'{event,id}'=e.event_id WHERE j.job_id=${msg}`
          expect(BigInt(event.position) <= BigInt(String(parked.cursor.manualThroughEvent))).toBe(
            order !== 'fresh'
          )
          // The dispatch worker awaits its actions before marking the job successful.
          expect(await notes()).toHaveLength(1)
          if (order === 'fresh' || order === 'missing cutoff') {
            await waitForRun(chat, id, 'interrupted')
            return
          }
          const tap = await callFn<Receipt>(visitor, 'sendConversationMessageFn', {
            conversationId: chat,
            content: CSAT_FACES[1],
            blockReply: {
              kind: 'csat',
              inReplyToMessageId: String(parked.cursor.blockMessageId),
              rating: 2,
            },
          })
          expect(tap.ok).toBe(true)
          const run = await waitForRun(chat, id, ['interrupted', 'done'])
          const state = await conversationRow(chat)

          expect(state.csat_rating).toBe(2)
          expect.soft(run.state).toBe('done')
          expect(state.priority).toBe('urgent')
        })
      } finally {
        await visitor.dispose()
        await admin.dispose()
      }
    }
  )
}
