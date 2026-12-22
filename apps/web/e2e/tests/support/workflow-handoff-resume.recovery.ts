/** Deliver the handoff first even when a teammate has already closed the
 * chat. Dispatching Close first would resume the assistant wait itself. */
import { toUuid, type PrincipalId, type TeamId } from '@quackback/ids'
import type { APIRequestContext, Page } from '@playwright/test'
import {
  conversationRow,
  fireWaitJobsNow,
  runEventKinds,
  waitForRun,
  widgetStartConversation,
  withWorkflows,
  type GraphNode,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi } from '../../support/fake-ai-client'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import {
  assignmentNotices,
  clearAllPresence,
  conversationState,
  goOnline,
} from '../../support/routing'
import { fnOk } from '../../support/sla-csat'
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

async function holdHandoff(
  request: APIRequestContext,
  page: Page,
  admin: APIRequestContext,
  workflowId: string,
  marker: string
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
  await app.crash()
  await app.start(request, { pauseHooks: true })
  await pendingHook(chat, 'assistant.handed_off')
  const parked = await waitForRun(chat, workflowId, 'waiting')
  expect(parked.cursor.waitKind).toBe('assistant')
  return chat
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
