/** Pause and reactivate through the service, with the real dispatch and timer workers. */
import { toUuid, type WorkflowId } from '@quackback/ids'
import {
  conversationRow,
  emailConversation,
  fireWaitJobsNow,
  markerChain,
  messagesOf,
  runsFor,
  setWorkflowStatus,
  waitForRun,
  waitJobsOf,
  widgetStartConversation,
  widgetSend,
  withWorkflows,
  type GraphNode,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { createTeam } from '../../support/teammates'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

const timer = { id: 'delay', type: 'wait', seconds: 3600 }
const close = { id: 'close', type: 'action', action: { type: 'close' } }

function delayed(marker: string, ...steps: GraphNode[]): WorkflowSpec {
  return {
    name: marker,
    class: 'customer_facing',
    triggerType: 'message.created',
    graph: markerChain(marker, [timer, ...steps]),
    live: true,
  }
}

// An outbox event may have no workflow hook at all. Wait for the resolver's
// decision and drain just the jobs it actually created for this message.
async function processed(chat: string, index: number) {
  const sql = supportDb()
  const event = await pollFor('the visitor event to fan out', async () => {
    const [row] = await sql`SELECT e.event_id FROM events e JOIN job_queue j
      ON j.queue='event-dispatch' AND j.payload->>'eventId'=e.event_id
      WHERE e.type='message.created' AND e.entity_id=${chat}
      AND e.payload->'message'->>'senderType'='visitor' AND j.status='succeeded'
      ORDER BY e.id OFFSET ${index} LIMIT 1`
    return row?.event_id as string | undefined
  })
  const hooks = await sql`SELECT job_id FROM job_queue WHERE queue='events'
    AND payload->>'hookType'='workflow' AND payload->'event'->>'id'=${event}`
  if (hooks.length) {
    await pollFor('the workflow dispatch to finish', async () => {
      const [row] = await sql`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch'
        AND payload->'event'->>'id'=${event} AND status='succeeded'`
      return row?.job_id
    })
  }
  return hooks.length
}

async function parked(chat: string, id: string) {
  const run = await waitForRun(chat, id, 'waiting', 15_000)
  await expect.poll(() => waitJobsOf(run.id)).toMatchObject([{ status: 'pending' }])
  await processed(chat, 0)
  return run
}

async function delivered(runId: string) {
  await expect
    .poll(async () => (await waitJobsOf(runId))[0]?.status, { timeout: 15_000 })
    .toBe('succeeded')
}

async function transcript(chat: string) {
  return (await messagesOf(chat)).filter((m) => !m.is_internal).map((m) => m.content)
}

test.describe('pause and edit', () => {
  test('a reply still cancels the last live timer while paused', async ({
    page,
    marker,
    request,
  }) => {
    await withWorkflows([delayed(marker, close)], async ([id]) => {
      const chat = await widgetStartConversation(page, marker)
      const run = await parked(chat, id)
      // Start with cold resolver caches, as on a different event worker.
      await app.crash()
      setWorkflowStatus(id, 'paused')
      expect(
        await supportDb()`SELECT id FROM workflows WHERE status='live' AND deleted_at IS NULL`
      ).toHaveLength(0)
      await app.start(request)
      const question = 'I still need help ' + marker
      await widgetSend(page, question)
      const hooks = await processed(chat, 1)
      expect.soft(hooks).toBe(1)
      expect.soft(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'interrupted' }])
      setWorkflowStatus(id, 'live')
      expect(await fireWaitJobsNow(run.id)).toBe(1)
      await delivered(run.id)
      expect.soft((await conversationRow(chat)).status).toBe('open')
      expect(await transcript(chat)).toEqual([marker, question])
    })
  })

  for (const edit of [false, true]) {
    test(`an inbound rule respects a later human assignment${edit ? ' after editing the audience' : ''}`, async ({
      request,
      marker,
      customerEmail,
    }) => {
      const sql = supportDb()
      const route = await createTeam(marker)
      const human = await createTeam(marker, 'Billing ' + marker.slice(-12))
      const assigned = toUuid(human.id as `team_${string}`)
      const wf: WorkflowSpec = {
        name: marker,
        class: 'background',
        triggerType: 'conversation.created',
        live: true,
        triggerSettings: {
          channels: ['email'],
          audience: { field: 'conversation.inbound_address', op: 'is_set' },
        },
        graph: {
          nodes: [
            { id: 'start', type: 'trigger' },
            timer,
            { id: 'route', type: 'action', action: { type: 'assign_team', teamId: route.id } },
          ],
          edges: [
            { from: 'start', to: 'delay' },
            { from: 'delay', to: 'route' },
          ],
        },
      }
      try {
        await withWorkflows([wf], async ([id]) => {
          const chat = await emailConversation(request, customerEmail, marker)
          const run = await parked(chat, id)
          expect((await conversationRow(chat)).inbound_address).toBeTruthy()
          setWorkflowStatus(id, 'paused')
          // Model a teammate taking ownership before the original timer fires.
          await sql`UPDATE conversations SET assigned_team_id=${assigned} WHERE id=${toUuid(chat as `conversation_${string}`)}`
          if (edit) {
            await sql`UPDATE workflows SET trigger_settings=trigger_settings-'audience'
              WHERE id=${toUuid(id as WorkflowId)}`
          }
          setWorkflowStatus(id, 'live')
          expect(await fireWaitJobsNow(run.id)).toBe(1)
          await delivered(run.id)
          expect((await conversationRow(chat)).assigned_team_id).toBe(assigned)
        })
      } finally {
        await sql`UPDATE teams SET deleted_at=now() WHERE id IN (${assigned},${toUuid(route.id as `team_${string}`)})`
      }
    })
  }
})

test('a reply sent while paused stops the old timer even when its dispatch lags', async ({
  page,
  marker,
  request,
}) => {
  await withWorkflows([delayed(marker, close)], async ([id]) => {
    const chat = await widgetStartConversation(page, marker)
    const run = await parked(chat, id)
    await app.crash()
    setWorkflowStatus(id, 'paused')
    await app.start(request, { pauseDispatch: true })
    const text = 'Please keep this open ' + marker
    await widgetSend(page, text)
    setWorkflowStatus(id, 'live')
    expect(await fireWaitJobsNow(run.id)).toBe(1)
    await delivered(run.id)
    expect((await conversationRow(chat)).status).toBe('open')
    expect(await transcript(chat)).toEqual([marker, text])
    expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'interrupted' }])
    // The late event belongs to the pause. It must not start a new run.
    await app.crash()
    await app.start(request)
    await processed(chat, 1)
    expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'interrupted' }])
  })
})
