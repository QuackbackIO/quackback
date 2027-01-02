/** A rating thank-you is part of the closed conversation. Only an explicit
 * Reopen should trigger another status workflow. */
import {
  conversationRow,
  doc,
  fireWaitJobsNow,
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
import { sink } from '../../support/webhook-sink-client'
import { apiAs, fnOk, seedPerson, startPortalConversation } from '../../support/sla-csat'

const app = new RecoveryApp()
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

function rule(name: string, rating: number, reply: string | null, reopen: boolean): WorkflowSpec {
  const w: WorkflowSpec = {
    name,
    triggerType: 'conversation.status_changed',
    class: 'customer_facing',
    live: true,
    triggerSettings: { audience: { field: 'conversation.status', op: 'eq', value: 'closed' } },
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        {
          id: 'rate',
          type: 'request_csat',
          body: doc('How did we do?'),
          allowTypingInterrupt: false,
        },
        { id: 'end', type: 'action', action: { type: 'set_priority', priority: 'high' } },
      ],
      edges: [{ from: 'start', to: 'rate' }],
    },
  }
  if (reply) w.graph.nodes.push({ id: 'reply', type: 'message', body: doc(reply) })
  if (reopen) w.graph.nodes.push({ id: 'open', type: 'action', action: { type: 'reopen' } })
  const path = ['rate', ...(reply ? ['reply'] : []), ...(reopen ? ['open'] : []), 'end']
  for (let i = 1; i < path.length; i++)
    w.graph.edges.push({
      from: path[i - 1],
      to: path[i],
      ...(i === 1 ? { branch: String(rating) } : {}),
    })
  return w
}
// A disabled assistant selects its escalated path immediately.
async function decline(
  admin: Awaited<ReturnType<typeof apiAs>>,
  survey: WorkflowSpec,
  firstStep?: 'note' | { webhook: string }
) {
  await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: false, respond: false })
  const first = survey.graph.edges.find((edge) => edge.from === 'rate')!
  survey.graph.nodes.push({ id: 'assistant', type: 'let_assistant_answer' })
  survey.graph.edges.push({ from: 'assistant', to: first.to, branch: 'escalated' })
  if (firstStep) {
    survey.graph.nodes.push({
      id: 'review',
      type: 'action',
      action:
        firstStep === 'note'
          ? { type: 'add_note', body: 'Check the refund' }
          : { type: 'send_webhook', url: firstStep.webhook },
    })
    survey.graph.edges.push({ from: 'review', to: 'assistant' })
  }
  first.to = firstStep ? 'review' : 'assistant'
}
async function openChat(
  visitor: Awaited<ReturnType<typeof apiAs>>,
  customer: Awaited<ReturnType<typeof seedPerson>>,
  marker: string
) {
  const result = await startPortalConversation(visitor, customer, marker)
  const chat = result.id
  const sql = supportDb()
  await pollFor('opening message to dispatch', async () => {
    const [row] = await sql`SELECT id FROM job_queue WHERE queue='workflow-dispatch'
          AND status='succeeded' AND payload#>>'{event,type}'='message.created'
          AND payload#>>'{event,data,message,conversationId}'=${chat}`
    return row
  })
  return result
}
for (const [rating, reply, reopen, path] of [
  [5, 'Thanks for taking the time to rate this conversation.', false],
  [5, null, false],
  [2, 'Sorry we missed the mark. We will follow up.', true],
  [2, null, true],
  [5, 'Thank you for rating this chat.', false, 'decline'],
  [5, 'Thanks for letting us know.', false, 'note then decline'],
  [2, 'Sorry to hear that. We will follow up.', true, 'decline'],
] as const) {
  test(`a ${rating}-star rating ${reply ? 'with' : 'without'} a text reply ${reopen ? 'reopens once' : 'stays closed'}${path ? ' after ' + path : ''}`, async ({
    marker,
    playwright,
    newTeammate,
  }) => {
    const customer = await seedPerson(marker, 'customer')
    const visitor = await apiAs(playwright, customer)
    const who = await newTeammate({ roleKey: 'admin' })
    const admin = await who.api(playwright)
    const sql = supportDb()
    try {
      const flow = rule(marker, rating, reply, reopen)
      if (path) await decline(admin, flow, path === 'note then decline' ? 'note' : undefined)
      await withWorkflows([flow], async ([id]) => {
        const { id: chat } = await openChat(visitor, customer, marker)
        await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
        const survey = await waitForRun(chat, id, 'waiting', 20000)
        const closed = await conversationRow(chat)
        expect(closed.status).toBe('closed')
        expect(closed.resolved_at).toBeTruthy()
        await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating })
        await waitForRun(chat, id, 'done', 20000)
        expect(await runsFor(chat, id)).toMatchObject([{ id: survey.id, state: 'done' }])
        const final = await conversationRow(chat)
        expect(final).toMatchObject({ csat_rating: rating, priority: 'high' })
        if (reply)
          expect(
            (await messagesOf(chat)).filter((m) => m.content.includes(reply) && !m.is_internal)
          ).toHaveLength(1)
        const transitions = await sql`SELECT payload->>'newStatus' AS status
          FROM events WHERE entity_id=${chat} AND type='conversation.status_changed' ORDER BY id`
        expect.soft(final.status).toBe(reopen ? 'open' : 'closed')
        expect.soft(final.resolved_at).toEqual(reopen ? null : closed.resolved_at)
        expect(transitions.map((t) => t.status)).toEqual(reopen ? ['closed', 'open'] : ['closed'])
      })
    } finally {
      await visitor.dispose()
      await admin.dispose()
    }
  })
}
for (const declined of [false, true])
  test(
    'a score already on file preserves the close for immediate text only' +
      (declined ? ' after a decline' : ''),
    async ({ marker, playwright, newTeammate }) => {
      const customer = await seedPerson(marker, 'customer')
      const visitor = await apiAs(playwright, customer)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const thanks = 'Thanks for your rating.'
      const later = 'Your replacement has arrived.'
      try {
        const follow = rule('Follow-up ' + marker, 5, thanks, false)
        if (declined) await decline(admin, follow)
        follow.triggerType = 'assistant.handed_off'
        delete follow.triggerSettings
        follow.graph.nodes.push(
          { id: 'delay', type: 'wait', seconds: 3600 },
          { id: 'update', type: 'message', body: doc(later) }
        )
        follow.graph.edges.push({ from: 'end', to: 'delay' }, { from: 'delay', to: 'update' })
        await withWorkflows([rule(marker, 5, null, false), follow], async ([ask, watch]) => {
          const { id: chat } = await openChat(visitor, customer, marker)
          await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
          await waitForRun(chat, ask, 'waiting', 20000)
          const closed = await conversationRow(chat)
          await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 5 })
          await waitForRun(chat, ask, 'done', 20000)
          await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: watch })
          const parked = await waitForRun(chat, watch, 'waiting')
          expect(parked.cursor.resumeNodeId).toBe('update')
          expect((await messagesOf(chat)).filter((m) => m.content.includes(thanks))).toHaveLength(1)
          expect
            .soft(await conversationRow(chat))
            .toMatchObject({ status: 'closed', resolved_at: closed.resolved_at })
          expect(await fireWaitJobsNow(parked.id)).toBe(1)
          await waitForRun(chat, watch, 'done', 20000)
          expect((await messagesOf(chat)).filter((m) => m.content.includes(later))).toHaveLength(1)
          expect(await conversationRow(chat)).toMatchObject({ status: 'open', resolved_at: null })
        })
      } finally {
        await visitor.dispose()
        await admin.dispose()
      }
    }
  )

for (const step of [0, 1, 'a decline', 'a webhook and decline'] as const)
  test(`a retry preserves the close for both messages after ${typeof step === 'string' ? step : step + ' rating steps'}`, async ({
    marker,
    playwright,
    newTeammate,
    request,
  }) => {
    const customer = await seedPerson(marker, 'customer')
    const visitor = await apiAs(playwright, customer)
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const sql = supportDb()
    try {
      const thanks = 'Thanks for letting us know.'
      const update = 'Your feedback helps us improve.'
      const survey = rule(marker, 5, thanks, false)
      const declined = typeof step === 'string'
      const sent = step === 'a webhook and decline'
      if (declined) await decline(admin, survey, sent ? { webhook: sink.url(marker) } : undefined)
      survey.graph.nodes.push({ id: 'follow', type: 'message', body: doc(update) })
      survey.graph.edges.push({ from: 'end', to: 'follow' })
      await withWorkflows([survey], async ([id]) => {
        const { id: chat, uuid } = await openChat(visitor, customer, marker)
        await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
        const parked = await waitForRun(chat, id, 'waiting', 20000)
        const closed = await conversationRow(chat)
        await app.crash()
        await app.start(request, { pauseDispatch: true })
        await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 5 })
        const job = await pollFor('rating dispatch', async () => {
          const [row] =
            await sql`SELECT id::text AS id FROM job_queue WHERE queue='workflow-dispatch' AND payload#>>'{event,type}'='conversation.csat_submitted'
          AND payload#>>'{event,data,conversation,id}'=${chat}`
          return row?.id as string | undefined
        })
        await app.crash()
        if (step === 0) {
          // After preparing the answer, stop before the first action can
          // check the score. The committed claim must survive the crash.
          const read = await sql.reserve()
          try {
            await sql.begin(async (tx) => {
              await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
              const [gate] = await tx`SELECT pg_backend_pid() AS pid FROM workflow_runs
              WHERE id=${parked.id} AND state='waiting' FOR NO KEY UPDATE`
              await app.start(request)
              await pollFor(
                'the rating claim',
                async () => {
                  const [r] =
                    await read`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
                AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%update%workflow_runs%'`
                  return r
                },
                { timeoutMs: 20000 }
              )
              await read`BEGIN`
              await read`SET LOCAL lock_timeout='10s'`
              await read`SET LOCAL idle_in_transaction_session_timeout='30s'`
              await read`LOCK TABLE conversations IN ACCESS EXCLUSIVE MODE`
            })
            const [gate] = await read`SELECT pg_backend_pid() AS pid`
            await pollFor(
              'the first relevance check',
              async () => {
                const [r] =
                  await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
              AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%csat_submitted_at%conversations%'
              AND EXISTS(SELECT 1 FROM workflow_runs WHERE id=${parked.id} AND state='running'
                AND cursor#>>'{checkpoint,jobId}'=${job} AND cursor#>>'{checkpoint,next}'='0')`
                return r
              },
              { timeoutMs: 18000 }
            )
            await app.crash()
          } finally {
            await read`ROLLBACK`
            read.release()
          }
        } else {
          // Stop the first message before it locks the chat. Taking KEY SHARE
          // any sooner would block record_csat before a decline can run.
          await sql.begin(async (tx) => {
            const [lock] =
              await tx`SELECT pg_backend_pid() AS pid, pg_advisory_lock(2419, hashtext(${uuid}))`
            const waitForMessage = (query: string) =>
              pollFor(
                'first message to reach the locked chat',
                async () => {
                  const [row] =
                    await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
                      AND ${lock.pid}=ANY(pg_blocking_pids(pid))
                      AND query ILIKE ${query}
                      AND EXISTS (SELECT 1 FROM workflow_runs WHERE id=${parked.id} AND state='running'
                        AND cursor#>>'{checkpoint,jobId}'=${job} AND cursor#>>'{checkpoint,next}'=${declined ? '0' : '1'}
                        AND (${!declined} OR cursor#>>'{checkpoint,plan,actions,0,type}'='send_block'))`
                  return row
                },
                { timeoutMs: 20000 }
              )
            try {
              await app.start(request, { gateMessageWrites: true })
              await waitForMessage('%pg_advisory_xact_lock_shared%')
              // Only the first follow-up is guarded. After a webhook the
              // message takes a weaker lock, so stop it here.
              if (sent) return await app.crash()
              await tx`SELECT id FROM conversations WHERE id=${uuid} FOR KEY SHARE`
            } finally {
              await tx`SELECT pg_advisory_unlock(2419, hashtext(${uuid}))`
            }
            await waitForMessage('%conversations%')
            await app.crash()
          })
        }
        expect(await runsFor(chat, id)).toMatchObject([
          {
            id: parked.id,
            state: 'running',
            cursor: {
              ratingOnFile: 5,
              checkpoint: { jobId: job, next: declined ? 0 : step },
            },
          },
        ])
        const expired =
          await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute' WHERE id=${job} AND status='running' AND attempts=1 RETURNING id`
        expect(expired).toHaveLength(1)
        await app.start(request)
        await waitForRun(chat, id, 'done', 20000)
        expect((await runEventKinds(parked.id)).filter((k) => k === 'block_engaged')).toHaveLength(
          1
        )
        if (sent) expect(await sink.deliveries(marker)).toHaveLength(1)
        const posted = await messagesOf(chat)
        for (const text of [thanks, update])
          expect(posted.filter((m) => m.content.includes(text))).toHaveLength(1)
        expect(await conversationRow(chat)).toMatchObject({
          csat_rating: 5,
          status: 'closed',
          resolved_at: closed.resolved_at,
        })
      })
    } finally {
      await visitor.dispose()
      await admin.dispose()
    }
  })
