/** A lost response and a second tab must not turn a one-time survey into
 * a second message or undo the close. Use the real visitor and queue. */
import type { APIRequestContext } from '@playwright/test'
import { fromUuid } from '@quackback/ids'
import {
  conversationRow,
  doc,
  messagesOf,
  widgetStartConversation,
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
