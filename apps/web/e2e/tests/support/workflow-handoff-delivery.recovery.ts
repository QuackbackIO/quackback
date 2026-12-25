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
              AND (ltrim(a.query) ILIKE 'update%conversations%set%custom_attributes%'
                OR ltrim(a.query) ILIKE 'select%custom_attributes%from%conversations%for %update%')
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

// Hold the classification note after the AI choice has committed. Save
// a teammate's edit before releasing the worker to consider auto-close.
async function editAfterClassification<T>(
  chat: string,
  prediction: string,
  edit: () => Promise<T>,
  releaseClassifier: () => Promise<unknown>
): Promise<T> {
  const sql = supportDb()
  const read = async () =>
    (
      await sql`SELECT status, custom_attributes->'spam' AS spam
    FROM conversations WHERE id=${toUuid(chat as ConversationId)}`
    )[0]
  const { saved } = await sql.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='55s'`
    await tx`LOCK TABLE conversation_messages IN SHARE MODE`
    const [gate] = await tx`SELECT pg_backend_pid() AS pid`
    await releaseClassifier()
    await pollFor(
      'classification note after saving Spam',
      async () => {
        const row = await read()
        if (row.spam?.v !== prediction || row.spam.src !== 'ai') return null
        return (
          (
            await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
        AND ${gate.pid} = ANY(pg_blocking_pids(pid))
        AND query ILIKE '%insert into%conversation_messages%'`
          )[0] ?? null
        )
      },
      { timeoutMs: 24000 }
    )
    const saved = await edit()
    expect((await read()).status).toBe('open')
    return { saved }
  })
  return saved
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
      const key = spam ? 'spam' : 'issue_type'
      const def = attributes.find((d) => d.key === key)!
      // Only the handoff classifies keys not referenced by the live workflow.
      // The first message can also start a live recheck for issue type.
      const fullCheck = 'Attribute "urgency"'
      const extra = attributes.find((d) => d.key === 'urgency')!
      const prediction = def.options!.find((o) => o.label === (spam ? 'Spam' : 'Billing'))!.id
      const previous = spam
        ? await fnOk<{ enabled: boolean }>(admin, 'fetchWorkflowCloseSpamFn', undefined, {
            method: 'GET',
          })
        : null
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
        if (spam) await fnOk(admin, 'updateWorkflowCloseSpamFn', { enabled: true })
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
                    condition: { field: `conversation.attr.${key}`, op: 'eq', value: prediction },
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
          const afterAi = edit === 'corrected' || edit === 'reselected' || edit === 'cleared'
          const chosen =
            !edit || edit === 'cleared'
              ? null
              : spam && edit !== 'different' && edit !== 'corrected'
                ? prediction
                : def.options!.find((o) => o.id !== prediction)!.id
          const unset =
            edit === 'unset before' || edit === 'unset during' || edit === 'unset blocked'
          const chooseSpam = (value: string | null) =>
            fnOk(admin, 'setConversationAttributeValueFn', { conversationId: chat, key, value })
          if (at === 'during classification') {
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
                'manual choices dispatched before the restart',
                async () => {
                  const edits =
                    await sql`SELECT e.id FROM events e JOIN job_queue j ON j.payload->>'eventId'=e.event_id
                  WHERE e.entity_id=${chat} AND e.type='conversation.attribute_changed' AND e.payload->>'key'='spam'
                  AND e.payload->>'source'='teammate' AND j.status='succeeded' AND j.queue='event-dispatch'`
                  return edits.length === expected ? true : null
                },
                { timeoutMs: 32000 }
              )
            }
            await app.crash()

            await fakeAi.waitForHeldAnswer(fullCheck)
            expect(await observed(chat, id, team.id)).toMatchObject(initial)
            await fakeAi.releaseAnswer(fullCheck)
            // The held call was consumed by the stopped server. Only the
            // recovery job can classify this thread before the branch runs.
            await fakeAi.script({
              marker: fullCheck,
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
                ? await editAfterClassification(chat, prediction, select, release)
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
          if (at !== 'no restart') {
            // Expire only this conversation's leases. The model turn may have
            // finished even though the handoff was still being classified.
            await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
        WHERE status='running' AND queue IN ('workflow-assistant-turn',${delivery})
        AND payload->>'conversationId'=${chat}`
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
          expect
            .soft(await issue())
            .toBe(unset && edit !== 'unset blocked' ? null : edit ? chosen : prediction)
          if (spam) {
            const edits = await sql`SELECT payload->>'source' AS writer FROM events
              WHERE entity_id=${chat} AND type='conversation.attribute_changed' AND payload->>'key'='spam'`
            const [row] =
              await sql`SELECT custom_attributes#>>'{spam,src}' AS writer, status FROM conversations
              WHERE id=${toUuid(chat as ConversationId)}`
            const notes = await sql`SELECT id FROM conversation_messages
              WHERE conversation_id=${toUuid(chat as ConversationId)} AND is_internal
                AND content LIKE 'Quackback AI classified this conversation:%'`
            if (unset) {
              const held = edit === 'unset blocked'
              const writers = held ? ['teammate'] : ['teammate', 'teammate']
              const dispatched =
                await sql`SELECT j.payload#>>'{event,data,source}' AS writer FROM job_queue j
                WHERE j.queue='workflow-dispatch' AND j.status='succeeded'
                  AND j.payload#>>'{event,type}'='conversation.attribute_changed' AND j.payload#>>'{event,data,key}'='spam'
                  AND j.payload#>>'{event,data,conversationId}'=${chat}`
              expect.soft(edits.map((e) => e.writer)).toEqual(writers)
              expect.soft(dispatched.map((e) => e.writer)).toEqual(writers)
              expect.soft(row).toMatchObject({ writer: held ? 'teammate' : null, status: 'open' })
              expect(notes).toHaveLength(0)
              return
            }
            const writer = edit === 'cleared' ? null : edit ? 'teammate' : 'ai'
            expect
              .soft(edits.map((e) => e.writer).sort())
              .toEqual(afterAi ? ['ai', 'teammate'] : [writer])
            expect.soft(row).toMatchObject({ writer, status: edit ? 'open' : 'closed' })
            expect(notes).toHaveLength(afterAi || !edit ? 1 : 0)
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
