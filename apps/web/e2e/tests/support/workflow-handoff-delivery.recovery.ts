/** Compare the public handoff with the dispatch event and target team.
 * A local classifier's pending reply lets us stop the worker at a real boundary. */
import { fromUuid, toUuid, type ConversationId } from '@quackback/ids'
import {
  conversationRow,
  messagesOf,
  runEventKinds,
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

function billingWorkflow(
  marker: string,
  billing: string,
  teamId: string,
  email?: string,
  key = 'issue_type'
): WorkflowSpec {
  return {
    name: 'Route refunds ' + marker,
    class: 'background',
    live: true,
    triggerType: 'assistant.handed_off',
    ...(email
      ? { triggerSettings: { audience: { field: 'person.email', op: 'eq', value: email } } }
      : {}),
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        {
          id: 'category',
          type: 'branch',
          branches: [
            {
              key: 'billing',
              condition: { field: `conversation.attr.${key}`, op: 'eq', value: billing },
            },
            { key: 'other', condition: {}, otherwise: true },
          ],
        },
        { id: 'review', type: 'action', action: { type: 'set_priority', priority: 'low' } },
        { id: 'send', type: 'action', action: { type: 'assign_team', teamId } },
      ],
      edges: [
        { from: 'start', to: 'category' },
        { from: 'category', branch: 'billing', to: 'send' },
        { from: 'category', branch: 'other', to: 'review' },
      ],
    },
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

// The teammate saves first, but the classifier can read the old value
// before that write commits. Hold the row until both writers arrive.
async function saveChoiceFirst<T>(
  chat: string,
  edit: () => Promise<T>,
  releaseClassifier: () => Promise<unknown>
): Promise<T> {
  const db = supportDb()
  const { pending } = await db.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='45s'`
    const [lock] = await tx`SELECT pg_backend_pid() AS pid FROM conversations
      WHERE id=${toUuid(chat as ConversationId)} FOR UPDATE`
    const writers = (count: number) =>
      pollFor(
        count + ' attribute writers behind the conversation lock',
        async () => {
          // A second writer may queue behind the first one.
          const rows = await db`WITH RECURSIVE waiting(pid) AS (
            SELECT ${lock.pid}::integer UNION
            SELECT a.pid FROM pg_stat_activity a
            JOIN waiting w ON w.pid = ANY(pg_blocking_pids(a.pid))
            WHERE a.datname=current_database() AND a.wait_event_type='Lock'
              AND EXISTS (SELECT FROM pg_locks WHERE pid=a.pid AND relation='conversations'::regclass
                AND mode IN ('RowShareLock','RowExclusiveLock'))
          ) SELECT pid FROM waiting WHERE pid<>${lock.pid}`
          return rows.length === count ? rows : null
        },
        { timeoutMs: 15000 }
      )
    const pending = edit().then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error })
    )
    const [teammate] = await writers(1)
    await releaseClassifier()
    const both = await writers(2)
    expect(both.map((row) => row.pid)).toContain(teammate.pid)
    return { pending }
  })
  const result = await pending
  if (!result.ok) throw result.error
  return result.value
}

// The classifier owns the chat through its note and close. Queue the
// teammate on that same row before letting the classification commit.
async function editAfterClassification<T>(
  chat: string,
  edit: () => Promise<T>,
  releaseClassifier: () => Promise<unknown>
): Promise<T> {
  const sql = supportDb()
  const uuid = toUuid(chat as ConversationId)
  const { pending } = await sql.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='55s'`
    await tx`LOCK TABLE conversation_messages IN SHARE MODE`
    const [gate] = await tx`SELECT pg_backend_pid() AS pid`
    await releaseClassifier()
    const classifier = await pollFor(
      'the classifier to reach the note insert',
      async () => {
        const [worker] = await sql`SELECT pid FROM pg_locks
          WHERE relation='conversation_messages'::regclass AND mode='RowExclusiveLock'
          AND NOT granted AND ${gate.pid}=ANY(pg_blocking_pids(pid))`
        return worker
      },
      { timeoutMs: 24000 }
    )
    const pending = edit().then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error })
    )
    await pollFor(
      'the teammate edit to wait behind classification on the conversation row',
      async () => {
        const [writer] = await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND wait_event_type='Lock' AND ${classifier.pid}=ANY(pg_blocking_pids(pid))
          AND EXISTS (SELECT FROM pg_locks WHERE pid=pg_stat_activity.pid
            AND relation='conversations'::regclass
            AND mode IN ('RowShareLock','RowExclusiveLock'))`
        return writer
      },
      { timeoutMs: 15000 }
    )
    const [held] = await sql`SELECT status, custom_attributes->'spam' AS spam,
      (SELECT count(*)::int FROM events WHERE entity_id=${chat} AND
        (type IN ('conversation.status_changed','assistant.handed_off')
          OR (type='conversation.attribute_changed' AND payload->>'key'='spam'))) AS events,
      (SELECT count(*)::int FROM conversation_messages WHERE conversation_id=${uuid}
        AND is_internal AND content LIKE 'Quackback AI classified this conversation:%') AS notes
      FROM conversations WHERE id=${uuid}`
    expect(held).toEqual({ status: 'open', spam: null, events: 0, notes: 0 })
    return { pending }
  })
  const result = await pending
  if (!result.ok) throw result.error
  return result.value
}

// Matching a teammate's selection does not mean AI made that selection.
// Only an AI write should leave a classification note or auto-close spam.
for (const [queued, at, model, edit, spam] of [
  [false, 'no restart', false, 'corrected', true],
  [true, 'no restart', false, 'corrected', true],
  [false, 'no restart', false, 'cleared', true],
  [true, 'no restart', false, 'cleared', true],
  [false, 'no restart', false, 'reselected', true],
  [true, 'no restart', false, 'reselected', true],
  [false, 'no restart', false, 'before', true],
  [true, 'no restart', false, 'before', true],
  [false, 'no restart', false, 'during', true],
  [true, 'no restart', false, 'during', true],
  [false, 'no restart', false, 'different', true],
  [true, 'no restart', false, 'different', true],
  [false, 'after classification commit', false, undefined, true],
  [true, 'after classification commit', false, undefined, true],
  [false, 'no restart', false, undefined, true],
  [true, 'no restart', false, undefined, true],
  [false, 'no restart', false, 'before'],
  [true, 'no restart', false, 'before'],
  [false, 'no restart', false, 'during'],
  [true, 'no restart', false, 'during'],
  [false, 'no restart'],
  [false, 'during classification', false, 'unset before', true],
  [true, 'during classification', false, 'unset before', true],
  [false, 'during classification', false, 'unset during', true],
  [true, 'during classification', false, 'unset during', true],
  [false, 'during classification', false, 'unset blocked', true],
  [true, 'during classification', false, 'unset blocked', true],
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
    (spam
      ? 'a handoff credits only an AI spam write ' + (edit ?? 'alone') + ' ('
      : edit
        ? 'a handoff keeps a teammate choice ' + edit + ' classification ('
        : 'a visible handoff reaches Billing (') +
      (queued ? 'queued' : 'direct') +
      ', ' +
      (model ? 'model' : 'provider failure') +
      ', ' +
      at +
      ')',
    async ({ playwright, marker, request, newTeammate }) => {
      const sql = supportDb()
      const afterAi = edit === 'corrected' || edit === 'reselected' || edit === 'cleared'
      await app.start(request, {
        pauseDispatch: at === 'after dispatch',
        gateMessageWrites: at === 'after classification commit',
      })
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
      const key = spam ? 'spam' : 'issue_type'
      const def = attributes.find((d) => d.key === key)!
      // Only the handoff classifies keys not referenced by the live workflow.
      // The first message can also start a live recheck for issue type.
      const fullCheck = 'Attribute "urgency"'
      const extra = attributes.find((d) => d.key === 'urgency')!
      const prediction = def.options!.find((o) => o.label === (spam ? 'Spam' : 'Billing'))!.id
      const readCloseSpam = () =>
        fnOk<{ enabled: boolean }>(admin, 'fetchWorkflowCloseSpamFn', undefined, { method: 'GET' })
      const previous = spam ? await readCloseSpam() : null
      const result = {
        results: [
          {
            key,
            optionId: prediction,
            reasoning: spam ? 'Unsolicited offer' : 'Duplicate charge on a refund',
          },
        ],
      }
      const clear = async () =>
        Promise.all([fakeAi.clear(marker), fakeAi.clear(classify), fakeAi.clear(fullCheck)])
      await clear()
      try {
        if (spam) {
          try {
            await fnOk(admin, 'updateWorkflowCloseSpamFn', { enabled: true })
          } catch (error) {
            // A reset can lose the response after the setting was saved.
            if (!String(error).includes('ECONNRESET') || (await readCloseSpam()).enabled !== true)
              throw error
          }
        }
        await fnOk(admin, 'updateConversationAttributeFn', { id: def.id, aiDetect: true })
        await fnOk(admin, 'updateConversationAttributeFn', { id: extra.id, aiDetect: true })
        await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
        await fnOk(admin, 'updateConversationRoutingFn', {
          enabled: true,
          strategy: 'auto_assign_active',
        })
        const workflow = billingWorkflow(marker, prediction, team.id, customer.email, key)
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
          const transcript = () =>
            fnOk<{
              status: string
              messages: { content: string; systemEvent: { kind: string } | null }[]
            }>(visitor, 'listConversationMessagesFn', { conversationId: chat }, { method: 'GET' })
          await fakeAi.waitForHeldAnswer(fullCheck)

          const before = await observed(chat, id, team.id)
          const visible = await transcript()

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
          expect(visible.messages.filter((m) => m.content === handoffText)).toHaveLength(1)
          const issue = async () => {
            const [row] =
              await sql`SELECT custom_attributes->${key}::text->>'v' AS value FROM conversations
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
          const chosen =
            !edit || edit === 'cleared'
              ? null
              : spam && edit !== 'different' && edit !== 'corrected'
                ? prediction
                : def.options!.find((o) => o.id !== prediction)!.id
          const unset =
            edit === 'unset before' || edit === 'unset during' || edit === 'unset blocked'
          const spamChanges =
            () => sql`SELECT j.payload#>>'{event,data,source}' AS writer FROM job_queue j
                WHERE j.queue='workflow-dispatch' AND j.status='succeeded'
                  AND j.payload#>>'{event,type}'='conversation.attribute_changed' AND j.payload#>>'{event,data,key}'='spam'
                  AND j.payload#>>'{event,data,conversationId}'=${chat}`
          const chooseSpam = (value: string | null) =>
            fnOk(admin, 'setConversationAttributeValueFn', { conversationId: chat, key, value })
          const busy = at === 'with another event in flight'
          let priorityEvent: Awaited<ReturnType<typeof crashDuringEvent>> | undefined
          if (at === 'after classification commit') {
            await sql.begin(async (tx) => {
              await tx`SET LOCAL idle_in_transaction_session_timeout='45s'`
              const [gate] =
                await tx`SELECT pg_backend_pid() AS pid, pg_advisory_xact_lock(2420, 1)`
              await fakeAi.releaseAnswer(fullCheck)
              await pollFor(
                'the committed spam close before its callbacks',
                async () => {
                  const [row] = await sql`SELECT 1 FROM conversations
                    WHERE id=${toUuid(chat as ConversationId)} AND status='closed'
                    AND custom_attributes#>>'{spam,src}'='ai'
                    AND EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
                      AND ${gate.pid}=ANY(pg_blocking_pids(pid))
                      AND wait_event='advisory')`
                  return row
                },
                { timeoutMs: 25000 }
              )
              expect((await observed(chat, id, team.id)).events).toBe(0)
              await app.crash()
            })
          } else if (at === 'during classification' || busy) {
            if (unset) {
              // Seed a real selection before the retry reads the chat. Settle
              // its events before stopping the app so we isolate the AI write.
              await chooseSpam(prediction)
              expect(await issue()).toBe(prediction)
              if (edit === 'unset before') {
                await chooseSpam(null)
                expect(await issue()).toBeNull()
              }
              const expected = edit === 'unset before' ? 2 : 1
              await pollFor(
                'manual choices through the workflow worker before the restart',
                async () => ((await spamChanges()).length === expected ? true : null),
                { timeoutMs: 32000 }
              )
            }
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
            await fakeAi.script({
              marker: fullCheck,
              alsoContains: marker,
              times: 1,
              holdClassification: unset,
              json: unset
                ? { results: [{ key, optionId: null, reasoning: 'No clear indication' }] }
                : result,
            })
          } else {
            const release = () => fakeAi.releaseAnswer(fullCheck)
            if (edit) {
              const select = () =>
                fnOk<{ customAttributes: Record<string, { src: string; v: string }> }>(
                  admin,
                  'setConversationAttributeValueFn',
                  {
                    conversationId: chat,
                    key,
                    value: chosen,
                  }
                )
              const saved = afterAi
                ? await editAfterClassification(chat, select, release)
                : edit === 'during'
                  ? await saveChoiceFirst(chat, select, release)
                  : await select()
              if (edit === 'cleared') expect(saved.customAttributes[key]).toBeUndefined()
              else
                expect(saved.customAttributes[key]).toMatchObject({
                  src: 'teammate',
                  v: chosen,
                })
            }
            if (!afterAi && edit !== 'during') await release()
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
            if (unset) {
              await fakeAi.waitForHeldAnswer(fullCheck)
              try {
                if (edit === 'unset during') {
                  expect(await issue()).toBe(prediction)
                  await chooseSpam(null)
                  expect(await issue()).toBeNull()
                }
              } finally {
                await fakeAi.releaseAnswer(fullCheck)
              }
            }
          }
          // A stopped turn can need attention once the provider has started.
          // Recover the handoff without calling the provider again.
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
          const customerView = await transcript()

          expect(customerView.messages.filter((m) => m.content === handoffText)).toHaveLength(1)
          expect
            .soft(await issue())
            .toBe(unset && edit !== 'unset blocked' ? null : edit ? chosen : prediction)
          if (spam) {
            const closed = afterAi || !edit
            expect(after).toMatchObject({
              handoffs: 1,
              states: ['handed_off'],
              open: !closed,
              events: 1,
              dispatch: ['succeeded'],
              outcomes: ['done'],
            })
            expect(customerView.status).toBe(closed ? 'closed' : 'open')
            expect(
              customerView.messages.filter((m) => m.systemEvent?.kind === 'chat_ended')
            ).toHaveLength(closed ? 1 : 0)
            const edits = await sql`SELECT payload->>'source' AS writer, payload->>'value' AS value,
              payload#>>'{conversation,status}' AS status FROM events
              WHERE entity_id=${chat} AND type='conversation.attribute_changed' AND payload->>'key'='spam'
              ORDER BY id`
            const [row] =
              await sql`SELECT custom_attributes#>>'{spam,src}' AS writer, status, priority FROM conversations
              WHERE id=${toUuid(chat as ConversationId)}`
            const notes = await sql`SELECT content FROM conversation_messages
              WHERE conversation_id=${toUuid(chat as ConversationId)} AND is_internal
                AND content LIKE 'Quackback AI classified this conversation:%'`
            if (unset) {
              const held = edit === 'unset blocked'
              const writers = held ? ['teammate'] : ['teammate', 'teammate']
              const dispatched = await spamChanges()
              expect.soft(edits.map((e) => e.writer)).toEqual(writers)
              expect.soft(dispatched.map((e) => e.writer)).toEqual(writers)
              expect.soft(row).toMatchObject({ writer: held ? 'teammate' : null, status: 'open' })
              expect(notes).toHaveLength(0)
              return
            }
            const writer = edit === 'cleared' ? null : edit ? 'teammate' : 'ai'
            const writers = afterAi ? ['ai', 'teammate'] : [writer]
            expect.soft(edits.map((e) => e.writer)).toEqual(writers)
            expect.soft((await spamChanges()).map((e) => e.writer).sort()).toEqual(writers)
            expect.soft(row).toMatchObject({ writer, status: closed ? 'closed' : 'open' })
            expect(notes).toHaveLength(closed ? 1 : 0)
            if (closed) {
              expect(notes[0].content).toContain('→ Spam: Unsolicited offer')
              expect(customerView.messages.map((m) => m.content)).not.toContain(notes[0].content)
            }
            const changes = await sql`SELECT actor_type, payload->>'previousStatus' AS previous,
              payload->>'newStatus' AS status FROM events
              WHERE entity_id=${chat} AND type='conversation.status_changed'`
            expect(changes).toEqual(
              closed ? [{ actor_type: 'service', previous: 'open', status: 'closed' }] : []
            )
            if (afterAi) {
              expect(edits).toEqual([
                { writer: 'ai', value: prediction, status: 'open' },
                { writer: 'teammate', value: chosen, status: 'closed' },
              ])
              expect(after).toMatchObject({ owner: false, billing: false })
              const [run] = await runsFor(chat, id)
              const history = await runEventKinds(run.id)
              expect(history.filter((kind) => kind.startsWith('assignment_skipped:'))).toEqual(
                edit === 'reselected' ? ['assignment_skipped:closed'] : []
              )
              expect(row.priority).toBe(edit === 'reselected' ? 'none' : 'low')
            }
            return
          }
          if (chosen) {
            const edits = await sql`SELECT payload->>'source' AS writer FROM events
              WHERE entity_id=${chat} AND type='conversation.attribute_changed' AND payload->>'key'='issue_type'`
            expect.soft(edits).toEqual([{ writer: 'teammate' }])
            const [row] =
              await sql`SELECT custom_attributes#>>'{issue_type,src}' AS writer, priority
              FROM conversations WHERE id=${toUuid(chat as ConversationId)}`
            expect.soft(row).toMatchObject({ writer: 'teammate', priority: 'low' })
          }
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
            billing: !chosen,
          })
        })
      } finally {
        await clear()
        try {
          await app.start(request)
          if (previous) await fnOk(admin, 'updateWorkflowCloseSpamFn', previous)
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
            alsoContains: marker,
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

async function finishFirstEventScan(admin: Parameters<typeof adminWrite>[0], chat: string) {
  const sql = supportDb()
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
          alsoContains: marker,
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
          await finishFirstEventScan(admin, chat)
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
          alsoContains: marker,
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
          await fakeAi.script({
            marker: classify,
            alsoContains: marker,
            times: 1,
            json: { results: [] },
          })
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

// A live rule can defer the choice to the workflow worker. When the
// audience does not match, only the fallback can assign the chat.
for (const at of assignmentFaults) {
  test(
    'a handoff fallback after workflows records its assignment (' + at + ')',
    async ({ baseURL, playwright, request, marker, newTeammate }) => {
      test.setTimeout(185000)
      await app.start(request, { pauseDispatch: true })
      const sql = supportDb()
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
      const responder = await newTeammate({ roleKey: 'support_lead' })
      const visitor = await (await createCustomer(marker)).api(playwright)
      let hook: Awaited<ReturnType<typeof subscribe>> | undefined
      let online: Awaited<ReturnType<typeof goOnline>> | undefined
      const clear = () => Promise.all([fakeAi.clear(marker), fakeAi.clear(classify)])
      const rule: WorkflowSpec = {
        name: 'Refer a different visitor ' + marker,
        class: 'background',
        live: true,
        triggerType: 'assistant.handed_off',
        triggerSettings: {
          audience: { field: 'person.email', op: 'eq', value: 'somebody-else@example.test' },
        },
        graph: {
          nodes: [
            { id: 'start', type: 'trigger' },
            { id: 'low', type: 'action', action: { type: 'set_priority', priority: 'low' } },
          ],
          edges: [{ from: 'start', to: 'low' }],
        },
      }
      try {
        const subscription = await subscribe(api, marker, ['conversation.assigned'])
        hook = subscription
        await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
        await fnOk(admin, 'updateConversationRoutingFn', {
          enabled: true,
          strategy: 'auto_assign_active',
        })
        await clear()
        await scriptAssistantOutcome(marker, 'explicit_request')
        await fakeAi.script({ marker: classify, json: { results: [] } })
        await withWorkflows([rule], async ([id]) => {
          const { conversationId: chat } = await customerSays(
            visitor,
            'Please ask someone to look at the double payment. ' + marker
          )
          const receipt = async () => ({
            owned: (await conversationState(chat)).assignedAgent === responder.principalId,
            notices: (await assignmentNotices(chat)).length,
            events: (
              await sql`SELECT id FROM events WHERE entity_id=${chat} AND type='conversation.assigned'`
            ).length,
          })
          const empty = { owned: false, notices: 0, events: 0 }
          const complete = { owned: true, notices: 1, events: 1 }
          const job = await pollFor(
            'handoff awaiting workflow dispatch',
            async () =>
              (
                await sql`UPDATE job_queue
        SET run_at=now()+interval '1 hour'
        WHERE queue='workflow-dispatch' AND status='pending'
          AND payload#>>'{event,type}'='assistant.handed_off'
          AND payload#>>'{event,data,routeAfterWorkflows}'='true'
          AND payload#>>'{event,data,conversationId}'=${chat} RETURNING job_id`
              )[0],
            { timeoutMs: 25000 }
          )
          expect(await receipt()).toEqual(empty)
          await app.crash()
          await app.start(request)
          if (at.includes('event')) await finishFirstEventScan(admin, chat)
          online = await goOnline(responder)
          const release = () =>
            sql`UPDATE job_queue SET run_at=now() WHERE job_id=${job.job_id} AND status='pending' RETURNING job_id`
          const current = async () =>
            (await sql`SELECT status,attempts FROM job_queue WHERE job_id=${job.job_id}`)[0]
          const notice = at.includes('notice')
          const restart = at.startsWith('restart')
          if (at === 'uninterrupted') expect(await release()).toHaveLength(1)
          else {
            await sql.begin(async (tx) => {
              await tx`SET LOCAL idle_in_transaction_session_timeout='75s'`
              await tx`SET LOCAL lock_timeout='8s'`
              if (notice) await tx`LOCK TABLE conversation_messages IN SHARE MODE`
              else await tx`LOCK TABLE events IN SHARE MODE`
              const [gate] = await tx`SELECT pg_backend_pid() AS pid`
              expect(await release()).toHaveLength(1)
              const pattern = notice ? '%insert%conversation_messages%' : '%insert%events%'
              const waiting =
                () => sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND usename=current_user
              AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${pattern}`
              const writer = await pollFor(
                'assignment stalled after the workflow decline',
                async () => (await waiting())[0],
                { timeoutMs: 25000 }
              )
              expect(await waiting()).toHaveLength(1)
              const held = await receipt()
              expect.soft(held).toEqual(empty)
              if (restart) {
                await app.crash()
                online?.close()
              }
              const stopped =
                await sql`SELECT pg_cancel_backend(pid) AS cancelled FROM pg_stat_activity WHERE pid=${writer.pid}
               AND datname=current_database() AND usename=current_user AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${pattern}`
              if (!restart) expect(stopped).toMatchObject([{ cancelled: true }])
              await pollFor('the writer disconnected', async () =>
                (await waiting()).length ? null : true
              )
            })
            if (restart) {
              expect.soft(await receipt()).toEqual(empty)
              const stopped = await current()
              if (stopped.status === 'running') {
                const returned =
                  await sql`UPDATE job_queue SET status='pending',locked_until=null,locked_by=null,lease_token=null,
             run_at=now()+interval '1 hour' WHERE job_id=${job.job_id} AND status='running' RETURNING job_id`
                expect(returned).toHaveLength(1)
              }
              await app.start(request)
              online = await goOnline(responder)
              await release()
            }
          }
          const final = await pollFor(
            'handoff fallback acknowledged',
            async () => {
              const row = await current()
              return row.status === 'succeeded' ? row : undefined
            },
            { timeoutMs: 32000 }
          )
          expect(await runsFor(chat, id)).toHaveLength(0)
          const result = await receipt()
          expect.soft(final.attempts).toBe(at === 'uninterrupted' ? 1 : 2)
          expect.soft(result).toEqual(complete)
          if (result.events) {
            const deliveries = await deliveriesOf(marker, 'conversation.assigned', chat)
            expect(deliveries).toHaveLength(1)
            const [sent] = deliveries
            expectSigned(sent, subscription.secret)
            expect(JSON.parse(sent.body).data.assignedAgentPrincipalId).toBe(responder.principalId)
          }
          expect(
            await sql`SELECT id FROM events WHERE entity_id=${chat} AND type='assistant.handed_off'`
          ).toHaveLength(1)
          expect(
            (await systemNotices(chat)).filter((n) => n.kind === 'assistant_handoff')
          ).toHaveLength(1)
        })
      } finally {
        online?.close()
        try {
          await clear()
          await app.start(request)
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
          alsoContains: marker,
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
            alsoContains: marker,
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
          expect.soft(snap).toMatchObject({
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

// Hold the classifier, not a database transaction or the dispatch worker.
// Billing must receive the other transfers before the slow calls return.
for (const count of [2, 4]) {
  test(
    'Billing receives two more chats during ' + count + ' slow handoffs',
    async ({ playwright, marker, request, newTeammate }) => {
      test.setTimeout(140_000)
      await app.start(request)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const responder = await newTeammate({ roleKey: 'support_lead' })
      const keys = Array.from({ length: count + 2 }, (_, i) => marker + '-case' + i + 'q')
      const question = (key: string) => 'Could a person check this duplicate charge? ' + key
      // Only classification sees the transcript header. The assistant's
      // own completion also includes the order, but must answer in prose.
      const transcripts = keys.map((key) => 'Conversation transcript:\nCustomer: ' + question(key))
      const visitors = await Promise.all(
        keys.map(async (k) => (await createCustomer(k)).api(playwright))
      )
      const attrs = await fnOk<
        {
          id: string
          key: string
          aiDetect: boolean
          options: { id: string; label: string }[] | null
        }[]
      >(admin, 'listConversationAttributesFn', {}, { method: 'GET' })
      const def = attrs.find((a) => a.key === 'issue_type')!
      const team = await createTeam(marker, 'Billing ' + marker.slice(-9))
      const billing = def.options!.find((o) => o.label === 'Billing')!.id
      const result = {
        results: [{ key: 'issue_type', optionId: billing, reasoning: 'Charged twice' }],
      }
      const chats: string[] = []
      const clear = async () =>
        Promise.all([classify, ...keys, ...transcripts].map((k) => fakeAi.clear(k)))
      let online: Awaited<ReturnType<typeof goOnline>> | undefined
      await clear()
      try {
        await fnOk(admin, 'updateConversationAttributeFn', { id: def.id, aiDetect: true })
        await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
        await fnOk(admin, 'updateConversationRoutingFn', {
          enabled: true,
          strategy: 'auto_assign_active',
        })
        for (const k of keys)
          await scriptAssistantOutcome(k, 'explicit_request', { holdAnswer: true })
        // Opening classification must not consume the response intended for handoff.
        await fakeAi.script({ marker: classify, json: { results: [] } })
        for (const [i, key] of keys.entries()) {
          const first = await customerSays(visitors[i], question(key))
          chats.push(first.conversationId)
          await fakeAi.waitForHeldAnswer(key)
        }
        await withWorkflows([billingWorkflow(marker, billing, team.id)], async ([workflowId]) => {
          const held = transcripts.slice(0, count)
          const routed = async (ids: string[]) =>
            pollFor(
              'Billing to receive the transfers',
              async () => {
                const rows = await Promise.all(ids.map((id) => conversationState(id)))
                return rows.every((state) => state.assignedTeam === team.id) ? rows : null
              },
              { timeoutMs: 10_000 }
            )
          for (const [i, k] of transcripts.entries())
            await fakeAi.script({ marker: k, holdClassification: i < count, json: result })
          online = await goOnline(responder)
          await Promise.all(keys.slice(0, count).map((k) => fakeAi.releaseAnswer(k)))
          await Promise.all(held.map((k) => fakeAi.waitForHeldAnswer(k)))
          try {
            await Promise.all(keys.slice(count).map((k) => fakeAi.releaseAnswer(k)))
            await routed(chats.slice(count))
            for (const chat of chats.slice(0, count)) {
              expect(await observed(chat, workflowId, team.id)).toMatchObject({
                handoffs: 1,
                events: 0,
                billing: false,
                outcomes: [],
              })
            }
          } finally {
            await Promise.all(held.map((k) => fakeAi.releaseAnswer(k)))
          }
          await routed(chats)
          for (const [index, chat] of chats.entries()) {
            const replies = await supportDb()`SELECT content FROM conversation_messages
              WHERE conversation_id=${toUuid(chat as ConversationId)}
                AND sender_type='agent' AND NOT is_internal`
            expect(replies.map((row) => row.content)).toEqual([
              'A teammate will pick this up ' + keys[index],
            ])
            await pollFor(
              'one finished handoff workflow',
              async () => {
                const snapshot = await observed(chat, workflowId, team.id)
                return snapshot.dispatch[0] === 'succeeded' ? snapshot : null
              },
              { timeoutMs: 15_000 }
            )
            expect(await observed(chat, workflowId, team.id)).toMatchObject({
              handoffs: 1,
              events: 1,
              billing: true,
              outcomes: ['done'],
              dispatch: ['succeeded'],
            })
          }
        })
      } finally {
        online?.close()
        await clear()
        try {
          await fnOk(admin, 'updateConversationAttributeFn', { id: def.id, aiDetect: def.aiDetect })
        } finally {
          await Promise.all([admin.dispose(), ...visitors.map((c) => c.dispose())])
        }
      }
    }
  )
}
