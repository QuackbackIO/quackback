/** An inbox ownership change and its automation must survive the same
 * failure. Use the real inbox mutations, outbox and workflow worker. */
import { toUuid, type ConversationId, type TeamId } from '@quackback/ids'
import {
  messagesOf,
  runsFor,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { clearAllPresence, conversationState, goOnline } from '../../support/routing'
import { fnOk } from '../../support/sla-csat'
import { createTeam } from '../../support/teammates'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(async ({ request }) => {
  await app.setup()
  await clearAllPresence()
  await app.start(request)
})
test.afterEach(() => app.teardown())

function record(body: string): WorkflowSpec {
  return {
    name: body,
    class: 'background',
    live: true,
    triggerType: 'conversation.assigned',
    graph: {
      nodes: [
        { id: 'trigger', type: 'trigger' },
        { id: 'note', type: 'action', action: { type: 'add_note', body } },
      ],
      edges: [{ from: 'trigger', to: 'note' }],
    },
  }
}

async function assignments(chat: string) {
  const [row] = await supportDb()`SELECT count(*)::int AS n FROM events
    WHERE entity_id=${chat} AND type='conversation.assigned'`
  return row.n as number
}

async function dispatched(chat: string, type: string, total: number) {
  await pollFor(
    'dispatch of ' + type,
    async () => {
      const [row] = await supportDb()`SELECT count(*)::int AS n FROM job_queue
      WHERE queue='workflow-dispatch' AND status='succeeded'
      AND payload#>>'{event,type}'=${type}
      AND payload#>>'{event,data,conversation,id}'=${chat}`
      return row.n >= total ? true : null
    },
    { timeoutMs: 20000 }
  )
}

async function interruptWrite(chat: string, submit: () => Promise<unknown>, crash: boolean) {
  const sql = supportDb()
  const before = await conversationState(chat)
  const count = await assignments(chat)
  await sql.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
    await tx`SET LOCAL lock_timeout='9s'`
    // An independent reader can see the new owner when the inbox
    // refresh starts. It must already see the corresponding event.
    if (crash) await tx`LOCK TABLE conversation_tag_assignments IN ACCESS EXCLUSIVE MODE`
    else await tx`LOCK TABLE events IN SHARE MODE`
    const [gate] = await tx`SELECT pg_backend_pid() AS pid`
    const request = submit().then(
      () => true,
      () => false
    )
    const pattern = crash ? '%select%conversation_tag_assignments%' : '%insert%events%'
    const blocked = () => sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
      AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${pattern}`
    const writer = await pollFor(
      'the inbox operation to reach the lock',
      async () => (await blocked())[0],
      { timeoutMs: 15000 }
    )
    expect(await blocked()).toHaveLength(1)
    if (crash) {
      expect(await conversationState(chat)).not.toEqual(before)
      expect.soft(await assignments(chat)).toBe(count + 1)
      await app.crash()
    } else {
      expect.soft(await conversationState(chat)).toEqual(before)
      expect.soft(await assignments(chat)).toBe(count)
      const cancelled = await sql`SELECT pg_cancel_backend(pid) AS cancelled
        FROM pg_stat_activity WHERE datname=current_database() AND pid=${writer.pid}
        AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE ${pattern}`
      expect(cancelled.map((r) => r.cancelled)).toEqual([true])
      await pollFor('the failed write to leave the queue', async () =>
        (await blocked()).length ? null : true
      )
    }
    expect.soft(await request, 'an unfinished request was confirmed').toBe(false)
  })
}

/** Hold this conversation until two independent requests have reached
 * the row. The second can be queued behind the first in PostgreSQL. */
async function repeatTogether(
  chat: string,
  first: () => Promise<unknown>,
  second: () => Promise<unknown>
) {
  const sql = supportDb()
  const changes: Promise<boolean>[] = []
  await sql.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='45s'`
    const [gate] = await tx`SELECT pg_backend_pid() AS pid FROM conversations
      WHERE id=${toUuid(chat as ConversationId)} FOR NO KEY UPDATE`
    for (const send of [first, second]) {
      changes.push(
        send().then(
          () => true,
          () => false
        )
      )
      await pollFor(
        'the assignment requests to queue on the same conversation',
        async () => {
          const [row] = await sql`WITH RECURSIVE blocked(pid,query) AS (
          SELECT pid,query FROM pg_stat_activity
          WHERE datname=current_database() AND ${gate.pid}=ANY(pg_blocking_pids(pid))
          UNION
          SELECT a.pid,a.query FROM pg_stat_activity a JOIN blocked b
            ON b.pid=ANY(pg_blocking_pids(a.pid)) WHERE a.datname=current_database()
          )
          SELECT count(*)::int AS n FROM blocked WHERE query ILIKE '%conversations%'`
          return row.n === changes.length ? true : null
        },
        { timeoutMs: 15000 }
      )
    }
  })
  expect(await Promise.all(changes)).toEqual([true, true])
}

for (const action of ['team', 'clear', 'claim'] as const) {
  for (const phase of ['normal', 'crash', 'write error', 'overlap'] as const) {
    test(`inbox assignment for ${action} on ${phase}`, async ({
      request,
      page,
      marker,
      newTeammate,
      playwright,
    }) => {
      const person = await newTeammate({ roleKey: 'admin' })
      const admin = await person.api(playwright)
      const team = await createTeam(marker, 'Support ' + marker.slice(-8))
      const resultText = 'Ownership updated for ' + marker
      try {
        await fnOk(admin, 'updateConversationRoutingFn', {
          enabled: false,
          strategy: 'auto_assign_active',
        })
        await withWorkflows([record(resultText)], async ([id]) => {
          const chat = await widgetStartConversation(page, 'Can I return this? ' + marker)
          await dispatched(chat, 'message.created', 1)
          const setTeam = (teamId: string | null, client = admin) =>
            fnOk(client, 'assignConversationTeamFn', { conversationId: chat, teamId })
          const submit = (client = admin) =>
            action === 'claim'
              ? fnOk(client, 'assignConversationFn', { conversationId: chat, assignTo: 'me' })
              : setTeam(action === 'team' ? team.id : null, client)
          const initial = action === 'clear' ? 1 : 0
          if (initial) {
            await setTeam(team.id)
            await dispatched(chat, 'conversation.assigned', 1)
          }
          const before = await conversationState(chat)
          expect(before).toMatchObject({
            assignedTeam: initial ? team.id : null,
            assignedAgent: null,
          })
          expect(await assignments(chat)).toBe(initial)
          const wanted = {
            ...before,
            assignedTeam: action === 'team' ? team.id : null,
            assignedAgent: action === 'claim' ? person.principalId : null,
          }
          if (phase === 'normal') {
            await submit()
            await dispatched(chat, 'conversation.assigned', initial + 1)
            await app.crash()
          } else if (phase === 'overlap') {
            const second = await person.api(playwright)
            try {
              await repeatTogether(chat, submit, () => submit(second))
            } finally {
              await second.dispose()
            }
          } else {
            // Only the inbox read should block. Leave delivery for restart.
            if (phase === 'crash') {
              await app.crash()
              await app.start(request, { pauseEvents: true })
            }
            await interruptWrite(chat, submit, phase === 'crash')
          }
          if (phase === 'normal' || phase === 'crash') await app.start(request)
          expect
            .soft(await conversationState(chat))
            .toEqual(phase === 'write error' ? before : wanted)
          expect.soft(await assignments(chat)).toBe(phase === 'write error' ? initial : initial + 1)
          // Repeat the same selection even if the confirmation was lost.
          await submit()
          expect(await conversationState(chat)).toEqual(wanted)
          const count = await assignments(chat)
          expect.soft(count).toBe(initial + 1)
          if (count > initial) await dispatched(chat, 'conversation.assigned', count)
          expect((await runsFor(chat, id)).map((r) => r.state)).toEqual(
            Array(initial + 1).fill('done')
          )
          expect(
            (await messagesOf(chat)).filter((m) => m.is_internal && m.content === resultText)
          ).toHaveLength(initial + 1)
        })
      } finally {
        await admin.dispose()
        await supportDb()`UPDATE teams SET deleted_at=now() WHERE id=${toUuid(team.id as TeamId)}`
      }
    })
  }
}

for (const [fault, title] of [
  ['event', 'a rejected assignment does not spend a round-robin turn'],
  ['rotation', 'an unavailable round-robin cursor still routes to the team'],
] as const) {
  test(title, async ({ page, marker, newTeammate, playwright }) => {
    const person = await newTeammate({ roleKey: 'admin' })
    const admin = await person.api(playwright)
    const members = [
      await newTeammate({ roleKey: 'support_lead' }),
      await newTeammate({ roleKey: 'support_lead' }),
    ]
    const team = await fnOk<{ id: TeamId }>(admin, 'createTeamFn', {
      name: 'Returns ' + marker.slice(-10),
      assignmentMethod: 'round_robin',
    })
    const online = await Promise.all(members.map((m) => goOnline(m)))
    try {
      const ids = members.map((m) => m.principalId).sort()
      await fnOk(admin, 'setTeamMembersFn', { teamId: team.id, principalIds: ids })
      await fnOk(admin, 'updateConversationRoutingFn', {
        enabled: false,
        strategy: 'auto_assign_active',
      })
      await withWorkflows([record('Return received ' + marker)], async ([id]) => {
        const chat = await widgetStartConversation(page, marker)
        await dispatched(chat, 'message.created', 1)
        const submit = () =>
          fnOk(admin, 'assignConversationTeamFn', { conversationId: chat, teamId: team.id })
        if (fault === 'event') await interruptWrite(chat, submit, false)
        else {
          // The existing fallback for a rotation error is a team without
          // a new individual assignee. Fail only the rotation write.
          const sql = supportDb()
          await sql.begin(async (tx) => {
            await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
            await tx`LOCK TABLE teams IN SHARE MODE`
            const [gate] = await tx`SELECT pg_backend_pid() AS pid`
            const assigning = submit().then(
              () => true,
              () => false
            )
            const writer = await pollFor('the cursor write to block', async () => {
              const [row] =
                await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
              AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%update%teams%rr_cursor_principal_id%'`
              return row
            })
            const [cancel] =
              await sql`SELECT pg_cancel_backend(pid) AS cancelled FROM pg_stat_activity
            WHERE datname=current_database() AND pid=${writer.pid} AND ${gate.pid}=ANY(pg_blocking_pids(pid))`
            expect(cancel.cancelled).toBe(true)
            expect(await assigning).toBe(true)
          })
          await dispatched(chat, 'conversation.assigned', 1)
        }
        const [row] =
          await supportDb()`SELECT rr_cursor_principal_id FROM teams WHERE id=${toUuid(team.id)}`
        expect.soft(row.rr_cursor_principal_id).toBeNull()
        await submit()
        expect(await conversationState(chat)).toMatchObject({
          assignedTeam: team.id,
          assignedAgent: fault === 'event' ? ids[0] : null,
        })
        expect(await assignments(chat)).toBe(1)
        await dispatched(chat, 'conversation.assigned', 1)
        expect(await runsFor(chat, id)).toMatchObject([{ state: 'done' }])
      })
    } finally {
      for (const stream of online) stream.close()
      await admin.dispose()
      await supportDb()`UPDATE teams SET deleted_at=now() WHERE id=${toUuid(team.id)}`
    }
  })
}

for (const header of [true, false]) {
  test(
    header
      ? 'widgetSend honours Retry-After when a visitor waits for sign-in'
      : 'a visitor waits for sign-in without Retry-After',
    async ({ page, marker }) => {
      // Simulate the first response only. The next attempt uses the real server.
      const retryAfter = 8
      const attempts: number[] = []
      await page.route('**/api/auth/sign-in/anonymous', async (route) => {
        attempts.push(performance.now())
        if (attempts.length > 1) return route.continue()
        await route.fulfill({
          status: 429,
          headers: header ? { 'Retry-After': String(retryAfter) } : {},
          json: { message: 'Please try again later' },
        })
      })
      await withWorkflows([record('Acknowledge assignment')], async () => {
        const chat = await widgetStartConversation(page, marker)
        expect(attempts.length).toBeGreaterThanOrEqual(2)
        const gap = attempts[1] - attempts[0]
        if (header) expect(gap).toBeGreaterThanOrEqual(retryAfter * 1000)
        await dispatched(chat, 'message.created', 1)
        const [jobs] = await supportDb()`SELECT count(*)::int AS n FROM job_queue
        WHERE queue='workflow-dispatch'
          AND payload#>>'{event,type}'='message.created'
          AND payload#>>'{event,data,conversation,id}'=${chat}`
        expect(jobs.n).toBe(1)
        expect((await messagesOf(chat)).filter((m) => m.content.includes(marker))).toHaveLength(1)
      })
    }
  )
}
