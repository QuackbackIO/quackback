/** Deliver the handoff first even when a teammate has already closed the
 * chat. Dispatching Close first would resume the assistant wait itself. */
import postgres from 'postgres'
import { fromUuid, toUuid, type PrincipalId, type TeamId } from '@quackback/ids'
import type { APIRequestContext, Page } from '@playwright/test'
import {
  conversationRow,
  doc,
  messagesOf,
  fireWaitJobsNow,
  runEventKinds,
  runsFor,
  waitForRun,
  widgetStartConversation,
  withWorkflows,
  type GraphNode,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { supportEnv } from '../../support/env'
import { runSweep } from '../../support/sweeps'
import { fakeAi } from '../../support/fake-ai-client'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import {
  assignmentNotices,
  clearAllPresence,
  conversationState,
  goOnline,
} from '../../support/routing'
import { fnOk, createSlaPolicy, uuidOf, slaStampOf } from '../../support/sla-csat'
import { createTeam } from '../../support/teammates'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(async ({ request, marker }) => {
  await app.setup()
  await clearAllPresence()
  await app.start(request, { pauseDispatch: true })
  await fakeAi.script({ marker, status: 400 })
})
test.afterEach(async ({ marker }) => {
  try {
    await fakeAi.clear(marker)
  } finally {
    await app.teardown()
  }
})

function triage(actions: GraphNode[]): WorkflowSpec {
  return {
    name: 'Route a refund after an AI handoff',
    class: 'customer_facing',
    live: true,
    triggerType: 'conversation.created',
    triggerSettings: { channels: ['messenger'] },
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'answer', type: 'let_assistant_answer' },
        { id: 'resolved', type: 'action', action: { type: 'set_priority', priority: 'low' } },
        ...actions,
        { id: 'urgent', type: 'action', action: { type: 'set_priority', priority: 'high' } },
      ],
      edges: [
        { from: 'start', to: 'answer' },
        { from: 'answer', to: 'resolved' },
        { from: 'answer', branch: 'escalated', to: actions[0]!.id },
        ...actions.map(({ id }, index) => ({ from: id, to: actions[index + 1]?.id ?? 'urgent' })),
      ],
    },
  }
}

async function pendingHook(chat: string, type: string) {
  return pollFor(
    type + ' waiting for workflow dispatch',
    async () => {
      const [job] = await supportDb()`SELECT job_id FROM job_queue WHERE queue='events'
        AND status='pending' AND payload->>'hookType'='workflow'
        AND payload#>>'{event,type}'=${type}
        AND (payload#>>'{event,data,conversation,id}'=${chat} OR payload#>>'{event,data,conversationId}'=${chat})`
      return job?.job_id as string | undefined
    },
    { timeoutMs: 45000 }
  )
}

type PendingReply = { agent: PrincipalId; body: string } | { when: 'counting'; body: string }

async function holdHandoff(
  request: APIRequestContext,
  page: Page,
  admin: APIRequestContext,
  workflowId: string,
  marker: string,
  pending?: PendingReply
) {
  await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
  await fnOk(admin, 'updateConversationRoutingFn', {
    enabled: false,
    strategy: 'auto_assign_active',
  })
  const chat = await widgetStartConversation(page, 'Where is my refund? ' + marker)
  await pollFor(
    'both opening events to be queued',
    async () => {
      const rows = await supportDb()`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch'
        AND status='pending' AND payload#>>'{event,data,conversation,id}'=${chat}
        AND (payload#>>'{event,type}'='conversation.created' OR payload#>>'{event,data,isFirstMessage}'='true')`
      return rows.length === 2 ? rows : null
    },
    { timeoutMs: 45000 }
  )
  if (pending) {
    await parkDuringReply(request, admin, chat, workflowId, pending)
    return chat
  }
  await app.crash()
  await app.start(request, { pauseHooks: true })
  await pendingHook(chat, 'assistant.handed_off')
  const parked = await waitForRun(chat, workflowId, 'waiting')
  expect(parked.cursor.waitKind).toBe('assistant')
  return chat
}

// The message gets its timestamp before the principal FK check. Hold
// that check until the workflow has parked, then let the reply commit
// before delivering either the handoff or the teammate's message.
async function parkDuringReply(
  request: APIRequestContext,
  admin: APIRequestContext,
  chat: string,
  id: string,
  pending: PendingReply
) {
  const sql = supportDb()
  const delayed = await sql`UPDATE job_queue SET run_at=now()+interval '20 minutes'
    WHERE queue='workflow-dispatch' AND status='pending'
      AND payload#>>'{event,data,conversation,id}'=${chat}
      AND (payload#>>'{event,type}'='conversation.created' OR payload#>>'{event,data,isFirstMessage}'='true')
    RETURNING job_id`
  expect(delayed).toHaveLength(2)
  await app.crash()
  await app.start(request, { pauseHooks: true })
  if ('when' in pending) {
    const visible = await commitWhileCounting(
      admin,
      chat,
      pending.body,
      delayed.map((job) => String(job.job_id))
    )
    const run = await waitForRun(chat, id, 'waiting')
    expect(visible.getTime()).toBeGreaterThan(Date.parse(String(run.cursor.waitStartedAt)))
    return
  }
  const { agent, body } = pending
  let reply: Promise<unknown> | undefined
  try {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL idle_in_transaction_session_timeout='80s'`
      await tx`SET LOCAL lock_timeout='10s'`
      const [gate] =
        await tx`SELECT pg_backend_pid() AS pid FROM principal WHERE id=${toUuid(agent)} FOR UPDATE`
      reply = fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content: body })
      void reply.catch(() => undefined)
      await pollFor(
        'the teammate reply to reach its principal',
        async () => {
          const [writer] =
            await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND usename=current_user AND ${gate.pid}=ANY(pg_blocking_pids(pid))
          AND query ILIKE '%insert%conversation_messages%'`
          return writer
        },
        { timeoutMs: 15000 }
      )
      const released = await sql`UPDATE job_queue SET run_at=now()
        WHERE job_id IN (${delayed[0].job_id},${delayed[1].job_id}) AND status='pending'
        RETURNING job_id`
      expect(released).toHaveLength(2)
      const parked = await waitForRun(chat, id, 'waiting', 25000)
      expect(parked.cursor.waitKind).toBe('assistant')
      expect((await messagesOf(chat)).some((m) => m.content === body)).toBe(false)
      await pendingHook(chat, 'assistant.handed_off')
    })
  } finally {
    await reply
  }
}

async function deliverHandoff(request: APIRequestContext, chat: string) {
  await app.start(request)
  await pollFor(
    'handoff to finish',
    async () => {
      const [done] = await supportDb()`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch'
        AND status='succeeded' AND payload#>>'{event,type}'='assistant.handed_off'
        AND payload#>>'{event,data,conversationId}'=${chat}`
      return done
    },
    { timeoutMs: 45000 }
  )
}

for (const scenario of ['agent', 'team', 'after a timer', 'explicit reopen'] as const) {
  test(
    'a resumed AI handoff respects a teammate close (' + scenario + ')',
    async ({ request, page, playwright, newTeammate, marker }) => {
      const sql = supportDb()
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      try {
        const person = await newTeammate({ roleKey: 'admin' })
        const team = await createTeam(marker, 'Billing ' + marker.slice(-9))
        const agent = {
          id: 'assign',
          type: 'action',
          action: { type: 'assign_agent', principalId: person.principalId },
        }
        const route = {
          id: 'team',
          type: 'action',
          action: { type: 'assign_team', teamId: team.id },
        }
        const actions: GraphNode[] = []
        if (scenario === 'after a timer') actions.push({ id: 'later', type: 'wait', seconds: 3600 })
        if (scenario === 'explicit reopen')
          actions.push({ id: 'open', type: 'action', action: { type: 'reopen' } })
        actions.push(scenario === 'team' ? route : agent)
        await withWorkflows([triage(actions)], async ([id]) => {
          const chat = await holdHandoff(request, page, admin, id, marker)
          await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
          const close = await pendingHook(chat, 'conversation.status_changed')
          const before = await conversationState(chat)
          expect(before).toMatchObject({
            status: 'closed',
            assignedAgent: null,
            assignedTeam: null,
          })
          const notices = await assignmentNotices(chat)
          await app.crash()
          await sql`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${close}`
          try {
            await deliverHandoff(request, chat)
            if (scenario === 'after a timer') {
              const timer = await waitForRun(chat, id, 'waiting')
              expect(timer.cursor.waitKind).toBe('timer')
              await app.crash()
              expect(await fireWaitJobsNow(timer.id)).toBe(1)
              await app.start(request)
            }
            const run = await waitForRun(chat, id, 'done')
            expect((await conversationRow(chat)).priority).toBe('high')
            const events = await runEventKinds(run.id)
            expect(events).toContain('block_engaged')
            if (scenario === 'explicit reopen') {
              expect(await conversationState(chat)).toMatchObject({
                status: 'open',
                assignedAgent: person.principalId,
              })
              expect(events).not.toContain('assignment_skipped:closed')
            } else {
              expect.soft(await conversationState(chat)).toEqual(before)
              expect.soft(await assignmentNotices(chat)).toEqual(notices)
              expect(events.filter((e) => e === 'assignment_skipped:closed')).toHaveLength(1)
            }
          } finally {
            await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${close}`
          }
        })
      } finally {
        await admin.dispose()
      }
    }
  )
}

// Wait for the worker to release its first conversation lock and start
// looking up the roster. Change the chat before the final assignment.
async function duringTeamSelection(runId: string, update: () => Promise<void>) {
  const sql = supportDb()
  await sql.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='55s'`
    await tx`SET LOCAL lock_timeout='15s'`
    await tx`LOCK TABLE teams IN ACCESS EXCLUSIVE MODE`
    const [gate] = await tx`SELECT pg_backend_pid() AS pid`
    expect(await fireWaitJobsNow(runId)).toBe(1)
    await pollFor(
      'the tentative team lookup',
      async () => {
        const [pick] = await sql`SELECT pid FROM pg_stat_activity
          WHERE datname=current_database() AND ${gate.pid}=ANY(pg_blocking_pids(pid))
          AND query ILIKE '%select%rr_cursor_principal_id%from%teams%'`
        return pick
      },
      { timeoutMs: 22000 }
    )

    await update()
  })
}

for (const scenario of ['closed', 'open', 'reopened'] as const) {
  test(
    'a resumed handoff checks a chat while selecting its team (' + scenario + ')',
    async ({ request, page, playwright, newTeammate, marker }) => {
      const first = await newTeammate({ roleKey: 'admin' })
      const admin = await first.api(playwright)
      try {
        const team = await fnOk<{ id: TeamId }>(admin, 'createTeamFn', {
          name: 'Billing ' + marker.slice(-10),
          assignmentMethod: 'round_robin',
        })
        const member = await newTeammate({ roleKey: 'support_lead' })
        await fnOk(admin, 'setTeamMembersFn', {
          teamId: team.id,
          principalIds: [member.principalId],
        })
        const rule = triage([
          { id: 'later', type: 'wait', seconds: 3600 },
          { id: 'billing', type: 'action', action: { type: 'assign_team', teamId: team.id } },
        ])
        await withWorkflows([rule], async ([id]) => {
          const chat = await holdHandoff(request, page, admin, id, marker)
          await app.crash()
          await deliverHandoff(request, chat)
          const timer = await waitForRun(chat, id, 'waiting')
          expect(timer.cursor.waitKind).toBe('timer')

          // Let a teammate close the chat without waiting for its event to
          // reach the workflow worker. The priority action proves the run
          // was still live when it made its routing decision.
          await app.crash()
          await app.start(request, { pauseHooks: true })
          const beforeNotices = await assignmentNotices(chat)
          expect(await conversationState(chat)).toMatchObject({
            status: 'open',
            assignedTeam: null,
            assignedAgent: null,
          })
          const stream = await goOnline(member)
          try {
            await duringTeamSelection(timer.id, async () => {
              if (scenario !== 'open') {
                await fnOk(admin, 'setConversationStatusFn', {
                  conversationId: chat,
                  status: 'closed',
                })
                if (scenario === 'reopened')
                  await fnOk(admin, 'setConversationStatusFn', {
                    conversationId: chat,
                    status: 'open',
                  })
              }
              expect((await conversationState(chat)).status).toBe(
                scenario === 'closed' ? 'closed' : 'open'
              )
            })
            const run = await waitForRun(chat, id, 'done')
            expect((await conversationRow(chat)).priority).toBe('high')

            const isClosed = scenario === 'closed'
            const row = await conversationState(chat)
            const [rotation] =
              await supportDb()`SELECT rr_cursor_principal_id FROM teams WHERE id=${toUuid(team.id)}`
            const afterNotices = await assignmentNotices(chat)
            const history = await runEventKinds(run.id)
            const skip = history.filter((e) => e === 'assignment_skipped:closed')
            expect.soft(row).toMatchObject({
              status: isClosed ? 'closed' : 'open',
              assignedTeam: isClosed ? null : team.id,
              assignedAgent: isClosed ? null : member.principalId,
            })
            expect
              .soft(rotation.rr_cursor_principal_id)
              .toBe(isClosed ? null : toUuid(member.principalId as PrincipalId))
            if (isClosed) expect.soft(afterNotices).toEqual(beforeNotices)
            expect(skip).toHaveLength(isClosed ? 1 : 0)
          } finally {
            stream.close()
          }
        })
      } finally {
        await admin.dispose()
      }
    }
  )
}

async function waitForDispatchAfterRestart(admin: APIRequestContext, chat: string) {
  const sql = supportDb()
  // The worker touches the event table once on startup. Let it finish
  // dispatching a private note before holding that table.
  const note = await fnOk<{ message: { id: string } }>(admin, 'addConversationNoteFn', {
    conversationId: chat,
    content: 'Refund completed.',
  })
  await pollFor(
    'the note to finish event dispatch',
    async () =>
      (
        await sql`SELECT 1 FROM events WHERE type='message.note_created'
      AND entity_id=${chat} AND payload#>>'{message,id}'=${note.message.id}
      AND published_at IS NOT NULL`
      )[0],
    { timeoutMs: 30000 }
  )
}

// Stop the real Close at its event insert, after the change but before
// commit. The worker must be waiting behind the person, not alongside
// them at an unrelated conversation lock.
async function atNextWrite(
  admin: APIRequestContext,
  chat: string,
  run: string,
  change: () => Promise<unknown>,
  expected: 'assign_agent' | 'snooze' | null = 'assign_agent'
) {
  const sql = supportDb()
  await waitForDispatchAfterRestart(admin, chat)
  const blockedBy = (pid: number, what: 'close' | 'action') =>
    pollFor(
      what === 'close'
        ? 'the Close to reach the event insert'
        : 'the action to reach the conversation lock',
      async () => {
        const [other] = await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND usename=current_user AND ${pid}=ANY(pg_blocking_pids(pid))
          AND (CASE WHEN ${what}::text='close'
            THEN query ILIKE '%insert%events%'
            ELSE query ILIKE '%from%conversations%for%update%'
              OR query ILIKE '%update%conversations%set%'
              OR query ILIKE '%insert%conversation_messages%' END)`
        return other?.pid as number | undefined
      },
      { timeoutMs: 22000 }
    )
  let changed: Promise<unknown> | undefined
  try {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL idle_in_transaction_session_timeout='65s'`
      await tx`SET LOCAL lock_timeout='15s'`
      await tx`LOCK TABLE events IN SHARE MODE`
      const [gate] = await tx`SELECT pg_backend_pid() pid`
      changed = change()
      // Observe any early rejection immediately, rethrow below after unlocking.
      void changed.catch(() => undefined)
      const human = await blockedBy(gate.pid, 'close')
      expect(await fireWaitJobsNow(run)).toBe(1)
      await blockedBy(human, 'action')
      const [checked] =
        await tx`SELECT state,cursor#>>'{checkpoint,inFlight}' as step FROM workflow_runs WHERE id=${run}`
      expect(checked).toEqual({ state: 'running', step: expected })
      expect((await conversationState(chat)).assignedAgent).toBeNull()
    })
  } finally {
    await changed
  }
}

test('a resumed handoff checks for a close at the assignment lock', async ({
  request,
  page,
  playwright,
  newTeammate,
  marker,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  try {
    const next = await newTeammate({ roleKey: 'admin' })
    const w = triage([
      { id: 'later', type: 'wait', seconds: 3600 },
      assignAgent('next', next.principalId),
    ])
    await withWorkflows([w], async ([id]) => {
      const chat = await holdHandoff(request, page, admin, id, marker)
      await app.crash()
      await deliverHandoff(request, chat)
      const timer = await waitForRun(chat, id, 'waiting')
      expect(timer.cursor.waitKind).toBe('timer')
      // Delay dispatch of the Close so an interruption cannot mask a stale write.
      await app.crash()
      await app.start(request, { pauseDispatch: true })
      await atNextWrite(admin, chat, timer.id, () =>
        fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
      )
      const run = await waitForRun(chat, id, 'done')
      expect((await conversationRow(chat)).priority).toBe('high')
      expect(await conversationState(chat)).toMatchObject({ status: 'closed', assignedAgent: null })
      expect((await assignmentNotices(chat)).filter((n) => n.kind === 'assigned')).toHaveLength(0)
      expect(
        (await runEventKinds(run.id)).filter((k) => k.startsWith('assignment_skipped:'))
      ).toEqual(['assignment_skipped:closed'])
    })
  } finally {
    await admin.dispose()
  }
})

function assignAgent(id: string, principalId: string): GraphNode {
  return { id, type: 'action', action: { type: 'assign_agent', principalId } }
}

// Block the first safe action on its tag foreign key. Kill the worker after
// the assistant wait has been claimed but before any assignment is possible.

async function recoverHandoff(request: APIRequestContext, chat: string, run: string, tag: string) {
  const sql = supportDb()
  const job = await sql.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='85s'`
    await tx`SET LOCAL lock_timeout='15s'`
    const [gate] =
      await tx`SELECT pg_backend_pid() AS pid FROM conversation_tags WHERE id=${tag} FOR UPDATE`
    await app.start(request)
    await pollFor(
      'the tag insert after the handoff has claimed the run',
      async () => {
        const [row] = await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
                  AND ${gate.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%conversation_tag_assignments%'`
        return row
      },
      { timeoutMs: 35000 }
    )
    const [sent] = await sql`SELECT job_id,attempts FROM job_queue WHERE queue='workflow-dispatch'
                AND payload#>>'{event,type}'='assistant.handed_off' AND status='running'
                AND payload#>>'{event,data,conversationId}'=${chat}`
    const [cursor] = await tx`SELECT state,cursor#>>'{checkpoint,inFlight}' AS uncertain,
                cursor#>>'{checkpoint,next}' AS next FROM workflow_runs WHERE id=${run}`
    expect(sent.attempts).toBe(1)
    expect(cursor).toMatchObject({ state: 'running', uncertain: null, next: '0' })
    expect(await runEventKinds(run)).toContain('block_engaged')
    await app.crash()
    return sent.job_id
  })
  expect(
    await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
              WHERE job_id=${job} AND status='running' RETURNING id`
  ).toHaveLength(1)
  await app.start(request)
  await pollFor(
    'the same job to commit the retried handoff',
    async () => {
      const [row] =
        await sql`SELECT attempts FROM job_queue WHERE job_id=${job} AND status='succeeded'`
      return row?.attempts === 2 ? row : null
    },
    { timeoutMs: 35000 }
  )
}

for (const state of ['open', 'closed'] as const) {
  test(
    'a resumed handoff recovers after a crash (' + state + ')',
    async ({ request, page, playwright, marker, newTeammate }) => {
      const sql = supportDb()
      const api = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const [tag] = await sql`INSERT INTO conversation_tags (id,name)
        VALUES (gen_random_uuid(),${marker}) RETURNING id`
      try {
        const next = await newTeammate({ roleKey: 'admin' })
        const rule = triage([
          {
            id: 'billing',
            type: 'action',
            action: { type: 'add_tag', tagId: fromUuid('conversation_tag', tag.id) },
          },
          assignAgent('next', next.principalId),
        ])
        await withWorkflows([rule], async ([id]) => {
          const chat = await holdHandoff(request, page, api, id, marker)
          const before = await waitForRun(chat, id, 'waiting')
          if (state === 'closed')
            await fnOk(api, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
          const close =
            state === 'closed' ? await pendingHook(chat, 'conversation.status_changed') : null
          const prior = await conversationState(chat)
          expect(prior).toMatchObject({ status: state, assignedAgent: null, assignedTeam: null })
          const notices = await assignmentNotices(chat)
          await app.crash()
          if (close)
            await sql`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${close}`
          try {
            await recoverHandoff(request, chat, before.id, tag.id)
            const run = await waitForRun(chat, id, 'done')
            expect(run.id).toBe(before.id)
            expect(await runsFor(chat, id)).toHaveLength(1)
            const row = await conversationRow(chat)
            const tags = await sql`SELECT 1 FROM conversation_tag_assignments
              WHERE conversation_id=${row.id as string} AND conversation_tag_id=${tag.id}`
            expect(tags).toHaveLength(1)
            expect(row.priority).toBe('high')
            const after = await conversationState(chat)
            const events = await runEventKinds(run.id)
            const skipped = events.filter((k) => k.startsWith('assignment_skipped:'))
            expect(events.filter((k) => k === 'block_engaged')).toHaveLength(1)
            if (state === 'closed') {
              expect.soft(after).toEqual(prior)
              expect.soft(await assignmentNotices(chat)).toEqual(notices)
              expect(skipped).toEqual(['assignment_skipped:closed'])
            } else {
              expect(after).toMatchObject({
                assignedAgent: next.principalId,
                assignedTeam: null,
                status: 'open',
              })
              expect(skipped).toEqual([])
            }
          } finally {
            if (close) await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${close}`
          }
        })
      } finally {
        await api.dispose()
        await sql`DELETE FROM conversation_tags WHERE id=${tag.id}`
      }
    }
  )
}

// Stop after the conversation is closed, before its handoff reaches
// the workflow dispatcher. The separate Close must not win this race.
type TransferCase = {
  request: APIRequestContext
  page: Page
  admin: APIRequestContext
  marker: string
  entry: 'resumed' | 'trigger'
  when: 'closed' | 'timer' | 'race' | 'reopen' | 'open'
  rating?: 'direct' | 'declined'
}
async function delayedHandoff(
  { request, page, admin, marker, entry, when, rating }: TransferCase,
  action: GraphNode,
  check: (chat: string, id: string, closedAt: unknown) => Promise<void>
) {
  const sql = supportDb()
  const steps: GraphNode[] = []
  if (rating) {
    steps.push({
      id: 'survey',
      type: 'request_csat',
      body: doc('How did we do?'),
      allowTypingInterrupt: false,
    })
    if (rating === 'declined') steps.push({ id: 'again', type: 'let_assistant_answer' })
  }
  if (when === 'timer' || when === 'race') steps.push({ id: 'later', type: 'wait', seconds: 3600 })
  if (when === 'reopen') steps.push({ id: 'reopen', type: 'action', action: { type: 'reopen' } })
  steps.push(action)
  const wf = triage(steps)
  for (const edge of wf.graph.edges) {
    if (edge.from === 'survey') edge.branch = '2'
    if (edge.from === 'again') edge.branch = 'escalated'
  }
  if (action.type === 'reply_buttons') {
    wf.graph.nodes.push({
      id: 'other',
      type: 'action',
      action: { type: 'set_priority', priority: 'low' },
    })
    wf.graph.edges = wf.graph.edges.filter((e) => e.from !== action.id)
    wf.graph.edges.push(
      { from: action.id, branch: 'billing', to: 'urgent' },
      { from: action.id, branch: 'other', to: 'other' }
    )
  }
  if (entry === 'trigger') {
    wf.triggerType = 'assistant.handed_off'
    wf.triggerSettings = {}
    wf.graph.nodes = wf.graph.nodes.filter((n) => n.id !== 'answer' && n.id !== 'resolved')
    wf.graph.edges = [
      { from: 'start', to: steps[0]!.id },
      ...wf.graph.edges.filter((e) => e.from !== 'answer' && e.from !== 'start'),
    ]
  }
  await withWorkflows([wf], async ([id]) => {
    let chat: string
    let transfer: string | undefined
    if (entry === 'trigger') {
      await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
      await fnOk(admin, 'updateConversationRoutingFn', {
        enabled: false,
        strategy: 'auto_assign_active',
      })
      await app.crash()
      await app.start(request, { pauseHooks: true })
      chat = await widgetStartConversation(page, 'Can you help me with my refund? ' + marker)
      transfer = await pendingHook(chat, 'assistant.handed_off')
    } else {
      chat = await holdHandoff(request, page, admin, id, marker)
    }
    let close: string | undefined
    if (when !== 'open' && when !== 'race') {
      await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
      close = await pendingHook(chat, 'conversation.status_changed')
    }
    const before = await conversationRow(chat)
    if (close) expect(before.resolved_at).toBeTruthy()
    await app.crash()
    if (close) await sql`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${close}`
    try {
      // Isolate the Close from a delayed opening message. The hooks may
      // enqueue in either order after a restart, even on a single worker.
      if (transfer) {
        const held =
          await sql`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${transfer} AND status='pending' RETURNING id`
        expect(held).toHaveLength(1)
        await app.start(request)
        await pollFor(
          'the opening message to finish',
          async () =>
            (
              await sql`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
            AND payload#>>'{event,data,message,conversationId}'=${chat} AND payload#>>'{event,data,isFirstMessage}'='true'`
            )[0],
          { timeoutMs: 40000 }
        )
        await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${transfer}`
      }
      await deliverHandoff(request, chat)
      if (rating) {
        const survey = await waitForRun(chat, id, 'waiting')
        expect(survey.cursor.waitKind).toBe('input')
        if (rating === 'declined')
          await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: false, respond: false })
        await page.goto('/widget?c=' + encodeURIComponent(chat))
        const rate = page.getByRole('button', { name: 'Bad', exact: true })
        await expect(rate).toBeVisible({ timeout: 20000 })
        await rate.click()
        // The score can be visible before the worker has left the survey.
        await pollFor(
          'rating to reach the next step',
          async () => {
            const [next] = await runsFor(chat, id)
            return next &&
              (next.state === 'done' ||
                next.state === 'interrupted' ||
                (next.state === 'waiting' && next.cursor.blockKind !== 'csat'))
              ? next
              : null
          },
          { timeoutMs: 40000 }
        )
        expect((await conversationRow(chat)).csat_rating).toBe(2)
      }
      if (when === 'timer' || when === 'race') {
        const timer = await waitForRun(chat, id, 'waiting')
        expect(timer.cursor.waitKind).toBe('timer')
        await app.crash()
        if (when === 'race') {
          // Pause dispatch so the close cannot interrupt the waiting run.
          // Both the inbox and this action have to be waiting on the same row.
          await app.start(request, { pauseDispatch: true })
          await atNextWrite(
            admin,
            chat,
            timer.id,
            () => {
              return fnOk(admin, 'setConversationStatusFn', {
                conversationId: chat,
                status: 'closed',
              })
            },
            action.type === 'action' ? 'snooze' : null
          )
        } else {
          expect(await fireWaitJobsNow(timer.id)).toBe(1)
          await app.start(request)
        }
      }
      await check(chat, id, before.resolved_at)
    } finally {
      if (close) await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${close}`
    }
  })
}
for (const when of ['closed', 'timer', 'reopen', 'open'] as const) {
  test(
    'a resumed handoff respects the conversation deadline (' + when + ')',
    async ({ request, page, playwright, newTeammate, marker }) => {
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      try {
        const original = await fnOk<{ policyId: string | null }>(
          admin,
          'fetchDefaultSlaPolicyFn',
          undefined,
          { method: 'GET' }
        )
        try {
          await fnOk(admin, 'updateDefaultSlaPolicyFn', { policyId: null })
          const policy = await createSlaPolicy(admin, {
            name: 'Refund follow-up ' + marker,
            firstResponseTargetSecs: 7200,
            nextResponseTargetSecs: 3600,
            timeToCloseTargetSecs: 14400,
          })
          const clock: GraphNode = {
            id: 'clock',
            type: 'action',
            action: { type: 'apply_sla', policyId: policy.id },
          }
          await delayedHandoff(
            { request, page, admin, marker, when, entry: 'resumed' },
            clock,
            async (chat, id, closedAt) => {
              const run = await waitForRun(chat, id, 'done')
              const row = await conversationRow(chat)
              expect(row.priority).toBe('high')
              const stamp = await slaStampOf(uuidOf(chat))
              const history = await runEventKinds(run.id)
              if (when === 'closed' || when === 'timer') {
                expect.soft(stamp).toBeNull()
                expect.soft(row.resolved_at).toEqual(closedAt)
                expect.soft(history.filter((k) => k === 'sla_skipped:closed')).toHaveLength(1)
              } else {
                expect(stamp?.policyId).toBe(policy.id)
                expect(history).not.toContain('sla_skipped:closed')
              }
            }
          )
        } finally {
          await app.start(request)
          await fnOk(admin, 'updateDefaultSlaPolicyFn', original)
        }
      } finally {
        await admin.dispose()
      }
    }
  )
}

for (const entry of ['resumed', 'trigger'] as const) {
  for (const when of ['closed', 'timer', 'race', 'reopen', 'open'] as const) {
    test(
      'a delayed handoff message (' + entry + ', ' + when + ')',
      async ({ request, page, playwright, newTeammate, marker }) => {
        const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
        try {
          const text = 'Your refund is waiting for a teammate.'
          const step: GraphNode = { id: 'reply', type: 'message', body: doc(text) }
          await delayedHandoff(
            { request, page, admin, marker, entry, when },
            step,
            async (chat, id, closedAt) => {
              const stillClosed = when === 'closed' || when === 'timer' || when === 'race'
              const run = await waitForRun(chat, id, 'done')
              expect((await conversationRow(chat)).priority).toBe('high')
              const state = await conversationState(chat)
              const events = await runEventKinds(run.id)
              expect.soft(state.status).toBe(stillClosed ? 'closed' : 'open')
              if (when === 'race')
                expect.soft((await conversationRow(chat)).resolved_at).toBeTruthy()
              else if (stillClosed)
                expect.soft((await conversationRow(chat)).resolved_at).toEqual(closedAt)
              const publicMessages = (await messagesOf(chat)).filter(
                (m) => !m.is_internal && m.content === text
              )
              expect.soft(publicMessages).toHaveLength(stillClosed ? 0 : 1)
              if (!stillClosed) expect(events).toContain('block_sent')
              expect
                .soft(events.filter((k) => k === 'handoff_skipped:closed:message'))
                .toHaveLength(stillClosed ? 1 : 0)
              expect(events.some((k) => k.startsWith('action_failed:'))).toBe(false)
            }
          )
        } finally {
          await admin.dispose()
        }
      }
    )
  }
}

// Rating prompts and their immediate replies have their own closed-chat
// semantics. A takeover earlier in this run must not suppress them.
test('a delayed handoff message can still thank a customer for a rating', async ({
  request,
  page,
  playwright,
  newTeammate,
  marker,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  try {
    const thanks = 'Thanks for rating your support experience.'
    const workflow = triage([
      {
        id: 'survey',
        type: 'request_csat',
        body: doc('How did we do?'),
        allowTypingInterrupt: false,
      },
      { id: 'thanks', type: 'message', body: doc(thanks) },
    ])
    workflow.graph.edges = workflow.graph.edges.map((edge) =>
      edge.from === 'survey' ? { ...edge, branch: '2' } : edge
    )
    await withWorkflows([workflow], async ([id]) => {
      const chat = await holdHandoff(request, page, admin, id, marker)
      await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
      const close = await pendingHook(chat, 'conversation.status_changed')
      const closed = await conversationRow(chat)
      expect(closed.resolved_at).toBeTruthy()
      await app.crash()
      const sql = supportDb()
      await sql`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${close}`
      try {
        await deliverHandoff(request, chat)
        const survey = await waitForRun(chat, id, 'waiting')
        expect(survey.cursor.waitKind).toBe('input')
        await page.goto('/widget?c=' + encodeURIComponent(chat))
        const rate = page.getByRole('button', { name: 'Bad', exact: true })
        await expect(rate).toBeVisible({ timeout: 20000 })
        await rate.click()
        const run = await waitForRun(chat, id, 'done')
        const state = await conversationRow(chat)
        expect(state).toMatchObject({
          status: 'closed',
          resolved_at: closed.resolved_at,
          priority: 'high',
          csat_rating: 2,
        })
        expect(
          (await messagesOf(chat)).filter((m) => m.content === thanks && !m.is_internal)
        ).toHaveLength(1)
        expect(await runEventKinds(run.id)).not.toContain('handoff_skipped:closed:message')
      } finally {
        await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${close}`
      }
    })
  } finally {
    await admin.dispose()
  }
})

const afterRating = [
  { when: 'closed', rating: 'direct' },
  { when: 'closed', rating: 'declined' },
  { when: 'reopen', rating: 'direct' },
] as const
const handoffCases: Pick<TransferCase, 'when' | 'rating'>[] = [
  { when: 'closed' },
  { when: 'timer' },
  { when: 'race' },
  { when: 'reopen' },
  { when: 'open' },
  ...afterRating,
]

for (const entry of ['resumed', 'trigger'] as const) {
  for (const { when, rating } of handoffCases) {
    test(
      'a delayed handoff menu' +
        (rating ? ' after a rating ' + rating : '') +
        ' (' +
        entry +
        ', ' +
        when +
        ')',
      async ({ request, page, playwright, newTeammate, marker }) => {
        const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
        try {
          const text = 'Which team should help with this refund?'
          const step: GraphNode = {
            id: 'pick',
            type: 'reply_buttons',
            body: doc(text),
            allowTyping: false,
            options: [
              { key: 'billing', label: 'Billing' },
              { key: 'other', label: 'Other' },
            ],
          }
          await delayedHandoff(
            { request, page, admin, marker, entry, when, rating },
            step,
            async (chat, id, closedAt) => {
              const stillClosed = when === 'closed' || when === 'timer' || when === 'race'
              const run = await pollFor(
                'menu result',
                async () => {
                  const [result] = await runsFor(chat, id)
                  return result &&
                    (result.state === 'done' ||
                      (result.state === 'waiting' && result.cursor.waitKind === 'input'))
                    ? result
                    : null
                },
                { timeoutMs: 45000 }
              )
              // The two choices lead to different priorities. Neither can run
              // without the customer's answer.
              expect.soft(run.state).toBe(stillClosed ? 'done' : 'waiting')
              expect((await conversationRow(chat)).priority).toBe('none')
              const state = await conversationState(chat)
              const events = await runEventKinds(run.id)
              expect.soft(state.status).toBe(stillClosed ? 'closed' : 'open')
              if (when === 'race')
                expect.soft((await conversationRow(chat)).resolved_at).toBeTruthy()
              else if (stillClosed)
                expect.soft((await conversationRow(chat)).resolved_at).toEqual(closedAt)
              // The plain-text fallback also contains the button labels.
              const menus = (await messagesOf(chat)).filter(
                (m) =>
                  !m.is_internal &&
                  (m.metadata?.block as { kind?: string } | undefined)?.kind === 'buttons'
              )
              expect.soft(menus).toHaveLength(stillClosed ? 0 : 1)
              if (stillClosed) {
                expect.soft(events.filter((k) => k === 'block_sent')).toHaveLength(rating ? 1 : 0)
                expect.soft(events.filter((k) => k === 'completed')).toHaveLength(1)
              } else {
                expect(menus[0]?.content).toContain(text)
                expect(menus[0]?.metadata?.block).toMatchObject({
                  waiting: true,
                  runId: fromUuid('workflow_run', run.id),
                })
                expect(events).toContain('block_sent')
                await page.goto('/widget?c=' + encodeURIComponent(chat))
                const choice = entry === 'trigger' ? 'Billing' : 'Other'
                const button = page.getByRole('button', { name: choice, exact: true })
                await expect(button).toBeVisible({ timeout: 20000 })
                await button.click()
                const done = await waitForRun(chat, id, 'done')
                expect(done.id).toEqual(run.id)
                expect((await conversationRow(chat)).priority).toBe(
                  choice === 'Billing' ? 'high' : 'low'
                )
              }
              expect
                .soft(events.filter((k) => k === 'handoff_skipped:closed:reply_buttons'))
                .toHaveLength(stillClosed ? 1 : 0)
              expect(events.some((k) => k.startsWith('action_failed:'))).toBe(false)
            }
          )
        } finally {
          await admin.dispose()
        }
      }
    )
  }
}

for (const entry of ['resumed', 'trigger'] as const) {
  for (const when of ['closed', 'timer', 'race', 'reopen', 'open'] as const) {
    test(
      'a delayed handoff snooze (' + entry + ', ' + when + ')',
      async ({ request, page, playwright, newTeammate, marker }) => {
        const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
        try {
          const step: GraphNode = {
            id: 'pause',
            type: 'action',
            action: { type: 'snooze', seconds: 3600 },
          }
          await delayedHandoff(
            { request, page, admin, marker, entry, when },
            step,
            async (chat, id, closedAt) => {
              const stillClosed = when === 'closed' || when === 'timer' || when === 'race'
              const run = await waitForRun(chat, id, 'done')
              expect((await conversationRow(chat)).priority).toBe('high')
              const state = await conversationState(chat)
              const events = await runEventKinds(run.id)
              expect.soft(state.status).toBe(stillClosed ? 'closed' : 'snoozed')
              if (when === 'race')
                expect.soft((await conversationRow(chat)).resolved_at).toBeTruthy()
              else if (stillClosed)
                expect.soft((await conversationRow(chat)).resolved_at).toEqual(closedAt)
              if (stillClosed) expect.soft(state.snoozedUntil).toBeNull()
              else expect(state.snoozedUntil).not.toBeNull()
              expect
                .soft(events.filter((k) => k === 'handoff_skipped:closed:snooze'))
                .toHaveLength(stillClosed ? 1 : 0)
              expect(events.some((k) => k.startsWith('action_failed:'))).toBe(false)
            }
          )
        } finally {
          await admin.dispose()
        }
      }
    )
  }
}

// A saved public reply ends the customer-facing AI wait even if the
// reply job is delayed. A separate rule still handles the handoff.
for (const scenario of [
  'human, handoff first',
  'human, message first',
  'human overlap, handoff first',
  'human overlap, message first',
  'note',
  'no reply',
] as const) {
  test(
    'a public takeover at a saved handoff (' + scenario + ')',
    async ({ request, page, playwright, newTeammate, marker }) => {
      test.setTimeout(170000)
      const person = await newTeammate({ roleKey: 'admin' })
      const admin = await person.api(playwright)
      const sql = supportDb()
      try {
        const previous = await fnOk<{ policyId: string | null }>(
          admin,
          'fetchDefaultSlaPolicyFn',
          undefined,
          { method: 'GET' }
        )
        try {
          await fnOk(admin, 'updateDefaultSlaPolicyFn', { policyId: null })

          const policy = await createSlaPolicy(admin, {
            name: 'Survey clock ' + marker,
            firstResponseTargetSecs: 7200,
            nextResponseTargetSecs: 3600,
            timeToCloseTargetSecs: 14400,
          })
          const team = await createTeam(marker)
          const note = 'Handoff recorded separately. ' + marker
          const background: WorkflowSpec = {
            name: 'Record a handoff',
            triggerType: 'assistant.handed_off',
            live: true,
            class: 'background',
            graph: {
              nodes: [
                { id: 'start', type: 'trigger' },
                { id: 'note', type: 'action', action: { type: 'add_note', body: note } },
              ],
              edges: [{ from: 'start', to: 'note' }],
            },
          }
          const wf = triage([
            {
              id: 'urgent-action',
              type: 'action',
              action: { type: 'set_priority', priority: 'urgent' },
            },
            { id: 'assign', type: 'action', action: { type: 'assign_team', teamId: team.id } },
            { id: 'clock', type: 'action', action: { type: 'apply_sla', policyId: policy.id } },
            {
              id: 'pick',
              type: 'reply_buttons',
              body: doc('Which team should help with your refund?'),
              allowTyping: false,
              options: [
                { key: 'billing', label: 'Billing' },
                { key: 'other', label: 'Other' },
              ],
            },
          ])
          wf.graph.nodes.push({
            id: 'other',
            type: 'action',
            action: { type: 'set_priority', priority: 'low' },
          })
          wf.graph.edges = wf.graph.edges.filter((e) => e.from !== 'pick')
          wf.graph.edges.push(
            { from: 'pick', branch: 'billing', to: 'urgent' },
            { from: 'pick', branch: 'other', to: 'other' }
          )
          await withWorkflows([wf, background], async ([id, bg]) => {
            const overlap = scenario.startsWith('human overlap')
            const answer = 'I have refunded the order. Allow three working days.'
            const chat = await holdHandoff(
              request,
              page,
              admin,
              id,
              marker,
              overlap ? { agent: person.principalId as PrincipalId, body: answer } : undefined
            )
            const uuid = uuidOf(chat)
            const menus = async () =>
              (await messagesOf(chat)).filter(
                (m) =>
                  !m.is_internal &&
                  (m.metadata?.block as { kind?: string } | undefined)?.kind === 'buttons'
              )
            expect(await menus()).toHaveLength(0)
            const answered = scenario.startsWith('human')
            if (answered) {
              const order = scenario.endsWith('handoff first') ? 'handoff first' : 'message first'
              if (!overlap)
                await fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content: answer })
              const [a] =
                await sql`SELECT created_at FROM conversation_messages WHERE conversation_id=${uuid} AND sender_type='agent' AND NOT is_internal AND content=${answer}`
              const [h] =
                await sql`SELECT ended_at FROM assistant_involvements WHERE conversation_id=${uuid} AND status='handed_off'`
              if (overlap) {
                const run = await waitForRun(chat, id, 'waiting')
                expect(a.created_at.getTime()).toBeLessThan(
                  Date.parse(String(run.cursor.waitStartedAt))
                )
              } else expect(a.created_at.getTime()).toBeGreaterThan(h.ended_at.getTime())

              await pendingHook(chat, 'message.created')
              const first = order === 'handoff first' ? 'assistant.handed_off' : 'message.created'
              const second = order === 'handoff first' ? 'message.created' : 'assistant.handed_off'
              const deferred = await pendingHook(chat, second)
              const hold = await sql`update job_queue set run_at=now()+interval '20 minutes'
            where job_id=${deferred} and status='pending' returning job_id`
              expect(hold).toHaveLength(1)
              await app.crash()
              await app.start(request)
              async function waitForDispatch(type: string) {
                return pollFor(
                  type + ' to finish',
                  async () => {
                    const [row] =
                      await sql`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch'
                AND status='succeeded' AND payload#>>'{event,type}'=${type}
                AND (payload#>>'{event,data,conversationId}'=${chat}
                     OR payload#>>'{event,data,conversation,id}'=${chat})
                AND (payload#>>'{event,type}' <> 'message.created' OR payload#>>'{event,actor,type}'='user')
                AND created_at >= ${a.created_at}`
                    return row
                  },
                  { timeoutMs: 45000 }
                )
              }
              await waitForDispatch(first)
              expect(
                await sql`select job_id from job_queue where job_id=${deferred} and status='pending'`
              ).toHaveLength(1)
              // The first delivery alone decides whether any customer-facing
              // steps are allowed, before the other worker catches up.
              expect.soft((await runsFor(chat, id)).map((r) => r.state)).toEqual(['interrupted'])
              expect.soft(await menus()).toHaveLength(0)
              await sql`update job_queue set run_at=now() where job_id=${deferred} and status='pending'`
              await waitForDispatch(second)
            } else {
              if (scenario === 'note')
                await fnOk(admin, 'addConversationNoteFn', {
                  conversationId: chat,
                  content: 'Refund completed.',
                })
              await app.crash()
              await deliverHandoff(request, chat)
            }
            await waitForRun(chat, bg, 'done')
            const runs = await runsFor(chat, id)
            const stamp = await slaStampOf(uuid)
            const actual = await menus()
            const kinds = await runEventKinds(runs[0]!.id)
            await page.goto('/widget?c=' + encodeURIComponent(chat))
            await expect(
              page.getByText('Where is my refund? ' + marker, { exact: true }).first()
            ).toBeVisible({ timeout: 15000 })
            const prompt = 'Which team should help with your refund?'
            if (actual.length)
              await expect(page.getByText(prompt, { exact: false }).first()).toBeVisible({
                timeout: 14000,
              })
            const current = !!(await page.getByText(prompt, { exact: false }).count())
            expect.soft(stamp?.policyId ?? null).toBe(answered ? null : policy.id)
            expect.soft((await conversationRow(chat)).priority).toBe(answered ? 'none' : 'urgent')
            expect
              .soft((await conversationState(chat)).assignedTeam)
              .toBe(answered ? null : team.id)
            expect(
              (await messagesOf(chat)).filter((m) => m.is_internal && m.content === note)
            ).toHaveLength(1)
            if (answered) {
              expect.soft(kinds.filter((k) => k === 'interrupted:teammate_replied')).toHaveLength(1)
              expect.soft(kinds).not.toContain('block_engaged')
            }
            expect(await runsFor(chat, bg)).toHaveLength(1)
            expect(runs).toHaveLength(1)
            expect.soft(runs[0]!.state).toBe(answered ? 'interrupted' : 'waiting')
            expect.soft(actual).toHaveLength(answered ? 0 : 1)
            expect.soft(current).toBe(!answered)
            expect(kinds.filter((v) => v === 'block_sent')).toHaveLength(answered ? 0 : 1)
          })
        } finally {
          await fnOk(admin, 'updateDefaultSlaPolicyFn', previous)
        }
      } finally {
        await admin.dispose()
      }
    }
  )
}

// A public reply already has its timestamp by the time it writes its event.
// Hold that write, then delay the count on the API key lookup used to
// distinguish a human reply from an automation. Let the reply commit while
// the workflow is reading its baseline, before it locks the conversation.
async function commitWhileCounting(
  admin: APIRequestContext,
  chat: string,
  body: string,
  opening: string[]
) {
  const sql = supportDb()
  await waitForDispatchAfterRestart(admin, chat)
  // The two gates must release independently. Keep one connection free
  // in supportDb for observing both and releasing the opening jobs.
  const gate = postgres(supportEnv().databaseUrl, { max: 1, onnotice: () => {} })
  let reply: Promise<unknown> | undefined
  try {
    return await gate.begin(async (count) => {
      await count`SET LOCAL idle_in_transaction_session_timeout='70s'`
      await count`SET LOCAL lock_timeout='8s'`
      const [reader] = await count`SELECT pg_backend_pid() AS pid`
      await sql.begin(async (change) => {
        await change`SET LOCAL idle_in_transaction_session_timeout='60s'`
        await change`SET LOCAL lock_timeout='8s'`
        await change`LOCK TABLE events IN SHARE MODE`
        const [writer] = await change`SELECT pg_backend_pid() AS pid`
        reply = fnOk(admin, 'sendAgentMessageFn', { conversationId: chat, content: body })
        void reply.catch(() => undefined)
        await pollFor(
          'the reply to reach its event',
          async () => {
            const [row] = await sql`SELECT 1 FROM pg_stat_activity
            WHERE datname=current_database() AND ${writer.pid}=ANY(pg_blocking_pids(pid))
            AND query ILIKE '%insert%events%'`
            return row
          },
          { timeoutMs: 15000 }
        )
        await count`LOCK TABLE api_keys IN ACCESS EXCLUSIVE MODE`
        const jobs = await sql`UPDATE job_queue SET run_at=now()
          WHERE job_id IN ${sql(opening)} AND status='pending' RETURNING job_id`
        expect(jobs).toHaveLength(2)
        await pollFor(
          'the reply count to start before the reply commits',
          async () => {
            const [row] = await sql`SELECT pid FROM pg_stat_activity
            WHERE datname=current_database() AND ${reader.pid}=ANY(pg_blocking_pids(pid))
            AND query ILIKE '%count(%conversation_messages%api_keys%'
            AND EXISTS (SELECT 1 FROM workflow_runs WHERE conversation_id=${uuidOf(chat)}
              AND customer_facing AND state='running')`
            return row
          },
          { timeoutMs: 25000 }
        )
        expect((await messagesOf(chat)).some((m) => m.content === body)).toBe(false)
      })
      const at = await pollFor(
        'the reply to become visible during the count',
        async () => {
          const [row] = await sql`SELECT clock_timestamp() AS observed FROM conversation_messages
          WHERE conversation_id=${uuidOf(chat)} AND content=${body} AND NOT is_internal
          AND EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
            AND ${reader.pid}=ANY(pg_blocking_pids(pid))
            AND query ILIKE '%count(%conversation_messages%api_keys%')`
          return row?.observed as Date | undefined
        },
        { timeoutMs: 15000 }
      )
      return at
    })
  } finally {
    await gate.end({ timeout: 2 })
    await reply
  }
}

for (const first of ['expiry', 'reply'] as const) {
  test(
    'a public reply while reading the AI wait (' + first + ' first)',
    async ({ request, page, playwright, newTeammate, marker }) => {
      test.setTimeout(175000)
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      try {
        const wf = triage([
          { id: 'mark', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
          {
            id: 'menu',
            type: 'reply_buttons',
            body: doc('Which team should help with your refund?'),
            allowTyping: false,
            options: [
              { key: 'billing', label: 'Billing' },
              { key: 'other', label: 'Other' },
            ],
          },
        ])
        wf.graph.edges = wf.graph.edges.filter((e) => e.from !== 'menu')
        wf.graph.edges.push(
          { from: 'menu', branch: 'billing', to: 'urgent' },
          { from: 'menu', branch: 'other', to: 'resolved' }
        )
        await withWorkflows([wf], async ([id]) => {
          const body = 'I have refunded the order. Allow three working days.'
          const chat = await holdHandoff(request, page, admin, id, marker, {
            body,
            when: 'counting',
          })
          const paused = await waitForRun(chat, id, 'waiting')
          expect(paused.cursor.waitKind).toBe('assistant')
          const sql = supportDb()
          const [reply] = await sql`SELECT created_at FROM conversation_messages
          WHERE conversation_id=${uuidOf(chat)} AND sender_type='agent' AND NOT is_internal AND content=${body}`
          expect(reply.created_at.getTime()).toBeLessThanOrEqual(
            Date.parse(String(paused.cursor.waitStartedAt))
          )

          // The assistant turn has already yielded to the teammate. Hold
          // its message hook so the expiry sweep can arrive first.
          await pendingHook(chat, 'message.created')
          await pollFor(
            'the assistant turn to finish',
            async () => {
              const [turn] = await sql`SELECT bool_and(status='succeeded') AS done FROM job_queue
            WHERE queue='workflow-assistant-turn' AND payload->>'conversationId'=${chat}`
              return turn.done ? true : null
            },
            { timeoutMs: 25000 }
          )
          expect(
            await sql`SELECT id FROM assistant_involvements WHERE conversation_id=${uuidOf(chat)}`
          ).toHaveLength(0)
          await app.crash()
          await app.start(request, { pauseHooks: first === 'expiry' })
          const witness = await waitForRun(
            chat,
            id,
            first === 'expiry' ? 'waiting' : 'interrupted',
            35000
          )
          expect(witness.id).toBe(paused.id)
          await runSweep(request, 'workflow-sweep', {
            asOf: new Date(Date.parse(String(paused.cursor.expiresAt)) + 1200),
          })
          expect.soft((await runsFor(chat, id)).map((r) => r.state)).toEqual(['interrupted'])
          expect
            .soft(
              (await runEventKinds(paused.id)).filter((k) => k === 'interrupted:teammate_replied')
            )
            .toHaveLength(1)
          expect.soft((await conversationRow(chat)).priority).toBe('none')
          expect
            .soft(
              (await messagesOf(chat)).filter(
                (m) =>
                  !m.is_internal &&
                  (m.metadata?.block as { kind?: string } | undefined)?.kind === 'buttons'
              )
            )
            .toHaveLength(0)
          expect.soft(paused.cursor.teammateRepliesAtWait).toBe(0)
        })
      } finally {
        await admin.dispose()
      }
    }
  )
}
