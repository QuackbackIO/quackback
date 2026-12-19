/** Only the handoff worker can route these chats. A teammate signs in
 * between the AI handing back control and the worker receiving the job. */
import { runsFor, withWorkflows, type WorkflowSpec } from '../../support/automation'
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
test.beforeAll(() => app.setup())
test.afterAll(() => app.teardown())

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

  const customers = await Promise.all(Array.from({ length: 7 }, () => createCustomer(marker)))
  const [, note, invalid, queued, direct, taken] = customers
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
        const [unmatched, noted, failed, offline, assigned, claimed, closed] = chats
        await fnOk(admin, 'assignConversationFn', {
          conversationId: claimed,
          assignTo: human.principalId,
        })
        await fnOk(admin, 'setConversationStatusFn', { conversationId: closed, status: 'closed' })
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
          expect
            .soft(await conversationState(closed))
            .toMatchObject({ assignedAgent: null, status: 'closed' })
          for (const chat of chats) {
            const notices = await systemNotices(chat)
            expect(
              notices
                .filter((n) => n.kind === 'assistant_handoff' && !n.isInternal)
                .map((n) => n.content)
            ).toEqual(['Connecting you to the team'])
            expect.soft(await assignmentNotices(chat)).toHaveLength(chat === closed ? 0 : 1)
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
