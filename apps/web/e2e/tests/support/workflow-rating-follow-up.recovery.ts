/** One in-chat rating produces two independent events. Neither event may
 * cancel the next question of the run that handled this exact answer. */
import {
  conversationRow,
  doc,
  markerChain,
  messagesOf,
  runEventKinds,
  runsFor,
  waitForRun,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { apiAs, fnOk, seedPerson, startPortalConversation } from '../../support/sla-csat'
import { runSweep } from '../../support/sweeps'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

function survey(name: string): WorkflowSpec {
  return {
    name,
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
        {
          id: 'callback',
          type: 'reply_buttons',
          body: doc('Do you still need help?'),
          options: [{ key: 'yes', label: 'Yes' }],
          allowTyping: true,
        },
        { id: 'urgent', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
      ],
      edges: [
        { from: 'start', to: 'rate' },
        { from: 'rate', to: 'callback', branch: '2' },
        { from: 'callback', to: 'urgent', branch: 'yes' },
      ],
    },
  }
}

for (const first of ['message', 'rating', 'sweep', 'fresh reply'] as const) {
  test(`a rating leaves the next question active (${first})`, async ({
    marker,
    playwright,
    request,
    newTeammate,
  }) => {
    const customer = await seedPerson(marker, 'customer')
    const visitor = await apiAs(playwright, customer)
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const sql = supportDb()
    const note = 'Check the refund timeline'
    const comment = 'My refund is still missing.'
    const messageRule: WorkflowSpec = {
      name: 'Check ' + marker,
      class: 'background',
      triggerType: 'message.created',
      live: true,
      graph: markerChain(comment, [
        { id: 'review', type: 'action', action: { type: 'add_note', body: note } },
      ]),
    }
    try {
      await withWorkflows([survey(marker), messageRule], async ([id]) => {
        const { id: chat, uuid } = await startPortalConversation(visitor, customer, marker)
        await pollFor('opening message to dispatch', async () => {
          const [done] =
            await sql`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
            AND payload#>>'{event,type}'='message.created' AND payload#>>'{event,data,message,conversationId}'=${chat}`
          return done
        })
        await sql`UPDATE conversations SET status='closed',resolved_at=now() WHERE id=${uuid}`
        await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
        const parked = await waitForRun(chat, id, 'waiting')
        await app.crash()
        await app.start(request, { pauseDispatch: true })
        await fnOk(visitor, 'sendConversationMessageFn', {
          conversationId: chat,
          content: comment,
          blockReply: {
            kind: 'csat',
            inReplyToMessageId: parked.cursor.blockMessageId,
            rating: 2,
            comment,
          },
        })
        const jobs = await pollFor(
          'both the rating and message jobs',
          async () => {
            const rows = await sql`SELECT job_id,payload#>>'{event,type}' AS kind FROM job_queue
            WHERE queue='workflow-dispatch' AND status='pending' AND payload#>>'{event,data,conversation,id}'=${chat}
            AND (payload#>>'{event,type}'='conversation.csat_submitted'
              OR (payload#>>'{event,type}'='message.created' AND payload#>>'{event,data,message,blockReplyKind}'='csat'))`
            const rating = rows.find((row) => row.kind === 'conversation.csat_submitted')
            const msg = rows.find((row) => row.kind === 'message.created')
            if (!rating || !msg) return null
            return first === 'message' ? [msg.job_id, rating.job_id] : [rating.job_id, msg.job_id]
          },
          { timeoutMs: 20000 }
        )
        const held =
          await sql`UPDATE job_queue SET run_at=now()+interval '2 hours' WHERE job_id IN (${jobs[0]},${jobs[1]}) AND status='pending'`
        expect(held.count).toBe(2)
        const second = [
          {
            id: parked.id,
            state: 'waiting',
            cursor: { waitKind: 'input', waitSeq: 2, blockKind: 'buttons' },
          },
        ]
        if (first === 'sweep') {
          const saved = (await conversationRow(chat)).csat_submitted_at as Date
          const deadline = saved.toISOString()
          await sql`UPDATE workflow_runs SET cursor=jsonb_set(cursor,'{expiresAt}',to_jsonb(${deadline}::text))
            WHERE id=${parked.id} AND state='waiting'`
          await runSweep(request, 'workflow-sweep', { asOf: new Date(saved.getTime() + 60000) })
          await expect.poll(() => runsFor(chat, id), { timeout: 20000 }).toMatchObject(second)
        }
        await app.crash()
        await app.start(request)
        for (const job of jobs) {
          const updated =
            await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${job} AND status='pending'`
          expect(updated.count).toBe(1)
          await pollFor(
            'dispatch to finish',
            async () => {
              const [done] =
                await sql`SELECT 1 FROM job_queue WHERE job_id=${job} AND status='succeeded'`
              return done
            },
            { timeoutMs: 20000 }
          )
          expect.soft(await runsFor(chat, id)).toMatchObject(second)
        }
        expect
          .soft((await messagesOf(chat)).filter((m) => m.is_internal && m.content === note))
          .toHaveLength(1)
        const [next] = await runsFor(chat, id)
        const engagements = async () =>
          (await runEventKinds(parked.id)).filter((kind) => kind === 'block_engaged')
        expect(await engagements()).toHaveLength(1)
        if (first === 'fresh reply') {
          await fnOk(visitor, 'sendConversationMessageFn', {
            conversationId: chat,
            content: 'I found the refund now.',
          })
          await waitForRun(chat, id, 'interrupted', 15000)
          expect((await conversationRow(chat)).priority).toBe('none')
          expect(await engagements()).toHaveLength(1)
          return
        }
        await fnOk(visitor, 'sendConversationMessageFn', {
          conversationId: chat,
          content: 'Yes',
          blockReply: {
            kind: 'buttons',
            inReplyToMessageId: next.cursor.blockMessageId,
            buttonKey: 'yes',
          },
        })
        await expect
          .poll(async () => (await conversationRow(chat)).priority, { timeout: 12000 })
          .toBe('urgent')
        await waitForRun(chat, id, 'done', 15000)
        expect(await engagements()).toHaveLength(2)
      })
    } finally {
      await visitor.dispose()
      await admin.dispose()
    }
  })
}
