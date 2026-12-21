/** The assistant can close a solved chat with its tool while a workflow
 * is parked on its answer. The status event selects a path, independently
 * of the usage accounting job. */
import { toUuid, type TeamId } from '@quackback/ids'
import {
  fireWaitJobsNow,
  runEventKinds,
  conversationRow,
  runsFor,
  messagesOf,
  waitForRun,
  waitJobsOf,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi } from '../../support/fake-ai-client'
import { expect, test } from '../../support/fixtures'
import { minutesFromNow, runSweep } from '../../support/sweeps'
import { RecoveryApp } from '../../support/recovery-app'
import { clearAllPresence, conversationState, customerSays } from '../../support/routing'
import { apiAs, fnOk, seedPerson, startPortalConversation } from '../../support/sla-csat'
import { createTeam } from '../../support/teammates'
import {
  CLIENT_IP_HEADER,
  clientIpFor,
  deliveriesOf,
  bodyOf,
  expectSigned,
  subscribe,
  unsubscribe,
} from '../../support/webhooks'
import { createSupportApiKey } from '../../utils/db-helpers'

const app = new RecoveryApp({ manualWorkflowSweep: true })
const statusEvent = 'conversation.status_changed'
test.beforeEach(async ({ request }) => {
  await app.setup()
  await clearAllPresence()
  await app.start(request)
})
test.afterEach(() => app.teardown())

function triage(name: string, teamId: string, estimate: boolean): WorkflowSpec {
  const rule: WorkflowSpec = {
    name,
    class: 'customer_facing',
    live: true,
    triggerType: 'conversation.csat_submitted',
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'answer', type: 'let_assistant_answer' },
        { id: 'hold', type: 'wait', seconds: 3600 },
        { id: 'review', type: 'action', action: { type: 'set_priority', priority: 'low' } },
        { id: 'team', type: 'action', action: { type: 'assign_team', teamId } },
      ],
      edges: [
        { from: 'start', to: 'answer' },
        { from: 'answer', to: 'hold' },
        { from: 'hold', to: 'review' },
        { from: 'answer', to: 'team', branch: 'escalated' },
      ],
    },
  }
  if (estimate) {
    rule.graph.nodes.push({ id: 'eta', type: 'show_reply_time' })
    rule.graph.edges.push({ from: 'team', to: 'eta' })
  }
  return rule
}

async function handScript(marker: string, reason: 'explicit_request' | 'resolved') {
  const resolve = reason === 'resolved'
  await fakeAi.script({
    marker,
    json: {
      text: (resolve ? 'Glad that is sorted ' : 'A teammate will pick this up ') + marker,
      citations: [],
    },
  })
  await fakeAi.script({
    marker,
    times: 2,
    toolCalls: resolve
      ? [
          {
            name: 'end_conversation',
            arguments: { reason: 'Customer confirmed done' },
          },
        ]
      : [
          {
            name: 'handoff_to_human',
            arguments: {
              reason: 'explicit_request',
              customerNeed: 'Refund for order ' + marker,
              attempted: [],
              recommendedNextStep: 'Check the refund policy',
            },
          },
        ],
  })
}

async function dispatched(chat: string, type: string) {
  await pollFor(
    type + ' to dispatch',
    async () => {
      const [job] =
        await supportDb()`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
      AND payload#>>'{event,type}'=${type} AND (payload#>>'{event,data,conversation,id}'=${chat} OR payload#>>'{event,data,conversationId}'=${chat})`
      return job
    },
    { timeoutMs: 20000 }
  )
}

for (const source of [
  'AI tool',
  'AI tool with estimate',
  'teammate',
  'other workflow',
  'human requested',
] as const) {
  test(`choose the assistant outcome after a close or handoff by ${source}`, async ({
    baseURL,
    marker,
    playwright,
    newTeammate,
  }) => {
    const tool = source.startsWith('AI tool')
    const resolved = tool || source === 'teammate'
    const handoff = source === 'human requested'
    const sql = supportDb()
    const code = 'confirmation' + marker.slice(-9)
    const person = await seedPerson(marker, 'customer')
    const visitor = await apiAs(playwright, person)
    const who = await newTeammate({ roleKey: 'admin' })
    const admin = await who.api(playwright)
    const team = await createTeam(marker, 'Accounts ' + marker.slice(-9))
    const api = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: {
        authorization: 'Bearer ' + createSupportApiKey(who.email),
        [CLIENT_IP_HEADER]: clientIpFor(marker),
      },
    })
    const hook = await subscribe(api, marker, [statusEvent])
    try {
      const rules = [triage(marker, team.id, source === 'AI tool with estimate')]
      if (source === 'other workflow')
        rules.push({
          name: 'Close ' + marker,
          triggerType: 'conversation.priority_changed',
          class: 'background',
          live: true,
          graph: {
            nodes: [
              { id: 'start', type: 'trigger' },
              { id: 'close', type: 'action', action: { type: 'close' } },
            ],
            edges: [{ from: 'start', to: 'close' }],
          },
        })
      await withWorkflows(rules, async ([id]) => {
        const { id: chat, uuid } = await startPortalConversation(
          visitor,
          person,
          'Where is the March refund? ' + marker
        )
        await dispatched(chat, 'conversation.created')
        await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
        const answer = 'You can find the refund on your March invoice.'
        await fakeAi.script({ marker, reply: answer })
        await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
        const involvement = () =>
          sql`SELECT status FROM assistant_involvements WHERE conversation_id=${uuid} AND last_assistant_answer_at IS NOT NULL`
        await pollFor('AI response committed', async () => (await involvement())[0], {
          timeoutMs: 20000,
        })
        expect((await messagesOf(chat)).filter((m) => m.content === answer)).toHaveLength(1)
        const run = await waitForRun(chat, id, 'waiting', 20000)
        expect(run.cursor.waitKind).toBe('assistant')

        if (tool || handoff) {
          await handScript(code, tool ? 'resolved' : 'explicit_request')
          await customerSays(
            visitor,
            (tool ? 'That solved it. Thanks. ' : 'Please pass this to a person. ') + code,
            chat
          )
        } else if (source === 'teammate') {
          await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
        } else {
          await fnOk(admin, 'setConversationPriorityFn', { conversationId: chat, priority: 'high' })
        }
        if (handoff) {
          await dispatched(chat, 'assistant.handed_off')
        } else {
          await dispatched(chat, statusEvent)
          const deliveries = await deliveriesOf(marker, statusEvent, chat)
          expect(deliveries).toHaveLength(1)
          expectSigned(deliveries[0], hook.secret)
          const { data } = bodyOf(deliveries[0])
          expect(data).toMatchObject({ newStatus: 'closed', previousStatus: 'open' })
          expect(Object.keys(data).sort()).toEqual(['conversation', 'newStatus', 'previousStatus'])
        }
        if (tool) {
          await pollFor(
            'assistant sign-off',
            async () =>
              (await messagesOf(chat)).find((m) => m.content === 'Glad that is sorted ' + code),
            { timeoutMs: 15000 }
          )
          // Choosing a branch must not declare a billable resolution.
          expect(await involvement()).toMatchObject([{ status: 'active' }])
          const outcomes =
            await sql`SELECT type FROM events WHERE type IN ('assistant.resolved','assistant.handed_off')
          AND payload->>'conversationId'=${chat}`
          expect(outcomes).toHaveLength(0)
        }
        const chatState = await conversationState(chat)
        expect.soft(chatState.status).toBe(handoff ? 'open' : 'closed')
        expect.soft(chatState.assignedTeam).toBe(resolved ? null : team.id)
        const estimates = (await messagesOf(chat)).filter(
          (m) => (m.metadata?.block as { kind?: string } | undefined)?.kind === 'replyTime'
        )
        expect.soft(estimates).toHaveLength(0)
        expect(await waitJobsOf(run.id)).toHaveLength(resolved ? 1 : 0)
        if (resolved)
          expect((await waitForRun(chat, id, 'waiting')).cursor.resumeNodeId).toBe('review')
        else await waitForRun(chat, id, 'done')
      })
    } finally {
      await unsubscribe(api, hook)
      await Promise.all([
        admin.dispose(),
        api.dispose(),
        visitor.dispose(),
        fakeAi.clear(code),
        fakeAi.clear(marker),
      ])
      await sql`UPDATE teams SET deleted_at=now() WHERE id=${toUuid(team.id as TeamId)}`
    }
  })
}

for (const path of [
  'assistant resolved',
  'assistant resolved then timer',
  'automated close',
  'reply before close',
  'reply after close',
  'ordinary rule',
] as const) {
  test(`an assistant timer from the current worker (${path})`, async ({
    marker,
    playwright,
    newTeammate,
    request,
  }) => {
    const person = await seedPerson(marker, 'customer')
    const visitor = await apiAs(playwright, person)
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const sql = supportDb()
    const reminder = path !== 'ordinary rule'
    const resolves = path === 'assistant resolved' || path === 'assistant resolved then timer'
    const minutes = 14000
    const rule: WorkflowSpec = {
      name: marker,
      class: 'customer_facing',
      live: true,
      triggerType: reminder ? 'conversation.teammate_unresponsive' : 'message.created',
      ...(reminder ? { triggerSettings: { inactivityMinutes: minutes } } : {}),
      graph: {
        nodes: [
          { id: 'start', type: 'trigger' },
          { id: 'answer', type: 'let_assistant_answer' },
          { id: 'hold', type: 'wait', seconds: 3600 },
          { id: 'review', type: 'action', action: { type: 'set_priority', priority: 'low' } },
          { id: 'resolved', type: 'action', action: { type: 'set_priority', priority: 'high' } },
        ],
        edges: [
          { from: 'start', to: 'answer' },
          { from: 'answer', to: 'resolved' },
          ...(path === 'assistant resolved then timer' ? [{ from: 'resolved', to: 'hold' }] : []),
          { from: 'answer', to: 'hold', branch: 'escalated' },
          { from: 'hold', to: 'review' },
        ],
      },
    }
    const close: WorkflowSpec = {
      name: 'Close ' + marker,
      triggerType: 'conversation.priority_changed',
      class: 'background',
      live: true,
      graph: {
        nodes: [
          { id: 'start', type: 'trigger' },
          { id: 'close', type: 'action', action: { type: 'close' } },
        ],
        edges: [{ from: 'start', to: 'close' }],
      },
    }
    try {
      await withWorkflows(resolves ? [rule] : [rule, close], async ([id]) => {
        const answer = 'Check the refund on the original invoice.'
        const enable = async () => {
          await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
          await fakeAi.script({ marker, reply: answer })
        }
        if (!reminder) await enable()
        const { id: chat, uuid } = await startPortalConversation(
          visitor,
          person,
          'Where is the March refund? ' + marker
        )
        await dispatched(chat, 'conversation.created')
        await pollFor('opening message to dispatch', async () => {
          const [done] =
            await sql`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
            AND payload#>>'{event,type}'='message.created' AND payload#>>'{event,data,message,conversationId}'=${chat}`
          return done
        })
        if (reminder) {
          await enable()
          const due =
            await sql`UPDATE conversations SET waiting_since=${minutesFromNow(-minutes - 2)}
            WHERE id=${uuid} AND waiting_since IS NOT NULL`
          expect(due.count).toBe(1)
          await runSweep(request, 'workflow-sweep')
        }
        await expect
          .poll(async () => (await messagesOf(chat)).filter((m) => m.content === answer).length, {
            timeout: 20000,
          })
          .toBe(1)
        const run = await waitForRun(chat, id, 'waiting')
        expect(run.cursor.waitKind).toBe('assistant')
        if (resolves) {
          // The customer is expected to talk to the assistant. A confirmed
          // resolution must still run the immediate resolved branch.
          const code = 'solved' + marker.slice(-9)
          await handScript(code, 'resolved')
          await customerSays(visitor, 'That solved it. Thanks. ' + code, chat)
          await dispatched(chat, statusEvent)
          expect((await conversationRow(chat)).status).toBe('closed')
          expect.soft((await conversationRow(chat)).priority).toBe('high')
          if (path === 'assistant resolved') {
            expect.soft((await runEventKinds(run.id)).at(-1)).toBe('completed')
            expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'done' }])
            return
          }
        }
        if (path === 'reply before close') {
          // The customer breaks the silence while the assistant still owns
          // the chat. An automated close must not start a new silent turn.
          await customerSays(visitor, 'I still need that refund. ' + marker, chat)
          await expect
            .poll(async () => (await messagesOf(chat)).filter((m) => m.content === answer).length, {
              timeout: 20000,
            })
            .toBe(2)
          expect((await waitForRun(chat, id, 'waiting')).cursor.waitKind).toBe('assistant')
        }
        if (!resolves) {
          await fnOk(admin, 'setConversationPriorityFn', { conversationId: chat, priority: 'high' })
          await dispatched(chat, statusEvent)
        }
        const timer = await waitForRun(chat, id, 'waiting')
        expect(timer.cursor).toMatchObject({
          waitKind: 'timer',
          waitSeq: 2,
          resumeNodeId: 'review',
        })
        if (!reminder) {
          // A later edit and retention pass remove evidence of the old trigger.
          await sql`UPDATE workflows SET trigger_type='conversation.customer_unresponsive',updated_at=now()
            WHERE id=${run.workflow_id}`
          await sql`DELETE FROM workflow_versions WHERE workflow_id=${run.workflow_id}`
        }
        await app.crash()
        await app.start(request, { pauseDispatch: true })
        const reply = resolves || path === 'reply after close' || path === 'reply before close'
        if (path === 'reply after close') {
          expect(
            (await customerSays(visitor, 'The refund is still missing. ' + marker, chat))
              .conversationId
          ).toBe(chat)
        }
        expect(await fireWaitJobsNow(run.id)).toBe(1)
        await expect
          .poll(async () => (await waitJobsOf(run.id)).map((job) => job.status), { timeout: 20000 })
          .toEqual(['succeeded'])
        const [result] = await runsFor(chat, id)
        expect.soft(result.state).toBe(reply ? 'interrupted' : 'done')
        expect.soft(result.cursor).not.toHaveProperty('reminderReview', 'held')
        const history = await runEventKinds(run.id)
        expect.soft(history).not.toContain('reminder_review_required')
        expect.soft(history.at(-1)).toBe(reply ? 'silence_ended' : 'completed')
        expect((await conversationRow(chat)).priority).toBe(reply ? 'high' : 'low')
      })
    } finally {
      await visitor.dispose()
      await admin.dispose()
    }
  })
}
