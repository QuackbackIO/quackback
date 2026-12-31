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
import {
  CLIENT_IP_HEADER,
  clientIpFor,
  deliveriesOf,
  expectSigned,
  subscribe,
  unsubscribe,
} from '../../support/webhooks'
import { createSupportApiKey } from '../../utils/db-helpers'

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

for (const first of ['message', 'rating', 'sweep', 'fresh reply', 'together'] as const) {
  test(`a rating leaves the next question active (${first})`, async ({
    marker,
    playwright,
    request,
    newTeammate,
    baseURL,
  }) => {
    const customer = await seedPerson(marker, 'customer')
    const visitor = await apiAs(playwright, customer)
    const teammate = await newTeammate({ roleKey: 'admin' })
    const admin = await teammate.api(playwright)
    const api =
      first === 'rating'
        ? await playwright.request.newContext({
            baseURL,
            extraHTTPHeaders: {
              authorization: 'Bearer ' + createSupportApiKey(teammate.email),
              [CLIENT_IP_HEADER]: clientIpFor(marker),
              connection: 'close',
            },
          })
        : undefined
    let hook: Awaited<ReturnType<typeof subscribe>> | undefined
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
      if (api) hook = await subscribe(api, marker, ['conversation.csat_submitted'])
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
        if (first === 'rating') {
          if (!hook || !api) throw new Error('Expected a webhook subscription and API client')
          const [source] =
            await sql`SELECT payload#>>'{event,id}' AS id FROM job_queue WHERE job_id=${jobs[1]}`
          const [delivery] = await deliveriesOf(marker, 'conversation.csat_submitted', chat)
          expectSigned(delivery, hook.secret)
          expect(JSON.parse(delivery.body).data.rating).toBe(2)
          expect(delivery.body).not.toContain(source.id)
          expect(delivery.body).not.toContain('causationId')
          expect(delivery.body).not.toContain('surveyMessageCount')
          const [stored] = await sql`SELECT context,payload FROM events WHERE entity_id=${chat}
            AND type='conversation.csat_submitted'`
          // Only the opening question counts. The rating prompt and click do not.
          expect(stored.context).toMatchObject({
            surveyMessageCount: 1,
            causationId: source.id,
            depth: 1,
          })
          expect(JSON.stringify(stored.payload)).not.toContain('surveyMessageCount')
          const [workflow] = await sql`SELECT payload FROM job_queue WHERE job_id=${jobs[0]}`
          expect(JSON.stringify(workflow.payload)).not.toContain('surveyMessageCount')
          const chatResponse = await api.get(`/api/v1/conversations/${chat}`)
          expect(chatResponse.status()).toBe(200)
          expect(await chatResponse.text()).not.toContain('surveyMessageCount')
          const transcript = await fnOk(
            visitor,
            'listConversationMessagesFn',
            { conversationId: chat },
            { method: 'GET' }
          )
          expect(JSON.stringify(transcript)).not.toContain('surveyMessageCount')
        }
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
        const release = async (job: string) => {
          const updated =
            await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${job} AND status='pending'`
          expect(updated.count).toBe(1)
        }
        const finish = async (job: string) => {
          await pollFor(
            'dispatch to finish',
            async () => {
              const [done] =
                await sql`SELECT 1 FROM job_queue WHERE job_id=${job} AND status='succeeded'`
              return done
            },
            { timeoutMs: 20000 }
          )
        }
        if (first === 'together') {
          await app.withReplica(request, async () => {
            // Hold the wait until both jobs try to consume the same answer.
            await sql.begin(async (tx) => {
              await tx`SET LOCAL idle_in_transaction_session_timeout='45s'`
              const [gate] =
                await tx`SELECT pg_backend_pid() AS pid FROM workflow_runs WHERE id=${parked.id} FOR NO KEY UPDATE`
              for (const [index, job] of jobs.entries()) {
                await release(job)
                await expect
                  .poll(
                    async () => {
                      // The second writer can queue behind the first. Only count
                      // writers whose chain of blockers ends at our row lock.
                      const blocked = await sql`WITH RECURSIVE waiting(pid) AS (
                        SELECT ${gate.pid}::integer
                        UNION
                        SELECT a.pid FROM pg_stat_activity a
                        JOIN waiting w ON w.pid=ANY(pg_blocking_pids(a.pid))
                        WHERE a.datname=current_database() AND a.wait_event_type='Lock'
                          AND a.query ILIKE '%update%workflow_runs%'
                      )
                      SELECT pid FROM waiting WHERE pid<>${gate.pid}`
                      return blocked.length
                    },
                    { timeout: 15000, message: 'each rating claim to reach the row' }
                  )
                  .toBe(index + 1)
              }
            })
            await Promise.all(jobs.map(finish))
          })
          expect(await runsFor(chat, id)).toMatchObject(second)
        } else
          for (const job of jobs) {
            await release(job)
            await finish(job)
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
      if (api) {
        await unsubscribe(api, hook)
        await api.dispose()
      }
      await visitor.dispose()
      await admin.dispose()
    }
  })
}
