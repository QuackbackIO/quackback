/** A widget send emits two independent opening events. Let the worker
 * choose the workflow before starting a second, unprompted AI turn. */
import { fromUuid } from '@quackback/ids'
import type { APIRequestContext, Page } from '@playwright/test'
import {
  createIncident,
  createService,
  deleteMadeIncidents,
  postUpdate,
} from '../../product/status'
import { apiFor, createKey, expectJson } from '../../support/api-client'
import {
  conversationRow,
  doc,
  markerChain,
  messagesOf,
  runsFor,
  waitForRun,
  widgetSend,
  widgetStartConversation,
  withWorkflows,
  type Graph,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi, scriptAssistantOutcome } from '../../support/fake-ai-client'
import { fnOk, uuidOf } from '../../support/sla-csat'
import { expect, test } from '../../support/fixtures'
import { seedMacro } from '../../support/inbox'
import { patchSettings } from '../../support/isolated-settings'
import { runSweep } from '../../support/sweeps'
import { RecoveryApp } from '../../support/recovery-app'

const app = new RecoveryApp({ manualWorkflowSweep: true })
const transferNotice = 'Connecting you to the team'
const activityText =
  /^(Thinking|Searching the knowledge base|Reviewing the conversation)(…|\.\.\.)$/
const ordinary = 'Go to Billing and choose Invoices.'
const instructed = 'In Finance, select Bulk export and choose a month.'
const question = (marker: string) => 'Where do I download my invoices? Ref ' + marker
const instructions = (marker: string) => 'Use the Finance export procedure for ' + marker

test.beforeEach(async ({ marker }) => {
  await app.setup()
  await patchSettings({
    widget_config: { 'messenger.assistant.enabled': true, 'messenger.assistant.respond': true },
  })
  // Only the answering request with the workflow instruction gets this answer.
  await fakeAi.script({ marker: question(marker), reply: ordinary, delayMs: 250 })
  await fakeAi.script({ marker: instructions(marker), reply: instructed, delayMs: 900 })
})
test.afterEach(async ({ marker }) => {
  await app.teardown()
  await fakeAi.clear(question(marker))
  await fakeAi.clear(instructions(marker))
})

function routing(marker: string): WorkflowSpec {
  return {
    name: marker + ' routing',
    class: 'background',
    triggerType: 'message.created',
    live: true,
    graph: markerChain(marker, [
      { id: 'priority', type: 'action', action: { type: 'set_priority', priority: 'high' } },
    ]),
  }
}

function opening(marker: string, menu: boolean): WorkflowSpec {
  const graph: Graph = {
    nodes: [
      { id: 'trigger', type: 'trigger' },
      menu
        ? {
            id: 'first',
            type: 'reply_buttons',
            body: doc('How can we help?'),
            allowTyping: false,
            options: [
              { key: 'billing', label: 'Billing' },
              { key: 'sales', label: 'Sales' },
            ],
          }
        : { id: 'first', type: 'let_assistant_answer', instructions: instructions(marker) },
      { id: 'billing', type: 'message', body: doc('Billing support') },
      { id: 'other', type: 'message', body: doc('A teammate can help.') },
    ],
    edges: [
      { from: 'trigger', to: 'first' },
      { from: 'first', to: 'billing', ...(menu ? { branch: 'billing' } : {}) },
      { from: 'first', to: 'other', branch: menu ? 'sales' : 'escalated' },
    ],
  }
  return {
    name: marker + ' opening',
    class: 'customer_facing',
    triggerType: 'conversation.created',
    triggerSettings: { channels: ['messenger'] },
    graph,
    live: true,
  }
}

async function answers(chat: string) {
  const messages = await messagesOf(chat)
  return messages.filter((m) => m.sender_type === 'agent' && !m.is_internal).map((m) => m.content)
}

async function answeringRequests(marker: string) {
  const requests = await fakeAi.requests({ contains: question(marker), endpoint: 'chat' })
  // Classification also sees the question, but cannot call assistant tools.
  return requests
    .filter((r) => {
      const tools = (r.body as { tools?: unknown }).tools
      return r.stream && Array.isArray(tools) && tools.length
    })
    .map((r) => (r.text.includes(instructions(marker)) ? 'workflow' : 'automatic'))
}

// A restart after just conversation.created can leave the message hook
// leased to the stopped worker. Wait for both hooks to hand off to
// the paused dispatch queue before stopping the app.
function queuedOpening(chat: string) {
  const sql = supportDb()
  return pollFor('both opening hooks to finish queuing', async () => {
    const rows = await sql`SELECT d.job_id, d.payload#>>'{event,type}' AS type
      FROM job_queue d JOIN job_queue h ON h.queue='events' AND h.status='succeeded'
        AND h.payload->>'hookType'='workflow'
        AND h.payload#>>'{event,id}'=d.payload#>>'{event,id}'
      WHERE d.queue='workflow-dispatch' AND d.status='pending'
        AND d.payload#>>'{event,data,conversation,id}'=${chat}
        AND (d.payload#>>'{event,type}'='conversation.created' OR d.payload#>>'{event,data,isFirstMessage}'='true')`
    return rows.length === 2 ? rows : null
  })
}

async function dispatched(chat: string, count: number) {
  await pollFor(
    'visitor events to finish',
    async () => {
      const [row] = await supportDb()`SELECT count(*)::int AS n FROM job_queue
      WHERE queue='workflow-dispatch' AND status='succeeded'
        AND payload#>>'{event,data,conversation,id}'=${chat}
        AND (payload#>>'{event,type}'='conversation.created'
          OR payload#>>'{event,data,message,senderType}'='visitor')`
      return row.n >= count ? true : null
    },
    { timeoutMs: 20000 }
  )
}

test('the explicit AI step answers once with its instructions and routing still runs', async ({
  page,
  marker,
  request,
}) => {
  await app.start(request)
  await withWorkflows([opening(marker, false), routing(marker)], async ([id, background]) => {
    const chat = await widgetStartConversation(page, question(marker))
    await dispatched(chat, 2)
    expect((await waitForRun(chat, id, 'waiting')).cursor.waitKind).toBe('assistant')
    expect(await runsFor(chat, background)).toMatchObject([{ state: 'done' }])
    expect((await conversationRow(chat)).priority).toBe('high')
    await expect.poll(() => answers(chat), { timeout: 15000 }).toContain(instructed)
    await expect(page.getByText(instructed, { exact: true })).toBeVisible()
    expect.soft(await answers(chat)).toEqual([instructed])
    expect(await answeringRequests(marker)).toEqual(['workflow'])

    // This is a new turn. An assistant wait must not silence the conversation.
    await widgetSend(page, 'Can you also explain the usual billing steps?')
    await dispatched(chat, 3)
    await expect.poll(() => answers(chat), { timeout: 15000 }).toEqual([instructed, ordinary])
    expect(await answeringRequests(marker)).toEqual(['workflow', 'automatic'])
  })
})

for (const first of ['conversation.created', 'message.created'] as const) {
  test(
    'a menu owns the opening and the answer across restart with ' + first + ' first',
    async ({ page, marker, request }) => {
      await app.start(request, { pauseDispatch: true })
      await withWorkflows([opening(marker, true), routing(marker)], async ([id]) => {
        const sql = supportDb()
        const chat = await widgetStartConversation(page, question(marker))
        const jobs = await queuedOpening(chat)
        const last = jobs.find((j) => j.type !== first)!
        await sql`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${last.job_id}`
        await app.crash()
        await app.start(request)
        await dispatched(chat, 1)
        // In the reversed order a second visitor message can arrive while
        // the opening workflow is still pending. It may still show a menu.
        const rapid = first === 'message.created'
        if (rapid) {
          await widgetSend(page, 'These are for the whole team.')
          await dispatched(chat, 2)
        }
        await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${last.job_id}`
        const events = rapid ? 3 : 2
        await dispatched(chat, events)
        expect((await waitForRun(chat, id, 'waiting')).cursor.waitKind).toBe('input')
        expect.soft(await answeringRequests(marker)).toEqual([])
        await page.getByRole('button', { name: 'Billing', exact: true }).click()
        await dispatched(chat, events + 1)
        await waitForRun(chat, id, 'done')
        expect(await answers(chat)).toEqual([
          'How can we help?\n[Billing] [Sales]',
          'Billing support',
        ])
        expect(await answeringRequests(marker)).toEqual([])

        await widgetSend(page, 'And where do I download them?')
        await dispatched(chat, events + 2)
        await expect
          .poll(async () => (await answers(chat)).at(-1), { timeout: 15000 })
          .toBe(ordinary)
        expect(await answeringRequests(marker)).toEqual(['automatic'])
      })
    }
  )
}

for (const mode of ['without workflows', 'with background routing', 'with an email-only menu']) {
  test('ordinary AI stays available ' + mode, async ({ page, marker, request }) => {
    const holdRouting = mode === 'with background routing'
    await app.start(request, { pauseDispatch: holdRouting })
    const emailOnly = opening(marker, true)
    emailOnly.triggerSettings = { channels: ['email'] }
    const rules =
      mode === 'without workflows'
        ? []
        : [mode === 'with background routing' ? routing(marker) : emailOnly]
    await withWorkflows(rules, async () => {
      const chat = await widgetStartConversation(page, question(marker))
      await expect.poll(() => answers(chat), { timeout: 15000 }).toEqual([ordinary])
      if (holdRouting) {
        await queuedOpening(chat)
        await app.crash()
        await app.start(request)
      }
      if (rules.length) await dispatched(chat, 2)
      if (holdRouting) expect((await conversationRow(chat)).priority).toBe('high')
      expect(await answeringRequests(marker)).toEqual(['automatic'])
    })
  })
}

test('a worker restart between the AI decision and the model request keeps the instructions', async ({
  page,
  marker,
  request,
}) => {
  await app.start(request, { pauseAssistantTurns: true })
  await withWorkflows([opening(marker, false)], async ([id]) => {
    const chat = await widgetStartConversation(page, question(marker))
    await dispatched(chat, 2)
    const run = await waitForRun(chat, id, 'waiting')
    expect(run.cursor.waitKind).toBe('assistant')
    expect(await answeringRequests(marker)).toEqual([])
    expect(await answers(chat)).toEqual([])
    await app.crash()
    await app.start(request)
    await expect.poll(() => answers(chat), { timeout: 15000 }).toEqual([instructed])
    expect(await answeringRequests(marker)).toEqual(['workflow'])
    expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'waiting' }])
  })
})

test('a failed earlier dispatch cannot hold every later question', async ({
  page,
  marker,
  request,
}) => {
  await app.start(request, { pauseDispatch: true })
  const rule = opening(marker, true)
  rule.triggerSettings = { channels: ['email'] }
  await withWorkflows([rule], async () => {
    const sql = supportDb()
    const chat = await widgetStartConversation(page, question(marker))
    const openingJobs = await queuedOpening(chat)
    const job = openingJobs.find((j) => j.type === 'conversation.created')!
    // A job the reaper permanently failed won't invoke its handler again.
    await app.crash()
    await sql`UPDATE job_queue SET status='failed',attempts=max_attempts,finished_at=now() WHERE job_id=${job.job_id}`
    // The hook may also have died after enqueue but before acknowledging
    // this exact child. Recreate a delayed hook retry deterministically.
    const [parent] = await sql`UPDATE job_queue SET status='pending', attempts=0,
      lease_token=NULL, locked_until=NULL, locked_by=NULL, finished_at=NULL, run_at=now()+interval '1 hour'
      WHERE queue='events' AND payload->>'hookType'='workflow'
        AND payload#>>'{event,id}'=(SELECT payload#>>'{event,id}' FROM job_queue WHERE job_id=${job.job_id})
      RETURNING job_id`
    expect(parent).toBeDefined()
    await app.start(request)
    await dispatched(chat, 1)
    const again = 'I still need my invoices. ' + marker
    const fresh = 'I can help you find those invoices.'
    try {
      await fakeAi.script({ marker: again, reply: fresh })
      await widgetSend(page, again)
      await dispatched(chat, 2)
      await expect.poll(async () => (await answers(chat)).at(-1), { timeout: 15000 }).toBe(fresh)
    } finally {
      await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${parent.job_id}`
      await fakeAi.clear(again)
    }
  })
})

test('an unstarted explicit turn carries instructions across a quick correction', async ({
  page,
  marker,
  request,
}) => {
  await app.start(request, { pauseAssistantTurns: true })
  await withWorkflows([opening(marker, false)], async ([id]) => {
    const chat = await widgetStartConversation(page, question(marker))
    await dispatched(chat, 2)
    await waitForRun(chat, id, 'waiting')
    await widgetSend(page, 'For last November, I mean.')
    await dispatched(chat, 3)
    expect(await answeringRequests(marker)).toEqual([])
    await app.crash()
    await app.start(request)
    await expect.poll(() => answers(chat), { timeout: 15000 }).toEqual([instructed])
    expect(await answeringRequests(marker)).toEqual(['workflow'])
  })
})

// The automatic check and the explicit step can both have a lease when
// the process dies. Follow the saved key even if the step handed off to a
// later check while it waited for dispatch.
async function recoverTurns(chat: string, request: APIRequestContext) {
  const sql = supportDb()
  const expired = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
    WHERE queue='workflow-assistant-turn' AND payload->>'conversationId'=${chat}
    AND status='running' RETURNING job_id, dedupe_key`
  const [turn] = await sql`SELECT value->>'jobKey' AS current_key FROM kv_store
    WHERE key=${'workflow:assistant-turn:' + chat}`
  const steps = expired.filter((row) => row.dedupe_key === turn.current_key)
  expect(steps).toHaveLength(1)
  await app.start(request)
  const jobs = await pollFor(
    'all turn jobs to settle after restart',
    async () => {
      const rows = await sql`SELECT job_id, status, last_error FROM job_queue
      WHERE queue='workflow-assistant-turn' AND payload->>'conversationId'=${chat}`
      return rows.length && rows.every((row) => ['succeeded', 'failed'].includes(row.status))
        ? rows
        : null
    },
    { timeoutMs: 20000 }
  )
  for (const job of jobs) {
    if (job.job_id !== steps[0].job_id) expect(job.status).toBe('succeeded')
  }
  const step = jobs.find((job) => job.job_id === steps[0].job_id)
  if (!step) throw new Error('The explicit turn disappeared after the restart')
  return step
}

for (const phase of ['commit', 'write lost on restart', 'recovery job lost on restart'] as const) {
  const crash = phase !== 'commit'
  const queue = phase === 'recovery job lost on restart'
  test(
    'a promise to hand off waits for the decision (' + phase + ')',
    async ({ page, request, marker }) => {
      const asked = 'Please let me talk to someone. ' + marker
      const promise = 'A teammate will pick this up ' + asked
      try {
        await app.start(request)
        await withWorkflows([automaticOnly(marker)], async () => {
          const chat = await widgetStartConversation(page, question(marker))
          await expect(page.getByText(ordinary, { exact: true }).first()).toBeVisible({
            timeout: 30000,
          })
          await finishTurns(chat)
          expect(await involvementStates(chat)).toEqual(['active'])
          await scriptAssistantOutcome(asked, 'explicit_request')
          const db = supportDb()
          await db.begin(async (tx) => {
            await tx`SET LOCAL idle_in_transaction_session_timeout='75s'`
            const blocker = 'hold-' + marker
            const statement = queue ? '%insert%job_queue%' : '%update%assistant_involvements%'
            const [gate] = queue
              ? await tx`SELECT pg_backend_pid() pid,id FROM assistant_involvements
                WHERE conversation_id=${uuidOf(chat)} AND status='active'`
              : await tx`SELECT pg_backend_pid() pid FROM assistant_involvements
                WHERE conversation_id=${uuidOf(chat)} AND status='active' FOR UPDATE`
            if (queue) {
              // Reserve only this involvement's unique key, so the worker
              // blocks on the recovery insert after writing the handoff.
              const key = fromUuid('assistant_involvement', gate.id as string)
              await tx`INSERT INTO job_queue(job_id,queue,dedupe_key,run_at)
               VALUES(${blocker},'assistant-handoff',${key},now()+interval '1 day')`
            }
            await widgetSend(page, asked)
            const blocked = await pollFor(
              'the handoff to reach its last locked write',
              async () =>
                (
                  await db`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
                AND usename=current_user AND ${gate.pid}=ANY(pg_blocking_pids(pid))
                AND query ILIKE ${statement}`
                )[0],
              { timeoutMs: 24000 }
            )
            // Another connection must not see the promise before commit.
            expect.soft(await answers(chat)).toEqual([ordinary])
            expect(await involvementStates(chat)).toEqual(['active'])
            if (crash) {
              await app.crash()
              // A disconnected client can leave a blocked write on the
              // server. Cancel only this statement in the isolated test DB.
              const rows = await db`SELECT pg_cancel_backend(pid) AS cancelled FROM pg_stat_activity
                WHERE datname=current_database() AND usename=current_user AND pid=${blocked.pid}
                AND ${gate.pid}=ANY(pg_blocking_pids(pid))
                AND query ILIKE ${statement}`
              if (rows.length) expect(rows[0].cancelled).toBe(true)
              await expect
                .poll(
                  async () =>
                    (
                      await db`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
                    AND pid=${blocked.pid}`
                    ).length,
                  { timeout: 12000, message: 'the handoff writer to disconnect' }
                )
                .toBe(0)
            }
            if (queue) await tx`DELETE FROM job_queue WHERE job_id=${blocker}`
          })
          if (crash) {
            const result = await recoverTurns(chat, request)
            expect(result.status).toBe('failed')
            expect(result.last_error).toContain('may already have started')
            expect(await involvementStates(chat)).toEqual(['active'])
            expect(
              await db`SELECT 1 FROM job_queue WHERE queue='assistant-handoff'
              AND payload->>'conversationId'=${chat}`
            ).toHaveLength(0)
            expect(
              await db`SELECT 1 FROM conversation_messages
              WHERE conversation_id=${uuidOf(chat)} AND is_internal`
            ).toHaveLength(0)
            expect(await handoffNotices(chat)).toHaveLength(0)
            expect(await answers(chat)).toEqual([ordinary])
          } else {
            await finishTurns(chat)
            await expect(page.getByText(promise, { exact: true }).first()).toBeVisible({
              timeout: 15000,
            })
            expect(await involvementStates(chat)).toEqual(['handed_off'])
            expect(await handoffNotices(chat)).toHaveLength(1)
            expect(await answers(chat)).toEqual([ordinary, promise])
          }
        })
      } finally {
        await fakeAi.clear(asked)
      }
    }
  )
}

test('a crash reading the pinned step can retry before calling the provider', async ({
  page,
  marker,
  request,
}) => {
  await app.start(request, { pauseAssistantTurns: true })
  await withWorkflows([opening(marker, false)], async ([id]) => {
    const sql = supportDb()
    const chat = await widgetStartConversation(page, question(marker))
    await dispatched(chat, 2)
    await waitForRun(chat, id, 'waiting')
    await app.crash()
    await sql.begin(async (tx) => {
      await tx`LOCK TABLE workflow_runs IN ACCESS EXCLUSIVE MODE`
      const [lock] = await tx`SELECT pg_backend_pid() AS pid`
      await app.start(request)
      await pollFor('the worker to claim this turn', async () => {
        const [row] = await sql`SELECT job_id FROM job_queue WHERE queue='workflow-assistant-turn'
          AND payload->>'conversationId'=${chat} AND status='running'
          AND dedupe_key=(SELECT value->>'jobKey' FROM kv_store WHERE key=${'workflow:assistant-turn:' + chat})
          AND EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
            AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%workflow_runs%')`
        return row
      })
      await app.crash()
    })
    expect(await answeringRequests(marker)).toEqual([])
    const result = await recoverTurns(chat, request)
    expect(result.status).toBe('succeeded')
    await expect.poll(() => answers(chat), { timeout: 20000 }).toEqual([instructed])
    expect(await answeringRequests(marker)).toEqual(['workflow'])
  })
})

test('a worker must not replay a model request already received by the provider', async ({
  page,
  marker,
  request,
}) => {
  await fakeAi.clear(instructions(marker))
  await fakeAi.script({ marker: instructions(marker), reply: instructed, delayMs: 5000 })
  await app.start(request)
  await withWorkflows([opening(marker, false)], async () => {
    const chat = await widgetStartConversation(page, question(marker))
    await expect.poll(() => answeringRequests(marker), { timeout: 15000 }).toEqual(['workflow'])
    await app.crash()
    const result = await recoverTurns(chat, request)
    expect(result.status).toBe('failed')
    expect(result.last_error).toContain('may already have started')
    expect(await answers(chat)).toEqual([])
    expect(await answeringRequests(marker)).toEqual(['workflow'])
  })
})

test('dispatch can start its own answer after a long hook backlog', async ({
  page,
  marker,
  request,
}) => {
  await app.start(request, { pauseHooks: true, pauseAssistantTurns: true })
  await withWorkflows([opening(marker, false)], async ([id]) => {
    const chat = await widgetStartConversation(page, question(marker))
    const sql = supportDb()
    // Isolate a backlog at the hook. Killing the upstream outbox writer
    // would also require waiting for its separate lease to expire.
    await pollFor('both hooks to be enqueued', async () => {
      const [row] = await sql`SELECT count(*)::int AS n FROM job_queue
        WHERE queue='events' AND status='pending' AND payload->>'hookType'='workflow'
        AND payload#>>'{event,data,conversation,id}'=${chat}
        AND payload#>>'{event,type}' IN ('conversation.created','message.created')`
      return row.n === 2 ? true : null
    })
    await app.crash()
    // Jump to the 37th readiness check without making CI wait six minutes.
    const [poll] = await sql`UPDATE job_queue SET payload=jsonb_set(payload,'{checks}','36')
      WHERE queue='workflow-assistant-turn' AND payload->>'conversationId'=${chat}
        AND status='pending' RETURNING job_id`
    expect(poll).toBeDefined()
    await app.start(request, { pauseHooks: true })
    await pollFor(
      'the delayed check to settle',
      async () => {
        const [row] = await sql`SELECT status FROM job_queue WHERE job_id=${poll.job_id}
        AND status IN ('succeeded','failed')`
        return row
      },
      { timeoutMs: 16000 }
    )
    expect(await answeringRequests(marker)).toEqual([])
    await app.crash()
    await app.start(request)
    const run = await waitForRun(chat, id, 'waiting')
    expect(run.cursor.waitKind).toBe('assistant')
    await expect.poll(() => answers(chat), { timeout: 12000 }).toEqual([instructed])
    expect(await answeringRequests(marker)).toEqual(['workflow'])
  })
})

test('an expired instruction cannot silence the next visitor question', async ({
  page,
  request,
  marker,
}) => {
  await app.start(request, { pauseAssistantTurns: true })
  await withWorkflows([opening(marker, false)], async ([id]) => {
    const chat = await widgetStartConversation(page, question(marker))
    await dispatched(chat, 2)
    await waitForRun(chat, id, 'waiting')
    await runSweep(request, 'workflow-sweep', { asOf: new Date(Date.now() + 60 * 60_000) })
    await waitForRun(chat, id, 'done')
    await widgetSend(page, 'Could you explain how I can export an invoice?')
    await dispatched(chat, 3)
    await app.crash()
    await app.start(request)
    await expect.poll(async () => (await answers(chat)).at(-1), { timeout: 12000 }).toBe(ordinary)
    expect(await answeringRequests(marker)).toEqual(['automatic'])
  })
})

// The first model call has already left the worker when the next message
// arrives. A check before making the request cannot catch this ordering.
async function finishTurns(chat: string) {
  const jobs = await pollFor(
    'the assistant workers to finish',
    async () => {
      const rows = await supportDb()`SELECT status FROM job_queue
      WHERE queue='workflow-assistant-turn' AND payload->>'conversationId'=${chat}`
      return rows.length && rows.every((row) => ['succeeded', 'failed'].includes(row.status))
        ? rows
        : null
    },
    { timeoutMs: 25000 }
  )
  for (const job of jobs) expect(job.status).toBe('succeeded')
}

async function involvementStates(chat: string) {
  const rows = await supportDb()`SELECT status FROM assistant_involvements
    WHERE conversation_id=${uuidOf(chat)} ORDER BY created_at, id`
  return rows.map((row) => row.status)
}

for (const during of ['handoff', 'public reply', 'another answer', 'internal note'] as const) {
  test(
    'an in-flight AI answer during ' + during,
    async ({ page, marker, request, newTeammate, playwright }) => {
      const api = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const ask = 'Please let a person handle this. ' + marker
      const changed = 'Can I change the billing address instead? ' + marker
      const followUp = 'Has anyone picked this up yet? ' + marker
      const teammate = 'I will check your account now.'
      const current = 'Go to Settings to update the address.'
      const unwanted = 'I am still answering this automatically.'
      try {
        await fakeAi.script({
          marker: instructions(marker),
          json: { text: instructed, citations: [] },
          holdAnswer: true,
        })
        await app.start(request)
        const rule = opening(marker, false)
        if (during === 'public reply') {
          // Give the resolved branch an observable effect without sending
          // another message to a customer already being helped.
          rule.graph.nodes = rule.graph.nodes.map((node) =>
            node.id === 'billing'
              ? { id: node.id, type: 'action', action: { type: 'set_priority', priority: 'high' } }
              : node
          )
        }
        await withWorkflows([rule], async ([id]) => {
          const chat = await widgetStartConversation(page, question(marker))
          await fakeAi.waitForHeldAnswer(instructions(marker))
          await dispatched(chat, 2)
          expect((await waitForRun(chat, id, 'waiting')).cursor.waitKind).toBe('assistant')
          expect(await involvementStates(chat)).toEqual([])

          if (during === 'handoff') {
            await scriptAssistantOutcome(ask, 'explicit_request')
            await widgetSend(page, ask)
            await dispatched(chat, 3)
            await expect(page.getByText(transferNotice, { exact: true })).toBeVisible({
              timeout: 15000,
            })
            expect(await involvementStates(chat)).toEqual(['handed_off'])
          } else if (during === 'another answer') {
            await fakeAi.script({ marker: changed, json: { text: current, citations: [] } })
            await widgetSend(page, changed)
            await dispatched(chat, 3)
            await expect(page.getByText(current, { exact: true })).toBeVisible({ timeout: 15000 })
          } else {
            const note = during === 'internal note'
            await fnOk(api, note ? 'addConversationNoteFn' : 'sendAgentMessageFn', {
              conversationId: chat,
              content: teammate,
            })
            if (!note)
              await expect(page.getByText(teammate, { exact: true })).toBeVisible({
                timeout: 15000,
              })
            expect(await messagesOf(chat)).toContainEqual(
              expect.objectContaining({ content: teammate, is_internal: note })
            )
          }
          expect(await answers(chat)).not.toContain(instructed)
          await fakeAi.releaseAnswer(instructions(marker))
          await finishTurns(chat)
          const delivered = await answers(chat)
          if (during === 'internal note') {
            expect(delivered).toEqual([instructed])
            expect(await involvementStates(chat)).toEqual(['active'])
            return
          }
          expect.soft(delivered).not.toContain(instructed)
          expect.soft(delivered).not.toContain(ordinary)
          if (during === 'another answer') {
            expect.soft(delivered).toEqual([current])
            expect(await involvementStates(chat)).toEqual(['active'])
            return
          }

          // A late answer can also create a new active involvement or be
          // mistaken for the latest handler on the next customer message.
          const states = during === 'handoff' ? ['handed_off'] : []
          expect.soft(await involvementStates(chat)).toEqual(states)
          const ended = during === 'public reply' ? await waitForRun(chat, id, 'interrupted') : null
          await fakeAi.script({ marker: followUp, json: { text: unwanted, citations: [] } })
          await widgetSend(page, followUp)
          await dispatched(chat, during === 'handoff' ? 4 : 3)
          await finishTurns(chat)
          expect.soft(await answers(chat)).not.toContain(unwanted)
          expect(await involvementStates(chat)).toEqual(states)
          if (ended) {
            // The teammate took over. A later close must not run the
            // assistant's resolved branch for this interrupted workflow.
            await fnOk(api, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
            await pollFor(
              'the worker to dispatch the close',
              async () =>
                (
                  await supportDb()`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch'
              AND status='succeeded' AND payload#>>'{event,type}'='conversation.status_changed'
              AND payload#>>'{event,data,conversation,id}'=${chat}
              AND payload#>>'{event,data,newStatus}'='closed'`
                )[0],
              { timeoutMs: 25000 }
            )
            expect((await waitForRun(chat, id, 'interrupted')).id).toBe(ended.id)
            expect(await conversationRow(chat)).toMatchObject({
              status: 'closed',
              priority: 'none',
            })
            expect(await answers(chat)).toEqual([teammate])
          } else {
            await waitForRun(chat, id, 'done')
            expect(await answers(chat)).toContain('A teammate can help.')
          }
        })
      } finally {
        for (const key of [instructions(marker), ask, changed, followUp]) await fakeAi.clear(key)
        await api.dispose()
      }
    }
  )
}

// This opening rule cannot match Messenger. Its presence sends ordinary
// replies through the same durable queue without selecting the AI step.
function automaticOnly(marker: string) {
  const email = opening(marker, true)
  email.triggerSettings = { channels: ['email'] }
  return email
}

test('a public reply wins while an automatic answer is saving', async ({
  page,
  request,
  marker,
  playwright,
  newTeammate,
}) => {
  const sql = supportDb()
  const api = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const content = 'I can check this with the accounts team.'
  try {
    await fakeAi.script({ marker: question(marker), reply: ordinary, holdAnswer: true })
    await app.start(request)
    await withWorkflows([automaticOnly(marker)], async ([id]) => {
      const chat = await widgetStartConversation(page, question(marker))
      await fakeAi.waitForHeldAnswer(question(marker))
      await dispatched(chat, 2)
      expect(await runsFor(chat, id)).toHaveLength(0)
      const { sending } = await sql.begin(async (tx) => {
        // The teammate holds the chat, but other sessions cannot see
        // the message yet. Wait for the answer to reach that same row.
        await tx`SET LOCAL idle_in_transaction_session_timeout='65s'`
        await tx`LOCK TABLE events IN SHARE MODE`
        const [gate] = await tx`SELECT pg_backend_pid() AS pid`
        const sending = fnOk(api, 'sendAgentMessageFn', { conversationId: chat, content }).then(
          () => ({ ok: true as const }),
          (error) => ({ ok: false as const, error })
        )
        const reply = await pollFor(
          'the teammate to reach the event insert',
          async () =>
            (
              await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
            AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%events%'`
            )[0],
          { timeoutMs: 15000 }
        )
        expect(await answers(chat)).toEqual([])
        await fakeAi.releaseAnswer(question(marker))
        await pollFor(
          'the automatic answer to reach the same chat',
          async () =>
            (
              await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND ${reply.pid}=ANY(pg_blocking_pids(pid))
          AND (query ILIKE '%update%conversations%set%last_message_at%' OR query ILIKE '%from%conversations%for%update%')`
            )[0],
          { timeoutMs: 20000 }
        )
        return { sending }
      })
      const reply = await sending
      if (!reply.ok) throw reply.error
      await finishTurns(chat)
      await expect(page.getByText(content, { exact: true })).toBeVisible({ timeout: 15000 })
      expect.soft(await answers(chat)).toEqual([content])
      expect.soft(await involvementStates(chat)).toEqual([])
      await expect.soft(page.getByText(ordinary, { exact: true })).toHaveCount(0)
      await page.goto('/widget?c=' + encodeURIComponent(chat))
      await expect(page.getByText(content, { exact: true }).first()).toBeVisible({ timeout: 15000 })
      await expect(page.getByText(ordinary, { exact: true })).toHaveCount(0)
    })
  } finally {
    await api.dispose()
  }
})

test('the newer question keeps its answer when the first request finishes first', async ({
  page,
  request,
  marker,
}) => {
  const next = 'Can I add my company details? ' + marker
  const current = 'Enter the company name on the invoice page.'
  try {
    await fakeAi.script({ marker: instructions(marker), reply: instructed, holdAnswer: true })
    await app.start(request)
    await withWorkflows([opening(marker, false)], async ([id]) => {
      const chat = await widgetStartConversation(page, question(marker))
      await fakeAi.waitForHeldAnswer(instructions(marker))
      await fakeAi.script({ marker: next, reply: current, holdAnswer: true })
      await widgetSend(page, next)
      await fakeAi.waitForHeldAnswer(next)
      await fakeAi.releaseAnswer(instructions(marker))
      await expect(page.getByText(instructed, { exact: true })).toBeVisible({ timeout: 15000 })
      await fakeAi.releaseAnswer(next)
      await finishTurns(chat)
      await expect(page.getByText(current, { exact: true })).toBeVisible({ timeout: 15000 })
      expect(await answers(chat)).toEqual([instructed, current])
      expect(await involvementStates(chat)).toEqual(['active'])
      expect((await waitForRun(chat, id, 'waiting')).cursor.waitKind).toBe('assistant')
    })
  } finally {
    await fakeAi.clear(next)
  }
})

for (const [order, kept] of [
  [
    [1, 2, 3],
    [1, 2, 3],
  ],
  [[3, 2, 1], [3]],
  [
    [2, 1, 3],
    [2, 3],
  ],
] as const) {
  test(
    'only a newer answer can supersede another answer · ' + order.join(' → '),
    async ({ page, marker, request }) => {
      const first = question(marker)
      const second = 'Can I change the billing address? ' + marker
      const third = 'How do I add a VAT number? ' + marker
      const address = 'Open Billing settings and choose Edit.'
      const vat = 'Enter your VAT number under Tax details.'
      try {
        await fakeAi.script({ marker: first, reply: ordinary, holdAnswer: true })
        await app.start(request)
        await withWorkflows([automaticOnly(marker)], async ([id]) => {
          const chat = await widgetStartConversation(page, first)
          await fakeAi.waitForHeldAnswer(first)
          await fakeAi.script({ marker: second, reply: address, holdAnswer: true })
          await widgetSend(page, second)
          await fakeAi.waitForHeldAnswer(second)
          const pending = () => supportDb()`SELECT job_id FROM job_queue WHERE
        queue='workflow-assistant-turn' AND payload->>'conversationId'=${chat} AND status='running'`
          const both = await pending()
          expect(both).toHaveLength(2)
          await fakeAi.script({ marker: third, reply: vat, holdAnswer: true })
          await widgetSend(page, third)
          await fakeAi.waitForHeldAnswer(third)
          expect(await pending()).toHaveLength(3)
          expect(await answers(chat)).toEqual([])
          // All three requests have started. Wait for the worker to finish each
          // job before releasing the next response, independent of client timing.
          const prompts = { 1: first, 2: second, 3: third }
          const replies = { 1: ordinary, 2: address, 3: vat }
          for (const [i, turn] of order.entries()) {
            await fakeAi.releaseAnswer(prompts[turn])
            await expect.poll(async () => (await pending()).length, { timeout: 15000 }).toBe(2 - i)
            if (turn === 3) {
              const stillPending = await pending()
              for (const row of stillPending)
                expect(both.map((r) => r.job_id)).toContain(row.job_id)
            }
          }
          await finishTurns(chat)
          expect.soft(await answers(chat)).toEqual(kept.map((turn) => replies[turn]))
          expect.soft(await involvementStates(chat)).toEqual(['active'])
          expect(await runsFor(chat, id)).toHaveLength(0)
          for (const turn of kept) {
            await expect(page.getByText(replies[turn], { exact: true })).toBeVisible({
              timeout: 15000,
            })
          }
        })
      } finally {
        await fakeAi.clear(second)
        await fakeAi.clear(third)
      }
    }
  )
}

for (const winner of ['handoff', 'answer'] as const) {
  test(
    'a later ' + winner + ' wins during an ordinary AI response',
    async ({ page, marker, request }) => {
      const next =
        winner === 'handoff'
          ? 'I need a person. ' + marker
          : 'Can I pay by bank transfer? ' + marker
      const payment = 'You can pay by bank transfer on annual plans.'
      try {
        await fakeAi.script({ marker: question(marker), reply: ordinary, holdAnswer: true })
        await app.start(request)
        await withWorkflows([automaticOnly(marker)], async ([id]) => {
          const chat = await widgetStartConversation(page, question(marker))
          await fakeAi.waitForHeldAnswer(question(marker))
          if (winner === 'handoff') await scriptAssistantOutcome(next, 'explicit_request')
          else await fakeAi.script({ marker: next, reply: payment })
          await widgetSend(page, next)
          const line = winner === 'handoff' ? transferNotice : payment
          await expect(page.getByText(line, { exact: true })).toBeVisible({ timeout: 15000 })
          const before = await conversationRow(chat)
          await fakeAi.releaseAnswer(question(marker))
          await finishTurns(chat)
          expect.soft(await answers(chat)).not.toContain(ordinary)
          expect
            .soft(await involvementStates(chat))
            .toEqual([winner === 'handoff' ? 'handed_off' : 'active'])
          expect(await runsFor(chat, id)).toHaveLength(0)
          const after = await conversationRow(chat)
          expect.soft(after.last_message_at).toEqual(before.last_message_at)
          expect.soft(after.waiting_since).toEqual(before.waiting_since)
          await expect(page.getByText(ordinary, { exact: true })).toHaveCount(0)
          await page.goto('/widget?c=' + encodeURIComponent(chat))
          await expect(page.getByText(line, { exact: true }).first()).toBeVisible({
            timeout: 15000,
          })
          await expect(page.getByText(ordinary, { exact: true })).toHaveCount(0)
        })
      } finally {
        await fakeAi.clear(next)
      }
    }
  )
}

async function handoffNotices(chat: string) {
  return (await messagesOf(chat)).filter(
    (m) => m.sender_type === 'system' && m.content === transferNotice
  )
}

async function expectNoHandoff(chat: string) {
  expect(await involvementStates(chat)).toEqual([])
  expect(await handoffNotices(chat)).toHaveLength(0)
}

// A service can acknowledge a request without a teammate taking the chat.
// The same distinction matters if the model chose to call in a person.
for (const [kind, source] of [
  ['workspace', 'a workspace key'],
  ['personal', 'a personal key'],
  ['teammate', 'a teammate'],
  ['macro', 'a bulk macro'],
  ['ticket', 'a paired customer ticket'],
] as const) {
  const human = kind !== 'workspace' && kind !== 'personal'
  for (const outcome of ['answer', 'handoff'] as const) {
    test(
      'an in-flight ' + outcome + ' after a reply from ' + source,
      async ({ page, request, baseURL, marker, playwright, newTeammate }) => {
        const mate = await newTeammate({ roleKey: 'admin' })
        const handoff = outcome === 'handoff'
        const first = handoff ? 'Can a person help with my refund? ' + marker : question(marker)
        const next = 'Do I have any account credit? ' + marker
        const credit = 'Your account has no credit left.'
        try {
          if (handoff) await scriptAssistantOutcome(first, 'explicit_request', { holdAnswer: true })
          else await fakeAi.script({ marker: first, reply: ordinary, holdAnswer: true })
          await app.start(request)
          await withWorkflows([automaticOnly(marker)], async () => {
            const chat = await widgetStartConversation(page, first)
            await fakeAi.waitForHeldAnswer(first)
            await dispatched(chat, 2)
            const content = human ? 'I will look up your invoice.' : 'We received your question.'
            const client = human
              ? await mate.api(playwright)
              : await apiFor(playwright, baseURL, createKey({ creatorEmail: mate.email, kind }).key)
            try {
              if (kind === 'macro') {
                const macro = await seedMacro('Invoices ' + marker, content)
                await fnOk(client, 'bulkUpdateConversationsFn', {
                  conversationIds: [chat],
                  action: { type: 'macro', macroId: macro.id },
                })
              } else if (kind === 'ticket') {
                const ticket = await linkCustomerTicket(client, chat, marker)
                await fnOk(client, 'sendTicketMessageFn', { ticketId: ticket.id, content })
              } else if (human)
                await fnOk(client, 'sendAgentMessageFn', { conversationId: chat, content })
              else
                await expectJson(
                  await client.post('/api/v1/conversations/' + chat + '/reply', {
                    data: { content },
                  }),
                  201
                )
            } finally {
              await client.dispose()
            }
            await fakeAi.releaseAnswer(first)
            await finishTurns(chat)
            const saved = await answers(chat)
            expect(saved[0]).toBe(content)
            if (human) {
              expect(saved).toEqual([content])
              await expectNoHandoff(chat)
              return
            }
            expect((await conversationRow(chat)).assigned_agent_principal_id).toBeNull()
            if (handoff) {
              expect(await involvementStates(chat)).toEqual(['handed_off'])
              expect((await conversationRow(chat)).waiting_since).not.toBeNull()
              expect(await handoffNotices(chat)).toHaveLength(1)
              return
            }
            expect(saved).toEqual([content, ordinary])
            await fakeAi.script({ marker: next, reply: credit })
            await widgetSend(page, next)
            await expect(page.getByText(credit, { exact: true }).first()).toBeVisible({
              timeout: 20000,
            })
            await finishTurns(chat)
            expect(await answers(chat)).toEqual([content, ordinary, credit])
          })
        } finally {
          await fakeAi.clear(first)
          await fakeAi.clear(next)
        }
      }
    )
  }
}

for (const during of [
  'shared post',
  'retracted reply',
  'post with a reply',
  'PDF attachment',
] as const) {
  test(
    'an in-flight answer after a ' + during,
    async ({ page, request, playwright, baseURL, marker, newTeammate }) => {
      const mate = await newTeammate({ roleKey: 'admin' })
      const client = await mate.api(playwright)
      try {
        const first = question(marker)
        await fakeAi.script({ marker: first, reply: ordinary, holdAnswer: true })
        await app.start(request)
        await withWorkflows([automaticOnly(marker)], async () => {
          const conversationId = await widgetStartConversation(page, first)
          await fakeAi.waitForHeldAnswer(first)
          await dispatched(conversationId, 2)
          if (during === 'retracted reply') {
            const content = 'Sorry, wrong account.'
            await fnOk(client, 'sendAgentMessageFn', { conversationId, content })
            const own = (await messagesOf(conversationId)).find((m) => m.content === content)!
            await fnOk(client, 'deleteConversationMessageFn', {
              messageId: fromUuid('conversation_msg', own.id),
            })
          } else if (during === 'PDF attachment') {
            const uploader = await apiFor(
              playwright,
              baseURL,
              createKey({ creatorEmail: mate.email, kind: 'workspace' }).key
            )
            try {
              await sendInvoice(conversationId, client, uploader, marker)
            } finally {
              await uploader.dispose()
            }
          } else {
            const postId = await sharedPostId()
            if (during === 'shared post')
              await fnOk(client, 'sharePostFn', { conversationId, postId })
            else {
              const content = 'Here are the invoice details.'
              await fnOk(client, 'sendAgentMessageFn', {
                conversationId,
                content,
                contentJson: {
                  type: 'doc',
                  content: [
                    { type: 'paragraph', content: [{ type: 'text', text: content }] },
                    { type: 'quackbackEmbed', attrs: { kind: 'post', id: postId } },
                  ],
                },
              })
            }
          }
          await fakeAi.releaseAnswer(first)
          await finishTurns(conversationId)
          const answered = during === 'shared post' || during === 'retracted reply'
          expect((await answers(conversationId)).includes(ordinary)).toBe(answered)
          expect(await involvementStates(conversationId)).toEqual(answered ? ['active'] : [])
        })
      } finally {
        await client.dispose()
      }
    }
  )
}

async function sendInvoice(
  chat: string,
  agent: APIRequestContext,
  uploader: APIRequestContext,
  marker: string
) {
  const upload = await uploader.post('/api/v1/files?name=invoice.pdf', {
    data: Buffer.from('%PDF-1.4\n% ' + marker + '\n%%EOF\n'),
    headers: { 'content-type': 'application/pdf' },
  })
  expect(upload.ok(), await upload.text()).toBe(true)
  const { data: file } = await upload.json()
  await fnOk(agent, 'sendAgentMessageFn', {
    conversationId: chat,
    content: '',
    attachments: [file],
  })
}

// The text model ignores a teammate's document-only turn. It can still be in
// the transcript when another customer question starts a fresh request.
for (const replace of [false, true]) {
  test(
    'an earlier PDF is ' + (replace ? 'replaced' : 'removed') + ' during an answer',
    async ({ page, request, playwright, baseURL, marker, newTeammate }) => {
      const mate = await newTeammate({ roleKey: 'admin' })
      const agent = await mate.api(playwright)
      const next = 'How much credit will I have next month? ' + marker
      const generated = 'Your account credit will carry over to next month.'
      try {
        await app.start(request)
        await withWorkflows([automaticOnly(marker)], async () => {
          const conversationId = await widgetStartConversation(page, question(marker))
          await expect(page.getByText(ordinary, { exact: true }).first()).toBeVisible({
            timeout: 20000,
          })
          await finishTurns(conversationId)
          const uploader = await apiFor(
            playwright,
            baseURL,
            createKey({ creatorEmail: mate.email, kind: 'workspace' }).key
          )
          try {
            await sendInvoice(conversationId, agent, uploader, marker)
          } finally {
            await uploader.dispose()
          }
          const pdf = (await messagesOf(conversationId)).find(
            (m) => m.sender_type === 'agent' && !m.is_internal && !m.content
          )!
          await fakeAi.script({ marker: next, reply: generated, holdAnswer: true })
          await widgetSend(page, next)
          await fakeAi.waitForHeldAnswer(next)
          await dispatched(conversationId, 3)
          await fnOk(agent, 'deleteConversationMessageFn', {
            messageId: fromUuid('conversation_msg', pdf.id),
          })
          if (replace)
            await fnOk(agent, 'sendAgentMessageFn', {
              conversationId,
              content: 'I will recalculate your balance.',
            })
          await fakeAi.releaseAnswer(next)
          await finishTurns(conversationId)
          expect((await answers(conversationId)).includes(generated)).toBe(!replace)
        })
      } finally {
        await fakeAi.clear(next)
        await agent.dispose()
      }
    }
  )
}

for (const includeCard of [false, true]) {
  test(
    'an inline image stops the answer ' + (includeCard ? 'alongside a shared post' : 'on its own'),
    async ({ page, request, playwright, marker, newTeammate }) => {
      const client = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const src = 'https://receipts.example.invalid/invoice.png'
      try {
        await page.route(src, (route) =>
          route.fulfill({
            contentType: 'image/png',
            body: Buffer.from(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
              'base64'
            ),
          })
        )
        const first = question(marker)
        await fakeAi.script({ marker: first, reply: ordinary, holdAnswer: true })
        await app.start(request)
        await withWorkflows([automaticOnly(marker)], async () => {
          const conversationId = await widgetStartConversation(page, first)
          await fakeAi.waitForHeldAnswer(first)
          await dispatched(conversationId, 2)
          const image = { type: 'image', attrs: { src } }
          const card = includeCard
            ? { type: 'quackbackEmbed', attrs: { kind: 'post', id: await sharedPostId() } }
            : null
          await fnOk(client, 'sendAgentMessageFn', {
            conversationId,
            content: '',
            contentJson: { type: 'doc', content: card ? [card, image] : [image] },
          })
          const [row] = await supportDb()`SELECT content_json AS doc FROM conversation_messages
           WHERE conversation_id=${uuidOf(conversationId)} AND sender_type='agent' AND NOT is_internal`
          expect(row.doc).toMatchObject({ content: card ? [card, image] : [image] })
          await fakeAi.releaseAnswer(first)
          await finishTurns(conversationId)
          expect(await answers(conversationId)).not.toContain(ordinary)
          expect(await involvementStates(conversationId)).toEqual([])
        })
      } finally {
        await client.dispose()
      }
    }
  )
}

async function sharedPostId() {
  const [post] =
    await supportDb()`SELECT id FROM posts WHERE deleted_at IS NULL ORDER BY id LIMIT 1`
  return fromUuid('post', post.id as string)
}

async function linkCustomerTicket(
  admin: APIRequestContext,
  conversationId: string,
  marker: string
) {
  const ticket = await fnOk<{ id: string }>(admin, 'createTicketFn', {
    type: 'customer',
    title: 'Order ' + marker,
    conversationId,
  })
  await fnOk(admin, 'linkTicketToConversationFn', { ticketId: ticket.id, conversationId })
  return ticket
}

// Both broadcasts reach the chat under a teammate's name. A reply written
// directly in the same chat or its paired ticket must still take over.
async function sendIncidentUpdate(
  admin: APIRequestContext,
  conversationId: string,
  marker: string,
  notice: string,
  reply?: string
) {
  const service = await createService(admin, 'Checkout ' + marker)
  const { id: targetId } = await createIncident(admin, {
    title: 'Payments delayed ' + marker,
    body: 'We are checking a delay.',
    services: [[service.id, 'partial_outage']],
    notifySubscribers: false,
  })
  const link = await fnOk<{ ok: boolean; linkId: string }>(admin, 'linkConversationToIncidentFn', {
    conversationId,
    targetId,
  })
  expect(link.ok).toBe(true)
  expect(await fnOk(admin, 'setLinkedReplyFn', { targetId, body: notice })).toMatchObject({
    ok: true,
  })
  const respond = (content: string) =>
    fnOk(admin, 'sendAgentMessageFn', { conversationId, content })
  if (reply) await respond(reply)
  await postUpdate(admin, targetId, 'resolved', notice, { notifySubscribers: false })

  return { metadata: { statusIncidentLinkId: link.linkId }, respond }
}

async function sendTrackerUpdate(
  admin: APIRequestContext,
  conversationId: string,
  marker: string,
  notice: string,
  reply?: string
) {
  const ticket = await linkCustomerTicket(admin, conversationId, marker)
  const tracker = await fnOk<{ id: string }>(admin, 'createTicketFn', {
    type: 'tracker',
    title: 'Payment delays ' + marker,
  })
  await fnOk(admin, 'linkTicketToTrackerFn', { trackerTicketId: tracker.id, ticketId: ticket.id })
  const respond = (content: string) =>
    fnOk(admin, 'sendTicketMessageFn', { ticketId: ticket.id, content })
  if (reply) await respond(reply)
  await fnOk(admin, 'sendTicketMessageFn', {
    ticketId: tracker.id,
    content: notice,
    replyAll: true,
  })
  return { metadata: { repliedAllFromTicketId: tracker.id }, respond }
}

for (const [source, sendUpdate] of [
  ['a planned incident update', sendIncidentUpdate],
  ['a tracker reply to all', sendTrackerUpdate],
] as const) {
  for (const [outcome, order] of [
    ['answer', 'none'],
    ['handoff', 'none'],
    ['answer', 'before'],
    ['handoff', 'before'],
    ['answer', 'after'],
    ['handoff', 'after'],
  ] as const) {
    const title = order === 'none' ? outcome : outcome + ', direct reply ' + order
    test(
      source + ' during an AI turn (' + title + ')',
      async ({ page, request, playwright, marker, newTeammate }) => {
        const mate = await newTeammate({ roleKey: 'admin' })
        const admin = await mate.api(playwright)
        const first =
          outcome === 'handoff' ? 'Can a person help with my refund? ' + marker : question(marker)
        const next = 'Do I still have a credit? ' + marker
        const credit = 'Your account has no credit left.'
        const notice = 'Card payments are working again.'
        const reply = 'I will look up that invoice for you.'
        try {
          if (sendUpdate === sendIncidentUpdate)
            await patchSettings({
              feature_flags: { statusPage: true },
              metadata: { 'statusSettings.enabled': true },
            })
          if (outcome === 'handoff')
            await scriptAssistantOutcome(first, 'explicit_request', { holdAnswer: true })
          else await fakeAi.script({ marker: first, reply: ordinary, holdAnswer: true })
          await app.start(request)
          await withWorkflows([automaticOnly(marker)], async () => {
            const conversationId = await widgetStartConversation(page, first)
            await fakeAi.waitForHeldAnswer(first)
            await dispatched(conversationId, 2)
            const { metadata, respond } = await sendUpdate(
              admin,
              conversationId,
              marker,
              notice,
              order === 'before' ? reply : undefined
            )
            await expect
              .poll(
                async () =>
                  (await messagesOf(conversationId)).find((row) => row.content === notice),
                { timeout: 20000 }
              )
              .toMatchObject({
                principal_id: uuidOf(mate.principalId),
                metadata,
              })
            // Wait for the announcement in the chat before sending a later
            // reply through the same person's inbox or paired ticket.
            if (order === 'after') await respond(reply)
            await fakeAi.releaseAnswer(first)
            await finishTurns(conversationId)
            const saved = await answers(conversationId)
            const row = await conversationRow(conversationId)
            expect(row.assigned_agent_principal_id).toBe(uuidOf(mate.principalId))
            if (order !== 'none') {
              expect(saved).toEqual(order === 'before' ? [reply, notice] : [notice, reply])
              await expectNoHandoff(conversationId)
            } else if (outcome === 'handoff') {
              expect(saved).toEqual([notice, 'A teammate will pick this up ' + first])
              expect(await involvementStates(conversationId)).toEqual(['handed_off'])
              expect(row.waiting_since).not.toBeNull()
              expect(await handoffNotices(conversationId)).toHaveLength(1)
            } else {
              expect(saved).toEqual([notice, ordinary])
              // Pairing puts future questions under the ticket workflow.
              // Only ordinary chats should start another automatic turn.
              if (sendUpdate === sendTrackerUpdate) return
              await fakeAi.script({ marker: next, reply: credit })
              await widgetSend(page, next)
              await expect(page.getByText(credit, { exact: true }).first()).toBeVisible({
                timeout: 20000,
              })
              await finishTurns(conversationId)
              expect(await answers(conversationId)).toEqual([notice, ordinary, credit])
            }
          })
        } finally {
          if (sendUpdate === sendIncidentUpdate) await deleteMadeIncidents(admin)
          await admin.dispose()
          await fakeAi.clear(first)
          await fakeAi.clear(next)
        }
      }
    )
  }
}

// Observe the actual frames. A late preview may disappear as soon as the
// request ends, before a DOM assertion sees it.
async function observeTurn(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  const seen = { typing: 0, activity: 0, preview: 0 }
  await cdp.send('Network.enable')
  cdp.on('Network.eventSourceMessageReceived', ({ eventName, data }) => {
    if (eventName === 'typing') seen.typing++
    if (eventName === 'assistant_activity') seen.activity++
    if (eventName === 'assistant_delta' && JSON.parse(data).text) seen.preview++
  })
  return seen
}

for (const entry of ['automatic', 'workflow'] as const) {
  for (const from of ['chat', 'ticket'] as const) {
    for (const pending of ['answer', 'handoff'] as const) {
      for (const delay of [false, true]) {
        test(`a public reply stops the preview (${entry}, ${from}, pending ${pending}${delay ? ', delayed save' : ''})`, async ({
          page,
          marker,
          request,
          newTeammate,
          playwright,
        }) => {
          const person = await newTeammate({ roleKey: 'admin' })
          const api = await person.api(playwright)
          const question = 'Please check my refund. ' + marker
          const source = entry === 'workflow' ? instructions(marker) : question
          const answer = 'The refund is on its way to your card.'
          const live = await observeTurn(page)
          try {
            // A second model round after a tool call can refresh the activity
            // status as well as streaming the proposed answer.
            const reply = { text: 'I am checking your refund.', citations: [] }
            if (pending === 'handoff') {
              await fakeAi.script({ marker: source, json: reply })
              await fakeAi.script({
                marker: source,
                times: 2,
                holdAnswer: true,
                toolCalls: [
                  {
                    name: 'handoff_to_human',
                    arguments: {
                      reason: 'explicit_request',
                      customerNeed: 'Missing refund',
                      attempted: [],
                      recommendedNextStep: 'Check the refund',
                    },
                  },
                ],
              })
            } else {
              await fakeAi.script({ marker: source, json: reply, holdAnswer: true })
            }
            await app.start(request)
            const rule = entry === 'workflow' ? opening(marker, false) : automaticOnly(marker)
            if (entry === 'workflow') {
              rule.graph.nodes = rule.graph.nodes.map((node) =>
                node.id === 'billing' || node.id === 'other'
                  ? {
                      id: node.id,
                      type: 'action',
                      action: { type: 'set_priority', priority: 'high' },
                    }
                  : node
              )
            }
            await withWorkflows([rule], async ([wid]) => {
              const chat = await widgetStartConversation(page, question)
              await fakeAi.waitForHeldAnswer(source)
              await dispatched(chat, 2)
              if (entry === 'workflow')
                expect((await waitForRun(chat, wid, 'waiting')).cursor.waitKind).toBe('assistant')
              await expect.poll(() => live.activity, { timeout: 15000 }).toBeGreaterThan(0)
              if (from === 'chat') {
                await fnOk(api, 'sendAgentMessageFn', { conversationId: chat, content: answer })
              } else {
                const ticket = await linkCustomerTicket(api, chat, marker)
                await fnOk(api, 'sendTicketMessageFn', { ticketId: ticket.id, content: answer })
              }
              await expect(page.getByText(answer, { exact: true }).first()).toBeVisible({
                timeout: 15000,
              })
              await expect(page.getByText(activityText)).toHaveCount(0)
              const before = { ...live }
              const other = await page.context().newPage()
              const replay = await observeTurn(other)
              try {
                await other.goto('/widget?c=' + encodeURIComponent(chat))
                await expect(other.getByText(answer, { exact: true }).first()).toBeVisible({
                  timeout: 15000,
                })
                // A typing event proves both subscriptions have flushed any
                // buffered frames. It does not post another message.
                async function flush() {
                  const a = live.typing
                  const b = replay.typing
                  await expect
                    .poll(
                      async () => {
                        await fnOk(api, 'sendConversationTypingFn', { conversationId: chat })
                        return live.typing > a && replay.typing > b
                      },
                      { timeout: 15000 }
                    )
                    .toBe(true)
                }
                await flush()
                expect.soft(replay.activity, 'reconnect').toBe(0)

                if (delay) {
                  await supportDb().begin(async (tx) => {
                    await tx`SET LOCAL lock_timeout='12s'`
                    await tx`SET LOCAL idle_in_transaction_session_timeout='45s'`
                    const row = await conversationRow(chat)
                    const [gate] = await tx`SELECT pg_backend_pid() AS pid FROM conversations
                       WHERE id=${row.id as string} FOR NO KEY UPDATE`
                    await fakeAi.releaseAnswer(source)
                    await pollFor(
                      'the answer to reach the chat row before it can commit',
                      async () => {
                        const [blocked] = await supportDb()`SELECT pid FROM pg_stat_activity
                         WHERE datname=current_database() AND usename=current_user
                         AND ${gate.pid}=ANY(pg_blocking_pids(pid))
                         AND (query ILIKE '%update%conversations%set%last_message_at%' OR query ILIKE '%from%conversations%for%update%')`
                        return blocked
                      },
                      { timeoutMs: 17000 }
                    )
                    await flush()
                    expect(await answers(chat)).toEqual([answer])
                    expect.soft(live.preview, 'before the blocked save').toBe(before.preview)
                    expect.soft(live.activity, 'before the blocked save').toBe(before.activity)
                  })
                } else {
                  await fakeAi.releaseAnswer(source)
                }
                await finishTurns(chat)
                await flush()
                expect.soft(live.preview, 'original tab').toBe(before.preview)
                expect.soft(live.activity, 'original tab').toBe(before.activity)
                expect.soft(replay.preview, 'new tab').toBe(0)
                expect.soft(replay.activity, 'new tab').toBe(0)
                expect(await answers(chat)).toEqual([answer])
                await expectNoHandoff(chat)
              } finally {
                await other.close()
              }
            })
          } finally {
            await fakeAi.clear(source)
            await api.dispose()
          }
        })
      }
    }
  }
}

test('a handoff after a failed answer stops further replies from the previous turn', async ({
  page,
  request,
  marker,
}) => {
  const first = instructions(marker)
  const next = 'Can someone check the refund on this invoice? ' + marker
  try {
    await fakeAi.script({
      marker: first,
      json: { text: 'I am still checking.', citations: [] },
      holdAnswer: true,
    })
    await fakeAi.script({ marker: next, status: 400 })
    await app.start(request)
    const rule = opening(marker, false)
    rule.graph.nodes = rule.graph.nodes.map((node) =>
      node.id === 'billing' || node.id === 'other'
        ? { id: node.id, type: 'action', action: { type: 'set_priority', priority: 'high' } }
        : node
    )
    const live = await observeTurn(page)
    await withWorkflows([rule], async ([id]) => {
      const chat = await widgetStartConversation(page, question(marker))
      await fakeAi.waitForHeldAnswer(first)
      await dispatched(chat, 2)
      expect((await waitForRun(chat, id, 'waiting')).cursor.waitKind).toBe('assistant')
      const activity = page.getByText(activityText)
      await expect(activity.first()).toBeVisible({ timeout: 15000 })
      await widgetSend(page, next)
      await dispatched(chat, 3)
      await expect(page.getByText(transferNotice, { exact: true }).first()).toBeVisible({
        timeout: 15000,
      })
      expect(await involvementStates(chat)).toEqual(['handed_off'])
      // A system notice leaves the current activity to expire. No new frames should follow.
      const before = { ...live }
      await fakeAi.releaseAnswer(first)
      await finishTurns(chat)
      expect(await answers(chat)).toEqual([])
      expect(await handoffNotices(chat)).toHaveLength(1)
      expect(live.preview).toBe(before.preview)
      expect(live.activity).toBe(before.activity)
      await expect(activity).toHaveCount(0, { timeout: 25000 })
    })
  } finally {
    await fakeAi.clear(first)
    await fakeAi.clear(next)
  }
})
