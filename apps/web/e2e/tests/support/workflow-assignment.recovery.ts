/** Exercise competing rules on the production dispatch and wait workers. */
import {
  fromUuid,
  toUuid,
  type ConversationId,
  type PrincipalId,
  type TeamId,
  type WorkflowId,
} from '@quackback/ids'
import {
  conversationRow,
  fireWaitJobsNow,
  markerChain,
  runEventKinds,
  runsFor,
  waitForRun,
  widgetStartConversation,
  widgetSend,
  withWorkflows,
  type GraphNode,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { callServerFn } from '../../support/server-fns'
import { goOnline } from '../../support/routing'
import { createTeam } from '../../support/teammates'
import { sink } from '../../support/webhook-sink-client'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

function rule(marker: string, sortOrder: number, ...steps: GraphNode[]): WorkflowSpec {
  return {
    name: `Rule ${sortOrder} ${marker}`,
    sortOrder,
    class: 'background',
    triggerType: 'message.created',
    graph: markerChain(marker, steps),
    live: true,
  }
}

function assign(teamId: string): GraphNode {
  return { id: 'assign', type: 'action', action: { type: 'assign_team', teamId } }
}

async function notices(chat: string) {
  const assignments = await supportDb()`SELECT metadata->'systemEvent'->>'teamName' AS name
    FROM conversation_messages WHERE conversation_id = ${toUuid(chat as ConversationId)}
    AND metadata->'systemEvent'->>'kind' = 'team_assigned' ORDER BY created_at`
  return assignments.map((row) => row.name)
}

for (const slow of ['first', 'second', 'deleted'] as const) {
  test(`background assignment priority survives a slow ${slow} destination`, async ({
    marker,
    page,
  }) => {
    const sql = supportDb()
    const finance = await createTeam(marker, 'Finance ' + marker.slice(-12))
    const priority = await createTeam(marker, 'Priority ' + marker.slice(-12))
    const [tag] =
      await sql`INSERT INTO conversation_tags (id, name) VALUES (gen_random_uuid(), ${marker}) RETURNING id`
    const addTag = {
      id: 'tag',
      type: 'action',
      action: { type: 'add_tag', tagId: fromUuid('conversation_tag', tag.id) },
    }
    const hook = {
      id: 'slow',
      type: 'action',
      action: { type: 'send_webhook', url: sink.url(marker) },
    }
    await sink.respondWith(marker, 'hold')
    try {
      // Publish in the opposite order so created_at cannot decide priority.
      // Assert both an independent action before the contested write
      // and one after a skipped assignment.
      const lower =
        slow === 'second'
          ? rule(marker, 20, hook, assign(priority.id), addTag)
          : rule(marker, 20, addTag, assign(priority.id))
      const higher = rule(marker, 10, ...(slow === 'second' ? [] : [hook]), assign(finance.id))
      await withWorkflows([lower, higher], async ([second, first]) => {
        if (slow === 'deleted')
          await sql`UPDATE teams SET deleted_at=now() WHERE id=${toUuid(finance.id as TeamId)}`
        const chat = await widgetStartConversation(page, marker)
        const tagged = async () => {
          const [row] = await sql`SELECT 1 FROM conversation_tag_assignments
            WHERE conversation_id=${toUuid(chat as ConversationId)} AND conversation_tag_id=${tag.id}`
          return !!row || null
        }
        const [pending] = await sink.waitForDeliveries(marker)
        expect(pending.status).toBeNull()
        if (slow === 'second') await waitForRun(chat, first, 'done', 3500)
        else await pollFor('the other rule to tag the chat', tagged, { timeoutMs: 3500 })
        await sink.respondWith(marker, 200)
        const highRun = await waitForRun(chat, first, ['done', 'interrupted'])
        const lowRun = await waitForRun(chat, second, 'done')
        expect(await sink.deliveries(marker)).toMatchObject([{ status: 200 }])
        expect(await tagged()).toBe(true)
        const winner = slow === 'deleted' ? priority : finance
        expect
          .soft((await conversationRow(chat)).assigned_team_id)
          .toBe(toUuid(winner.id as TeamId))
        // Even a transient assignment sends a notice to the wrong team.
        expect.soft(await notices(chat)).toEqual([winner.name])
        if (slow === 'deleted') {
          expect(highRun.state).toBe('done')
          expect(await runEventKinds(highRun.id)).toContain('assignment_skipped:missing_team')
        } else {
          expect(highRun.state).toBe('done')
          expect(await runEventKinds(lowRun.id)).toContain(`assignment_skipped:priority:${first}`)
        }
      })
    } finally {
      await sink.respondWith(marker, 200)
      await sink.respondWith(marker, null)
      await sql`DELETE FROM conversation_tags WHERE id=${tag.id}`
      await sql`UPDATE teams SET deleted_at=now() WHERE id IN (${toUuid(finance.id as TeamId)},${toUuid(priority.id as TeamId)})`
    }
  })
}

test('a former teammate is skipped and the next assignment still runs', async ({
  page,
  marker,
  newTeammate,
}) => {
  const target = await newTeammate({ roleKey: 'support_lead' })
  const owner = await newTeammate({ roleKey: 'support_lead' })
  const agent = (id: string, principalId: string) => ({
    id,
    type: 'action',
    action: { type: 'assign_agent', principalId },
  })
  await withWorkflows(
    [rule(marker, 1, agent('gone', target.principalId), agent('next', owner.principalId))],
    async ([id]) => {
      await supportDb()`UPDATE principal SET role='user' WHERE id=${toUuid(target.principalId as PrincipalId)}`
      const chat = await widgetStartConversation(page, marker)
      const run = await waitForRun(chat, id, 'done')
      expect(await runEventKinds(run.id)).toEqual([
        'started',
        'assignment_skipped:missing_agent',
        'completed',
      ])
      expect((await conversationRow(chat)).assigned_agent_principal_id).toBe(
        toUuid(owner.principalId as PrincipalId)
      )
    }
  )
})

for (const field of ['team', 'agent'] as const) {
  test(`a delayed background rule keeps the teammate’s newer ${field} assignment`, async ({
    marker,
    page,
    playwright,
    newTeammate,
  }) => {
    const mate = await newTeammate({ roleKey: 'admin' })
    const api = await mate.api(playwright)
    const team = await createTeam(marker)
    const target =
      field === 'team' ? await createTeam(marker, 'Billing ' + marker.slice(-12)) : null
    const step = target
      ? assign(target.id)
      : {
          id: 'agent',
          type: 'action',
          action: {
            type: 'assign_agent',
            principalId: (await newTeammate({ roleKey: 'admin' })).principalId,
          },
        }
    try {
      const delayed = rule(marker, 10, { id: 'delay', type: 'wait', seconds: 3600 }, step)
      await withWorkflows([delayed], async ([id]) => {
        const chat = await widgetStartConversation(page, marker)
        const run = await waitForRun(chat, id, 'waiting')
        const result = target
          ? await callServerFn(api, 'assignConversationTeamFn', {
              conversationId: chat,
              teamId: team.id,
            })
          : await callServerFn(api, 'assignConversationFn', {
              conversationId: chat,
              assignTo: 'me',
            })
        expect(result.ok).toBe(true)
        const owner = target
          ? { assigned_team_id: toUuid(team.id as TeamId) }
          : { assigned_agent_principal_id: toUuid(mate.principalId as PrincipalId) }
        expect(await conversationRow(chat)).toMatchObject(owner)
        expect(await fireWaitJobsNow(run.id)).toBe(1)
        await waitForRun(chat, id, 'done')
        expect.soft(await conversationRow(chat)).toMatchObject(owner)
        expect(await runEventKinds(run.id)).toContain('assignment_skipped:newer')
      })
    } finally {
      await api.dispose()
      await supportDb()`UPDATE teams SET deleted_at=now() WHERE id IN (${toUuid(team.id as TeamId)},${toUuid((target ?? team).id as TeamId)})`
    }
  })
}

for (const stop of ['before the next run', 'during the next run'] as const) {
  test(`background assignment priority survives a worker restart ${stop}`, async ({
    page,
    marker,
    request,
  }) => {
    const sql = supportDb()
    const first = await createTeam(marker)
    const second = await createTeam(marker, 'Backup ' + marker.slice(-12))
    const started = stop === 'during the next run'
    const [tag] =
      await sql`INSERT INTO conversation_tags (id, name) VALUES (gen_random_uuid(), ${marker}) RETURNING id`
    const add = {
      id: 'tag',
      type: 'action',
      action: { type: 'add_tag', tagId: fromUuid('conversation_tag', tag.id) },
    }
    try {
      const rules = [rule(marker, 10, assign(first.id)), rule(marker, 20, add, assign(second.id))]
      await withWorkflows(rules, async ([high, low]) => {
        const { chat, job } = await sql.begin(async (tx) => {
          // Block the second run's insert or the foreign key check on its
          // first action. A new worker must handle either kind of partial job.
          if (started) await tx`SELECT id FROM conversation_tags WHERE id=${tag.id} FOR UPDATE`
          else await tx`SELECT id FROM workflows WHERE id=${toUuid(low as WorkflowId)} FOR UPDATE`
          const chat = await widgetStartConversation(page, marker)
          await waitForRun(chat, high, 'done', 15000)
          if (started) await waitForRun(chat, low, 'running', 10000)
          else expect(await runsFor(chat, low)).toHaveLength(0)
          const [dispatch] = await sql`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch'
          AND status='running' AND payload->'event'->'data'->'message'->>'conversationId'=${chat}
          AND payload->'event'->'data'->'message'->>'senderType'='visitor'`
          await app.crash()
          return { chat, job: dispatch.job_id }
        })
        const expired = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
        WHERE job_id=${job} AND status='running' RETURNING id`
        expect(expired).toHaveLength(1)
        await app.start(request)
        const lower = await waitForRun(chat, low, 'done')
        await pollFor('a successful retry', async () => {
          const [row] =
            await sql`SELECT attempts FROM job_queue WHERE job_id=${job} AND status='succeeded'`
          return row?.attempts === 2 || null
        })
        expect(await runsFor(chat, high)).toHaveLength(1)
        expect(await runsFor(chat, low)).toHaveLength(1)
        const tags = await sql`SELECT conversation_id FROM conversation_tag_assignments
        WHERE conversation_id=${toUuid(chat as ConversationId)} AND conversation_tag_id=${tag.id}`
        expect(tags).toHaveLength(1)
        expect(await runEventKinds(lower.id)).toContain(`assignment_skipped:priority:${high}`)
        expect(await notices(chat)).toEqual([first.name])
        expect((await conversationRow(chat)).assigned_team_id).toBe(toUuid(first.id as TeamId))
      })
    } finally {
      await sql`DELETE FROM conversation_tags WHERE id=${tag.id}`
      await sql`UPDATE teams SET deleted_at=now() WHERE id IN (${toUuid(first.id as TeamId)},${toUuid(second.id as TeamId)})`
    }
  })
}

test('background assignment priority lets an eligible rule through after a cap', async ({
  page,
  marker,
}) => {
  const first = await createTeam(marker)
  const second = await createTeam(marker, 'Backup ' + marker.slice(-12))
  try {
    const high = rule(marker, 10, assign(first.id))
    high.triggerSettings = { frequencyCap: { type: 'once' } }
    const low = rule(marker, 20, assign(second.id))
    await withWorkflows([high, low], async ([higher, lower]) => {
      const chat = await widgetStartConversation(page, marker)
      await waitForRun(chat, higher, 'done')
      await waitForRun(chat, lower, 'done')
      expect(await notices(chat)).toEqual([first.name])
      await widgetSend(page, marker + ' again')
      await expect
        .poll(async () => (await runsFor(chat, lower)).map((r) => r.state), { timeout: 15000 })
        .toEqual(['done', 'done'])
      expect(await runsFor(chat, higher)).toHaveLength(1)
      expect(await notices(chat)).toEqual([first.name, second.name])
    })
  } finally {
    await supportDb()`UPDATE teams SET deleted_at=now() WHERE id IN (${toUuid(first.id as TeamId)},${toUuid(second.id as TeamId)})`
  }
})

for (const first of ['team', 'agent'] as const) {
  test(`background assignment priority applies to the agent when ${first} is first`, async ({
    marker,
    page,
    newTeammate,
  }) => {
    const sql = supportDb()
    const team = await createTeam(marker)
    const id = toUuid(team.id as TeamId)
    const explicit = await newTeammate({ roleKey: 'admin' })
    const member = await newTeammate({ roleKey: 'admin', teams: [team.id] })
    const stream = await goOnline(member)
    try {
      await sql`UPDATE teams SET assignment_method='round_robin' WHERE id=${id}`
      const direct = {
        id: 'agent',
        type: 'action',
        action: { type: 'assign_agent', principalId: explicit.principalId },
      }
      const high = rule(marker, 10, first === 'team' ? assign(team.id) : direct)
      const low = rule(marker, 20, first === 'team' ? direct : assign(team.id))
      await withWorkflows([high, low], async ([higher, lower]) => {
        const chat = await widgetStartConversation(page, marker)
        await waitForRun(chat, higher, 'done')
        const later = await waitForRun(chat, lower, 'done')
        const agent = first === 'team' ? member : explicit
        expect(await conversationRow(chat)).toMatchObject({
          assigned_team_id: id,
          assigned_agent_principal_id: toUuid(agent.principalId as PrincipalId),
        })
        expect(await notices(chat)).toEqual([team.name])
        if (first === 'team')
          expect(await runEventKinds(later.id)).toContain(`assignment_skipped:priority:${higher}`)
        const [result] = await sql`SELECT rr_cursor_principal_id FROM teams WHERE id=${id}`
        expect(result.rr_cursor_principal_id).toBe(
          first === 'team' ? toUuid(member.principalId as PrincipalId) : null
        )
      })
    } finally {
      stream.close()
      await sql`UPDATE teams SET deleted_at=now() WHERE id=${id}`
    }
  })
}
