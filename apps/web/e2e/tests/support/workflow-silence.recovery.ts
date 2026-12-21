import { execFileSync } from 'node:child_process'
import type { APIRequestContext, Page } from '@playwright/test'
import { fromUuid, toUuid, type ConversationId } from '@quackback/ids'
import {
  attrChain,
  fireWaitJobsNow,
  waitForRun,
  runEventKinds,
  waitJobsOf,
  messagesOf,
  doc,
  conversationRow,
  submitInboxReply,
  runsFor,
  setScopeAttribute,
  widgetSend,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { adminWrite } from '../../support/widget-portal'
import { RecoveryApp } from '../../support/recovery-app'
import { minutesFromNow, runSweep } from '../../support/sweeps'

// Run the real sweep at explicit times. Hold only the dispatch worker
// until the outbox and event workers have prepared this chat's reminder.
const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request, { pauseDispatch: true }))
test.afterEach(() => app.crash())
test.afterAll(() => app.teardown())

const key = 'e2e_silence'
function rule(marker: string, who: 'customer' | 'teammate', minutes: number): WorkflowSpec {
  return {
    name: marker,
    class: 'background',
    triggerType: `conversation.${who}_unresponsive`,
    triggerSettings: { inactivityMinutes: minutes },
    live: true,
    graph: attrChain(key, marker, [
      { id: 'close', type: 'action', action: { type: 'close', lifecycle: 'auto_closed' } },
    ]),
  }
}

// The inbox can display an optimistic reply before PostgreSQL commits it.
// The test must never crash the app until this exact chat has the new turn.
async function teammateReply(page: Page, chat: string, text: string) {
  await submitInboxReply(page, chat, text)
  await expect
    .poll(async () =>
      (await messagesOf(chat)).filter(
        (m) => m.sender_type === 'agent' && !m.is_internal && m.content === text
      )
    )
    .toHaveLength(1)
  await expect.poll(async () => (await conversationRow(chat)).waiting_since).toBeNull()
}

async function queued(id: string, chat: string) {
  return pollFor(
    'a real workflow job for this silence',
    async () => {
      const [row] = await supportDb()`SELECT job_id FROM job_queue
      WHERE queue = 'workflow-dispatch' AND status = 'pending'
        AND payload->'event'->'data'->>'workflowId' = ${id}
        AND payload->'event'->'data'->>'conversationId' = ${chat}`
      return row?.job_id as string | undefined
    },
    { timeoutMs: 20_000 }
  )
}

async function release(request: APIRequestContext, job: string, previousWebRoot?: string) {
  await app.crash()
  await app.start(request, { previousWebRoot })
  return pollFor(
    'the held dispatch to finish',
    async () => {
      const [row] = await supportDb()`SELECT status, payload->'progress'->'skipped' AS skipped
        FROM job_queue WHERE job_id = ${job}`
      return row?.status === 'succeeded' ? row : null
    },
    { timeoutMs: 20_000 }
  )
}

for (const scenario of [
  'the customer replies',
  'another silence begins',
  'the teammate replies',
] as const) {
  test(`a queued close is obsolete when ${scenario}`, async ({
    page,
    request,
    browser,
    newTeammate,
    marker,
  }) => {
    const customer = scenario !== 'the teammate replies'
    const minutes = customer ? 12000 : 13000
    const mate = await newTeammate({ roleKey: 'admin' })
    const inbox = await mate.newPage(browser)
    await withWorkflows(
      [rule(marker, customer ? 'customer' : 'teammate', minutes)],
      async ([id]) => {
        const chat = await widgetStartConversation(page, marker)
        await setScopeAttribute(chat, key, marker)
        const uuid = toUuid(chat as ConversationId)
        const sql = supportDb()
        if (customer) {
          await teammateReply(inbox, chat, 'Is it working now?')
          await sql`UPDATE conversations SET last_message_at = ${minutesFromNow(-minutes - 4)}
          WHERE id = ${uuid} AND waiting_since IS NULL`
        } else {
          await sql`UPDATE conversations SET waiting_since = ${minutesFromNow(-minutes - 4)}
          WHERE id = ${uuid} AND waiting_since IS NOT NULL`
        }
        await runSweep(request, 'workflow-sweep')
        const job = await queued(id, chat)

        if (customer) {
          await widgetSend(page, `I still need help. ${marker}`)
          await expect.poll(async () => (await conversationRow(chat)).waiting_since).toBeTruthy()
        }
        if (scenario === 'another silence begins') {
          await teammateReply(inbox, chat, 'Could you try the new link?')
          // The replacement silence also qualifies. Checking only the elapsed
          // minutes, or only which side is waiting, would close the wrong one.
          await sql`UPDATE conversations SET last_message_at = ${minutesFromNow(-minutes - 1)}
          WHERE id = ${uuid} AND waiting_since IS NULL`
        } else if (!customer) {
          await teammateReply(inbox, chat, 'I am here to help.')
        }
        const receipt = await release(request, job)
        expect(receipt.skipped).toEqual({ workflowId: id, reason: 'silence_ended' })
        expect.soft((await conversationRow(chat)).status).toBe('open')
        expect(await runsFor(chat, id)).toEqual([])
      }
    )
  })
}

for (const late of [5, 20]) {
  test(`a dispatch backlog of ${late} minutes still closes a silent chat`, async ({
    page,
    request,
    marker,
  }) => {
    const minutes = 14000
    await withWorkflows([rule(marker, 'teammate', minutes)], async ([id]) => {
      const chat = await widgetStartConversation(page, marker)
      await setScopeAttribute(chat, key, marker)
      await supportDb()`UPDATE conversations SET waiting_since = ${minutesFromNow(-minutes - late - 1)}
        WHERE id = ${toUuid(chat as ConversationId)}`
      // Run the sweep against the earlier time. The actual worker starts now.
      await runSweep(request, 'workflow-sweep', { asOf: minutesFromNow(-late) })
      const job = await queued(id, chat)
      const receipt = await release(request, job)
      expect(receipt.skipped).toBeNull()
      expect.soft((await conversationRow(chat)).status).toBe('closed')
      expect(await runsFor(chat, id)).toHaveLength(1)
    })
  })
}

test('two silence sweeps can reach the 201st chat without repeating the first 200', async ({
  page,
  request,
  marker,
}) => {
  test.setTimeout(180_000)
  const minutes = 17000
  const sql = supportDb()
  const wf = rule(marker, 'teammate', minutes)
  wf.graph = attrChain(key, marker, [
    { id: 'raise', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
  ])
  await withWorkflows([wf], async ([id]) => {
    const chat = await widgetStartConversation(page, marker)
    const attrs = { [key]: { v: marker, src: 'teammate', at: new Date().toISOString() } }
    const anchor = minutesFromNow(-minutes - 2)
    const conversations = await sql<{ id: string }[]>`WITH batch AS (
      INSERT INTO conversations (id, visitor_principal_id, channel, last_message_at, waiting_since, custom_attributes)
      SELECT gen_random_uuid(), visitor_principal_id, channel, ${anchor}, ${anchor}, ${sql.json(attrs)}
      FROM conversations CROSS JOIN generate_series(1, 201) WHERE id = ${toUuid(chat as ConversationId)}
      RETURNING id, visitor_principal_id
    )
    INSERT INTO conversation_messages (id, conversation_id, principal_id, sender_type, content, created_at)
    SELECT gen_random_uuid(), id, visitor_principal_id, 'visitor', ${marker}, ${anchor} FROM batch
    RETURNING conversation_id AS id`
    const ids = conversations.map((row) => row.id)
    const chats = ids.map((id) => fromUuid('conversation', id))
    const count = async () => {
      const [row] = await sql`SELECT count(*)::integer AS n FROM events
        WHERE type = 'conversation.teammate_unresponsive' AND payload->>'workflowId' = ${id}`
      return row.n as number
    }
    try {
      const first = await runSweep(request, 'workflow-sweep')
      expect(first.result.silence).toEqual({ queued: 200, deferred: 1, expired: 0 })
      expect(await count()).toBe(200)
      const second = await runSweep(request, 'workflow-sweep')
      expect(second.result.silence).toEqual({ queued: 1, deferred: 0, expired: 0 })
      expect(await count()).toBe(201)
      // Let the relay finish before restarting with dispatch enabled. A
      // partial relay would make this batch test wait for a separate lease.
      await pollFor(
        'all distinct reminders to queue',
        async () => {
          const [row] = await sql`SELECT count(*)::integer AS n FROM job_queue
          WHERE queue = 'workflow-dispatch' AND status = 'pending'
            AND payload->'event'->'data'->>'workflowId' = ${id}`
          return row.n === 201 ? row : null
        },
        { timeoutMs: 45000 }
      )
      await app.crash()
      await app.start(request)
      await pollFor(
        'all silence jobs to finish',
        async () => {
          const [row] = await sql`SELECT count(*)::integer AS n FROM job_queue
          WHERE queue = 'workflow-dispatch' AND status = 'succeeded'
            AND payload->'event'->'data'->>'workflowId' = ${id}`
          return row.n === 201 ? row : null
        },
        { timeoutMs: 110_000, intervalMs: 500 }
      )
      const [result] =
        await sql`SELECT count(*)::int AS n, count(distinct c.id)::int AS distinct_chats
        FROM conversations c JOIN workflow_runs r ON c.id = r.conversation_id
        WHERE c.id IN ${sql(ids)} AND c.priority = 'urgent' AND r.state = 'done'`
      expect(result).toEqual({ n: 201, distinct_chats: 201 })
      // Each priority change can queue its own event. Don't strand a
      // backlog ahead of the next test's timed crash.
      await pollFor(
        'this batch of priority events to drain',
        async () => {
          const [busy] = await sql`SELECT id FROM job_queue WHERE queue = 'workflow-dispatch'
          AND status IN ('pending', 'running')
          AND payload->'event'->>'type' = 'conversation.priority_changed'
          AND payload->'event'->'data'->'conversation'->>'id' IN ${sql(chats)}
          LIMIT 1`
          return busy ? null : true
        },
        { timeoutMs: 60_000, intervalMs: 500 }
      )
    } finally {
      await sql`DELETE FROM conversations WHERE id IN ${sql(ids)}`
    }
  })
})

test('a sweep outage counts a missed window once without closing the old chat', async ({
  page,
  request,
  marker,
}) => {
  const minutes = 16400
  await withWorkflows([rule(marker, 'teammate', minutes)], async ([id]) => {
    const chat = await widgetStartConversation(page, marker)
    await setScopeAttribute(chat, key, marker)
    await supportDb()`UPDATE conversations SET waiting_since = ${minutesFromNow(-minutes - 19)}
      WHERE id = ${toUuid(chat as ConversationId)}`
    try {
      const early = await runSweep(request, 'workflow-sweep', { asOf: minutesFromNow(-20) })
      expect(early.result.silence).toMatchObject({ queued: 0, expired: 0 })
      const late = await runSweep(request, 'workflow-sweep')
      expect(late.result.silence).toEqual({ queued: 0, deferred: 0, expired: 1 })
      const next = await runSweep(request, 'workflow-sweep')
      expect(next.result.silence).toMatchObject({ queued: 0, expired: 0 })
      expect(
        await supportDb()`SELECT id FROM events WHERE payload->>'workflowId' = ${id}`
      ).toHaveLength(0)
      expect((await conversationRow(chat)).status).toBe('open')
    } finally {
      // A repeat in the next 15 minutes must not count a previous fixture's outage.
      await supportDb()`UPDATE conversations SET waiting_since = last_message_at
        WHERE id = ${toUuid(chat as ConversationId)}`
    }
  })
})

test('a restarted silence job rechecks a reply before its first reminder commits', async ({
  page,
  request,
  browser,
  newTeammate,
  marker,
}) => {
  const mate = await newTeammate({ roleKey: 'admin' })
  const inbox = await mate.newPage(browser)
  const minutes = 17000
  const workflow = rule(marker, 'customer', minutes)
  const reminder = 'Closing this chat after a week of inactivity.'
  workflow.graph = attrChain(key, marker, [
    { id: 'remind', type: 'message', body: doc(reminder) },
    { id: 'close', type: 'action', action: { type: 'close', lifecycle: 'auto_closed' } },
  ])
  await withWorkflows([workflow], async ([id]) => {
    const sql = supportDb()
    const chat = await widgetStartConversation(page, marker)
    await setScopeAttribute(chat, key, marker)
    await teammateReply(inbox, chat, 'Did you receive the receipt?')
    const cid = toUuid(chat as ConversationId)
    await sql`UPDATE conversations SET last_message_at = ${minutesFromNow(-minutes - 4)}
      WHERE id = ${cid} AND waiting_since IS NULL`
    await runSweep(request, 'workflow-sweep')
    const job = await queued(id, chat)
    await app.crash()

    // Let the start (including its shared lock) commit. Block just this
    // conversation's first message transaction until its worker dies.
    const gate = await sql.reserve()
    try {
      await gate`BEGIN`
      await gate`SET LOCAL idle_in_transaction_session_timeout = '60s'`
      const [lock] = await gate`SELECT pg_backend_pid() AS pid FROM conversations
        WHERE id = ${cid} FOR SHARE`
      await app.start(request)
      await pollFor(
        'reminder waiting to update this conversation',
        async () => {
          const [row] = await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND ${lock.pid} = ANY(pg_blocking_pids(pid))
          AND query ILIKE '%update%conversations%last_message_preview%'`
          return row
        },
        { timeoutMs: 20000 }
      )
      await app.crash()
    } finally {
      await gate`ROLLBACK`
      gate.release()
    }
    const [run] = await runsFor(chat, id)
    expect(run.state).toBe('running')
    expect(await messagesOf(chat)).toHaveLength(2)

    await app.start(request, { pauseDispatch: true })
    await widgetSend(page, `Please keep this open. I still need help. ${marker}`)
    await expect.poll(async () => (await conversationRow(chat)).waiting_since).toBeTruthy()
    // The retry can beat the new reply's own interrupt through a backlog.
    // Only hold this test's reply job. The customer message is durable.
    const reply = await pollFor('the reply to queue', async () => {
      const [row] = await sql`SELECT id FROM job_queue
        WHERE queue = 'workflow-dispatch' AND status = 'pending'
          AND payload->'event'->'data'->'message'->>'conversationId' = ${chat}
          AND payload->'event'->'data'->'message'->>'senderType' = 'visitor'`
      return row
    })
    await app.crash()
    await sql`UPDATE job_queue SET run_at = now() + interval '2 minutes' WHERE id = ${reply.id}`
    try {
      const expired = await sql`UPDATE job_queue SET locked_until = now() - interval '1 minute'
        WHERE job_id = ${job} AND status = 'running' AND attempts = 1 RETURNING id`
      expect(expired).toHaveLength(1)
      await app.start(request)
      await pollFor(
        'silence job to retry',
        async () => {
          const [row] = await sql`SELECT id FROM job_queue WHERE job_id = ${job}
          AND status = 'succeeded' AND attempts = 2`
          return row
        },
        { timeoutMs: 20000 }
      )
      expect.soft((await conversationRow(chat)).status).toBe('open')
      expect.soft((await messagesOf(chat)).map((m) => m.content)).not.toContain(reminder)
      const [receipt] = await sql`SELECT payload->'progress'->'skipped' AS skipped
        FROM job_queue WHERE job_id = ${job}`
      expect(receipt.skipped).toEqual({ workflowId: id, reason: 'silence_ended' })
      expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'interrupted' }])
    } finally {
      await sql`UPDATE job_queue SET run_at = now() WHERE id = ${reply.id} AND status = 'pending'`
    }
  })
})

// Freeze a teammate at the outbox insert, after they own the chat row.
// Both notice and close must see the reply when the lock is released.
async function raceReply(admin: APIRequestContext, chat: string, runId: string, notice: boolean) {
  const sql = supportDb()
  // First wait for the restarted worker's startup pass to finish its own
  // write to events. The workflow dispatch queue stays paused.
  await adminWrite(admin, 'note', chat, 'Checking the payment.')
  await pollFor('the note to reach the event worker', async () => {
    const [row] = await sql`SELECT id FROM events WHERE type='message.note_created'
      AND entity_id=${chat} AND published_at IS NOT NULL`
    return row
  })
  let reply: Promise<unknown> | undefined
  try {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL idle_in_transaction_session_timeout='35s'`
      await tx`LOCK TABLE events IN SHARE MODE`
      const [gate] = await tx`SELECT pg_backend_pid() AS pid`
      reply = adminWrite(admin, 'reply', chat, 'I am checking on the payment.').catch(
        (err: unknown) => err
      )
      const writer = await pollFor('the reply to reach the outbox', async () => {
        const [row] = await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%events%'`
        return row
      })
      expect(await fireWaitJobsNow(runId)).toBe(1)
      await pollFor('the workflow write behind the teammate', async () => {
        const [row] = await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND pid <> ${writer.pid} AND query ILIKE ${notice ? '%update%conversations%set%' : '%select%conversations%'}
          AND ${writer.pid}=ANY(pg_blocking_pids(pid))`
        return row
      })
      if (!notice) {
        const [claim] = await tx`SELECT cursor->'checkpoint'->>'inFlight' AS action
          FROM workflow_runs WHERE id=${runId}`
        expect(claim.action).toBe('close')
      }
    })
  } finally {
    if (reply) expect(await reply).toMatchObject({ id: expect.any(String) })
  }
}

// Hold the visitor's event processing, leaving the actual timer worker
// free to act on a chat whose newer messages are already committed.
for (const reply of [
  'customer',
  'teammate',
  'during notice',
  'repaired after reply',
  'repaired while quiet',
  'earlier timestamp',
  'note',
  'none',
] as const) {
  test(`after a silence reminder the timer rechecks the transcript (${reply})`, async ({
    page,
    request,
    newTeammate,
    playwright,
    marker,
  }) => {
    const minutes = 19000
    const workflow = rule(marker, 'customer', minutes)
    const reminder = 'Do you still need help? Just reply here.'
    const notice = 'Closing this conversation due to inactivity.'
    workflow.triggerSettings = { inactivityMinutes: minutes, onActionFailure: 'continue' }
    workflow.graph = attrChain(key, marker, [
      { id: 'remind', type: 'message', body: doc(reminder) },
      { id: 'later', type: 'wait', seconds: 172800 },
      // The template goes straight to Close. Also exercise an author
      // adding a notice before the close and a later, unrelated action.
      ...(reply === 'teammate' ? [] : [{ id: 'notice', type: 'message', body: doc(notice) }]),
      { id: 'close', type: 'action', action: { type: 'close', lifecycle: 'auto_closed' } },
      { id: 'extra', type: 'action', action: { type: 'set_priority', priority: 'high' } },
    ])
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    try {
      await withWorkflows([workflow], async ([id]) => {
        const chat = await widgetStartConversation(page, marker)
        await setScopeAttribute(chat, key, marker)
        await adminWrite(admin, 'reply', chat, 'Did the payment go through?')
        const sql = supportDb()
        const uuid = toUuid(chat as ConversationId)
        const aged =
          await sql`UPDATE conversations SET last_message_at=${minutesFromNow(-minutes - 4)}
          WHERE id=${uuid} AND waiting_since IS NULL RETURNING id`
        expect(aged).toHaveLength(1)
        await runSweep(request, 'workflow-sweep')
        await release(request, await queued(id, chat))
        const run = await waitForRun(chat, id, 'waiting')
        expect((await messagesOf(chat)).filter((m) => m.content === reminder)).toHaveLength(1)
        await app.crash()
        await app.start(request, { pauseDispatch: true })
        if (
          reply === 'customer' ||
          reply === 'earlier timestamp' ||
          reply === 'repaired after reply'
        ) {
          await widgetSend(page, 'I still need help. ' + marker)
          if (reply === 'earlier timestamp') {
            // PostgreSQL now() reflects transaction start. A later commit
            // can have a timestamp before the previous public message.
            const changed = await sql`UPDATE conversation_messages
              SET created_at=now()-interval '1 hour'
              WHERE conversation_id=${uuid} AND content=${'I still need help. ' + marker}
              RETURNING id`
            expect(changed).toHaveLength(1)
          }
        }
        if (reply === 'note') await adminWrite(admin, 'note', chat, 'Keep for our records.')
        expect((await runsFor(chat, id))[0].state).toBe('waiting')
        if (reply === 'teammate' || reply === 'during notice') {
          await raceReply(admin, chat, run.id, reply === 'during notice')
        } else if (reply === 'repaired after reply' || reply === 'repaired while quiet') {
          // Force the real sweep to replace a missing, overdue timer after
          // any reply has committed. Its dispatch is still on hold.
          expect(run.cursor.silenceReplies).toBeGreaterThan(0)
          const [job] = await waitJobsOf(run.id)
          const lost = await sql`DELETE FROM job_queue WHERE queue='workflow-wait'
            AND dedupe_key=${job.dedupe_key} AND status='pending' RETURNING id`
          expect(lost).toHaveLength(1)
          await sql`UPDATE workflow_runs
            SET cursor=jsonb_set(cursor, '{waitStartedAt}', to_jsonb(now()-interval '3 days'))
            WHERE id=${run.id}`
          await runSweep(request, 'workflow-sweep')
          expect(await runEventKinds(run.id)).toContain('swept_rescheduled')
          const [repaired] = await runsFor(chat, id)
          expect(repaired.cursor.silenceReplies).toBe(run.cursor.silenceReplies)
        } else expect(await fireWaitJobsNow(run.id)).toBe(1)
        await expect
          .poll(async () => (await waitJobsOf(run.id))[0]?.status, { timeout: 15000 })
          .toBe('succeeded')
        const quiet = reply === 'none' || reply === 'note' || reply === 'repaired while quiet'
        const conversation = await conversationRow(chat)
        expect.soft(conversation.status).toBe(quiet ? 'closed' : 'open')
        expect
          .soft((await messagesOf(chat)).filter((m) => m.content === notice))
          .toHaveLength(quiet ? 1 : 0)
        const [events] = await sql`SELECT count(*)::int AS n FROM events WHERE entity_id=${chat}
          AND type='conversation.status_changed' AND payload->>'newStatus'='closed'`
        expect.soft(events.n).toBe(quiet ? 1 : 0)
        if (!quiet) {
          expect.soft(conversation.priority).not.toBe('high')
          expect.soft(await runEventKinds(run.id)).toContain('silence_ended')
        }
        expect(await runsFor(chat, id)).toMatchObject([
          { id: run.id, state: quiet ? 'done' : 'interrupted' },
        ])
      })
    } finally {
      await admin.dispose()
    }
  })
}

function previousReminderWorker() {
  const previousWebRoot = process.env.E2E_REMINDER_LEGACY_WEB
  if (previousWebRoot) {
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: previousWebRoot,
      encoding: 'utf8',
    }).trim()
    expect([
      'ab5db47b844291ba7eb647041dc8fbdee107e4bf',
      'a18e659096d6151a3be16cc838f99aa8d57a1cba',
    ]).toContain(revision)
    test.info().annotations.push({ type: 'upgrade', description: revision })
  }
  return previousWebRoot
}

for (const answer of [true, false]) {
  test(`upgrade holds a reminder with no reply count (${answer ? 'answered' : 'quiet'})`, async ({
    page,
    request,
    newTeammate,
    playwright,
    marker,
  }) => {
    const previousWebRoot = previousReminderWorker()
    if (previousWebRoot) {
      await app.crash()
      await app.start(request, { previousWebRoot, pauseDispatch: true })
    }
    const markerText = 'Do you still need help?'
    const notice = 'Closing the conversation due to inactivity.'
    const minutes = 18000
    const workflow = rule(marker, 'customer', minutes)
    workflow.graph = attrChain(key, marker, [
      { id: 'check', type: 'message', body: doc(markerText) },
      { id: 'later', type: 'wait', seconds: 172800 },
      { id: 'notice', type: 'message', body: doc(notice) },
      { id: 'close', type: 'action', action: { type: 'close', lifecycle: 'auto_closed' } },
    ])
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    try {
      await withWorkflows([workflow], async ([id]) => {
        const chat = await widgetStartConversation(page, marker)
        await setScopeAttribute(chat, key, marker)
        await adminWrite(admin, 'reply', chat, 'Did the refund arrive?')
        const sql = supportDb()
        await sql`UPDATE conversations SET last_message_at=${minutesFromNow(-minutes - 4)}
        WHERE id=${toUuid(chat as ConversationId)} AND waiting_since IS NULL`
        await runSweep(request, 'workflow-sweep')
        await release(request, await queued(id, chat), previousWebRoot)
        const run = await waitForRun(chat, id, 'waiting')
        expect((await messagesOf(chat)).filter((m) => m.content === markerText)).toHaveLength(1)
        if (previousWebRoot) expect(run.cursor).not.toHaveProperty('silenceReplies')
        else {
          // The normal suite models a pre-count wait after a real park.
          expect(run.cursor.silenceReplies).toBe(2)
          await sql`UPDATE workflow_runs SET cursor=cursor - 'silenceReplies' WHERE id=${run.id}`
        }
        await app.crash()
        await app.start(request, { pauseDispatch: true })
        if (answer) await widgetSend(page, 'It is still missing. ' + marker)
        expect(await fireWaitJobsNow(run.id)).toBe(1)
        await expect
          .poll(async () => (await waitJobsOf(run.id))[0]?.status, { timeout: 15000 })
          .toBe('succeeded')

        // The original transcript length cannot be inferred even when this
        // happens to be a quiet conversation. Require a verified decision.
        expect.soft((await conversationRow(chat)).status).toBe('open')
        expect.soft((await messagesOf(chat)).filter((m) => m.content === notice)).toHaveLength(0)
        expect.soft(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'waiting' }])
        expect(await runEventKinds(run.id)).toContain('reminder_review_required')
      })
    } finally {
      await admin.dispose()
    }
  })
}
