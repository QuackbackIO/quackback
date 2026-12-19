/** A widget send emits two independent opening events. Let the worker
 * choose the workflow before starting a second, unprompted AI turn. */
import {
  conversationRow,
  doc,
  markerChain,
  messagesOf,
  runsFor,
  waitForRun,
  widgetSend,
  widgetStartConversation,
  withWorkflows,
  type Graph,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi } from '../../support/fake-ai-client'
import { expect, test } from '../../support/fixtures'
import { patchSettings } from '../../support/isolated-settings'
import { RecoveryApp } from '../../support/recovery-app'

const app = new RecoveryApp({ manualWorkflowSweep: true })
const ordinary = 'Go to Billing and choose Invoices.'
const instructed = 'In Finance, select Bulk export and choose a month.'
const question = (marker: string) => 'Where do I download my invoices? Ref ' + marker
const instructions = (marker: string) => 'Use the Finance export procedure for ' + marker

test.beforeEach(async ({ marker }) => {
  await app.setup()
  await patchSettings({
    widget_config: { 'messenger.assistant.enabled': true, 'messenger.assistant.respond': true },
  })
  // Only the answering request with the workflow instruction gets this answer.
  await fakeAi.script({ marker: question(marker), reply: ordinary, delayMs: 250 })
  await fakeAi.script({ marker: instructions(marker), reply: instructed, delayMs: 900 })
})
test.afterEach(async ({ marker }) => {
  await app.teardown()
  await fakeAi.clear(question(marker))
  await fakeAi.clear(instructions(marker))
})

function routing(marker: string): WorkflowSpec {
  return {
    name: marker + ' routing',
    class: 'background',
    triggerType: 'message.created',
    live: true,
    graph: markerChain(marker, [
      { id: 'priority', type: 'action', action: { type: 'set_priority', priority: 'high' } },
    ]),
  }
}

function opening(marker: string, menu: boolean): WorkflowSpec {
  const graph: Graph = {
    nodes: [
      { id: 'trigger', type: 'trigger' },
      menu
        ? {
            id: 'first',
            type: 'reply_buttons',
            body: doc('How can we help?'),
            allowTyping: false,
            options: [
              { key: 'billing', label: 'Billing' },
              { key: 'sales', label: 'Sales' },
            ],
          }
        : { id: 'first', type: 'let_assistant_answer', instructions: instructions(marker) },
      { id: 'billing', type: 'message', body: doc('Billing support') },
      { id: 'other', type: 'message', body: doc('A teammate can help.') },
    ],
    edges: [
      { from: 'trigger', to: 'first' },
      { from: 'first', to: 'billing', ...(menu ? { branch: 'billing' } : {}) },
      { from: 'first', to: 'other', branch: menu ? 'sales' : 'escalated' },
    ],
  }
  return {
    name: marker + ' opening',
    class: 'customer_facing',
    triggerType: 'conversation.created',
    triggerSettings: { channels: ['messenger'] },
    graph,
    live: true,
  }
}

async function answers(chat: string) {
  const messages = await messagesOf(chat)
  return messages.filter((m) => m.sender_type === 'agent' && !m.is_internal).map((m) => m.content)
}

async function answeringRequests(marker: string) {
  const requests = await fakeAi.requests({ contains: question(marker), endpoint: 'chat' })
  // Classification also sees the question, but cannot call assistant tools.
  return requests
    .filter((r) => {
      const tools = (r.body as { tools?: unknown }).tools
      return r.stream && Array.isArray(tools) && tools.length
    })
    .map((r) => (r.text.includes(instructions(marker)) ? 'workflow' : 'automatic'))
}

async function dispatched(chat: string, count: number) {
  await pollFor(
    'visitor events to finish',
    async () => {
      const [row] = await supportDb()`SELECT count(*)::int AS n FROM job_queue
      WHERE queue='workflow-dispatch' AND status='succeeded'
        AND payload#>>'{event,data,conversation,id}'=${chat}
        AND (payload#>>'{event,type}'='conversation.created'
          OR payload#>>'{event,data,message,senderType}'='visitor')`
      return row.n >= count ? true : null
    },
    { timeoutMs: 20000 }
  )
}

test('the explicit AI step answers once with its instructions and routing still runs', async ({
  page,
  marker,
  request,
}) => {
  await app.start(request)
  await withWorkflows([opening(marker, false), routing(marker)], async ([id, background]) => {
    const chat = await widgetStartConversation(page, question(marker))
    await dispatched(chat, 2)
    expect((await waitForRun(chat, id, 'waiting')).cursor.waitKind).toBe('assistant')
    expect(await runsFor(chat, background)).toMatchObject([{ state: 'done' }])
    expect((await conversationRow(chat)).priority).toBe('high')
    await expect.poll(() => answers(chat), { timeout: 15000 }).toContain(instructed)
    await expect(page.getByText(instructed, { exact: true })).toBeVisible()
    expect.soft(await answers(chat)).toEqual([instructed])
    expect(await answeringRequests(marker)).toEqual(['workflow'])

    // This is a new turn. An assistant wait must not silence the conversation.
    await widgetSend(page, 'Can you also explain the usual billing steps?')
    await dispatched(chat, 3)
    await expect.poll(() => answers(chat), { timeout: 15000 }).toEqual([instructed, ordinary])
    expect(await answeringRequests(marker)).toEqual(['workflow', 'automatic'])
  })
})

for (const first of ['conversation.created', 'message.created'] as const) {
  test(
    'a menu owns the opening and the answer across restart with ' + first + ' first',
    async ({ page, marker, request }) => {
      await app.start(request, { pauseDispatch: true })
      await withWorkflows([opening(marker, true), routing(marker)], async ([id]) => {
        const sql = supportDb()
        const chat = await widgetStartConversation(page, question(marker))
        const jobs = await pollFor('both events to queue', async () => {
          const rows = await sql`SELECT job_id, payload#>>'{event,type}' AS type FROM job_queue
          WHERE queue='workflow-dispatch' AND status='pending'
            AND payload#>>'{event,data,conversation,id}'=${chat}
            AND (payload#>>'{event,type}'='conversation.created' OR payload#>>'{event,data,isFirstMessage}'='true')`
          return rows.length === 2 ? rows : null
        })
        const last = jobs.find((j) => j.type !== first)!
        await sql`UPDATE job_queue SET run_at=now()+interval '1 hour' WHERE job_id=${last.job_id}`
        await app.crash()
        await app.start(request)
        await dispatched(chat, 1)
        // In the reversed order a second visitor message can arrive while
        // the opening workflow is still pending. It may still show a menu.
        const rapid = first === 'message.created'
        if (rapid) {
          await widgetSend(page, 'These are for the whole team.')
          await dispatched(chat, 2)
        }
        await sql`UPDATE job_queue SET run_at=now() WHERE job_id=${last.job_id}`
        const events = rapid ? 3 : 2
        await dispatched(chat, events)
        expect((await waitForRun(chat, id, 'waiting')).cursor.waitKind).toBe('input')
        expect.soft(await answeringRequests(marker)).toEqual([])
        await page.getByRole('button', { name: 'Billing', exact: true }).click()
        await dispatched(chat, events + 1)
        await waitForRun(chat, id, 'done')
        expect(await answers(chat)).toEqual([
          'How can we help?\n[Billing] [Sales]',
          'Billing support',
        ])
        expect(await answeringRequests(marker)).toEqual([])

        await widgetSend(page, 'And where do I download them?')
        await dispatched(chat, events + 2)
        await expect
          .poll(async () => (await answers(chat)).at(-1), { timeout: 15000 })
          .toBe(ordinary)
        expect(await answeringRequests(marker)).toEqual(['automatic'])
      })
    }
  )
}

for (const mode of ['without workflows', 'with background routing', 'with an email-only menu']) {
  test('ordinary AI stays available ' + mode, async ({ page, marker, request }) => {
    await app.start(request)
    const emailOnly = opening(marker, true)
    emailOnly.triggerSettings = { channels: ['email'] }
    const rules =
      mode === 'without workflows'
        ? []
        : [mode === 'with background routing' ? routing(marker) : emailOnly]
    await withWorkflows(rules, async () => {
      const chat = await widgetStartConversation(page, question(marker))
      if (rules.length) await dispatched(chat, 2)
      await expect.poll(() => answers(chat), { timeout: 15000 }).toEqual([ordinary])
      expect(await answeringRequests(marker)).toEqual(['automatic'])
    })
  })
}
