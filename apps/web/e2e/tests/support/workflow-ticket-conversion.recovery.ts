/** A workflow conversion must commit all its customer-visible records or none. */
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
import { mailTo } from '../../support/mailpit'
import { RecoveryApp } from '../../support/recovery-app'
import { waitForHydration } from '../../utils/helpers'
import {
  apiAs,
  createSlaPolicy,
  fnOk,
  seedPerson,
  startPortalConversation,
  ticketSlaStampOf,
  slaStampOf,
} from '../../support/sla-csat'

const app = new RecoveryApp()
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request, { pauseDispatch: true }))
test.afterEach(() => app.crash())
test.afterAll(() => app.teardown())

async function ticketsFor(chat: string) {
  return supportDb()`SELECT t.id, t.number, t.type, t.title, t.deleted_at, p.conversation_id AS linked
    FROM conversations c JOIN tickets t ON t.requester_principal_id=c.visitor_principal_id
    LEFT JOIN ticket_conversations p ON p.ticket_id=t.id
    WHERE c.id=${chat} ORDER BY t.id`
}

for (const [stage, failure, target] of [
  ['clean run', 'none', 'none'],
  ['before the link', 'crash', 'link'],
  ['during the notice', 'crash', 'notice'],
  ['during the clock event', 'crash', 'clock'],
  ['during the action checkpoint', 'crash', 'checkpoint'],
  ['after the conversion commits', 'crash', 'activity'],
  ['reject the notice', 'reject', 'notice'],
  ['reject the resolution policy read', 'reject', 'stamp'],
  ['reject the clock event', 'reject', 'clock'],
  ['reject the resolution policy read and continue', 'continue', 'stamp'],
  ['archived policy', 'none', 'archived'],
] as const) {
  const crash = failure === 'crash'
  const proceed = failure === 'continue'
  const reject = failure === 'reject' || proceed
  const completed = failure !== 'reject'
  const archived = target === 'archived'
  const stamp = target === 'stamp'
  const atClock = target === 'clock'
  const notice = target === 'notice'
  const checkpoint = target === 'checkpoint'
  const committed = target === 'activity'
  const linked = !reject
  const eligible = linked && !archived
  test(`convert a chat to a ticket (${stage})`, async ({
    request,
    playwright,
    marker,
    newTeammate,
    browser,
  }) => {
    const sql = supportDb()
    const person = await seedPerson(marker, 'customer')
    const visitor = await apiAs(playwright, person)
    const agent = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const title = 'Where is my refund? ' + marker
    const message = proceed
      ? 'Thanks for contacting us.'
      : 'Your refund request is linked to a ticket.'
    const policy = await createSlaPolicy(agent, {
      name: 'Refunds ' + marker,
      firstResponseTargetSecs: 7200,
      nextResponseTargetSecs: 3600,
      timeToCloseTargetSecs: 7200,
      timeToResolveTargetSecs: 10800,
    })
    const startClock: WorkflowSpec = {
      name: 'Apply refund policy',
      class: 'background',
      live: true,
      triggerType: 'assistant.handed_off',
      graph: {
        nodes: [
          { id: 'start', type: 'trigger' },
          {
            id: 'clock',
            type: 'action',
            action: { type: 'apply_sla', policyId: policy.id, target: 'conversation' },
          },
        ],
        edges: [{ from: 'start', to: 'clock' }],
      },
    }
    const rule: WorkflowSpec = {
      name: 'Track a refund request',
      class: 'customer_facing',
      live: true,
      triggerType: 'message.created',
      ...(proceed ? { triggerSettings: { onActionFailure: 'continue' } } : {}),
      graph: markerChain(marker, [
        { id: 'ticket', type: 'action', action: { type: 'convert_to_ticket' } },
        { id: 'promise', type: 'message', body: doc(message) },
      ]),
    }
    try {
      await withWorkflows([rule, startClock], async ([id, startId]) => {
        const { id: chat, uuid } = await startPortalConversation(visitor, person, title)
        // The chat already has a live policy when the conversion starts.
        // Give it one before the dispatch worker picks up the visitor message.
        const applied = await fnOk(agent, 'runWorkflowManuallyFn', {
          conversationId: chat,
          workflowId: startId,
        })
        expect(applied).toMatchObject({ ok: true, state: 'done' })
        expect((await slaStampOf(uuid))?.policyId).toBe(policy.id)
        if (archived) {
          await fnOk(agent, 'setWorkflowStatusFn', { id: startId, status: 'paused' })
          expect(await fnOk(agent, 'archiveSlaPolicyFn', { id: policy.id })).toMatchObject({
            ok: true,
          })
        }
        const jobs = await pollFor(
          'visitor message waiting for a workflow',
          async () => {
            const rows =
              await sql`SELECT id::text AS id, job_id FROM job_queue WHERE queue='workflow-dispatch'
            AND status='pending' AND payload#>>'{event,type}'='message.created'
            AND payload#>>'{event,data,message,conversationId}'=${chat}
            AND payload#>>'{event,data,message,senderType}'='visitor'`
            return rows.length ? rows : undefined
          },
          { timeoutMs: 30000 }
        )
        expect(jobs).toHaveLength(1)
        const [job] = jobs
        await app.crash()
        const creationEvents = () => sql`SELECT id FROM events WHERE type='ticket.created'
          AND payload#>>'{ticket,title}'=${title}`
        const committedSnapshot = async () => {
          const records =
            await sql`SELECT t.id AS ticket, p.conversation_id AS chat,p.created_at::text AS linked_at,p.xmin::text AS link_write,
             m.id AS notice, t.sla_applied->>'timeToResolveDueAt' AS due, e.id AS applied, e.meta->>'timeToResolveDueAt' AS event_due
            FROM ticket_conversations p JOIN tickets t ON p.ticket_id=t.id JOIN sla_events e ON e.ticket_id=t.id AND e.kind='applied'
            JOIN conversation_messages m ON m.conversation_id=p.conversation_id AND m.metadata#>>'{systemEvent,kind}'='ticket_created'
            WHERE p.conversation_id=${uuid}`
          expect(records).toHaveLength(1)
          expect(records[0].due).toBeTruthy()
          expect(records[0].event_due).toBe(records[0].due)
          return records[0]
        }
        let earlier: Awaited<ReturnType<typeof committedSnapshot>> | undefined
        if (crash || reject) {
          await sql.begin(async (tx) => {
            await tx`SET LOCAL idle_in_transaction_session_timeout='90s'`
            const [gate] = await tx`SELECT pg_backend_pid() AS pid`
            // The insert now holds the ticket table lock through the entire
            // conversion. To fail a deadline independently of its history,
            // stop the policy read immediately after the notice. Hold the
            // preceding insert while acquiring either target lock.
            if (checkpoint || stamp) {
              await sql.begin(async (first) => {
                await first`SET LOCAL idle_in_transaction_session_timeout='90s'`
                const priorTable = stamp ? 'conversation_messages' : 'sla_events'
                if (stamp) await first`LOCK TABLE conversation_messages IN SHARE MODE`
                else await first`LOCK TABLE sla_events IN SHARE MODE`
                await app.start(request)
                await pollFor(
                  'an earlier conversion insert',
                  async () => {
                    await first`SELECT pg_stat_clear_snapshot()`
                    return (
                      await first`SELECT a.pid FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid
                  WHERE a.datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(a.pid))
                    AND l.relation=${priorTable}::regclass
                    AND l.mode='RowExclusiveLock' AND NOT l.granted`
                    )[0]
                  },
                  { timeoutMs: 30000 }
                )
                await tx`SET LOCAL lock_timeout='6s'`
                if (stamp) await tx`LOCK TABLE sla_policies IN ACCESS EXCLUSIVE MODE`
                else await tx`LOCK TABLE workflow_runs IN SHARE MODE`
              })
            } else {
              // The first activity write follows the ticket and its checkpoint.
              if (committed) await tx`LOCK TABLE ticket_activity IN SHARE MODE`
              else if (atClock) await tx`LOCK TABLE sla_events IN SHARE MODE`
              else if (notice) await tx`LOCK TABLE conversation_messages IN SHARE MODE`
              else await tx`LOCK TABLE ticket_conversations IN SHARE MODE`
              await app.start(request)
            }
            const relation = {
              stamp: 'sla_policies',
              activity: 'ticket_activity',
              checkpoint: 'workflow_runs',
              clock: 'sla_events',
              notice: 'conversation_messages',
              link: 'ticket_conversations',
            }[target]
            const write = await pollFor(
              'conversion write blocked ' + stage,
              async () =>
                (
                  await sql`SELECT a.pid, a.xact_start::text AS txn FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid
               WHERE a.datname=current_database() AND ${gate.pid}=ANY(pg_blocking_pids(a.pid))
               AND l.relation=${relation}::regclass
               AND l.mode=${stamp ? 'AccessShareLock' : 'RowExclusiveLock'} AND NOT l.granted`
                )[0],
              { timeoutMs: 30000 }
            )
            const saved = await ticketsFor(uuid)
            expect(saved).toHaveLength(committed ? 1 : 0)
            expect(await creationEvents()).toHaveLength(committed ? 1 : 0)
            const [claim] = await runsFor(chat, id)
            expect(claim).toMatchObject({
              state: 'running',
              cursor: { checkpoint: { jobId: job.id, next: committed ? 1 : 0 } },
            })
            expect(claim.cursor.checkpoint).not.toHaveProperty('inFlight', 'convert_to_ticket')
            const [locks] = await sql`SELECT
              (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND ${gate.pid}=ANY(pg_blocking_pids(pid))) AS waiters,
              EXISTS(SELECT 1 FROM pg_locks WHERE pid=${write.pid} AND granted AND relation='ticket_conversations'::regclass AND mode='RowExclusiveLock') AS link_write,
              EXISTS(SELECT 1 FROM pg_locks WHERE pid=${write.pid} AND granted AND relation='tickets'::regclass AND mode='RowExclusiveLock') AS ticket_write`
            expect(locks.waiters).toBe(1)
            const notices =
              await sql`SELECT id FROM conversation_messages WHERE conversation_id=${uuid}
              AND metadata#>>'{systemEvent,kind}'='ticket_created'`
            expect(notices).toHaveLength(committed ? 1 : 0)
            if (committed) {
              expect(saved[0]).toMatchObject({ type: 'customer', title, linked: uuid })
              expect((await ticketSlaStampOf(saved[0].id))?.policyId).toBe(policy.id)
              earlier = await committedSnapshot()
            } else {
              // The writer has inserted its ticket, but no other connection
              // can see it, even while waiting on the action checkpoint.
              expect(locks.ticket_write).toBe(true)
              expect(locks.link_write).toBe(stage !== 'before the link')
            }

            if (crash) await app.crash()
            // PostgreSQL can keep waiting after the client has died.
            // For the rejected-write cases keep the worker alive and
            // cancel just the statement that is waiting for this test.
            const cancelled =
              await sql`SELECT pg_cancel_backend(pid) AS cancelled FROM pg_stat_activity
              WHERE datname=current_database() AND pid=${write.pid} AND ${gate.pid}=ANY(pg_blocking_pids(pid))
              AND xact_start::text=${write.txn} AND EXISTS (SELECT FROM pg_locks
                WHERE pid=${write.pid} AND relation=${relation}::regclass AND NOT granted)`
            // A stopped server may have disconnected the writer already.
            if (reject || cancelled.length) expect(cancelled).toEqual([{ cancelled: true }])
            await pollFor(
              'the conversion write to leave the wait',
              async () =>
                (
                  await sql`SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM pg_stat_activity
                  WHERE datname=current_database() AND pid=${write.pid} AND xact_start::text=${write.txn}
                  AND ${gate.pid}=ANY(pg_blocking_pids(pid)))`
                )[0]
            )
          })
          if (crash) {
            expect.soft(await ticketsFor(uuid)).toHaveLength(committed ? 1 : 0)
            if (committed) expect(await committedSnapshot()).toEqual(earlier)
            const expired = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
            WHERE job_id=${job.job_id} AND status='running' AND attempts=1 RETURNING id`
            expect(expired).toHaveLength(1)
            if (committed) {
              // The stopped worker may also have leased the ticket event or
              // its receipt. Let the reaper recover those jobs on restart too.
              await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
                WHERE status='running' AND (
                  (queue='event-dispatch' AND payload->>'eventId' IN
                    (SELECT event_id FROM events WHERE type='ticket.created' AND payload#>>'{ticket,title}'=${title}))
                  OR (queue='events' AND payload->>'hookType'='email'
                    AND payload#>>'{event,type}'='ticket.created' AND payload#>>'{target,email}'=${person.email})
                )`
            }
            await app.start(request)
            await pollFor(
              'the original job to finish its retry',
              async () =>
                (
                  await sql`SELECT 1 FROM job_queue WHERE job_id=${job.job_id} AND attempts=2 AND status='succeeded'`
                )[0],
              { timeoutMs: 30000 }
            )
          }
        } else await app.start(request)
        const run = await waitForRun(chat, id, ['done', 'interrupted'])
        const rows = await ticketsFor(uuid)
        expect(rows).toHaveLength(linked ? 1 : 0)
        expect(await creationEvents()).toHaveLength(linked ? 1 : 0)
        const history = await runEventKinds(run.id)
        expect((await slaStampOf(uuid))?.policyId).toBe(policy.id)
        if (linked) {
          expect(rows[0]).toMatchObject({ type: 'customer', title, deleted_at: null, linked: uuid })
          if (committed) expect(await committedSnapshot()).toEqual(earlier)
          const clock = await ticketSlaStampOf(rows[0].id)
          const events =
            await sql`SELECT meta FROM sla_events WHERE ticket_id=${rows[0].id} AND kind='applied'`
          expect.soft(clock?.policyId ?? null).toBe(eligible ? policy.id : null)
          expect.soft(Boolean(clock?.timeToResolveDueAt)).toBe(eligible)
          expect.soft(events).toHaveLength(eligible ? 1 : 0)
          if (eligible) {
            expect.soft(events[0]?.meta?.timeToResolveDueAt).toBe(clock?.timeToResolveDueAt)
            expect(
              Date.parse(String(clock?.timeToResolveDueAt)) - Date.parse(String(clock?.appliedAt))
            ).toBe(3 * 3600 * 1000)
          }
        }
        expect
          .soft(history.filter((k) => k === 'action_failed:convert_to_ticket'))
          .toHaveLength(reject ? 1 : 0)
        const reviews = history.filter((k) => k === 'action_outcome_unknown:convert_to_ticket')
        expect.soft(reviews).toHaveLength(0)
        expect.soft(history.filter((kind) => kind === 'completed')).toHaveLength(completed ? 1 : 0)
        expect.soft(run.state).toBe(completed ? 'done' : 'interrupted')
        expect.soft((await conversationRow(chat)).status).toBe('open')
        const messages = await messagesOf(chat)
        expect
          .soft(messages.filter((m) => !m.is_internal).map((m) => m.content))
          .toEqual([
            title,
            ...(linked ? [`Ticket #${rows[0].number} created from this conversation`] : []),
            ...(completed ? [message] : []),
          ])
        expect(await runsFor(chat, id)).toHaveLength(1)
        // A later matching message starts a different run. A retry of the
        // original job alone will miss an unlinked ticket and a second receipt.
        if (reject || target === 'none') {
          await fnOk(visitor, 'sendConversationMessageFn', {
            conversationId: chat,
            content: 'Any news on my refund? ' + marker,
          })
          await expect
            .poll(
              async () =>
                (await runsFor(chat, id)).filter(
                  (r) => r.state === 'done' || r.state === 'interrupted'
                ).length,
              { timeout: 30000 }
            )
            .toBe(2)
          const after = await ticketsFor(uuid)
          expect.soft(after).toHaveLength(1)
          expect.soft(after.filter((t) => t.linked === uuid)).toHaveLength(1)
          expect(await creationEvents()).toHaveLength(1)
          const notices = (await messagesOf(chat)).filter((m) =>
            m.content.includes('created from this conversation')
          )
          expect.soft(notices).toHaveLength(1)
        }
        // Wait for the delivery worker before counting actual messages, including
        // when the original conversion resumed after a crash.
        await expect
          .poll(
            async () => {
              const jobs = await sql`SELECT status FROM job_queue WHERE queue='events'
            AND payload->>'hookType'='email' AND payload#>>'{event,type}'='ticket.created'
            AND payload#>>'{target,email}'=${person.email}`
              return jobs.map((job) => job.status)
            },
            { timeout: 30000 }
          )
          .toEqual(['succeeded'])
        const receipts = (await mailTo(person.email)).filter((m) =>
          m.Subject.includes('We received your ticket')
        )
        // Killing the app between the SMTP send and saving the job sends the same
        // email again on restart. The repeat keeps its Message-ID.
        expect(new Set(receipts.map((m) => m.MessageID)).size).toBe(1)
        if (!committed) expect(receipts).toHaveLength(1)
        if (reject || archived) return
        const page = await browser.newPage({ storageState: await agent.storageState() })
        try {
          await page.setViewportSize({ width: 1680, height: 1050 })
          await page.goto('/admin/settings/workflows/' + id, { waitUntil: 'domcontentloaded' })
          const options = page.getByRole('button', { name: 'Workflow options' })
          await waitForHydration(options)
          await options.click({ timeout: 10000 })
          await page.getByRole('menuitem', { name: 'View runs' }).click({ timeout: 10000 })
          const dialog = page.getByRole('dialog')
          await expect(dialog.getByText('Timeline', { exact: true })).toBeVisible({
            timeout: 20000,
          })
          await expect(dialog.getByText('Completed', { exact: true }).last()).toBeVisible({
            timeout: 20000,
          })
          await expect(dialog.getByText('Convert to ticket · Outcome unknown')).toHaveCount(0)
        } finally {
          await page.close()
        }
      })
    } finally {
      await app.start(request)
      if (!archived) await fnOk(agent, 'archiveSlaPolicyFn', { id: policy.id })
      await agent.dispose()
      await visitor.dispose()
    }
  })
}
