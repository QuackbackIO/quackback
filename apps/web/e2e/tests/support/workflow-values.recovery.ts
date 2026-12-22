import type { APIRequestContext } from '@playwright/test'
import { fromUuid, toUuid, type ConversationId } from '@quackback/ids'
import {
  attributeOf,
  createAttributeDefinition,
  doc,
  fireWaitJobsNow,
  markerChain,
  messagesOf,
  runEventKinds,
  runsFor,
  setScopeAttribute,
  waitForRun,
  waitJobsOf,
  widgetSend,
  widgetStartConversation,
  withWorkflows,
  type GraphNode,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { runSweep } from '../../support/sweeps'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

const matched = 'I found the receipt. I can resend it now.'
const fallback = 'Which receipt do you mean?'

function branchOn(
  marker: string,
  first: GraphNode,
  condition: Record<string, unknown>
): WorkflowSpec {
  return {
    name: marker,
    class: 'customer_facing',
    live: true,
    triggerType: 'message.created',
    graph: markerChain(
      marker,
      [
        first,
        {
          type: 'branch',
          id: 'route',
          branches: [
            { key: 'found', condition },
            { key: 'other', condition: {}, otherwise: true },
          ],
        },
        { type: 'message', id: 'match', body: doc(matched) },
        { type: 'message', id: 'fallback', body: doc(fallback) },
      ],
      [
        { from: first.id, to: 'route' },
        { from: 'route', branch: 'found', to: 'match' },
        { from: 'route', branch: 'other', to: 'fallback' },
      ]
    ),
  }
}

async function results(chat: string) {
  return (await messagesOf(chat))
    .map((m) => m.content)
    .filter((s) => s === matched || s === fallback)
}

for (const type of ['collect_data', 'collect_reply'] as const) {
  test(`${type} branches immediately on the customer's saved answer`, async ({ page, marker }) => {
    const key = await createAttributeDefinition({
      key: `e2e_receipt_${Date.now().toString(36)}`,
      label: `Receipt ${marker}`,
      fieldType: 'text',
    })
    const answer = `INV-${Date.now()}`
    const first = {
      id: 'collect',
      type,
      body: doc('What is the receipt number?'),
      attributeKey: key,
      ...(type === 'collect_data' ? { fieldType: 'text', required: true } : {}),
    }
    const wf = branchOn(marker, first, {
      field: `conversation.attr.${key}`,
      op: 'eq',
      value: answer,
    })
    await withWorkflows([wf], async ([id]) => {
      const chat = await widgetStartConversation(page, `I need a receipt ${marker}`)
      await waitForRun(chat, id, 'waiting')
      await expect(page.getByText('What is the receipt number?').first()).toBeVisible({
        timeout: 15000,
      })
      if (type === 'collect_data') {
        await page.locator('input:visible').last().fill(answer)
        await page.getByRole('button', { name: 'Submit' }).click()
      } else {
        await widgetSend(page, answer)
      }
      await waitForRun(chat, id, 'done')
      expect(await attributeOf(chat, key)).toMatchObject({ v: answer, src: 'customer' })
      expect(await results(chat)).toEqual([matched])
    })
  })
}

const timer = { id: 'wait', type: 'wait', seconds: 3600 }
const field = { field: 'conversation.attr.receipt_state', op: 'eq', value: 'located' }

async function parked(chat: string, id: string) {
  const run = await waitForRun(chat, id, 'waiting')
  await pollFor('a pending receipt check', async () =>
    (await waitJobsOf(run.id)).find((job) => job.status === 'pending')
  )
  return run
}

for (const original of [false, true]) {
  test(`a restart keeps updated fields${original ? ' and the message that started the workflow' : ''}`, async ({
    page,
    request,
    marker,
  }) => {
    const condition = original
      ? {
          all: [
            field,
            { field: 'message.sender', op: 'eq', value: 'visitor' },
            {
              any: [
                { field: 'message.body', op: 'contains', value: 'duplicate receipt' },
                { field: 'message.body', op: 'contains', value: 'second payment' },
              ],
            },
          ],
        }
      : field
    const wf = branchOn(marker, timer, condition)
    await withWorkflows([wf], async ([id]) => {
      const opening = `I need a duplicate receipt for my booking. ${marker}`
      const chat = await widgetStartConversation(page, opening)
      const run = await parked(chat, id)
      expect(JSON.stringify(run.cursor)).not.toContain(opening)
      await app.crash()
      await setScopeAttribute(chat, 'receipt_state', 'located')
      expect(await fireWaitJobsNow(run.id)).toBe(1)
      await app.start(request)
      await waitForRun(chat, id, 'done')
      expect(await results(chat)).toEqual([matched])
    })
  })
}

async function crashBeforeReply(request: APIRequestContext, chat: string) {
  const sql = supportDb()
  const gate = await sql.reserve()
  try {
    await gate`BEGIN`
    await gate`SET LOCAL idle_in_transaction_session_timeout = '60s'`
    const [lock] = await gate`SELECT pg_backend_pid() AS pid FROM conversations
      WHERE id = ${toUuid(chat as ConversationId)} FOR NO KEY UPDATE`
    await app.start(request)
    await pollFor(
      'the selected reply to reach its conversation update',
      async () => {
        const [row] = await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
        AND ${lock.pid} = ANY(pg_blocking_pids(pid))
        AND query ILIKE '%update%conversations%last_message_preview%'`
        return row
      },
      { timeoutMs: 20000 }
    )
    await app.crash()
  } finally {
    await gate`ROLLBACK`
    gate.release()
  }
}

test('a retry keeps the path selected when the timer fired', async ({ page, request, marker }) => {
  await withWorkflows([branchOn(marker, timer, field)], async ([id]) => {
    const chat = await widgetStartConversation(page, marker)
    const run = await parked(chat, id)
    await app.crash()
    await setScopeAttribute(chat, 'receipt_state', 'located')
    expect(await fireWaitJobsNow(run.id)).toBe(1)
    await crashBeforeReply(request, chat)
    expect(await results(chat)).toEqual([])
    // The first worker selected the matching path. Its replacement must
    // finish that plan even though the live field has since changed again.
    await setScopeAttribute(chat, 'receipt_state', 'archived')
    const jobs = await supportDb()`UPDATE job_queue SET locked_until=now()-interval '1 minute'
      WHERE queue='workflow-wait' AND status='running' AND attempts=1
        AND payload->>'runId'=${fromUuid('workflow_run', run.id)} RETURNING id`
    expect(jobs).toHaveLength(1)
    await app.start(request)
    await waitForRun(chat, id, 'done')
    expect(await results(chat)).toEqual([matched])
    expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'done' }])
  })
})

// This crosses two different kinds of wait and a repaired timer. The
// visitor's answer and the original reason for writing are different facts.
test('a collected reply survives a repaired wait alongside the initiating message', async ({
  page,
  marker,
  request,
}) => {
  const key = await createAttributeDefinition({
    key: `e2e_ref_${Date.now().toString(36)}`,
    label: `Reference ${marker}`,
    fieldType: 'text',
  })
  const answer = `REF-${Date.now()}`
  const opening = `I lost my receipt for an annual plan. ${marker}`
  const saved = { field: `conversation.attr.${key}`, op: 'eq', value: answer }
  const initial = { field: 'message.body', op: 'contains', value: 'annual plan' }
  const wf = branchOn(marker, timer, { all: [saved, initial, field] })
  wf.graph.nodes.push(
    {
      id: 'collect',
      type: 'collect_reply',
      attributeKey: key,
      body: doc('What is your reference?'),
    },
    { id: 'check', type: 'condition', condition: { all: [initial, saved] } }
  )
  wf.graph.edges = wf.graph.edges.filter((e) => e.from !== 'scope')
  wf.graph.edges.push(
    { from: 'scope', to: 'collect' },
    { from: 'collect', to: 'check' },
    { from: 'check', to: 'wait' }
  )
  await withWorkflows([wf], async ([id]) => {
    const chat = await widgetStartConversation(page, opening)
    const run = await waitForRun(chat, id, 'waiting')
    expect(run.cursor.waitKind).toBe('input')
    await expect(page.getByText('What is your reference?').first()).toBeVisible({ timeout: 15000 })
    await widgetSend(page, answer)
    const timerJob = await pollFor(
      'the saved answer to pass its gate and start a timer',
      async () => (await waitJobsOf(run.id)).find((job) => job.status === 'pending'),
      { timeoutMs: 18000 }
    )
    await app.crash()
    const [park] = await runsFor(chat, id)
    expect(park.cursor).toMatchObject({ waitKind: 'timer', waitSeq: 2 })
    expect(JSON.stringify(park.cursor)).not.toContain(opening)
    expect(JSON.stringify(park.cursor)).not.toContain(answer)
    const sql = supportDb()
    const removed = await sql`DELETE FROM job_queue
      WHERE queue='workflow-wait' AND dedupe_key=${timerJob.dedupe_key} RETURNING id`
    expect(removed).toHaveLength(1)
    await sql`UPDATE workflow_runs SET cursor = jsonb_set(cursor,'{waitStartedAt}',to_jsonb(now()-interval '2 hours'))
      WHERE id=${run.id}`
    await setScopeAttribute(chat, 'receipt_state', 'located')
    await app.start(request)
    await runSweep(request, 'workflow-sweep')
    await waitForRun(chat, id, 'done')
    expect(await results(chat)).toEqual([matched])
    expect(await runEventKinds(run.id)).toContain('swept_rescheduled')
    expect((await messagesOf(chat)).filter((m) => m.content === answer)).toHaveLength(1)
  })
})
