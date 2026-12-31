/** Inbox status changes and their outbox events must survive or fail together.
 * Use the real inbox control, then let the restarted worker process the close. */
import { toUuid, type ConversationId } from '@quackback/ids'
import {
  doc,
  emailConversation,
  fireWaitJobsNow,
  markerChain,
  messagesOf,
  runEventKinds,
  runsFor,
  waitForDispatch,
  waitForRun,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { emailLogForConversation, mailsMatching, mailText } from '../../support/email-journeys'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { fnOk } from '../../support/sla-csat'
import { minutesFromNow, runSweep } from '../../support/sweeps'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(async ({ request }) => {
  await app.setup()
  await app.start(request)
})
test.afterEach(() => app.teardown())

async function dispatch(chat: string, kind: string) {
  return pollFor(
    'the ' + kind + ' dispatch to finish',
    async () => {
      const [row] = await supportDb()`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch'
      AND status='succeeded' AND payload#>>'{event,type}'=${kind} AND payload#>>'{event,data,conversation,id}'=${chat}`
      return row
    },
    { timeoutMs: 20000 }
  )
}

async function snapshot(chat: string) {
  const [saved] = await supportDb()`SELECT status,
   (SELECT count(*)::int FROM events WHERE type='conversation.status_changed' AND entity_id=${chat}) AS events
   FROM conversations WHERE id=${toUuid(chat as ConversationId)}`
  return { status: saved.status, events: saved.events }
}

async function interruptClose(chat: string, close: () => Promise<unknown>, crash: boolean) {
  const sql = supportDb()
  await sql.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
    await tx`LOCK TABLE events IN SHARE MODE`
    const [lock] = await tx`SELECT pg_backend_pid() AS pid`
    const request = close().then(
      () => true,
      () => false
    )
    const writer = await pollFor(
      'the status event write to block',
      async () => {
        const [row] = await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
       AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%events%'`
        return row
      },
      { timeoutMs: 15000 }
    )
    expect.soft(await snapshot(chat)).toEqual({ status: 'open', events: 0 })
    if (crash) await app.crash()
    // A blocked statement can outlive its client. Target only this writer
    // and keep the lock until the statement is gone.
    await sql`SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE datname=current_database()
       AND pid=${writer.pid} AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%events%'`
    await pollFor('the cancelled write to leave the lock queue', async () => {
      const [row] = await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
       AND pid=${writer.pid} AND ${lock.pid}=ANY(pg_blocking_pids(pid))`
      return row ? null : true
    })
    expect.soft(await request, 'an unsaved close was confirmed').toBe(false)
  })
}

for (const phase of ['during the write', 'on a failed write', 'after confirmation'] as const) {
  test(`a close and its workflow event stay together ${phase}`, async ({
    request,
    page,
    marker,
    playwright,
    newTeammate,
  }) => {
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const nudge: WorkflowSpec = {
      name: 'Reminder ' + marker,
      triggerType: 'page.visited',
      class: 'customer_facing',
      live: true,
      graph: {
        nodes: [
          { id: 'start', type: 'trigger' },
          { id: 'wait', type: 'wait', seconds: 3600 },
          { id: 'ask', type: 'message', body: doc('Still need help?') },
        ],
        edges: [
          { from: 'start', to: 'wait' },
          { from: 'wait', to: 'ask' },
        ],
      },
    }
    const closed: WorkflowSpec = {
      name: 'Close ' + marker,
      triggerType: 'conversation.status_changed',
      class: 'background',
      live: true,
      graph: {
        nodes: [
          { id: 'start', type: 'trigger' },
          { id: 'check', type: 'action', action: { type: 'add_note', body: 'Check the refund' } },
        ],
        edges: [{ from: 'start', to: 'check' }],
      },
    }
    try {
      await withWorkflows([nudge, closed], async ([workflowId, rule]) => {
        const chat = await widgetStartConversation(page, marker)
        await dispatch(chat, 'message.created')
        expect(
          await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId })
        ).toMatchObject({ ok: true, state: 'waiting' })
        const waiting = await waitForRun(chat, workflowId, 'waiting')
        const close = () =>
          fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
        if (phase === 'after confirmation') {
          // No relay or reaction can run until the next restart.
          await app.crash()
          await app.start(request, { pauseEvents: true, pauseReactions: true })
          await close()
          await app.crash()
          await app.start(request)
        } else {
          const crash = phase === 'during the write'
          await interruptClose(chat, close, crash)
          if (crash) await app.start(request)
          const saved = await snapshot(chat)
          expect.soft(saved).toEqual({ status: 'open', events: 0 })
          expect.soft((await messagesOf(chat)).map((m) => m.content)).toEqual([marker])
          if (saved.status === 'open') await close()
        }
        // A retry of a saved close must not emit another transition.
        await close()
        const saved = await snapshot(chat)
        expect.soft(saved).toEqual({ status: 'closed', events: 1 })
        if (saved.events > 0) await dispatch(chat, 'conversation.status_changed')
        await fireWaitJobsNow(waiting.id)
        const ended = await waitForRun(chat, workflowId, ['done', 'interrupted'], 25000)
        const messages = await messagesOf(chat)
        expect.soft(ended.state).toBe('interrupted')
        expect.soft((await runsFor(chat, rule)).map((r) => r.state)).toEqual(['done'])
        expect.soft(messages.filter((m) => m.content === 'Check the refund')).toHaveLength(1)
        expect.soft(messages.map((m) => m.content)).not.toContain('Still need help?')
        // A stray workflow reply can also reopen a closed chat.
        expect.soft(await snapshot(chat)).toEqual({ status: 'closed', events: 1 })
      })
    } finally {
      await admin.dispose()
    }
  })
}

// The email wording distinguishes an automatic close from a resolution.
// This setting affects every conversation, so use the isolated server and its settings snapshot.
test('WFL-46 the sweep sends one automatic close email for an abandoned prompt', async ({
  request,
  playwright,
  newTeammate,
  customerEmail,
  marker,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  try {
    await fnOk(admin, 'updateWorkflowAbandonedAutoCloseFn', {
      enabled: true,
      waitMinutes: 1,
      keepIfEmailCaptured: false,
    })
    const workflow: WorkflowSpec = {
      name: marker,
      triggerType: 'message.created',
      class: 'customer_facing',
      live: true,
      graph: markerChain(marker, [
        {
          id: 'ask',
          type: 'reply_buttons',
          body: doc('Can we help?'),
          options: [{ key: 'yes', label: 'Yes' }],
          allowTyping: true,
        },
      ]),
    }
    await withWorkflows([workflow], async ([id]) => {
      const chat = await emailConversation(request, customerEmail, marker)
      const uuid = toUuid(chat as ConversationId)
      await waitForDispatch(chat, 'message.created', 'succeeded', marker)
      const run = await waitForRun(chat, id, 'waiting')
      // As in the widget case, leave the prompt with no visitor messages.
      const removed = await supportDb()`UPDATE conversation_messages SET deleted_at = now()
        WHERE conversation_id = ${uuid} AND sender_type = 'visitor' RETURNING id`
      expect(removed).toHaveLength(1)
      await runSweep(request, 'workflow-sweep', { asOf: minutesFromNow(2) })
      await waitForDispatch(chat, 'conversation.status_changed')
      await runSweep(request, 'workflow-sweep', { asOf: minutesFromNow(3) })
      expect(await snapshot(chat)).toEqual({ status: 'closed', events: 1 })
      expect((await runsFor(chat, id)).map((r) => r.state)).toEqual(['interrupted'])
      expect(await runEventKinds(run.id)).toEqual([
        'started',
        'block_sent',
        'waiting',
        'swept_expired',
      ])
      const sent = await pollFor('the closing email', async () => {
        const rows = (await emailLogForConversation(uuid)).filter(
          (r) => r.email_type === 'ConversationClosedEmail'
        )
        return rows.length ? rows : null
      })
      expect(sent).toMatchObject([{ status: 'sent', address: customerEmail }])
      const emails = (await mailsMatching({ to: customerEmail })).map(mailText)
      const closing = "This conversation was closed because we haven't heard back from you."
      expect(emails.filter((body) => body.includes(closing))).toHaveLength(1)
      expect(emails.join(' ')).not.toContain('marked this conversation as resolved')
    })
  } finally {
    await admin.dispose()
  }
})
