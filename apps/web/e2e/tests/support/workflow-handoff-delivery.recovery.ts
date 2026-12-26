/** Compare the public handoff with the dispatch event and target team.
 * A local classifier's pending reply lets us stop the worker at a real boundary. */
import { fromUuid, toUuid, type ConversationId } from '@quackback/ids'
import {
  conversationRow,
  messagesOf,
  runsFor,
  waitForRun,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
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
for (const [queued, at, model] of [
  [false, 'no restart'],
  [false, 'during classification'],
  [false, 'after dispatch'],
  [true, 'no restart'],
  [true, 'during classification'],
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
          if (at === 'during classification') {
            await app.crash()

            await fakeAi.waitForHeldAnswer(fullCheck)
            expect(await observed(chat, id, team.id)).toMatchObject(initial)
            await fakeAi.releaseAnswer(fullCheck)
            // The held call was consumed by the stopped server. Only the
            // recovery job can classify this thread before the branch runs.
            await fakeAi.script({ marker: fullCheck, times: 1, json: result })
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
          if (at !== 'no restart') {
            // Expire only this conversation's leases. The model turn may have
            // finished even though the handoff was still being classified.
            await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
        WHERE status='running' AND queue IN ('workflow-assistant-turn',${delivery})
        AND payload->>'conversationId'=${chat}`
            await app.start(request)
          }
          // Once the provider has started, a stopped assistant turn can
          // deliberately finish in review. Never mask a different failure or
          // require a second call to the provider to recover the handoff.
          const interrupted = queued && at === 'during classification'
          const idle = async () =>
            pollFor(
              'all conversation jobs settled',
              async () => {
                const rows = await sql`SELECT queue,status FROM job_queue j WHERE queue IN
        ('workflow-dispatch','workflow-assistant-turn',${delivery},'events','event-dispatch','event-reactions','workflow-rating')
        AND status<>'succeeded'
        AND NOT (${interrupted} AND queue='workflow-assistant-turn' AND status='failed'
          AND coalesce(last_error,'') LIKE '%Assistant turn may already have started.%') AND (
          payload->>'conversationId'=${chat} OR payload#>>'{event,data,conversationId}'=${chat}
          OR payload#>>'{event,data,message,conversationId}'=${chat}
          OR payload#>>'{event,data,conversation,id}'=${chat}
          OR payload->>'eventId' IN (SELECT event_id FROM events WHERE entity_id=${chat}))`
                return rows.length ? null : true
              },
              { timeoutMs: 35000 }
            )
          await idle()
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

// Wait for the actual queued event. The order of job execution is
// controlled separately from the order in which the events were saved.
async function heldDispatch(chat: string, type: 'assistant.handed_off' | 'conversation.created') {
  return pollFor(
    type,
    async () => {
      const [job] = await supportDb()<
        { job_id: string; sequence: string }[]
      >`SELECT j.job_id,e.id::text AS sequence
      FROM job_queue j JOIN events e ON e.event_id=j.payload#>>'{event,id}'
      WHERE j.queue='workflow-dispatch' AND j.status='pending'
      AND e.entity_id=${chat} AND e.type=${type}
`
      return job
    },
    { timeoutMs: 30000 }
  )
}

async function dispatched(job: string) {
  await pollFor(
    'dispatch of ' + job,
    async () => {
      const [row] =
        await supportDb()`SELECT 1 FROM job_queue WHERE job_id=${job} AND status='succeeded'`
      return row
    },
    { timeoutMs: 40000 }
  )
}

function transferLog(): WorkflowSpec {
  return {
    name: 'Log the transfer',
    live: true,
    class: 'background',
    triggerType: 'assistant.handed_off',
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        {
          id: 'note',
          type: 'action',
          action: { type: 'add_note', body: 'A teammate was requested.' },
        },
      ],
      edges: [{ from: 'start', to: 'note' }],
    },
  }
}

for (const order of [
  'event saved before start',
  'during classification',
  'new transfer',
] as const) {
  test(
    'manual transfer boundary (' + order + ')',
    async ({ request, page, marker, playwright, newTeammate }) => {
      test.setTimeout(150_000)
      await app.start(request, { pauseDispatch: true })
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const deploy = (enabled: boolean) =>
        fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled, respond: enabled })

      const first = order !== 'new transfer'
      const slow = order === 'during classification'
      const answer = 'You can view this receipt on the Billing page.'
      const defs = await fnOk<{ id: string; key: string; aiDetect: boolean }[]>(
        admin,
        'listConversationAttributesFn',
        {},
        { method: 'GET' }
      )
      const depth = defs.find((d) => d.key === 'urgency')
      if (!depth) throw new Error('Expected the built-in urgency field')
      const classifier = classify
      const key = 'Attribute "urgency"'
      const setDetect = (aiDetect: boolean) =>
        fnOk(admin, 'updateConversationAttributeFn', { id: depth.id, aiDetect })
      const sql = supportDb()
      const check: WorkflowSpec = {
        name: 'Find a receipt',
        live: true,
        class: 'customer_facing',
        triggerType: 'conversation.csat_submitted',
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

      try {
        await setDetect(true)
        await deploy(first)
        if (first) await fakeAi.script({ marker, status: 400 })
        await fakeAi.script({ marker: classifier, json: { results: [] } })
        if (slow)
          await fakeAi.script({
            marker: key,
            times: 1,
            holdClassification: true,
            json: { results: [] },
          })
        await withWorkflows([check, transferLog()], async ([id, logId]) => {
          const chat = await widgetStartConversation(
            page,
            'Can you check a charge on my card? ' + marker
          )
          const uuid = toUuid(chat as ConversationId)
          const records = async () =>
            sql`SELECT status FROM assistant_involvements WHERE conversation_id=${uuid} ORDER BY created_at,id`
          const count = async () =>
            Number(
              (
                await sql`SELECT count(*)::int AS n FROM events WHERE entity_id=${chat} AND type='assistant.handed_off'`
              )[0].n
            )
          await heldDispatch(chat, 'conversation.created')
          if (slow) {
            await fakeAi.waitForHeldAnswer(key)
            await pollFor(
              'saved transfer notice',
              async () => (await messagesOf(chat)).find((m) => m.content.includes(handoffText)),
              { timeoutMs: 30000 }
            )
            expect((await records()).map((r) => r.status)).toEqual(['handed_off'])
            expect(await count()).toBe(0)
          } else if (first) await heldDispatch(chat, 'assistant.handed_off')
          await fakeAi.clear(marker)
          await fakeAi.script(first ? { marker, reply: answer } : { marker, status: 400 })
          await deploy(true)
          await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
          const waiting = await waitForRun(chat, id, 'waiting')
          expect(waiting.cursor.waitKind).toBe('assistant')
          expect(typeof waiting.cursor.manualThroughEvent).toBe('string')
          const through = BigInt(String(waiting.cursor.manualThroughEvent))
          if (first)
            await pollFor(
              'new answer',
              async () => (await messagesOf(chat)).find((m) => m.content === answer),
              { timeoutMs: 30000 }
            )
          if (slow) {
            expect(await count()).toBe(0)
            await fakeAi.releaseAnswer(key)
          }
          // For the slow transfer the decision predates the manual check, but
          // the outbox event is newer. A cutoff on the event alone misses it.
          const prior = await heldDispatch(chat, 'assistant.handed_off')
          const [job] =
            await sql`SELECT payload->'event' AS event FROM job_queue WHERE job_id=${prior.job_id}`
          expect
            .soft(job.event)
            .toHaveProperty('handoffRunId', first ? null : fromUuid('workflow_run', waiting.id))
          expect(job.event.data).not.toHaveProperty('handoffRunId')
          if (!first || slow) expect(BigInt(prior.sequence)).toBeGreaterThan(through)
          expect(await count()).toBe(1)
          const sessions = (await records()).map((r) => r.status)
          if (first) expect(sessions).toEqual(['handed_off', 'active'])
          await app.crash()
          await app.start(request)
          await dispatched(prior.job_id)
          const state = await runsFor(chat, id)
          const bg = (await runsFor(chat, logId)).map((r) => r.state)
          const priority = (await conversationRow(chat)).priority

          expect.soft(bg).toEqual(['done'])
          expect.soft(priority).toBe(first ? 'none' : 'urgent')
          expect.soft(state).toMatchObject([{ id: waiting.id, state: first ? 'waiting' : 'done' }])
          if (first && state[0]?.state === 'waiting') {
            await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
            await waitForRun(chat, id, 'done')
            expect((await conversationRow(chat)).priority).toBe('low')
          }
        })
      } finally {
        if (slow) await fakeAi.releaseAnswer(key).catch(() => {})
        await app.start(request)
        await Promise.all([fakeAi.clear(marker), fakeAi.clear(classifier), fakeAi.clear(key)])
        await setDetect(depth.aiDetect)
        await deploy(false)
        await admin.dispose()
      }
    }
  )
}

// Both AI questions belong to one run. A handoff that already selected
// the second question must not then answer it when dispatch arrives late.
// A first turn that only now asks for a teammate takes the chat from AI, so
// it does end the second question, answered or not.
for (const order of [
  'handoff first',
  'timeout first',
  'late first answer',
  'late first answer after the second',
] as const) {
  const timeoutFirst = order === 'timeout first'
  const late = order.startsWith('late')
  const answered = order.endsWith('second')
  test(
    'two manual AI questions with ' + order,
    async ({ request, page, marker, playwright, newTeammate }) => {
      test.setTimeout(150_000)
      await app.start(request, { pauseDispatch: true })
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const deploy = (enabled: boolean) =>
        fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled, respond: enabled })
      const answer = 'You can download this receipt on the Billing page.'
      // Each step's instructions reach only its own AI turn.
      const ask = 'payment-' + marker
      const receipt = 'receipt-' + marker
      const check: WorkflowSpec = {
        name: 'Check the payment and receipt',
        live: true,
        class: 'customer_facing',
        triggerType: 'conversation.csat_submitted',
        graph: {
          nodes: [
            { id: 'start', type: 'trigger' },
            { id: 'ask', type: 'let_assistant_answer', instructions: 'Check the payment ' + ask },
            { id: 'resolved', type: 'action', action: { type: 'set_priority', priority: 'low' } },
            {
              id: 'receipt',
              type: 'let_assistant_answer',
              instructions: 'Find the receipt ' + receipt,
            },
            { id: 'closed', type: 'action', action: { type: 'set_priority', priority: 'low' } },
            { id: 'human', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          ],
          edges: [
            { from: 'start', to: 'ask' },
            { from: 'ask', to: 'resolved' },
            { from: 'ask', to: 'receipt', branch: 'escalated' },
            { from: 'receipt', to: 'closed' },
            { from: 'receipt', to: 'human', branch: 'escalated' },
          ],
        },
      }
      try {
        await deploy(false)
        await withWorkflows([check, transferLog()], async ([id, logId]) => {
          const chat = await widgetStartConversation(
            page,
            'Can you check a payment on my card? ' + marker
          )
          await heldDispatch(chat, 'conversation.created')
          if (late) {
            // The second question is waiting before the first turn answers.
            await scriptAssistantOutcome(ask, 'explicit_request', { holdAnswer: true })
            await fakeAi.script({ marker: receipt, reply: answer, holdAnswer: true })
          } else {
            await fakeAi.script({ marker: ask, status: 400 })
            await fakeAi.script({ marker: receipt, reply: answer })
          }
          await fakeAi.script({ marker: classify, json: { results: [] } })
          await deploy(true)
          await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
          const first = await waitForRun(chat, id, 'waiting')
          expect(first.cursor.waitKind).toBe('assistant')
          if (late) await fakeAi.waitForHeldAnswer(ask)
          const early = late ? null : await heldDispatch(chat, 'assistant.handed_off')
          const restart = async () => {
            await app.crash()
            await app.start(request)
          }
          if (timeoutFirst || late) {
            const expiry = Date.parse(String(first.cursor.expiresAt))
            await runSweep(request, 'workflow-sweep', { asOf: new Date(expiry + 500) })
          } else await restart()
          if (!late)
            await pollFor(
              'AI to answer the second question',
              async () => (await messagesOf(chat)).find((m) => m.content === answer),
              { timeoutMs: 33000 }
            )
          const second = await pollFor('the second AI wait', async () =>
            (await runsFor(chat, id)).find(
              (r) =>
                r.state === 'waiting' &&
                Number(r.cursor.waitSeq) === Number(first.cursor.waitSeq) + 1
            )
          )
          expect(second.id).toBe(first.id)
          expect(second.cursor.waitKind).toBe('assistant')
          const reply = async () => (await messagesOf(chat)).find((m) => m.content === answer)
          if (late) {
            await fakeAi.waitForHeldAnswer(receipt)
            if (answered) {
              await fakeAi.releaseAnswer(receipt)
              await pollFor('the second answer', reply, { timeoutMs: 33000 })
            }
            await fakeAi.releaseAnswer(ask)
          }
          const job = early ?? (await heldDispatch(chat, 'assistant.handed_off'))
          if (timeoutFirst)
            expect((await heldDispatch(chat, 'assistant.handed_off')).job_id).toBe(job.job_id)
          if (late && !answered) await fakeAi.releaseAnswer(receipt)
          if (timeoutFirst || late) await restart()
          await dispatched(job.job_id)
          expect((await runsFor(chat, logId)).map((r) => r.state)).toEqual(['done'])
          if (late) expect.soft(Boolean(await reply())).toBe(answered)
          expect.soft((await conversationRow(chat)).priority).toBe(late ? 'urgent' : 'none')
          const state = await runsFor(chat, id)
          expect.soft(state).toMatchObject([{ id: first.id, state: late ? 'done' : 'waiting' }])
          if (state[0]?.state === 'waiting') {
            await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
            await waitForRun(chat, id, 'done')
            expect((await conversationRow(chat)).priority).toBe('low')
          }
        })
      } finally {
        await app.start(request)
        await Promise.all([ask, receipt, classify].map((key) => fakeAi.clear(key)))
        await deploy(false)
        await admin.dispose()
      }
    }
  )
}
