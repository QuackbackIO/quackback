/** Compare the public handoff with the dispatch event and target team.
 * A local classifier's pending reply lets us stop the worker at a real boundary. */
import { toUuid, type ConversationId } from '@quackback/ids'
import { runsFor, withWorkflows, type WorkflowSpec } from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi, scriptAssistantOutcome } from '../../support/fake-ai-client'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import {
  goOnline,
  assignmentNotices,
  clearAllPresence,
  conversationState,
  createCustomer,
  customerSays,
  systemNotices,
} from '../../support/routing'
import { fnOk } from '../../support/sla-csat'
import { runSweep } from '../../support/sweeps'
import { createTeam } from '../../support/teammates'
const delivery = 'assistant-handoff'
const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(async () => {
  await app.setup()
  await clearAllPresence()
})
test.afterEach(() => app.teardown())
const classify = 'Attributes to classify:'
const handoffText = 'Connecting you to the team'
async function observed(chat: string, workflowId: string, destination: string) {
  const uuid = toUuid(chat as ConversationId)
  const sql = supportDb()
  const jobs =
    await sql`SELECT j.status,j.attempts FROM job_queue j WHERE j.queue='workflow-dispatch'
  AND j.payload#>>'{event,type}'='assistant.handed_off' AND j.payload#>>'{event,data,conversationId}'=${chat}`
  const messages = (await systemNotices(chat)).filter(
    (n) => n.kind === 'assistant_handoff' && !n.isInternal
  )
  const iv =
    await sql`SELECT status FROM assistant_involvements WHERE conversation_id=${uuid} ORDER BY created_at,id`
  const route = await conversationState(chat)
  const events =
    await sql`SELECT event_id FROM events WHERE type='assistant.handed_off' AND entity_id=${chat}`
  const runs = await runsFor(chat, workflowId)
  const turns =
    await sql`SELECT status,attempts FROM job_queue WHERE queue='workflow-assistant-turn' AND payload->>'conversationId'=${chat}`
  return {
    handoffs: messages.length,
    states: iv.map((x) => x.status),
    events: events.length,
    dispatch: jobs.map((j) => j.status),
    dispatchAttempts: jobs.map((j) => j.attempts),
    outcomes: runs.map((r) => r.state),
    open: route.status === 'open',
    owner: !!route.assignedAgent,
    billing: route.assignedTeam === destination,
    turns: turns.map((x) => [x.status, x.attempts]),
  }
}

// The application can stop with other jobs on the same chat in flight.
// Hold the subscriber lookup so a real dispatch job still owns its lease.
async function crashDuringEvent(chat: string, changePriority: () => Promise<unknown>) {
  const sql = supportDb()
  return sql.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='40s'`
    const [gate] = await tx`SELECT pg_backend_pid() AS pid`
    await tx`LOCK TABLE webhooks IN ACCESS EXCLUSIVE MODE`
    await changePriority()
    const job = await pollFor(
      'the priority event to reach the subscriber lookup',
      async () => {
        const [row] = await sql<{ id: string; attempts: number }[]>`
        SELECT j.job_id AS id, j.attempts FROM job_queue j
        JOIN events e ON e.event_id=j.payload->>'eventId'
        WHERE j.queue='event-dispatch' AND j.status='running' AND j.locked_until>now()
          AND e.entity_id=${chat} AND e.type='conversation.priority_changed' AND e.published_at IS NULL
          AND EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
            AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%webhooks%')`
        return row
      },
      { timeoutMs: 15000 }
    )
    await app.crash()
    return job
  })
}

for (const [queued, at, model] of [
  [false, 'no restart'],
  [false, 'during classification'],
  [false, 'after dispatch'],
  [true, 'no restart'],
  [true, 'during classification'],
  [true, 'with another event in flight'],
  [false, 'during classification', true],
  [true, 'during classification', true],
  [false, 'no restart', true],
  [true, 'no restart', true],
] as const)
  test(
    'a visible handoff reaches Billing (' +
      (queued ? 'queued' : 'direct') +
      ', ' +
      (model ? 'model' : 'provider failure') +
      ', ' +
      at +
      ')',
    async ({ playwright, marker, request, newTeammate }) => {
      const sql = supportDb()
      await app.start(request, { pauseDispatch: at === 'after dispatch' })
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const team = await createTeam(marker, 'Refunds ' + marker.slice(-9))
      const customer = await createCustomer(marker)
      const visitor = await customer.api(playwright)
      const attributes = await fnOk<
        {
          id: string
          key: string
          aiDetect: boolean
          options: { id: string; label: string }[] | null
        }[]
      >(admin, 'listConversationAttributesFn', {}, { method: 'GET' })
      const def = attributes.find((d) => d.key === 'issue_type')!
      // Only the handoff classifies keys not referenced by the live workflow.
      // The first message can also start a live recheck for issue type.
      const fullCheck = 'Attribute "urgency"'
      const extra = attributes.find((d) => d.key === 'urgency')!
      const billing = def.options!.find((o) => o.label === 'Billing')!.id
      const result = {
        results: [
          { key: 'issue_type', optionId: billing, reasoning: 'Duplicate charge on a refund' },
        ],
      }
      const clear = async () =>
        Promise.all([fakeAi.clear(marker), fakeAi.clear(classify), fakeAi.clear(fullCheck)])
      await clear()
      try {
        await fnOk(admin, 'updateConversationAttributeFn', { id: def.id, aiDetect: true })
        await fnOk(admin, 'updateConversationAttributeFn', { id: extra.id, aiDetect: true })
        await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
        await fnOk(admin, 'updateConversationRoutingFn', {
          enabled: true,
          strategy: 'auto_assign_active',
        })
        const workflow: WorkflowSpec = {
          name: 'Route refunds ' + marker,
          class: 'background',
          live: true,
          triggerType: 'assistant.handed_off',
          triggerSettings: { audience: { field: 'person.email', op: 'eq', value: customer.email } },
          graph: {
            nodes: [
              { id: 'start', type: 'trigger' },
              {
                id: 'category',
                type: 'branch',
                branches: [
                  {
                    key: 'billing',
                    condition: { field: 'conversation.attr.issue_type', op: 'eq', value: billing },
                  },
                  { key: 'other', condition: {}, otherwise: true },
                ],
              },
              { id: 'review', type: 'action', action: { type: 'set_priority', priority: 'low' } },
              { id: 'send', type: 'action', action: { type: 'assign_team', teamId: team.id } },
            ],
            edges: [
              { from: 'start', to: 'category' },
              { from: 'category', branch: 'billing', to: 'send' },
              { from: 'category', branch: 'other', to: 'review' },
            ],
          },
        }
        if (model) await scriptAssistantOutcome(marker, 'explicit_request')
        else await fakeAi.script({ marker, status: 400 })
        // The opening classifier sees the same customer text. Give it an
        // empty result so it cannot consume the model's handoff tool call.
        // The more specific rule below takes precedence for the full check.
        await fakeAi.script({ marker: classify, json: { results: [] } })
        await fakeAi.script({
          marker: fullCheck,
          alsoContains: marker,
          times: 1,
          holdClassification: true,
          json: result,
        })
        // This live rule cannot match this person. Its presence makes the
        // dispatcher decide whether a normal AI answer may proceed.
        const opener: WorkflowSpec = {
          name: 'Assist separately ' + marker,
          class: 'customer_facing',
          live: true,
          triggerType: 'conversation.created',
          triggerSettings: {
            audience: { field: 'person.email', op: 'eq', value: 'nobody@else.example' },
          },
          graph: {
            nodes: [
              { id: 'first', type: 'trigger' },
              { id: 'ai', type: 'let_assistant_answer' },
            ],
            edges: [{ from: 'first', to: 'ai' }],
          },
        }
        await withWorkflows(queued ? [workflow, opener] : [workflow], async ([id, unused]) => {
          const { conversationId: chat } = await customerSays(
            visitor,
            'I need help with a duplicate refund. ' + marker
          )
          const count = async () =>
            (
              await fnOk<{ messages: { content: string }[] }>(
                visitor,
                'listConversationMessagesFn',
                { conversationId: chat },
                { method: 'GET' }
              )
            ).messages.filter((m) => m.content === handoffText).length
          await fakeAi.waitForHeldAnswer(fullCheck)

          const before = await observed(chat, id, team.id)
          const visible = await count()

          const initial = {
            states: ['handed_off'],
            handoffs: 1,
            open: true,
            owner: false,
            billing: false,
            events: 0,
            dispatch: [],
            outcomes: [],
          }
          expect(before).toMatchObject(initial)
          expect(visible).toBe(1)
          const issue = async () => {
            const [row] =
              await sql`SELECT custom_attributes#>>'{issue_type,v}' AS value FROM conversations
              WHERE id=${toUuid(chat as ConversationId)}`
            return row.value
          }
          expect(await issue()).toBeNull()
          const initialTurns =
            await sql`SELECT job_id FROM job_queue WHERE queue='workflow-assistant-turn'
     AND payload->>'conversationId'=${chat}`
          // A deferral can finish before the job that actually calls the provider.
          if (queued) expect(initialTurns.length).toBeGreaterThan(0)
          else expect(initialTurns).toHaveLength(0)
          if (unused) expect(await runsFor(chat, unused)).toHaveLength(0)
          const busy = at === 'with another event in flight'
          let priorityEvent: Awaited<ReturnType<typeof crashDuringEvent>> | undefined
          if (at === 'during classification' || busy) {
            if (busy) {
              priorityEvent = await crashDuringEvent(chat, () =>
                fnOk(admin, 'setConversationPriorityFn', { conversationId: chat, priority: 'high' })
              )
            } else await app.crash()

            await fakeAi.waitForHeldAnswer(fullCheck)
            expect(await observed(chat, id, team.id)).toMatchObject(initial)
            await fakeAi.releaseAnswer(fullCheck)
            // The held call was consumed by the stopped server. Only the
            // recovery job can classify this thread before the branch runs.
            await fakeAi.script({ marker: fullCheck, alsoContains: marker, times: 1, json: result })
          } else {
            await fakeAi.releaseAnswer(fullCheck)
            await pollFor(
              'handoff dispatch queued',
              async () => {
                const status = await observed(chat, id, team.id)
                return status.dispatch.length ? status : undefined
              },
              { timeoutMs: 25000 }
            )
            if (at === 'after dispatch') {
              expect(await observed(chat, id, team.id)).toMatchObject({
                events: 1,
                dispatch: ['pending'],
                dispatchAttempts: [0],
                outcomes: [],
              })
              await app.crash()
            }
          }
          const conversationJobs = sql`queue IN (
            'workflow-dispatch', 'workflow-assistant-turn', ${delivery}, 'events',
            'event-dispatch', 'event-reactions', 'workflow-rating'
          ) AND (
            payload->>'conversationId'=${chat}
            OR payload#>>'{event,data,conversationId}'=${chat}
            OR payload#>>'{event,data,message,conversationId}'=${chat}
            OR payload#>>'{event,data,conversation,id}'=${chat}
            OR payload->>'eventId' IN (SELECT event_id FROM events WHERE entity_id=${chat})
          )`
          if (at !== 'no restart') {
            // PostgreSQL can finish a claim after the app exits.
            await pollFor(
              'other database sessions to go idle before expiring conversation leases',
              async () => {
                const [session] = await sql`SELECT 1 FROM pg_stat_activity
                  WHERE datname=current_database() AND backend_type='client backend'
                    AND pid<>pg_backend_pid() AND state<>'idle'
                  LIMIT 1`
                return session ? null : true
              },
              { timeoutMs: 10000 }
            )
            await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
              WHERE status='running' AND ${conversationJobs}`
            await app.start(request)
          }
          // Once the provider has started, a stopped assistant turn can
          // deliberately finish in review. Never mask a different failure or
          // require a second call to the provider to recover the handoff.
          const interrupted = queued && (at === 'during classification' || busy)
          const idle = async () =>
            pollFor(
              'all conversation jobs settled',
              async () => {
                const rows = await sql`
                  SELECT queue,status,job_id,attempts,locked_until,run_at FROM job_queue
                  WHERE ${conversationJobs} AND status<>'succeeded'
                    AND NOT (${interrupted} AND queue='workflow-assistant-turn' AND status='failed'
                      AND coalesce(last_error,'') LIKE '%Assistant turn may already have started.%')`
                if (rows.length)
                  throw new Error('Unsettled conversation jobs ' + JSON.stringify(rows))
                return true
              },
              { timeoutMs: 35000 }
            )
          await idle()
          if (priorityEvent) {
            const published =
              await sql`SELECT j.status,j.attempts,e.published_at IS NOT NULL AS published
              FROM job_queue j JOIN events e ON e.event_id=j.payload->>'eventId'
              WHERE j.job_id=${priorityEvent.id}`
            expect(published).toEqual([
              { status: 'succeeded', attempts: priorityEvent.attempts + 1, published: true },
            ])
          }
          for (const minutes of [0, 65]) {
            const sweep = await runSweep(request, 'workflow-sweep', {
              asOf: new Date(Date.now() + minutes * 60_000),
            })
            expect(sweep).toMatchObject({ ok: true, job: 'workflow-sweep' })
            await idle()
          }
          if (queued) {
            const turns = await sql`SELECT job_id,status,last_error FROM job_queue
              WHERE queue='workflow-assistant-turn' AND payload->>'conversationId'=${chat}`
            for (const job of initialTurns)
              expect(turns.some((t) => t.job_id === job.job_id)).toBe(true)
            const failed = turns.filter((t) => t.status !== 'succeeded')
            expect(failed.length).toBeLessThanOrEqual(interrupted ? 1 : 0)
            if (failed.length)
              expect(failed[0].last_error).toContain('Assistant turn may already have started.')
          }
          if (at === 'after dispatch') {
            // A worker can commit the event and die before acknowledging.
            // Redeliver that exact job and retain its dispatch receipt.
            await app.crash()
            const [job] = await sql`UPDATE job_queue
               SET status='pending',run_at=now(),finished_at=null
               WHERE queue=${delivery} AND payload->>'conversationId'=${chat}
                 AND status='succeeded' AND payload->>'dispatched'='true'
               RETURNING job_id,attempts`
            expect(job).toBeDefined()
            await app.start(request)
            await idle()
            const [retried] = await sql`SELECT attempts,status FROM job_queue
              WHERE job_id=${job.job_id}`
            expect(retried).toMatchObject({ status: 'succeeded', attempts: job.attempts + 1 })
          }
          const after = await observed(chat, id, team.id)
          const publicCount = await count()

          expect(publicCount).toBe(1)
          expect(await issue()).toBe(billing)
          if (model) {
            const replies = await sql`SELECT id FROM conversation_messages
       WHERE conversation_id=${toUuid(chat as ConversationId)} AND sender_type='agent'
         AND NOT is_internal AND content=${'A teammate will pick this up ' + marker}`
            expect(replies).toHaveLength(1)
          }
          expect(after).toMatchObject({
            handoffs: 1,
            states: ['handed_off'],
            open: true,
            events: 1,
            dispatch: ['succeeded'],
            outcomes: ['done'],
            billing: true,
          })
        })
      } finally {
        await clear()
        try {
          await app.start(request)
          await fnOk(admin, 'updateConversationAttributeFn', { id: def.id, aiDetect: def.aiDetect })
          await fnOk(admin, 'updateConversationAttributeFn', {
            id: extra.id,
            aiDetect: extra.aiDetect,
          })
        } finally {
          await Promise.all([visitor.dispose(), admin.dispose()])
        }
      }
    }
  )

// Even without a handoff rule the receiving teammate should not have to
// wait for a classifier. No retry may claim the chat a second time or
// reopen work the teammate finished while the model was running.
for (const outcome of [
  'open',
  'closed',
  'open without an owner',
  'closed without an owner',
] as const) {
  const close = outcome.startsWith('closed')
  const unowned = outcome.endsWith('without an owner')
  test(
    'direct routing survives a restart during classification (' + outcome + ')',
    async ({ playwright, marker, newTeammate, request }) => {
      const sql = supportDb()
      await app.start(request)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const responder = await newTeammate({ roleKey: 'support_lead' })
      const customer = await createCustomer(marker)
      const visitor = await customer.api(playwright)
      const attributes = await fnOk<{ id: string; key: string; aiDetect: boolean }[]>(
        admin,
        'listConversationAttributesFn',
        {},
        { method: 'GET' }
      )
      const def = attributes.find((d) => d.key === 'issue_type')!
      const clear = async () => Promise.all([fakeAi.clear(marker), fakeAi.clear(classify)])
      let online: Awaited<ReturnType<typeof goOnline>> | undefined
      await clear()
      try {
        await fnOk(admin, 'updateConversationAttributeFn', { id: def.id, aiDetect: true })
        await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
        await fnOk(admin, 'updateConversationRoutingFn', {
          enabled: true,
          strategy: 'auto_assign_active',
        })
        await scriptAssistantOutcome(marker, 'explicit_request', { holdAnswer: true })
        await fakeAi.script({
          marker: classify,
          alsoContains: marker,
          times: 1,
          holdClassification: true,
          json: { results: [] },
        })
        const { conversationId: chat } = await customerSays(
          visitor,
          'Could a person check this duplicate charge? ' + marker
        )
        await fakeAi.waitForHeldAnswer(marker)
        expect((await conversationState(chat)).assignedAgent).toBeNull()
        if (!unowned) online = await goOnline(responder)
        await fakeAi.releaseAnswer(marker)
        await fakeAi.waitForHeldAnswer(classify)
        expect(await conversationState(chat)).toMatchObject({
          status: 'open',
          assignedAgent: unowned ? null : responder.principalId,
        })
        expect(await assignmentNotices(chat)).toHaveLength(unowned ? 0 : 1)
        const events = () =>
          sql`SELECT event_id FROM events WHERE type='assistant.handed_off' AND entity_id=${chat}`
        expect(await events()).toHaveLength(0)
        if (close)
          await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
        await app.crash()
        online?.close()
        online = undefined
        await fakeAi.releaseAnswer(classify)
        if (unowned) {
          // Make a teammate eligible only after the restart. Keep
          // the job pending until the new server has seen them come online.
          const held = await sql`UPDATE job_queue SET status='pending',locked_until=null,
            locked_by=null,lease_token=null,run_at=now()+interval '1 hour'
            WHERE queue=${delivery} AND payload->>'conversationId'=${chat}
              AND status='running' RETURNING job_id`
          expect(held).toHaveLength(1)
          await app.start(request)
          online = await goOnline(responder)
          // Being available must not explain the eventual assignment.
          expect((await conversationState(chat)).assignedAgent).toBeNull()
          expect(await assignmentNotices(chat)).toHaveLength(0)
          await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${held[0].job_id}`
        } else {
          await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
      WHERE queue=${delivery} AND payload->>'conversationId'=${chat} AND status='running'`
          await app.start(request)
        }
        await pollFor(
          'the original handoff job to finish',
          async () => {
            const jobs = await sql`SELECT status FROM job_queue WHERE queue=${delivery}
       AND payload->>'conversationId'=${chat} AND status<>'succeeded'`
            return jobs.length === 0 ? true : null
          },
          { timeoutMs: 30000 }
        )
        expect(await events()).toHaveLength(1)
        const finished = await sql`SELECT status, payload->>'dispatched' as receipt FROM job_queue
          WHERE queue=${delivery} AND payload->>'conversationId'=${chat}`
        expect(finished).toEqual([{ status: 'succeeded', receipt: 'true' }])
        expect(await conversationState(chat)).toMatchObject({
          status: close ? 'closed' : 'open',
          assignedAgent: close && unowned ? null : responder.principalId,
        })
        expect(await assignmentNotices(chat)).toHaveLength(close && unowned ? 0 : 1)
        expect(
          (await systemNotices(chat)).filter((m) => m.kind === 'assistant_handoff')
        ).toHaveLength(1)
        const notes =
          await sql`SELECT id FROM conversation_messages WHERE conversation_id=${toUuid(chat as ConversationId)}
      AND is_internal AND content LIKE ${'%Refund for order ' + marker + '%'}`
        expect(notes).toHaveLength(1)
      } finally {
        online?.close()
        await clear()
        try {
          await app.start(request)
          await fnOk(admin, 'updateConversationAttributeFn', { id: def.id, aiDetect: def.aiDetect })
        } finally {
          await Promise.all([admin.dispose(), visitor.dispose()])
        }
      }
    }
  )
}
