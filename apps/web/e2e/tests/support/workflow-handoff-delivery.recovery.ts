/** Compare the public handoff with the dispatch event and target team.
 * A local classifier's pending reply lets us stop the worker at a real boundary. */
import { toUuid, type ConversationId } from '@quackback/ids'
import { runsFor, waitForRun, withWorkflows, type WorkflowSpec } from '../../support/automation'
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
import { adminWrite } from '../../support/widget-portal'
import {
  CLIENT_IP_HEADER,
  clientIpFor,
  deliveriesOf,
  expectSigned,
  subscribe,
  unsubscribe,
} from '../../support/webhooks'
import { createSupportApiKey } from '../../utils/db-helpers'
import { sink } from '../../support/webhook-sink-client'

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

const assignmentFaults = [
  'uninterrupted',
  'notice failure',
  'event failure',
  'restart before notice',
  'restart before event',
] as const
for (const at of assignmentFaults) {
  test(
    'a handoff assignment records its event and notice (' + at + ')',
    async ({ baseURL, playwright, request, marker, newTeammate }) => {
      const sql = supportDb()
      await app.start(request)
      const teammate = await newTeammate({ roleKey: 'admin' })
      const admin = await teammate.api(playwright)
      const api = await playwright.request.newContext({
        baseURL,
        extraHTTPHeaders: {
          authorization: 'Bearer ' + createSupportApiKey(teammate.email),
          [CLIENT_IP_HEADER]: clientIpFor(marker),
          connection: 'close',
        },
      })
      let hook: Awaited<ReturnType<typeof subscribe>> | undefined
      const notice = at.includes('notice')
      const restart = at.startsWith('restart')
      const responder = await newTeammate({ roleKey: 'support_lead' })
      const visitor = await (await createCustomer(marker)).api(playwright)
      let original: { id: string; aiDetect: boolean } | undefined
      const clear = async () => Promise.all([fakeAi.clear(marker), fakeAi.clear(classify)])
      let online: Awaited<ReturnType<typeof goOnline>> | undefined
      try {
        hook = await subscribe(api, marker, ['conversation.assigned'])
        const { id: hookId } = hook
        const attrs = await fnOk<{ id: string; key: string; aiDetect: boolean }[]>(
          admin,
          'listConversationAttributesFn',
          {},
          { method: 'GET' }
        )
        const def = attrs.find((d) => d.key === 'issue_type')!
        original = { id: def.id, aiDetect: def.aiDetect }
        await clear()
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
          'Could someone help with a duplicate payment? ' + marker
        )
        const events = async (kind: string) =>
          (await sql`SELECT event_id FROM events WHERE type=${kind} AND entity_id=${chat}`).length
        await fakeAi.waitForHeldAnswer(marker)
        expect((await conversationState(chat)).assignedAgent).toBeNull()
        await fakeAi.releaseAnswer(marker)
        await fakeAi.waitForHeldAnswer(classify)
        expect(
          (await systemNotices(chat)).filter((m) => m.kind === 'assistant_handoff')
        ).toHaveLength(1)
        // Reclaim the same job after each crash without waiting for its lease
        // to expire. Only this teammate is online when the claim is routed.
        await app.crash()
        await fakeAi.releaseAnswer(classify)
        const held =
          await sql`UPDATE job_queue SET status='pending', locked_until=null,locked_by=null,lease_token=null,
      run_at=now()+interval '1 hour' WHERE queue=${delivery} AND payload->>'conversationId'=${chat} AND status='running' RETURNING job_id`
        expect(held).toHaveLength(1)
        await app.start(request)
        if (!notice && at !== 'uninterrupted') {
          // Health can turn green before the worker's first UPDATE events.
          // Let it finish this note while the handoff is parked. Otherwise
          // our events lock can block startup before the assignment runs.
          const note = await adminWrite(admin, 'note', chat, 'Checking the duplicate payment.')
          await pollFor(
            'the restarted worker to dispatch the new note',
            async () => {
              const [sent] = await sql`SELECT j.id FROM events e JOIN job_queue j
              ON j.payload->>'eventId'=e.event_id
              WHERE e.type='message.note_created' AND e.entity_id=${chat}
                AND e.payload#>>'{message,id}'=${note.id}
                AND j.queue='event-dispatch' AND j.status='succeeded'`
              return sent
            },
            { timeoutMs: 20000 }
          )
        }
        online = await goOnline(responder)
        const id = held[0].job_id
        const release = () =>
          sql`UPDATE job_queue SET run_at=now() WHERE job_id=${id} AND status='pending'`
        const snapshot = async () => ({
          assigned: (await conversationState(chat)).assignedAgent === responder.principalId,
          notices: (await assignmentNotices(chat)).length,
          events: await events('conversation.assigned'),
        })
        expect((await conversationState(chat)).assignedAgent).toBeNull()
        expect(await snapshot()).toEqual({ assigned: false, notices: 0, events: 0 })

        const absent = { assigned: false, notices: 0, events: 0 }
        const finished = { assigned: true, notices: 1, events: 1 }
        // On older workers the assignment event was detached. Hold the
        // classifier so the only possible event writer is that assignment.
        await fakeAi.clear(classify)
        await fakeAi.script({
          marker: classify,
          times: 1,
          holdClassification: !notice && at !== 'uninterrupted',
          json: { results: [] },
        })
        if (at !== 'uninterrupted') {
          await sql.begin(async (tx) => {
            await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
            await tx`SET LOCAL lock_timeout='8s'`
            if (notice) await tx`LOCK TABLE conversation_messages IN SHARE MODE`
            else await tx`LOCK TABLE events IN SHARE MODE`
            const [lock] = await tx`SELECT pg_backend_pid() AS pid`
            await release()
            const pattern = notice ? '%insert%conversation_messages%' : '%insert%events%'
            const gate =
              () => sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND usename=current_user AND
           ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${pattern}`
            const writer = await pollFor(
              'assignment write behind the lock',
              async () => (await gate())[0],
              { timeoutMs: 20000 }
            )
            expect(await gate()).toHaveLength(1)
            const [job] = await sql`select status, attempts from job_queue where job_id=${id}`
            expect(job).toMatchObject({ status: 'running', attempts: 2 })
            expect.soft(await snapshot()).toEqual(absent)
            if (restart) {
              await app.crash()
              online?.close()
            }
            // Cancel just this test server's blocked statement. A dead
            // connection can disappear on its own after a restart.
            const cancelled = await sql`SELECT pg_cancel_backend(pid) as ok FROM pg_stat_activity
             WHERE datname=current_database() AND usename=current_user AND pid=${writer.pid}
             AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${pattern}`
            if (!restart || cancelled.length) expect(cancelled).toMatchObject([{ ok: true }])
            await pollFor('blocked query ended', async () => ((await gate()).length ? null : true))
          })
          await fakeAi.clear(classify)
          await fakeAi.script({ marker: classify, times: 1, json: { results: [] } })
          if (restart) {
            const [again] =
              await sql`UPDATE job_queue SET status='pending',locked_by=null,lease_token=null,
           locked_until=null,run_at=now()+interval '1 hour'
           WHERE job_id=${id} AND status='running' RETURNING attempts`
            expect(again.attempts).toEqual(2)
            await app.start(request)
            online = await goOnline(responder)
          } else {
            await pollFor(
              'the live handoff to retry or succeed',
              async () => {
                const [j] = await sql`select status, attempts from job_queue where job_id=${id}`
                return j.status !== 'running' || j.attempts > 2 ? j : null
              },
              { timeoutMs: 25000 }
            )
          }
        }
        await release()
        const receipt = await pollFor(
          'handoff acknowledged',
          async () =>
            (
              await sql`SELECT attempts FROM job_queue WHERE job_id=${id}
          AND status='succeeded' AND payload->>'dispatched'='true'`
            )[0],
          { timeoutMs: 32000 }
        )
        expect.soft(receipt.attempts).toBe(at === 'uninterrupted' ? 2 : 3)
        expect(await events('assistant.handed_off')).toBe(1)
        expect(
          (await systemNotices(chat)).filter((m) => m.kind === 'assistant_handoff')
        ).toHaveLength(1)
        const result = await snapshot()
        expect.soft(result).toEqual(finished)
        if (result.events) {
          const [sent] = await deliveriesOf(marker, 'conversation.assigned', chat)
          expectSigned(sent, hook.secret)
          expect(JSON.parse(sent.body).data).toMatchObject({
            previousAgentPrincipalId: null,
            assignedAgentPrincipalId: responder.principalId,
          })
          await pollFor(
            'assigned event acknowledged',
            async () =>
              (
                await sql`SELECT id FROM job_queue WHERE queue='events' AND status='succeeded' AND payload#>>'{config,webhookId}'=${hookId} AND payload#>>'{event,type}'='conversation.assigned'`
              )[0]
          )
        }
        // Shut down any remaining publisher before counting the final rows.
        online.close()
        await app.crash()
        expect(await snapshot()).toEqual(finished)
        expect(
          (await sink.deliveries(marker)).filter(
            (d) =>
              d.headers['x-quackback-event'] === 'conversation.assigned' && d.body.includes(chat)
          )
        ).toHaveLength(1)
      } finally {
        online?.close()
        try {
          await clear()
          await app.start(request)
          if (original) await fnOk(admin, 'updateConversationAttributeFn', original)
        } finally {
          try {
            await unsubscribe(api, hook)
          } finally {
            await Promise.all([api.dispose(), admin.dispose(), visitor.dispose()])
          }
        }
      }
    }
  )
}

// Exhaust the original job after a transfer is already visible. A final
// write rejection and a dead worker take different paths in the queue.
for (const mode of ['succeed on five', 'reject on five', 'stop on five'] as const) {
  test(
    'finish a handoff after four interruptions (' + mode + ')',
    async ({ baseURL, playwright, request, marker, newTeammate }) => {
      test.setTimeout(180000)
      const sql = supportDb()
      await app.start(request)
      const agent = await newTeammate({ roleKey: 'admin' })
      const admin = await agent.api(playwright)
      const api = await playwright.request.newContext({
        baseURL,
        extraHTTPHeaders: {
          authorization: 'Bearer ' + createSupportApiKey(agent.email),
          [CLIENT_IP_HEADER]: clientIpFor(marker),
          connection: 'close',
        },
      })
      const other = await newTeammate({ roleKey: 'support_lead' })
      const visitor = await (await createCustomer(marker)).api(playwright)
      let hook: Awaited<ReturnType<typeof subscribe>> | undefined
      let online: Awaited<ReturnType<typeof goOnline>> | undefined
      let attr: { id: string; aiDetect: boolean } | undefined
      const clear = () => Promise.all([fakeAi.clear(marker), fakeAi.clear(classify)])
      try {
        await clear()
        const subscription = await subscribe(api, marker, [
          'assistant.handed_off',
          'conversation.assigned',
        ])
        hook = subscription
        const attrs = await fnOk<{ key: string; id: string; aiDetect: boolean }[]>(
          admin,
          'listConversationAttributesFn',
          {},
          { method: 'GET' }
        )
        const def = attrs.find((d) => d.key === 'issue_type')!
        attr = { id: def.id, aiDetect: def.aiDetect }
        await fnOk(admin, 'updateConversationAttributeFn', { id: def.id, aiDetect: true })
        await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
        await fnOk(admin, 'updateConversationRoutingFn', {
          enabled: true,
          strategy: 'auto_assign_active',
        })
        await scriptAssistantOutcome(marker, 'explicit_request')
        await fakeAi.script({
          marker: classify,
          times: 1,
          holdClassification: true,
          json: { results: [] },
        })
        const triage: WorkflowSpec = {
          name: 'Escalate duplicate charges ' + marker,
          triggerType: 'conversation.created',
          class: 'customer_facing',
          live: true,
          graph: {
            nodes: [
              { id: 'start', type: 'trigger' },
              { id: 'answer', type: 'let_assistant_answer' },
              {
                id: 'escalate',
                type: 'action',
                action: { type: 'set_priority', priority: 'high' },
              },
              { id: 'resolved', type: 'action', action: { type: 'set_priority', priority: 'low' } },
            ],
            edges: [
              { from: 'start', to: 'answer' },
              { from: 'answer', branch: 'escalated', to: 'escalate' },
              { from: 'answer', to: 'resolved' },
            ],
          },
        }
        await withWorkflows([triage], async ([id]) => {
          const { conversationId: chat } = await customerSays(
            visitor,
            'Can a person check this charge for me? ' + marker
          )
          await fakeAi.waitForHeldAnswer(classify)
          const first = await waitForRun(chat, id, 'waiting')
          expect(first.cursor.waitKind).toBe('assistant')
          expect(
            (await systemNotices(chat)).filter((m) => m.kind === 'assistant_handoff')
          ).toHaveLength(1)
          await app.crash()
          await fakeAi.releaseAnswer(classify)
          const [held] =
            await sql`UPDATE job_queue SET status='pending',locked_until=null,locked_by=null,lease_token=null,
        run_at=now()+interval '1 hour' WHERE queue=${delivery} AND payload->>'conversationId'=${chat}
        AND status='running' RETURNING job_id,attempts,max_attempts`
          expect(held).toMatchObject({ attempts: 1, max_attempts: 5 })
          const job = held.job_id
          const wake = () =>
            sql`UPDATE job_queue SET run_at=now() WHERE job_id=${job} AND status='pending'`
          const current = async () =>
            (
              await sql`SELECT attempts,status,payload->>'dispatched' AS recorded FROM job_queue WHERE job_id=${job}`
            )[0]
          await fakeAi.clear(classify)
          await fakeAi.script({
            marker: classify,
            holdClassification: mode === 'stop on five',
            json: { results: [] },
          })
          await app.start(request)
          online = await goOnline(other)
          await sql.begin(async (tx) => {
            await tx`SET LOCAL idle_in_transaction_session_timeout='90s'`
            await tx`SET LOCAL lock_timeout='8s'`
            await tx`LOCK TABLE conversation_messages IN SHARE MODE`
            const [gate] = await tx`SELECT pg_backend_pid() AS pid`
            const goal = mode === 'reject on five' ? 5 : 4
            for (let times = 2; times <= goal; times++) {
              await wake()
              const writer = await pollFor(
                'assignment attempt ' + times,
                async () =>
                  (
                    await sql`SELECT pid FROM pg_stat_activity
           WHERE datname=current_database() AND usename=current_user AND ${gate.pid}=ANY(pg_blocking_pids(pid))
           AND query ILIKE '%insert%conversation_messages%'`
                  )[0],
                { timeoutMs: 21000 }
              )
              expect(await current()).toMatchObject({ status: 'running', attempts: times })
              const [cancelled] =
                await sql`SELECT pg_cancel_backend(pid) AS ok FROM pg_stat_activity
           WHERE pid=${writer.pid} AND datname=current_database() AND usename=current_user AND ${gate.pid}=ANY(pg_blocking_pids(pid))
           AND query ILIKE '%insert%conversation_messages%'`
              expect(cancelled?.ok).toBe(true)
              if (times < 5) {
                await pollFor(
                  'assignment rollback ' + times,
                  async () => {
                    const r = await current()
                    return r.status === 'pending' || r.attempts > times ? r : null
                  },
                  { timeoutMs: 15500 }
                )
              }
            }
          })
          await wake()
          if (mode === 'stop on five') {
            await fakeAi.waitForHeldAnswer(classify)
            expect(await current()).toMatchObject({ status: 'running', attempts: 5 })
            await app.crash()
            online.close()
            await fakeAi.releaseAnswer(classify)
            await fakeAi.clear(classify)
            await fakeAi.script({ marker: classify, json: { results: [] } })
            await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute' WHERE job_id=${job} AND status='running'`
            await app.start(request)
          }
          const end = await pollFor(
            'final decision',
            async () => {
              const r = await current()
              return ['succeeded', 'failed'].includes(r.status) ? r : null
            },
            { timeoutMs: 30000 }
          )
          // A completed retry and a dead worker both return to the same
          // maintenance pass. A second pass must never repeat the handoff.
          for (let i = 0; i < 2; i++) {
            expect(await runSweep(request, 'workflow-sweep')).toMatchObject({
              ok: true,
              job: 'workflow-sweep',
            })
          }
          const actual = await conversationState(chat)
          const seen = await sql`SELECT type FROM events WHERE entity_id=${chat}
       AND type IN ('assistant.handed_off','conversation.assigned')`
          const notices = await systemNotices(chat)
          const snap = {
            mode,
            ...(await current()),
            assigned: !!actual.assignedAgent,
            assignedEvents: seen.filter((r) => r.type === 'conversation.assigned').length,
            assignedNotes: (await assignmentNotices(chat)).length,
            transferEvents: seen.filter((r) => r.type === 'assistant.handed_off').length,
            transfers: notices.filter((n) => n.kind === 'assistant_handoff').length,
          }
          expect(end.status).toBe(mode === 'succeed on five' ? 'succeeded' : 'failed')
          const routed = mode !== 'reject on five'
          expect
            .soft(snap)
            .toMatchObject({
              assigned: routed,
              assignedEvents: routed ? 1 : 0,
              assignedNotes: routed ? 1 : 0,
              transfers: 1,
              transferEvents: 1,
              attempts: 5,
              recorded: 'true',
            })
          if (snap.transferEvents) {
            const sent = await deliveriesOf(marker, 'assistant.handed_off', chat)
            expect(sent).toHaveLength(1)
            expectSigned(sent[0], subscription.secret)
            await waitForRun(chat, id, 'done')
          }
          expect.soft(await runsFor(chat, id)).toMatchObject([{ state: 'done' }])
          const [chatRow] =
            await sql`SELECT priority FROM conversations WHERE id=${toUuid(chat as ConversationId)}`
          expect(chatRow.priority).toBe('high')
        })
      } finally {
        online?.close()
        try {
          await clear()
          await app.start(request)
          if (attr) await fnOk(admin, 'updateConversationAttributeFn', attr)
        } finally {
          try {
            await unsubscribe(api, hook)
          } finally {
            await Promise.all([api.dispose(), admin.dispose(), visitor.dispose()])
          }
        }
      }
    }
  )
}
