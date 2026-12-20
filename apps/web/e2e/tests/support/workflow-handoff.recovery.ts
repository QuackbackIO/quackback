/** Only the handoff worker can route these chats. A teammate signs in
 * between the AI handing back control and the worker receiving the job. */
import { toUuid, type ConversationId } from '@quackback/ids'
import {
  waitForRun,
  fireWaitJobsNow,
  runEventKinds,
  runsFor,
  withWorkflows,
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
  createCustomer,
  customerSays,
  goOnline,
  systemNotices,
} from '../../support/routing'
import { fnOk } from '../../support/sla-csat'
import { createTeam } from '../../support/teammates'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(() => app.setup())
test.afterEach(() => app.teardown())

function rule(email: string, action: Record<string, unknown>): WorkflowSpec {
  return {
    name: 'Handoff ' + email,
    class: 'background',
    live: true,
    triggerType: 'assistant.handed_off',
    triggerSettings: { audience: { field: 'person.email', op: 'eq', value: email } },
    graph: {
      nodes: [
        { id: 'trigger', type: 'trigger' },
        { id: 'route', type: 'action', action },
      ],
      edges: [{ from: 'trigger', to: 'route' }],
    },
  }
}

async function waitForHandoff(chat: string, status: 'pending' | 'succeeded') {
  return pollFor(
    chat + ' handoff ' + status,
    async () => {
      const [job] = await supportDb()`SELECT job_id FROM job_queue
        WHERE queue='workflow-dispatch' AND status=${status}
        AND payload->'event'->>'type'='assistant.handed_off'
        AND payload->'event'->'data'->>'conversationId'=${chat}`
      return job ? (job.job_id as string) : null
    },
    { timeoutMs: 30000, intervalMs: 100 }
  )
}

test('handoff dispatch falls back only when an open chat still needs a destination', async ({
  playwright,
  marker,
  newTeammate,
  request,
}) => {
  const sql = supportDb()
  await clearAllPresence()
  await app.start(request, { pauseDispatch: true })
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const available = await newTeammate({ roleKey: 'support_lead' })
  const human = await newTeammate({ roleKey: 'support_lead' })
  const retired = await createTeam(marker, 'Retired ' + marker.slice(-12))
  const team = await createTeam(marker, 'Offline ' + marker.slice(-12))
  const chosen = await newTeammate({ roleKey: 'support_lead', teams: [team.id] })
  await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
  await fnOk(admin, 'updateConversationRoutingFn', {
    enabled: true,
    strategy: 'auto_assign_active',
  })

  const customers = await Promise.all(Array.from({ length: 9 }, () => createCustomer(marker)))
  const [, note, invalid, queued, direct, taken, resolvedAgent, resolvedTeam] = customers
  const assign = { type: 'assign_agent', principalId: chosen.principalId }
  // A rejected answer causes the real assistant service to hand off.
  await fakeAi.script({ marker, status: 400 })
  try {
    await withWorkflows(
      [
        rule(note.email, { type: 'add_note', body: 'Check the account' }),
        rule(invalid.email, { type: 'assign_team', teamId: retired.id }),
        rule(queued.email, { type: 'assign_team', teamId: team.id }),
        rule(direct.email, assign),
        rule(taken.email, assign),
        rule(resolvedAgent.email, assign),
        rule(resolvedTeam.email, { type: 'assign_team', teamId: team.id }),
      ],
      async (ids) => {
        await fnOk(admin, 'deleteTeamFn', { id: retired.id })
        const chats = await Promise.all(
          customers.map(async (customer) => {
            const visitor = await customer.api(playwright)
            try {
              return (await customerSays(visitor, 'I need help ' + marker)).conversationId
            } finally {
              await visitor.dispose()
            }
          })
        )
        const jobs = await Promise.all(chats.map((chat) => waitForHandoff(chat, 'pending')))
        const [
          unmatched,
          noted,
          failed,
          offline,
          assigned,
          claimed,
          closedAgent,
          closedTeam,
          closed,
        ] = chats
        const resolved = [closedAgent, closedTeam, closed]
        await fnOk(admin, 'assignConversationFn', {
          conversationId: claimed,
          assignTo: human.principalId,
        })
        for (const conversationId of resolved) {
          await fnOk(admin, 'setConversationStatusFn', { conversationId, status: 'closed' })
        }
        await app.crash()
        // Hold the jobs until presence has been re-established on the new server.
        await sql`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id IN ${sql(jobs)}`
        await app.start(request)
        const stream = await goOnline(available)
        try {
          await sql`UPDATE job_queue SET run_at=now() WHERE job_id IN ${sql(jobs)}`
          await Promise.all(chats.map((chat) => waitForHandoff(chat, 'succeeded')))
          expect(await runsFor(unmatched)).toHaveLength(0)
          for (const [i, id] of ids.entries()) {
            expect(await runsFor(chats[i + 1], id)).toHaveLength(1)
          }
          expect((await runsFor(noted))[0]?.state).toBe('done')
          expect((await runsFor(failed))[0]?.state).toBe('interrupted')
          for (const [name, chat] of Object.entries({ unmatched, noted, failed })) {
            expect.soft(await conversationState(chat), name).toMatchObject({
              assignedAgent: available.principalId,
              assignedTeam: null,
              status: 'open',
            })
          }
          expect
            .soft(await conversationState(offline))
            .toMatchObject({ assignedAgent: null, assignedTeam: team.id })
          expect.soft((await conversationState(assigned)).assignedAgent).toBe(chosen.principalId)
          expect.soft((await conversationState(claimed)).assignedAgent).toBe(human.principalId)
          // The unmatched closed chat exercises the workspace fallback.
          // The others reached explicit handoff actions after closure.
          for (const chat of resolved) {
            expect.soft(await conversationState(chat)).toMatchObject({
              assignedAgent: null,
              assignedTeam: null,
              status: 'closed',
            })
          }
          for (const chat of [closedAgent, closedTeam]) {
            const [run] = await runsFor(chat)
            expect
              .soft(await runEventKinds(run.id))
              .toEqual(['started', 'assignment_skipped:closed', 'completed'])
          }
          for (const chat of chats) {
            const notices = await systemNotices(chat)
            expect(
              notices
                .filter((n) => n.kind === 'assistant_handoff' && !n.isInternal)
                .map((n) => n.content)
            ).toEqual(['Connecting you to the team'])
            expect.soft(await assignmentNotices(chat)).toHaveLength(resolved.includes(chat) ? 0 : 1)
          }
        } finally {
          stream.close()
        }
      }
    )
  } finally {
    await fakeAi.clear(marker)
    await admin.dispose()
  }
})

test('a close committed while the handoff is assigning the chat wins the write', async ({
  playwright,
  marker,
  newTeammate,
  request,
}) => {
  const sql = supportDb()
  await clearAllPresence()
  await app.start(request, { pauseDispatch: true })
  const lead = await newTeammate({ roleKey: 'admin' })
  const admin = await lead.api(playwright)
  const team = await createTeam(marker)
  await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
  await fnOk(admin, 'updateConversationRoutingFn', {
    enabled: false,
    strategy: 'auto_assign_active',
  })
  const agentCase = await createCustomer(marker)
  const teamCase = await createCustomer(marker)
  await fakeAi.script({ marker, status: 400 })
  try {
    await withWorkflows(
      [
        rule(agentCase.email, { type: 'assign_agent', principalId: lead.principalId }),
        rule(teamCase.email, { type: 'assign_team', teamId: team.id }),
      ],
      async (ids) => {
        const chats: { conversationId: string; job: string }[] = []
        for (const customer of [agentCase, teamCase]) {
          const visitor = await customer.api(playwright)
          try {
            const { conversationId } = await customerSays(visitor, 'Please help ' + marker)
            const job = await waitForHandoff(conversationId, 'pending')
            await sql`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${job}`
            chats.push({ conversationId, job })
          } finally {
            await visitor.dispose()
          }
        }
        await app.crash()
        await app.start(request)
        for (const [i, { conversationId, job }] of chats.entries()) {
          // Hold the uncommitted close. The worker reads an open chat and
          // reaches its assignment before PostgreSQL can see the new status.
          await sql.begin(async (tx) => {
            await tx`SET LOCAL idle_in_transaction_session_timeout='45s'`
            const [lock] = await tx`UPDATE conversations SET status='closed'
            WHERE id=${toUuid(conversationId as ConversationId)} RETURNING pg_backend_pid() AS pid`
            await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${job}`
            await pollFor(
              'handoff to lock the conversation before assigning it',
              async () => {
                const [blocked] =
                  await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
              AND ${lock.pid}=ANY(pg_blocking_pids(pid))
              AND query ILIKE '%select%from%conversations%for no key update%'`
                return blocked
              },
              { timeoutMs: 18000 }
            )
          })
          await waitForHandoff(conversationId, 'succeeded')
          const [run] = await runsFor(conversationId, ids[i])
          expect.soft(await conversationState(conversationId)).toMatchObject({
            status: 'closed',
            assignedAgent: null,
            assignedTeam: null,
          })
          expect.soft(await assignmentNotices(conversationId)).toHaveLength(0)
          expect.soft(await runEventKinds(run.id)).toContain('assignment_skipped:closed')
        }
      }
    )
  } finally {
    await fakeAi.clear(marker)
    await admin.dispose()
  }
})

test('a handoff keeps its origin across a wait without changing an inbox start', async ({
  request,
  playwright,
  newTeammate,
  marker,
}) => {
  const sql = supportDb()
  await clearAllPresence()
  await app.start(request, { pauseDispatch: true })
  const lead = await newTeammate({ roleKey: 'admin' })
  const admin = await lead.api(playwright)
  const customer = await createCustomer(marker)
  const visitor = await customer.api(playwright)
  await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
  await fnOk(admin, 'updateConversationRoutingFn', {
    enabled: false,
    strategy: 'auto_assign_active',
  })
  const assignment = { type: 'assign_agent', principalId: lead.principalId }
  const wf = rule(customer.email, assignment)
  wf.class = 'customer_facing'
  wf.graph.nodes.push({ id: 'check', type: 'wait', seconds: 3600 })
  wf.graph.edges = [
    { from: 'trigger', to: 'check' },
    { from: 'check', to: 'route' },
  ]
  await fakeAi.script({ marker, status: 400 })
  try {
    await withWorkflows([wf], async ([workflowId]) => {
      const { conversationId } = await customerSays(visitor, 'Please help ' + marker)
      const job = await waitForHandoff(conversationId, 'pending')
      await fnOk(admin, 'setConversationStatusFn', { conversationId, status: 'closed' })
      // Finish the close before dispatching the delayed handoff. Otherwise
      // the ordinary close event could interrupt its wait.
      const waitForClose = (status: 'pending' | 'succeeded') =>
        pollFor(
          'close event to be ' + status,
          async () => {
            const [row] =
              await sql`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch' AND status=${status}
          AND payload->'event'->>'type'='conversation.status_changed'
          AND payload->'event'->'data'->'conversation'->>'id'=${conversationId}`
            return row
          },
          { timeoutMs: 20000 }
        )
      await waitForClose('pending')
      await app.crash()
      await sql`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${job}`
      await app.start(request)
      await waitForClose('succeeded')
      await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${job}`
      await waitForHandoff(conversationId, 'succeeded')
      const parked = await waitForRun(conversationId, workflowId, 'waiting')
      await fnOk(admin, 'updateWorkflowFn', { id: workflowId, triggerType: 'conversation.created' })
      expect(await fireWaitJobsNow(parked.id)).toBe(1)
      await waitForRun(conversationId, workflowId, 'done')
      expect.soft(await runEventKinds(parked.id)).toContain('assignment_skipped:closed')
      expect.soft((await conversationState(conversationId)).assignedAgent).toBeNull()
      // Starting a rule from the inbox is not a delayed handoff.
      await fnOk(admin, 'updateWorkflowFn', {
        id: workflowId,
        triggerType: 'assistant.handed_off',
        graph: rule(customer.email, assignment).graph,
      })
      const started = await fnOk<{ ok: boolean; state: string }>(admin, 'runWorkflowManuallyFn', {
        conversationId,
        workflowId,
      })
      expect(started).toMatchObject({ ok: true, state: 'done' })
      expect(await conversationState(conversationId)).toMatchObject({
        status: 'closed',
        assignedAgent: lead.principalId,
      })
      expect(await assignmentNotices(conversationId)).toHaveLength(1)
    })
  } finally {
    await fakeAi.clear(marker)
    await visitor.dispose()
    await admin.dispose()
  }
})
