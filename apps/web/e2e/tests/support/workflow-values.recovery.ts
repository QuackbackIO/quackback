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
import { crashDuringReply } from '../../support/reply-commit'
import { RecoveryApp } from '../../support/recovery-app'
import { fnOk } from '../../support/sla-csat'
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

// Let the inbox edit reach the chat row before releasing the saved visitor answer.
async function saveChoiceFirst<T>(
  chat: string,
  edit: () => Promise<T>,
  releaseVisitor: () => Promise<unknown>
): Promise<T> {
  const db = supportDb()
  const { pending } = await db.begin(async (tx) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout='65s'`
    const [lock] = await tx`SELECT pg_backend_pid() AS pid FROM conversations
      WHERE id=${toUuid(chat as ConversationId)} FOR NO KEY UPDATE`
    const writers = (count: number) =>
      pollFor(
        count + ' attribute writers behind the conversation lock',
        async () => {
          // A second writer may queue behind the first one.
          const rows = await db`WITH RECURSIVE waiting(pid) AS (
            SELECT ${lock.pid}::integer UNION
            SELECT a.pid FROM pg_stat_activity a
            JOIN waiting w ON w.pid = ANY(pg_blocking_pids(a.pid))
            WHERE a.datname=current_database() AND a.wait_event_type='Lock'
              AND (ltrim(a.query) ILIKE 'update%conversations%set%custom_attributes%'
                OR ltrim(a.query) ILIKE 'select%custom_attributes%from%conversations%for %update%')
          ) SELECT pid FROM waiting WHERE pid<>${lock.pid}`
          return rows.length === count ? rows : null
        },
        { timeoutMs: 24000 }
      )
    const pending = edit().then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error })
    )
    const [teammate] = await writers(1)
    await releaseVisitor()
    const both = await writers(2)
    expect(both.map((row) => row.pid)).toContain(teammate.pid)
    return { pending }
  })
  const result = await pending
  if (!result.ok) throw result.error
  return result.value
}

for (const type of ['collect_data', 'collect_reply'] as const) {
  for (const edit of ['while saving', 'before resume'] as const)
    test(`${type} respects a teammate receipt (${edit})`, async ({
      page,
      marker,
      playwright,
      request,
      newTeammate,
    }) => {
      test.setTimeout(128000)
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
        const teammate = await newTeammate({ roleKey: 'admin' })
        const inbox = await teammate.api(playwright)
        try {
          await app.crash()
          await app.start(request, { pauseDispatch: true })
          if (type === 'collect_data') {
            await page.locator('input:visible').last().fill(answer)
            await page.getByRole('button', { name: 'Submit' }).click()
          } else {
            await widgetSend(page, answer)
          }

          const sql = supportDb()
          const job = await pollFor('pending answer dispatch', async () => {
            const [job] = await sql`SELECT id FROM job_queue WHERE queue='workflow-dispatch'
          AND status='pending' AND payload#>>'{event,type}'='message.created'
          AND payload#>>'{event,data,message,conversationId}'=${chat}
          AND payload#>>'{event,data,isFirstMessage}' IS DISTINCT FROM 'true'
          AND payload#>>'{event,data,message,senderType}'='visitor'
          AND payload#>>'{event,data,message,content}'=${answer}`
            return job
          })
          const held =
            await sql`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE id=${job.id} AND status='pending' RETURNING job_id`
          expect(held).toHaveLength(1)
          await app.crash()
          await app.start(request)
          const release = async () => {
            const current =
              await sql`UPDATE job_queue SET run_at=now() WHERE id=${job.id} AND status='pending' RETURNING job_id`
            expect(current).toHaveLength(1)
          }
          const selected = 'SUPPORT-' + Date.now()
          const save = () =>
            fnOk<{ customAttributes: Record<string, { src: string; v: string }> }>(
              inbox,
              'setConversationAttributeValueFn',
              { conversationId: chat, key, value: selected }
            )
          const saved =
            edit === 'while saving' ? await saveChoiceFirst(chat, save, release) : await save()
          expect(saved.customAttributes[key]).toMatchObject({ src: 'teammate', v: selected })
          if (edit === 'before resume') await release()
          await expect
            .poll(
              async () => (await sql`SELECT status FROM job_queue WHERE id=${job.id}`)[0]?.status,
              { timeout: 30000 }
            )
            .toBe('succeeded')
          const run = (await runsFor(chat, id))[0]
          const value = await attributeOf(chat, key)
          const sent = await results(chat)
          const history = await runEventKinds(run.id)
          expect.soft(value).toMatchObject({ v: selected, src: 'teammate' })
          expect.soft(run.state).toBe('done')
          expect
            .soft(history)
            .toEqual([
              'started',
              'block_sent',
              'waiting',
              'block_engaged',
              'block_sent',
              'completed',
            ])
          expect(sent).toEqual([fallback])
        } finally {
          await inbox.dispose()
        }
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
      WHERE id = ${toUuid(chat as ConversationId)} FOR SHARE`
    await app.start(request)
    const writer = await pollFor(
      'the selected reply to lock the chat',
      async () => {
        const [row] = await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
        AND ${lock.pid} = ANY(pg_blocking_pids(pid))
        AND query ILIKE '%select%last_message_preview%from%conversations%for no key update%'`
        return row
      },
      { timeoutMs: 20000 }
    )
    await crashDuringReply(app, gate, toUuid(chat as ConversationId), writer.pid)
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
