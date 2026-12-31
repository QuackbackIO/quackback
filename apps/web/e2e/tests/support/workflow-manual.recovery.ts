/** Delay a visitor event while an agent starts a workflow from the inbox.
 * A message sent after the manual start must still interrupt that run. */
import { fromUuid } from '@quackback/ids'
import {
  doc,
  messagesOf,
  runsFor,
  waitForRun,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import {
  conversationState,
  createCustomer,
  customerSays,
  assignmentNotices,
} from '../../support/routing'
import { fnOk, uuidOf } from '../../support/sla-csat'
import { createTeam } from '../../support/teammates'
import { sink } from '../../support/webhook-sink-client'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(async ({ request }) => {
  await app.setup()
  await app.start(request, { pauseDispatch: true })
})
test.afterEach(() => app.teardown())

async function messageJob(chat: string, body: string, status: 'pending' | 'succeeded') {
  return pollFor(
    'visitor event to be ' + status,
    async () => {
      const [job] = await supportDb()`SELECT job_id FROM job_queue
      WHERE queue='workflow-dispatch' AND status=${status}
      AND payload->'event'->>'type'='message.created'
      AND payload->'event'->'data'->'message'->>'conversationId'=${chat}
      AND payload->'event'->'data'->'message'->>'content'=${body}`
      return job ? (job.job_id as string) : null
    },
    { timeoutMs: 20000, intervalMs: 100 }
  )
}

test('manual triage respects when the customer actually spoke', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  const sql = supportDb()
  const agent = await newTeammate({ roleKey: 'admin' })
  const admin = await agent.api(playwright)
  const team = await createTeam(marker)
  const [tag] =
    await sql`INSERT INTO conversation_tags (id, name) VALUES (gen_random_uuid(), ${marker}) RETURNING id`
  const steps = [
    { type: 'assign_agent', principalId: agent.principalId },
    { type: 'send_webhook', url: sink.url(marker) },
    { type: 'remove_tag', tagId: fromUuid('conversation_tag', tag.id) },
    { type: 'assign_team', teamId: team.id },
  ]
  const manual: WorkflowSpec = {
    name: 'Manual ' + marker,
    live: true,
    class: 'background',
    triggerType: 'page.visited',
    graph: {
      nodes: [
        { id: 'trigger', type: 'trigger' },
        ...steps.map((action, i) => ({ id: 'step' + i, type: 'action', action })),
      ],
      edges: steps.map((_, i) => ({ from: i ? 'step' + (i - 1) : 'trigger', to: 'step' + i })),
    },
  }
  try {
    await withWorkflows([manual], async ([workflowId]) => {
      const examples = []
      for (const timing of ['opening', 'earlier', 'later'] as const) {
        const customer = await createCustomer(marker)
        const api = await customer.api(playwright)
        const start = 'Question ' + marker
        const reply = 'New information ' + marker
        const { conversationId } = await customerSays(api, start)
        await messageJob(conversationId, start, 'pending')
        if (timing === 'earlier') await customerSays(api, reply, conversationId)
        const body = timing === 'opening' ? start : reply
        if (timing !== 'later') {
          const job = await messageJob(conversationId, body, 'pending')
          await sql`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${job}`
        }
        await sql`INSERT INTO conversation_tag_assignments (conversation_id, conversation_tag_id)
          VALUES (${uuidOf(conversationId)}, ${tag.id})`
        examples.push({ timing, api, conversationId, body, start })
      }
      await app.crash()
      await app.start(request)
      for (const { timing, api, conversationId, body, start } of examples) {
        if (timing !== 'opening') await messageJob(conversationId, start, 'succeeded')
        // A held HTTP request can time out before a busy worker processes
        // the visitor event. Acknowledge the delivery normally and hold
        // the next action at its write instead.
        const count = (await sink.deliveries(marker)).length
        let pending: Promise<{ ok: boolean; state: string }> | undefined
        try {
          await sql.begin(async (tx) => {
            await tx`SET LOCAL idle_in_transaction_session_timeout = '90s'`
            // The delete only waits on this chat's tag. Other conversations,
            // including concurrent tag writes, can still run.
            await tx`SET LOCAL lock_timeout = '3s'`
            const held = await tx`SELECT 1 FROM conversation_tag_assignments
              WHERE conversation_id=${uuidOf(conversationId)} AND conversation_tag_id=${tag.id}
              FOR UPDATE`
            expect(held).toHaveLength(1)
            const [gate] = await tx`SELECT pg_backend_pid() AS pid`
            pending = fnOk<{ ok: boolean; state: string }>(admin, 'runWorkflowManuallyFn', {
              conversationId,
              workflowId,
            })
            // Attach a handler while waiting for the gate. Await the original
            // promise after releasing the lock, including on assertion errors.
            void pending.catch(() => {})
            await pollFor(
              'the tag removal after webhook delivery',
              async () =>
                (
                  await sql`SELECT a.pid FROM pg_stat_activity a
                WHERE a.datname = current_database() AND ${gate.pid} = ANY(pg_blocking_pids(a.pid))
                AND a.wait_event_type = 'Lock'
                AND a.query ILIKE '%delete%conversation_tag_assignments%'`
                )[0],
              { timeoutMs: 30000 }
            )
            expect(await sink.deliveries(marker)).toHaveLength(count + 1)
            expect((await conversationState(conversationId)).assignedAgent).toBe(agent.principalId)
            expect((await runsFor(conversationId, workflowId)).map((r) => r.state)).toEqual([
              'running',
            ])
            if (timing === 'later') await customerSays(api, body, conversationId)
            else {
              const job = await messageJob(conversationId, body, 'pending')
              const release =
                await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${job} AND status='pending' RETURNING id`
              expect(release).toHaveLength(1)
            }
            await messageJob(conversationId, body, 'succeeded')
            expect(
              (await runsFor(conversationId, workflowId)).map((r) => r.state),
              timing
            ).toEqual([timing === 'later' ? 'interrupted' : 'running'])
          })
        } finally {
          await pending?.catch(() => {})
        }
        expect((await pending)?.ok).toBe(true)
        expect(await sink.deliveries(marker)).toHaveLength(count + 1)
        const changed = timing === 'later'
        expect
          .soft(
            (await runsFor(conversationId, workflowId)).map((r) => r.state),
            timing
          )
          .toEqual([changed ? 'interrupted' : 'done'])
        expect
          .soft((await conversationState(conversationId)).assignedTeam, timing)
          .toBe(changed ? null : team.id)
        expect.soft(await assignmentNotices(conversationId), timing).toHaveLength(changed ? 1 : 2)
        await api.dispose()
      }
    })
  } finally {
    try {
      await sql`DELETE FROM conversation_tags WHERE id=${tag.id}`
    } finally {
      await admin.dispose()
    }
  }
})

function manualMenu(
  marker: string,
  label: string,
  answer: string,
  allowTyping = false
): WorkflowSpec {
  return {
    name: label + ' menu ' + marker,
    class: 'customer_facing',
    triggerType: 'assistant.handed_off',
    live: true,
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        {
          id: 'ask',
          type: 'reply_buttons',
          body: doc('How can we help?'),
          options: [
            { key: 'orders', label },
            { key: 'sales', label: 'Sales' },
          ],
          allowTyping,
        },
        { id: 'orders', type: 'message', body: doc(answer) },
        { id: 'sales', type: 'message', body: doc('Sales support') },
      ],
      edges: [
        { from: 'start', to: 'ask' },
        { from: 'ask', to: 'orders', branch: 'orders' },
        { from: 'ask', to: 'sales', branch: 'sales' },
      ],
    },
  }
}

test('an older message can trigger a rule without taking a manual menu away after restart', async ({
  request,
  page,
  playwright,
  marker,
  newTeammate,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const manual = manualMenu(marker, 'Orders', 'Order support')
  const note: WorkflowSpec = {
    name: 'Record question ' + marker,
    class: 'background',
    triggerType: 'message.created',
    live: true,
    triggerSettings: { audience: { field: 'message.body', op: 'eq', value: marker } },
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'record', type: 'action', action: { type: 'add_note', body: 'Check the order' } },
      ],
      edges: [{ from: 'start', to: 'record' }],
    },
  }
  try {
    await withWorkflows([manual, note], async ([workflowId, ruleId]) => {
      const conversationId = await widgetStartConversation(page, marker)
      await messageJob(conversationId, marker, 'pending')
      const started = await fnOk(admin, 'runWorkflowManuallyFn', { workflowId, conversationId })
      expect(started).toMatchObject({ ok: true, state: 'waiting' })
      const choice = page.getByRole('button', { name: 'Orders', exact: true })
      await expect(choice).toBeVisible()
      await app.crash()
      await app.start(request)
      await messageJob(conversationId, marker, 'succeeded')
      expect((await runsFor(conversationId, ruleId)).map((r) => r.state)).toEqual(['done'])
      expect((await messagesOf(conversationId)).map((m) => m.content)).toContain('Check the order')
      expect((await runsFor(conversationId, workflowId)).map((r) => r.state)).toEqual(['waiting'])
      await choice.click()
      await waitForRun(conversationId, workflowId, 'done')
      await expect(page.getByText('Order support', { exact: true })).toBeVisible()
    })
  } finally {
    await admin.dispose()
  }
})

test('one visitor reply interrupts only the manual run that preceded it', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  const sql = supportDb()
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const customer = await (await createCustomer(marker)).api(playwright)
  const timer = (name: string): WorkflowSpec => ({
    name: name + ' ' + marker,
    class: 'background',
    triggerType: 'assistant.handed_off',
    live: true,
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'timer', type: 'wait', seconds: 3600 },
      ],
      edges: [{ from: 'start', to: 'timer' }],
    },
  })
  try {
    await withWorkflows([timer('First'), timer('Second')], async ([first, second]) => {
      const { conversationId } = await customerSays(customer, marker)
      const start = async (workflowId: string) => {
        const result = await fnOk(admin, 'runWorkflowManuallyFn', { conversationId, workflowId })
        expect(result).toMatchObject({ ok: true, state: 'waiting' })
      }
      const message = 'I can collect it today'
      const opening = await messageJob(conversationId, marker, 'pending')
      await start(first)
      await customerSays(customer, message, conversationId)
      await messageJob(conversationId, message, 'pending')
      await start(second)
      // Process the reply first. Later, the opening message must also leave the second timer alone.
      await sql`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${opening}`
      await app.crash()
      await app.start(request)
      await messageJob(conversationId, message, 'succeeded')
      const state = async (workflowId: string) =>
        (await runsFor(conversationId, workflowId)).map((r) => r.state)
      expect(await state(first)).toEqual(['interrupted'])
      expect(await state(second)).toEqual(['waiting'])
      await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${opening}`
      await messageJob(conversationId, marker, 'succeeded')
      expect(await state(second)).toEqual(['waiting'])
      const latest = 'Please send it instead'
      await customerSays(customer, latest, conversationId)
      await messageJob(conversationId, latest, 'succeeded')
      expect(await state(second)).toEqual(['interrupted'])
    })
  } finally {
    await customer.dispose()
    await admin.dispose()
  }
})

// A customer can click in another tab before the old menu becomes
// disabled. Only the server receipt is late. Both menus use the same key.
for (const previous of [true, false]) {
  test(
    'a reply belongs to the ' + (previous ? 'previous' : 'current') + ' menu',
    async ({ request, marker, playwright, newTeammate }) => {
      const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
      const visitor = await (await createCustomer(marker)).api(playwright)
      try {
        await withWorkflows(
          [
            manualMenu(marker, 'Billing', 'Billing support', true),
            manualMenu(marker, 'Orders', 'Order support', true),
          ],
          async ([first, second]) => {
            const { conversationId } = await customerSays(visitor, marker)
            await messageJob(conversationId, marker, 'pending')
            await app.crash()
            await app.start(request)
            await messageJob(conversationId, marker, 'succeeded')
            const ask = async (workflowId: string) => {
              await fnOk(admin, 'runWorkflowManuallyFn', { workflowId, conversationId })
              const waiting = await waitForRun(conversationId, workflowId, 'waiting')
              expect(waiting.cursor.blockMessageId).toBeTruthy()
              return waiting.cursor.blockMessageId
            }
            const old = await ask(first)
            const change = 'Actually, I have an order question.'
            await customerSays(visitor, change, conversationId)
            await messageJob(conversationId, change, 'succeeded')
            await waitForRun(conversationId, first, 'interrupted')
            const current = await ask(second)
            expect(current).not.toBe(old)
            const content = previous ? 'Billing' : 'Orders'
            const blockReply = {
              kind: 'buttons',
              buttonKey: 'orders',
              inReplyToMessageId: previous ? old : current,
            }
            await fnOk(visitor, 'sendConversationMessageFn', {
              conversationId,
              content,
              blockReply,
            })
            await messageJob(conversationId, content, 'succeeded')
            const state = previous ? 'interrupted' : 'done'
            const result = await waitForRun(conversationId, second, ['interrupted', 'done'])
            expect(result.state).toBe(state)
            const messages = await messagesOf(conversationId)
            expect(
              messages.filter((m) => m.sender_type === 'visitor' && m.content === content)
            ).toMatchObject([{ metadata: { blockReply } }])
            expect(await runsFor(conversationId, first)).toMatchObject([{ state: 'interrupted' }])
            expect(await runsFor(conversationId, second)).toMatchObject([{ state }])
            expect(messages.filter((m) => m.content === 'Billing support')).toHaveLength(0)
            expect(messages.filter((m) => m.content === 'Order support')).toHaveLength(
              previous ? 0 : 1
            )
          }
        )
      } finally {
        await visitor.dispose()
        await admin.dispose()
      }
    }
  )
}
