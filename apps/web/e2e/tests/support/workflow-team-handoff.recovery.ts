/** A delayed team change must respect intervening triage, even if the team ID is back where it started. */
import { toUuid, type TeamId } from '@quackback/ids'
import {
  conversationRow,
  emailConversation,
  fireWaitJobsNow,
  runEventKinds,
  runsFor,
  waitForRun,
  waitJobsOf,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { conversationState, clearAllPresence } from '../../support/routing'
import { fnOk } from '../../support/sla-csat'
import { createTeam } from '../../support/teammates'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(async ({ request }) => {
  await app.setup()
  await clearAllPresence()
  await app.start(request)
})
test.afterEach(() => app.teardown())

function route(
  name: string,
  kind: WorkflowSpec['class'],
  first: string | null,
  last: string
): WorkflowSpec {
  const rule: WorkflowSpec = {
    name,
    class: kind,
    live: true,
    triggerType: 'conversation.created',
    triggerSettings: {
      channels: ['email'],
      audience: { field: 'conversation.inbound_address', op: 'is_set' },
    },
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'pause', type: 'wait', seconds: 3600 },
        { id: 'transfer', type: 'action', action: { type: 'assign_team', teamId: last } },
        { id: 'priority', type: 'action', action: { type: 'set_priority', priority: 'high' } },
      ],
      edges: [
        { from: 'pause', to: 'transfer' },
        { from: 'transfer', to: 'priority' },
      ],
    },
  }
  if (first) {
    rule.graph.nodes.push({
      id: 'receive',
      type: 'action',
      action: { type: 'assign_team', teamId: first },
    })
    rule.graph.edges.push({ from: 'start', to: 'receive' }, { from: 'receive', to: 'pause' })
  } else rule.graph.edges.push({ from: 'start', to: 'pause' })
  return rule
}

function escalate(name: string, teamId: string): WorkflowSpec {
  return {
    name,
    class: 'background',
    live: true,
    triggerType: 'conversation.priority_changed',
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'send', type: 'action', action: { type: 'assign_team', teamId } },
      ],
      edges: [{ from: 'start', to: 'send' }],
    },
  }
}

// Wait until any fallback assignment from the original event has finished.
async function dispatched(chat: string, type: string) {
  const sql = supportDb()
  await pollFor(type + ' to finish', async () => {
    const [job] = await sql`SELECT id FROM job_queue
      WHERE queue='workflow-dispatch' AND status='succeeded'
        AND payload#>>'{event,data,conversation,id}'=${chat}
        AND payload#>>'{event,type}'=${type}`
    return job
  })
}

for (const kind of ['background', 'customer_facing'] as const) {
  for (const change of [
    'no intervention',
    'same team selected',
    'individual claim',
    'team changed',
    'team cleared',
    'away and back',
    'another rule',
    'empty again',
    'expired evidence',
    'legacy wait',
    'legacy clear',
    'legacy second wait',
    'legacy without timestamp',
    'legacy individual',
    'Messenger legacy change',
    'Messenger previous server',
    'closed',
    'Messenger unchanged',
    'Messenger changed back',
  ] as const) {
    test(`${kind} team transfer after a wait with ${change}`, async ({
      request,
      page,
      marker,
      customerEmail,
      newTeammate,
      playwright,
    }) => {
      const sql = supportDb()
      const who = await newTeammate({ roleKey: 'admin' })
      const admin = await who.api(playwright)
      const accounts = await createTeam(marker, 'Accounts ' + marker.slice(-9))
      const support = await createTeam(marker, 'Support ' + marker.slice(-9))
      const managers = await createTeam(marker, 'Managers ' + marker.slice(-9))
      try {
        await fnOk(admin, 'updateConversationRoutingFn', {
          enabled: false,
          strategy: 'auto_assign_active',
        })
        const first = ['empty again', 'legacy wait', 'legacy individual'].includes(change)
          ? null
          : support.id
        const messenger = change.startsWith('Messenger')
        const rule = route(marker, kind, first, accounts.id)
        if (messenger) rule.triggerSettings = {}
        const twice = change === 'legacy second wait'
        if (twice) {
          const edge = rule.graph.edges.find((e) => e.from === 'pause')!
          edge.to = 'hold'
          rule.graph.nodes.push({ id: 'hold', type: 'wait', seconds: 3600 })
          rule.graph.edges.push({ from: 'hold', to: 'transfer' })
        }
        const rules = [rule]
        if (change === 'another rule') rules.push(escalate('Escalate ' + marker, managers.id))
        await withWorkflows(rules, async ([id, other]) => {
          const chat = messenger
            ? await widgetStartConversation(page, marker)
            : await emailConversation(request, customerEmail, marker)
          const parked = await waitForRun(chat, id, 'waiting', 20000)
          expect(parked.cursor.resumeNodeId).toBe(twice ? 'hold' : 'transfer')
          await dispatched(chat, 'conversation.created')
          expect(await conversationState(chat)).toMatchObject({
            assignedTeam: first,
            assignedAgent: null,
            status: 'open',
          })
          const choose = (teamId: string | null) =>
            fnOk(admin, 'assignConversationTeamFn', { conversationId: chat, teamId })
          if (change === 'Messenger previous server') {
            // A previous server writes the two team events but knows
            // nothing about the newer worker's private revision.
            const key = 'conversation:team-revision:' + chat
            const [original] = await sql`SELECT value FROM kv_store WHERE key=${key}`
            await choose(managers.id)
            await choose(first)
            await sql`UPDATE kv_store SET value=${sql.json(original.value)} WHERE key=${key}`
          }
          if (change === 'same team selected') await choose(support.id)
          if (change === 'team cleared' || change === 'legacy clear') await choose(null)
          const claim = change === 'individual claim' || change === 'legacy individual'
          if (claim)
            await fnOk(admin, 'assignConversationFn', { conversationId: chat, assignTo: 'me' })
          if (
            change === 'team changed' ||
            change === 'away and back' ||
            change === 'empty again' ||
            change === 'Messenger changed back' ||
            change === 'Messenger legacy change'
          ) {
            await choose(managers.id)
            expect((await conversationState(chat)).assignedTeam).toBe(managers.id)
            if (change !== 'team changed') await choose(first)
          }
          if (change === 'another rule') {
            await fnOk(admin, 'setConversationPriorityFn', {
              conversationId: chat,
              priority: 'low',
            })
            await waitForRun(chat, other, 'done', 20000)
            await fnOk(admin, 'setWorkflowStatusFn', { id: other, status: 'paused' })
            expect((await conversationState(chat)).assignedTeam).toBe(managers.id)
          }
          if (change === 'closed') {
            await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
            await dispatched(chat, 'conversation.status_changed')
            expect(await runsFor(chat, id)).toMatchObject([{ state: 'interrupted' }])
            expect((await conversationState(chat)).assignedTeam).toBe(support.id)
            return
          }

          if (change === 'expired evidence') {
            const expired = await sql`UPDATE kv_store SET expires_at=now()-interval '1 second'
              WHERE key=${'conversation:team-revision:' + chat} RETURNING key`
            expect(expired).toHaveLength(1)
          }
          if (twice || change === 'legacy without timestamp') {
            await choose(null)
            if (twice) {
              expect(await fireWaitJobsNow(parked.id)).toBe(1)
              await expect
                .poll(async () => (await runsFor(chat, id))[0]?.cursor.resumeNodeId, {
                  timeout: 20000,
                })
                .toBe('transfer')
              expect(await runsFor(chat, id)).toMatchObject([
                { state: 'waiting', cursor: { waitSeq: 2 } },
              ])
            } else {
              await sql`UPDATE workflow_runs SET cursor=cursor-'waitStartedAt' WHERE id=${parked.id}`
            }
          }
          if (change.includes('legacy')) {
            // The previous worker parked this route without a revision.
            await sql`UPDATE kv_store SET expires_at=now()-interval '1 second' WHERE key=${'conversation:team-revision:' + chat}`
            await sql`UPDATE workflow_runs SET cursor=cursor-'teamVersion' WHERE id=${parked.id}`
          }
          if (change === 'no intervention' || change === 'away and back') {
            await app.crash()
            await app.start(request)
          }
          const before = await conversationState(chat)
          const transfer = [
            'no intervention',
            'legacy wait',
            'legacy individual',
            'same team selected',
            'individual claim',
            'Messenger unchanged',
          ].includes(change)
          expect(before.assignedAgent).toBe(claim ? who.principalId : null)
          expect(await fireWaitJobsNow(parked.id)).toBe(1)
          await expect
            .poll(async () => (await waitJobsOf(parked.id)).at(-1)?.status, { timeout: 20000 })
            .toBe('succeeded')
          expect(await runsFor(chat, id)).toMatchObject([{ id: parked.id, state: 'done' }])
          expect((await conversationRow(chat)).priority).toBe('high')
          expect.soft(await conversationState(chat)).toMatchObject({
            assignedTeam: transfer ? accounts.id : before.assignedTeam,
            assignedAgent: before.assignedAgent,
          })
          const history = await runEventKinds(parked.id)
          expect(history.filter((item) => item.startsWith('assignment_skipped:'))).toEqual(
            transfer
              ? []
              : [
                  change === 'expired evidence'
                    ? 'assignment_skipped:unverified'
                    : 'assignment_skipped:newer',
                ]
          )
        })
      } finally {
        await admin.dispose()
        await sql`UPDATE teams SET deleted_at=now() WHERE id IN
          (${toUuid(accounts.id as TeamId)},${toUuid(support.id as TeamId)},${toUuid(managers.id as TeamId)})`
      }
    })
  }
}
