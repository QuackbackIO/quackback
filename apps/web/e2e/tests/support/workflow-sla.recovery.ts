/** Exercise the real SLA scanner, outbox, workflow queue and run history.
 * Move only sweep time. A deadline and its SLA application stay the same
 * across two independent warning windows. */
import type { APIRequestContext } from '@playwright/test'
import { fromUuid } from '@quackback/ids'
import { runsFor, waitForRun, withWorkflows, type WorkflowSpec } from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { test, expect } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import {
  apiAs,
  conversationTypeId,
  createSlaPolicy,
  fnOk,
  messagesOf,
  seedPerson,
  setStampFields,
  slaStampOf,
  startPortalConversation,
  ticketConversationUuid,
  ticketSlaStampOf,
  ticketStatusId,
  uuidOf,
  waitForStamp,
  type SeededPerson,
} from '../../support/sla-csat'
import { minutesFromNow, runSweep } from '../../support/sweeps'
import { stopAfterWarningPlan } from '../../support/timer-claim'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

type Target = 'conversation' | 'ticket'

function rule(
  email: string,
  triggerType: string,
  action: Record<string, unknown>,
  lead?: number
): WorkflowSpec {
  return {
    name: triggerType + ' ' + (lead ?? 'apply') + ' ' + email,
    class: 'background',
    triggerType,
    live: true,
    triggerSettings: {
      audience: { field: 'person.email', op: 'eq', value: email },
      ...(lead === undefined ? {} : { breachLeadMinutes: lead }),
    },
    graph: {
      nodes: [
        { id: 'trigger', type: 'trigger' },
        { id: 'step', type: 'action', action },
      ],
      edges: [{ from: 'trigger', to: 'step' }],
    },
  }
}

// Apply a private policy through a workflow. Leave the workspace default alone.
async function withClock(
  admin: APIRequestContext,
  visitor: APIRequestContext,
  customer: SeededPerson,
  target: Target,
  leads: number[],
  remaining: number,
  check: (chat: string, rules: string[], due: Date) => Promise<void>
) {
  const policy = await createSlaPolicy(admin, {
    name: 'Deadline ' + customer.email,
    firstResponseTargetSecs: 2 * 3600,
    nextResponseTargetSecs: 3600,
    timeToCloseTargetSecs: 2 * 3600,
    timeToResolveTargetSecs: 3 * 3600,
  })
  try {
    await withWorkflows(
      [
        rule(customer.email, target + '.created', {
          type: 'apply_sla',
          policyId: policy.id,
          target,
        }),
        ...leads.map((minutes) =>
          rule(
            customer.email,
            'sla.approaching_breach',
            {
              type: 'add_note',
              body: 'Due in ' + minutes + (minutes === 1 ? ' minute' : ' minutes'),
            },
            minutes
          )
        ),
      ],
      async ([apply, ...rules]) => {
        const due = minutesFromNow(remaining)
        let chat: string
        if (target === 'ticket') {
          const ticket = await fnOk<{ id: string }>(visitor, 'createMyTicketFn', {
            title: 'Missing invoice',
            description: 'Could you send another copy?',
          })
          const id = uuidOf(ticket.id)
          chat = conversationTypeId(await ticketConversationUuid(id))
          await waitForRun(chat, apply, 'done')
          expect((await ticketSlaStampOf(id))?.policyId).toBe(policy.id)
          await setStampFields('tickets', id, { timeToResolveDueAt: due.toISOString() })
        } else {
          const conversation = await startPortalConversation(
            visitor,
            customer,
            'Could you send my invoice?'
          )
          chat = conversation.id
          await waitForRun(chat, apply, 'done')
          await waitForStamp(
            conversation.uuid,
            'the private SLA',
            (stamp) => stamp.policyId === policy.id
          )
          await setStampFields('conversations', conversation.uuid, {
            firstResponseDueAt: due.toISOString(),
          })
        }
        await check(chat, rules, due)
      }
    )
  } finally {
    await fnOk(admin, 'archiveSlaPolicyFn', { id: policy.id })
    await visitor.dispose()
  }
}

async function dispatch(chat: string, status: 'pending' | 'succeeded') {
  return pollFor(
    'an SLA warning job to be ' + status,
    async () => {
      const [job] = await supportDb()`SELECT job_id FROM job_queue
      WHERE queue='workflow-dispatch' AND status=${status}
      AND payload->'event'->>'type'='sla.approaching_breach'
      AND payload->'event'->'data'->>'conversationId'=${chat}`
      return job?.job_id as string | undefined
    },
    { timeoutMs: 20000 }
  )
}

async function notes(chat: string) {
  return (await messagesOf(uuidOf(chat)))
    .map((m) => m.content)
    .filter((text) => text?.startsWith('Due in '))
}

for (const target of ['conversation', 'ticket'] as const) {
  test(
    'SLA warnings respect each lead on a single ' + target + ' clock',
    async ({ playwright, request, newTeammate, marker }) => {
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const customer = await seedPerson(marker, 'customer')
      await withClock(
        admin,
        await apiAs(playwright, customer),
        customer,
        target,
        [60, 5],
        59,
        async (chat, [early, late], due) => {
          await runSweep(request, 'workflow-sweep')
          await waitForRun(chat, early, 'done')
          await dispatch(chat, 'succeeded')
          expect.soft(await runsFor(chat, late), '59 minutes left').toHaveLength(0)
          expect.soft(await notes(chat)).toEqual(['Due in 60 minutes'])

          const asOf = new Date(due.getTime() - 4 * 60_000)
          await runSweep(request, 'workflow-sweep', { asOf })
          await waitForRun(chat, late, 'done')
          await runSweep(request, 'workflow-sweep', { asOf })
          expect(await notes(chat)).toEqual(['Due in 60 minutes', 'Due in 5 minutes'])
          // Agent email and public webhook consumers share one event per clock.
          const events =
            await supportDb()`SELECT event_id FROM events WHERE type='sla.approaching_breach'
        AND payload->>'conversationId'=${chat}`
          expect(events).toHaveLength(1)
        }
      )
    }
  )
}

test('SLA warning queued before an agent replies skips a settled clock after restart', async ({
  playwright,
  request,
  newTeammate,
  marker,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const customer = await seedPerson(marker, 'customer')
  await withClock(
    admin,
    await apiAs(playwright, customer),
    customer,
    'conversation',
    [5],
    4,
    async (chat, [warning]) => {
      await app.crash()
      await app.start(request, { pauseDispatch: true })
      try {
        await runSweep(request, 'workflow-sweep')
        await dispatch(chat, 'pending')
        await fnOk(admin, 'sendAgentMessageFn', {
          conversationId: chat,
          content: 'Here is a copy.',
        })
        await waitForStamp(uuidOf(chat), 'a settled first reply', (s) => Boolean(s.firstResponseAt))
      } finally {
        await app.crash()
        await app.start(request)
      }
      await dispatch(chat, 'succeeded')
      expect(await notes(chat)).toEqual([])
      expect(await runsFor(chat, warning)).toHaveLength(0)
    }
  )
})

test('SLA warning for a single five-minute rule waits past the default agent alert', async ({
  playwright,
  request,
  newTeammate,
  marker,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const customer = await seedPerson(marker, 'customer')
  await withClock(
    admin,
    await apiAs(playwright, customer),
    customer,
    'conversation',
    [5],
    10,
    async (chat, [warning], due) => {
      await runSweep(request, 'workflow-sweep')
      await dispatch(chat, 'succeeded')
      expect.soft(await notes(chat), 'ten minutes left').toEqual([])
      const asOf = new Date(due.getTime() - 4 * 60_000)
      await runSweep(request, 'workflow-sweep', { asOf })
      await waitForRun(chat, warning, 'done')
      expect(await notes(chat)).toEqual(['Due in 5 minutes'])
    }
  )
})

test('a one-minute SLA warning survives a restart and needs no second sweep', async ({
  playwright,
  request,
  newTeammate,
  marker,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const customer = await seedPerson(marker, 'customer')
  await withClock(
    admin,
    await apiAs(playwright, customer),
    customer,
    'conversation',
    [1],
    1.5,
    async (chat, [warning], due) => {
      // Leave the scheduler on the real clock. A five-minute sweep cannot
      // reliably observe a one-minute lead, especially across a restart.
      await runSweep(request, 'workflow-sweep')
      await dispatch(chat, 'succeeded')
      expect(await notes(chat)).toEqual([])
      await app.crash()
      await app.start(request)
      const run = await waitForRun(chat, warning, 'done', 60_000)
      const [start] = await supportDb()`SELECT started_at FROM workflow_runs WHERE id=${run.id}`
      expect(new Date(start.started_at).getTime()).toBeGreaterThanOrEqual(due.getTime() - 60_000)
      expect(new Date(start.started_at).getTime()).toBeLessThan(due.getTime())
      expect(await notes(chat)).toEqual(['Due in 1 minute'])
    }
  )
})

for (const change of ['moved', 'paused', 'replaced', 'settled ticket'] as const) {
  test(
    'a queued SLA warning drops a ' + change + ' clock before starting',
    async ({ playwright, request, newTeammate, marker }) => {
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const customer = await seedPerson(marker, 'customer')
      const isTicket = change === 'settled ticket'
      await withClock(
        admin,
        await apiAs(playwright, customer),
        customer,
        isTicket ? 'ticket' : 'conversation',
        [5],
        4,
        async (chat, [warning]) => {
          await app.crash()
          await app.start(request, { pauseDispatch: true })
          try {
            await runSweep(request, 'workflow-sweep')
            const job = await dispatch(chat, 'pending')
            if (isTicket) {
              const [row] =
                await supportDb()`SELECT payload->'event'->'data'->>'ticketId' AS id FROM job_queue WHERE job_id=${job}`
              await fnOk(admin, 'setTicketStatusFn', {
                ticketId: row.id,
                statusId: await ticketStatusId('closed'),
              })
              await pollFor(
                'a settled ticket',
                async () => (await ticketSlaStampOf(uuidOf(row.id)))?.resolvedAt || null
              )
            } else {
              const field =
                change === 'moved'
                  ? 'firstResponseDueAt'
                  : change === 'paused'
                    ? 'pausedAt'
                    : 'appliedAt'
              await setStampFields('conversations', uuidOf(chat), {
                [field]: minutesFromNow(change === 'moved' ? 3 : 0).toISOString(),
              })
            }
          } finally {
            await app.crash()
            await app.start(request)
          }
          await dispatch(chat, 'succeeded')
          expect(await notes(chat)).toEqual([])
          expect(await runsFor(chat, warning)).toHaveLength(0)
        }
      )
    }
  )
}

test('a delayed SLA warning checks for a reply after the first alert', async ({
  playwright,
  request,
  newTeammate,
  marker,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const customer = await seedPerson(marker, 'customer')
  await withClock(
    admin,
    await apiAs(playwright, customer),
    customer,
    'conversation',
    [60, 5],
    59,
    async (chat, [early, late], due) => {
      await runSweep(request, 'workflow-sweep')
      await waitForRun(chat, early, 'done')
      await dispatch(chat, 'succeeded')
      await fnOk(admin, 'sendAgentMessageFn', {
        conversationId: chat,
        content: 'Your invoice is ready.',
      })
      await waitForStamp(uuidOf(chat), 'a settled first reply', (s) => Boolean(s.firstResponseAt))
      await runSweep(request, 'workflow-sweep', { asOf: new Date(due.getTime() - 4 * 60_000) })
      await pollFor('the delayed warning to finish', async () => {
        const [row] =
          await supportDb()`SELECT job_id FROM job_queue WHERE queue='workflow-sla-warning'
          AND payload->'event'->'data'->>'conversationId'=${chat}
          AND status='succeeded'`
        return row?.job_id ?? null
      })
      expect(await notes(chat)).toEqual(['Due in 60 minutes'])
      expect(await runsFor(chat, late)).toHaveLength(0)
    }
  )
})

test('two SLA rules due together keep one exclusive slot after a lost acknowledgement', async ({
  playwright,
  request,
  newTeammate,
  marker,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const customer = await seedPerson(marker, 'customer')
  const exclusive = (order: number) => ({
    ...rule(
      customer.email,
      'sla.approaching_breach',
      { type: 'add_note', body: 'Due in 5 minutes · ' + order },
      5
    ),
    class: 'customer_facing' as const,
    sortOrder: order,
    name: 'Warning ' + order + ' ' + marker,
  })
  await withWorkflows([exclusive(2), exclusive(1)], async ([second, first]) => {
    await withClock(
      admin,
      await apiAs(playwright, customer),
      customer,
      'conversation',
      [5],
      10,
      async (chat, [background], due) => {
        await runSweep(request, 'workflow-sweep')
        const parent = await dispatch(chat, 'succeeded')
        const sql = supportDb()
        const timers =
          async () => sql`SELECT job_id,run_at,status FROM job_queue WHERE queue='workflow-sla-warning'
          AND payload->'event'->'data'->>'conversationId'=${chat}`
        const scheduled = await timers()
        expect(scheduled).toHaveLength(1)
        expect(new Date(scheduled[0].run_at).getTime()).toBe(due.getTime() - 5 * 60_000)
        expect(await notes(chat)).toEqual([])
        // Replay the original event without its queue acknowledgement.
        await app.crash()
        const changed = await sql`UPDATE job_queue SET status='running', finished_at=NULL,
          lease_token=gen_random_uuid(),locked_until=now()-interval '1 minute'
          WHERE job_id=${parent} AND status='succeeded' RETURNING id`
        expect(changed).toHaveLength(1)
        await app.start(request)
        await dispatch(chat, 'succeeded')
        expect(await timers()).toHaveLength(1)
        await runSweep(request, 'workflow-sweep', { asOf: new Date(due.getTime() - 4 * 60_000) })
        await waitForRun(chat, background, 'done')
        await waitForRun(chat, first, 'done')
        await expect.poll(async () => (await timers())[0]?.status).toBe('succeeded')
        expect(await runsFor(chat, second)).toHaveLength(0)
        expect((await notes(chat)).sort()).toEqual(['Due in 5 minutes', 'Due in 5 minutes · 1'])
      }
    )
  })
})

async function warningTimer(chat: string, status: 'pending' | 'succeeded') {
  return pollFor(
    'a ' + status + ' private warning timer',
    async () => {
      const [row] =
        await supportDb()`SELECT job_id, run_at, payload->'progress'->'skippedWarnings' AS skipped,
          payload->'event'->'data'->>'ticketId' AS ticket_id
        FROM job_queue WHERE queue='workflow-sla-warning' AND status=${status}
        AND payload->'event'->'data'->>'conversationId'=${chat} ORDER BY id DESC LIMIT 1`
      return row ?? null
    },
    { timeoutMs: 15000 }
  )
}

for (const target of ['conversation', 'ticket'] as const) {
  test(
    'a pending SLA warning follows the same ' + target + ' clock through a pause and restart',
    async ({ playwright, request, newTeammate, marker }) => {
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const customer = await seedPerson(marker, 'customer')
      await withClock(
        admin,
        await apiAs(playwright, customer),
        customer,
        target,
        [5],
        10,
        async (chat, [warning], due) => {
          await runSweep(request, 'workflow-sweep')
          await dispatch(chat, 'succeeded')
          expect(await notes(chat)).toEqual([])
          const timer = await warningTimer(chat, 'pending')
          const ticketId = timer.ticket_id as string | null
          expect(!!ticketId).toBe(target === 'ticket')
          const change = async (paused: boolean) => {
            if (ticketId) {
              await fnOk(admin, 'setTicketStatusFn', {
                ticketId,
                statusId: await ticketStatusId(paused ? 'pending' : 'open'),
              })
              return pollFor('ticket clock change', async () => {
                const stamp = await ticketSlaStampOf(uuidOf(ticketId))
                return stamp && Boolean(stamp.pausedAt) === paused ? stamp : null
              })
            }
            if (paused) {
              await fnOk(admin, 'snoozeConversationFn', {
                conversationId: chat,
                until: minutesFromNow(60).toISOString(),
              })
            } else {
              await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'open' })
            }
            return waitForStamp(
              uuidOf(chat),
              'chat clock change',
              (s) => Boolean(s.pausedAt) === paused
            )
          }
          await change(true)
          // Exercise both orders. The conversation timer reaches its original
          // wake time while paused. The ticket reopens before its timer wakes.
          if (!ticketId) {
            await runSweep(request, 'workflow-sweep', {
              asOf: new Date(due.getTime() - 4 * 60_000),
            })
            await warningTimer(chat, 'succeeded')
          }
          expect(await notes(chat)).toEqual([])
          await app.crash()
          await app.start(request)
          const stamp = await change(false)
          const adjusted = Date.parse(
            String(ticketId ? stamp.timeToResolveDueAt : stamp.firstResponseDueAt)
          )
          expect(adjusted).toBeGreaterThan(due.getTime())
          const pending = await warningTimer(chat, 'pending')
          expect(new Date(pending.run_at).getTime()).toBe(adjusted - 5 * 60_000)
          await runSweep(request, 'workflow-sweep', { asOf: new Date(adjusted - 4 * 60_000) })
          await waitForRun(chat, warning, 'done')
          expect(await notes(chat)).toEqual(['Due in 5 minutes'])
          const events =
            await supportDb()`SELECT event_id FROM events WHERE type='sla.approaching_breach'
      AND payload->>'conversationId'=${chat}`
          expect(events).toHaveLength(1)
        }
      )
    }
  )
}

// The SLA reaction is deliberately left pending. The message or status
// change is already durable when a different worker handles the timer.
for (const change of [
  'first reply',
  'ticket closure',
  'second reply',
  'later question',
  'conversation closure',
  'snooze',
  'pending ticket',
] as const) {
  test(
    'a queued SLA warning checks for a ' + change + ' before the SLA reaction runs',
    async ({ playwright, request, newTeammate, marker }) => {
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const customer = await seedPerson(marker, 'customer')
      const visitor = await apiAs(playwright, customer)
      const isTicket = change === 'ticket closure' || change === 'pending ticket'
      await withClock(
        admin,
        visitor,
        customer,
        isTicket ? 'ticket' : 'conversation',
        [5],
        10,
        async (chat, [warning], due) => {
          const id = uuidOf(chat)
          const reply = (content: string) =>
            fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content })
          const ask = (content: string) =>
            fnOk(visitor, 'sendConversationMessageFn', { conversationId: chat, content })
          if (change === 'second reply' || change === 'later question') {
            await reply('Here is the PDF.')
            await waitForStamp(id, 'first reply', (s) => Boolean(s.firstResponseAt))
            await ask('Can I get a VAT receipt?')
            await waitForStamp(id, 'armed follow-up', (s) => Boolean(s.nextResponseCycleAt))
            await setStampFields('conversations', id, { nextResponseDueAt: due.toISOString() })
          } else if (change === 'conversation closure') {
            await setStampFields('conversations', id, {
              firstResponseDueAt: minutesFromNow(120).toISOString(),
              timeToCloseDueAt: due.toISOString(),
            })
          }
          await runSweep(request, 'workflow-sweep')
          await dispatch(chat, 'succeeded')
          expect(await notes(chat)).toEqual([])
          const timer = await warningTimer(chat, 'pending')
          const stamp = () =>
            isTicket ? ticketSlaStampOf(uuidOf(timer.ticket_id)) : slaStampOf(id)
          const before = await stamp()
          await app.crash()
          await app.start(request, { pauseReactions: true })
          try {
            if (change === 'first reply') await reply('Here is your PDF.')
            if (change === 'second reply') await reply('The receipt is on page 2.')
            if (change === 'later question')
              await ask('Could you correct our billing address first?')
            if (change === 'conversation closure')
              await fnOk(admin, 'setConversationStatusFn', {
                conversationId: chat,
                status: 'closed',
              })
            if (change === 'snooze')
              await fnOk(admin, 'snoozeConversationFn', {
                conversationId: chat,
                until: minutesFromNow(60).toISOString(),
              })
            if (isTicket)
              await fnOk(admin, 'setTicketStatusFn', {
                ticketId: timer.ticket_id,
                statusId: await ticketStatusId(change === 'ticket closure' ? 'closed' : 'pending'),
              })
            expect(await stamp()).toEqual(before)
            await runSweep(request, 'workflow-sweep', {
              asOf: new Date(due.getTime() - 4 * 60_000),
            })
            const done = await warningTimer(chat, 'succeeded')
            expect(await notes(chat)).toEqual([])
            expect(await runsFor(chat, warning)).toHaveLength(0)
            if (change === 'pending ticket' || change === 'snooze') {
              expect((await warningTimer(chat, 'pending')).job_id).not.toBe(done.job_id)
            } else {
              expect(done.skipped?.[warning]).toBe(
                change === 'later question' ? 'sla_changed' : 'sla_settled'
              )
            }
          } finally {
            await app.crash()
            await app.start(request)
          }
        }
      )
    }
  )
}

test('a leased SLA warning can move again after a second pause', async ({
  playwright,
  request,
  newTeammate,
  marker,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const customer = await seedPerson(marker, 'customer')
  await withClock(
    admin,
    await apiAs(playwright, customer),
    customer,
    'conversation',
    [5],
    10,
    async (chat, [warning], due) => {
      await runSweep(request, 'workflow-sweep')
      await dispatch(chat, 'succeeded')
      expect(await notes(chat)).toEqual([])
      const id = uuidOf(chat)
      await fnOk(admin, 'snoozeConversationFn', {
        conversationId: chat,
        until: minutesFromNow(60).toISOString(),
      })
      await waitForStamp(id, 'pause', (s) => !!s.pausedAt)
      await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'open' })
      await waitForStamp(
        id,
        'resume',
        (s) => !s.pausedAt && s.firstResponseDueAt !== due.toISOString()
      )
      const old = await warningTimer(chat, 'pending')
      const sql = supportDb()
      // Hold the SLA row while a real worker acquires the timer. Commit the
      // resume fields together, as a pause reaction that won that lock.
      const adjusted = await sql.begin(async (tx) => {
        await tx`SET LOCAL idle_in_transaction_session_timeout='30s'`
        const [row] =
          await tx`SELECT sla_applied AS stamp FROM conversations WHERE id=${id} FOR UPDATE`
        const from = new Date()
        await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${old.job_id} AND status='pending'`
        await pollFor(
          'timer to be leased',
          async () => {
            const [job] =
              await sql`SELECT id FROM job_queue WHERE job_id=${old.job_id} AND status='running'`
            return job
          },
          { intervalMs: 100, timeoutMs: 10000 }
        )
        const until = new Date()
        const newDeadline =
          Date.parse(row.stamp.firstResponseDueAt) + until.getTime() - from.getTime()
        const patch = {
          pausedSpans: [
            ...row.stamp.pausedSpans,
            { from: from.toISOString(), until: until.toISOString() },
          ],
          firstResponseDueAt: new Date(newDeadline).toISOString(),
          pauseRevision: row.stamp.pauseRevision + 2,
        }
        await tx`UPDATE conversations SET sla_applied=sla_applied||${sql.json(patch)}::jsonb WHERE id=${id}`
        return newDeadline
      })
      await warningTimer(chat, 'succeeded')
      const next = await warningTimer(chat, 'pending')
      expect(new Date(next.run_at).getTime()).toEqual(adjusted - 5 * 60_000)
      expect(await notes(chat)).toEqual([])
      await runSweep(request, 'workflow-sweep', { asOf: new Date(adjusted - 4 * 60_000) })
      await waitForRun(chat, warning, 'done')
      expect(await notes(chat)).toEqual(['Due in 5 minutes'])
    }
  )
})

// Wait for the public warning, then let the same ticket go Pending
// before the workflow worker gets to choose either lead.
for (const order of [
  'unchanged',
  'resumed before dispatch',
  'pending at dispatch',
  'closed',
  'retry unchanged',
  'retry after resume',
  'retry after two pauses',
  'retry while pending',
  'retry after close',
  // The scanner can read the ticket before its queued SLA update runs.
  'scanned before Pending is recorded',
  'scanned before Pending is recorded and still pending',
  'scanned before a whole pause is recorded',
  // The first rule is already chosen, but its start has yet to commit.
  'Pending and resumed during its start',
  'Pending during its start',
] as const) {
  test(
    'a queued ticket warning follows the original clock (' + order + ')',
    async ({ playwright, request, newTeammate, marker }) => {
      test.setTimeout(190000)
      const sql = supportDb()
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const customer = await seedPerson(marker, 'customer')
      try {
        await withClock(
          admin,
          await apiAs(playwright, customer),
          customer,
          'ticket',
          [60, 5],
          59,
          async (chat, [early, late], due) => {
            const lateRecord = order.startsWith('scanned before')
            const duringStart = order.endsWith('during its start')
            const wholePause = order === 'scanned before a whole pause is recorded'
            await app.crash()
            await app.start(request, { pauseDispatch: true, pauseReactions: lateRecord })
            if (lateRecord) {
              const [linked] = await sql`SELECT ticket_id FROM ticket_conversations
                WHERE conversation_id=${uuidOf(chat)} AND ticket_type='customer'`
              const linkedId = fromUuid('ticket', linked.ticket_id as string)
              const statuses = wholePause ? (['pending', 'open'] as const) : (['pending'] as const)
              for (const status of statuses)
                await fnOk(admin, 'setTicketStatusFn', {
                  ticketId: linkedId,
                  statusId: await ticketStatusId(status),
                })
              await pollFor('the queued ticket status reactions', async () => {
                const rows = await sql`SELECT j.id FROM events e JOIN job_queue j
                  ON e.event_id=j.payload->>'eventId'
                  WHERE j.status='pending' AND j.queue='event-reactions'
                  AND e.entity_id=${linkedId} AND e.type='ticket.status_changed'`
                return rows.length === statuses.length ? true : null
              })
              expect((await ticketSlaStampOf(uuidOf(linkedId)))?.pausedAt).toBeFalsy()
            }
            await runSweep(request, 'workflow-sweep')
            const id = await dispatch(chat, 'pending')
            const [job] =
              await sql`SELECT payload#>>'{event,data,ticketId}' AS ticket FROM job_queue WHERE job_id=${id}`
            const ticketId = job.ticket as string
            expect(ticketId).toBeTruthy()
            const uuid = uuidOf(ticketId)
            const clock = () => ticketSlaStampOf(uuid)
            const original = await clock()
            expect(original?.timeToResolveDueAt).toBe(due.toISOString())
            const change = async (status: 'pending' | 'open' | 'closed') => {
              await fnOk(admin, 'setTicketStatusFn', {
                ticketId,
                statusId: await ticketStatusId(status),
              })
              return pollFor(
                'ticket clock to reflect ' + status,
                async () => {
                  const current = await clock()
                  if (!current) return null
                  return (
                    status === 'closed'
                      ? !!current.resolvedAt
                      : !!current.pausedAt === (status === 'pending')
                  )
                    ? current
                    : null
                },
                { timeoutMs: 19000 }
              )
            }
            const retry = order.startsWith('retry')
            const before =
              order === 'resumed before dispatch' ||
              order === 'scanned before Pending is recorded' ||
              wholePause ||
              (retry && order !== 'retry unchanged')
            const twice = order === 'retry after two pauses' || order === 'retry while pending'
            const paused =
              order === 'pending at dispatch' ||
              order === 'retry while pending' ||
              order === 'Pending during its start' ||
              order === 'scanned before Pending is recorded and still pending'
            const closed = order === 'closed' || order === 'retry after close'
            if (order === 'closed') await change('closed')
            if (lateRecord) {
              // Now let the queued SLA updates run, after the scan.
              await app.crash()
              await app.start(request, { pauseDispatch: true })
              await pollFor(
                'the late ticket pause to be recorded',
                async () => {
                  const current = await clock()
                  const recorded = wholePause
                    ? !current?.pausedAt && current?.timeToResolveDueAt !== due.toISOString()
                    : !!current?.pausedAt
                  return recorded ? true : null
                },
                { timeoutMs: 19000 }
              )
            } else if (before || order === 'pending at dispatch') await change('pending')
            if (before && !wholePause) await change('open')
            const planned = await clock()
            await app.crash()
            if (retry) {
              await stopAfterWarningPlan(app, request, id, early, 60)
              expect(await runsFor(chat, early)).toHaveLength(0)
              if (twice || closed) {
                await app.start(request, { pauseDispatch: true })
                await change(closed ? 'closed' : 'pending')
                if (!closed && !paused) await change('open')
                await app.crash()
              }
            }
            if (duringStart) {
              await stopAfterWarningPlan(app, request, id, early, 60, async () => {
                await change('pending')
                if (!paused) await change('open')
              })
              // The transferred batch can also have succeeded by now.
              await pollFor('the first dispatch to finish', async () => {
                const [row] = await sql`SELECT status FROM job_queue WHERE job_id=${id}`
                return row.status === 'succeeded' ? true : null
              })
            } else {
              await app.start(request)
              expect(await dispatch(chat, 'succeeded')).toBe(id)
            }
            const [receipt] =
              await sql`SELECT attempts, payload#>'{progress,skippedWarnings}' AS skipped
              FROM job_queue WHERE job_id=${id}`
            expect(receipt.attempts).toBe(retry ? 2 : 1)
            if (!closed) expect(receipt.skipped).toBeNull()
            if (paused) {
              expect(await notes(chat)).toHaveLength(0)
              expect(
                await sql`SELECT id FROM job_queue WHERE queue='workflow-dispatch' AND status='pending'
                AND payload#>>'{event,data,ticketId}'=${ticketId}
                AND payload#>>'{event,type}'='sla.approaching_breach'`
              ).toHaveLength(1)
              await change('open')
            }
            const revised = await clock()
            expect(revised?.appliedAt).toBe(original?.appliedAt)
            const adjusted = Date.parse(String(revised?.timeToResolveDueAt))
            if (twice)
              expect(adjusted).toBeGreaterThan(Date.parse(String(planned?.timeToResolveDueAt)))
            if (paused || before || duringStart) expect(adjusted).toBeGreaterThan(due.getTime())
            if (!closed) {
              // The planner commits its timer before running the early
              // workflow. Keep the two notes in real deadline order.
              await waitForRun(chat, early, 'done')
              const timer = await warningTimer(chat, 'pending')
              expect
                .soft(new Date(timer.run_at).getTime(), 'second lead follows resume')
                .toBe(adjusted - 5 * 60000)
            }
            const options = { asOf: new Date(adjusted - 4 * 60000) }
            await runSweep(request, 'workflow-sweep', options)
            if (!closed) {
              await waitForRun(chat, late, 'done')
              await warningTimer(chat, 'succeeded')
            }
            await runSweep(request, 'workflow-sweep', options)
            if (!closed) {
              expect(
                await sql`SELECT id FROM job_queue WHERE queue='workflow-sla-warning'
                AND payload#>>'{event,data,ticketId}'=${ticketId}`
              ).toHaveLength(1)
            }
            const events =
              await sql`SELECT payload->>'dueAt' AS due FROM events WHERE type='sla.approaching_breach' AND payload->>'ticketId'=${ticketId}`
            const observed = await notes(chat)
            const counts = [(await runsFor(chat, early)).length, (await runsFor(chat, late)).length]
            expect.soft(counts).toEqual(closed ? [0, 0] : [1, 1])
            expect.soft(observed).toEqual(closed ? [] : ['Due in 60 minutes', 'Due in 5 minutes'])
            expect(events).toEqual([{ due: due.toISOString() }])
          }
        )
      } finally {
        await admin.dispose()
      }
    }
  )
}
