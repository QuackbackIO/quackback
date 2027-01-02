import type { APIRequestContext, Page } from '@playwright/test'
import { toUuid, type ConversationId, type PrincipalId, type TeamId } from '@quackback/ids'
import { addToSegment, createSegment } from '../../product/feedback-portal-access'
import {
  attrChain,
  attributeOf,
  closeInInbox,
  conversationRow,
  createAttributeDefinition,
  doc,
  fireWaitJobsNow,
  markerChain,
  messagesOf,
  openInboxThread,
  replyInInbox,
  runEventKinds,
  runsFor,
  setScopeAttribute,
  setWorkflowStatus,
  waitForRun,
  waitJobsOf,
  widgetSend,
  widgetStartConversation,
  withWorkflows,
  type Graph,
  type GraphNode,
  type WorkflowSpec,
} from '../../support/automation'
import { supportDb } from '../../support/db'
import { fakeAi } from '../../support/fake-ai-client'
import { expect, test } from '../../support/fixtures'
import {
  detailsPanel,
  seedTag,
  sendFromComposer,
  setComposerMode,
  tagConversation,
  threadMessages,
} from '../../support/inbox'
import { patchSettings } from '../../support/isolated-settings'
import { RecoveryApp } from '../../support/recovery-app'
import { systemNotices } from '../../support/routing'
import { fnOk } from '../../support/sla-csat'
import { runSweep } from '../../support/sweeps'
import { createTeam } from '../../support/teammates'
import { statusId } from '../../support/tickets'
import { widgetTab } from '../../support/widget-portal'
import { waitForHydration } from '../../utils/helpers'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(() => app.setup())
test.afterEach(() => app.teardown())

function reply(id: string, text: string) {
  return { id, type: 'message', body: doc(text) }
}

async function transcript(chat: string) {
  return (await messagesOf(chat)).filter((m) => !m.is_internal).map((m) => m.content)
}

async function dispatched(chat: string, event: string, count = 1, sender?: string) {
  await expect
    .poll(
      async () => {
        const jobs = await supportDb()`SELECT status FROM job_queue WHERE queue='workflow-dispatch'
      AND payload#>>'{event,type}'=${event}
      AND coalesce(payload#>>'{event,data,conversation,id}', payload#>>'{event,data,conversationId}',
        payload#>>'{event,data,message,conversationId}')=${chat}
      AND (${sender ?? null}::text IS NULL OR payload#>>'{event,data,message,senderType}'=${sender ?? null})`
        return jobs.map((job) => job.status)
      },
      { timeout: 20000, message: event + ' dispatch for ' + chat }
    )
    .toEqual(Array.from({ length: count }, () => 'succeeded'))
}

function action(id: string, value: Record<string, unknown>) {
  return { id, type: 'action', action: value }
}

function branch(id: string, condition: Record<string, unknown>) {
  return {
    id,
    type: 'branch',
    branches: [
      { key: 'yes', condition },
      { key: 'other', condition: {}, otherwise: true },
    ],
  }
}

function messageRule(
  marker: string,
  sortOrder: number,
  steps: GraphNode[],
  kind: WorkflowSpec['class'] = 'background'
): WorkflowSpec {
  return {
    name: kind + ' ' + marker + ' ' + sortOrder,
    class: kind,
    sortOrder,
    triggerType: 'message.created',
    live: true,
    graph: markerChain(marker, steps),
  }
}

async function notes(chat: string) {
  return (await messagesOf(chat))
    .filter((m) => m.is_internal && m.sender_type !== 'system')
    .map((m) => m.content)
}

function customerWorkflow(name: string, graph: Graph): WorkflowSpec {
  return { name, class: 'customer_facing', triggerType: 'message.created', live: true, graph }
}

test(
  'a warm worker picks up the first message after the first workflow goes live',
  { tag: '@core' },
  async ({ page, marker, request }) => {
    await app.start(request)
    const sql = supportDb()
    const opening = 'I need a copy of my order ' + marker
    const followUp = 'Can I get a receipt? ' + marker
    const answer = 'Your receipt is in your order history.'
    const draft: WorkflowSpec = {
      name: marker,
      class: 'customer_facing',
      triggerType: 'message.created',
      graph: markerChain(marker, [reply('receipt', answer)]),
    }
    await withWorkflows([draft], async ([id]) => {
      expect(
        await sql`SELECT id FROM workflows WHERE deleted_at IS NULL AND
      (status='live' OR (status='paused' AND EXISTS (SELECT 1 FROM workflow_runs
      WHERE workflow_id=workflows.id AND state IN ('running','waiting'))))`
      ).toHaveLength(0)
      const started = Date.now()
      const chat = await widgetStartConversation(page, opening)
      await expect
        .poll(
          async () => sql`SELECT j.status FROM events e JOIN job_queue j
      ON j.queue='event-dispatch' AND j.payload->>'eventId'=e.event_id
      WHERE e.type='message.created' AND e.payload#>>'{conversation,id}'=${chat}`,
          { timeout: 15000 }
        )
        .toEqual([{ status: 'succeeded' }])
      expect(await runsFor(chat)).toEqual([])
      expect(
        await sql`SELECT id FROM job_queue WHERE queue='events' AND payload->>'hookType'='workflow'
        AND payload#>>'{event,type}'='message.created' AND payload#>>'{event,data,conversation,id}'=${chat}`
      ).toHaveLength(0)

      // Publish in a separate process so the worker keeps its own 30-second cache.
      setWorkflowStatus(id, 'live')
      await widgetSend(page, followUp)
      await dispatched(chat, 'message.created', 1, 'visitor')
      expect(Date.now() - started).toBeLessThan(30000)
      await expect(page.getByText(answer, { exact: true })).toBeVisible({ timeout: 15000 })
      expect(await runsFor(chat, id)).toMatchObject([{ state: 'done' }])
      expect(await transcript(chat)).toEqual([opening, followUp, answer])
    })
  }
)

const menu = 'What do you need help with?'
const question = 'Which plan are you on?'
const choices = menu + '\n[Add seats] [Other]'
const plans = [
  { name: 'Basic', answer: 'Invite one person at a time from Members.', priority: 'low' },
  { name: 'Team', answer: 'Use Bulk invite in your team settings.', priority: 'medium' },
  { name: 'Business', answer: 'Sync your directory to add seats.', priority: 'high' },
]

type SeatRoute = (typeof plans)[number] & {
  team: Awaited<ReturnType<typeof createTeam>>
  tag: Awaited<ReturnType<typeof seedTag>>
  instructions: string
  confirmation: string
}

function seatRequests(marker: string, key: string, routes: SeatRoute[]): WorkflowSpec {
  const field = 'conversation.attr.' + key
  const graph = markerChain(
    marker,
    [
      {
        id: 'menu',
        type: 'reply_buttons',
        body: doc(menu),
        allowTyping: true,
        options: [
          { key: 'seats', label: 'Add seats' },
          { key: 'other', label: 'Other' },
        ],
      },
      reply('other', 'Tell us more about your question.'),
      {
        id: 'plan',
        type: 'collect_data',
        body: doc(question),
        fieldType: 'text',
        required: true,
        attributeKey: key,
      },
      branch('basic', { field, op: 'eq', value: 'Basic' }),
      branch('directory', { field, op: 'eq', value: 'Business' }),
    ],
    [
      { from: 'menu', branch: 'other', to: 'other' },
      { from: 'menu', branch: 'seats', to: 'plan' },
      { from: 'plan', to: 'basic' },
      { from: 'basic', branch: 'yes', to: 'Basic' },
      { from: 'basic', branch: 'other', to: 'directory' },
      { from: 'directory', branch: 'yes', to: 'Business' },
      { from: 'directory', branch: 'other', to: 'Team' },
    ]
  )
  for (const route of routes) {
    const id = route.name
    const steps: GraphNode[] = [
      { id, type: 'let_assistant_answer', instructions: route.instructions },
      { id: id + 'Wait', type: 'wait', seconds: 3600 },
      action(id + 'Team', { type: 'assign_team', teamId: route.team.id }),
      action(id + 'Tag', { type: 'add_tag', tagId: route.tag.id }),
      action(id + 'Priority', { type: 'set_priority', priority: route.priority }),
      reply(id + 'Reply', route.confirmation),
      action(id + 'Close', { type: 'close' }),
    ]
    graph.nodes.push(...steps)
    for (let i = 1; i < steps.length; i++) {
      graph.edges.push({
        from: steps[i - 1].id,
        to: steps[i].id,
        ...(i === 1 ? { branch: 'escalated' } : {}),
      })
    }
  }
  return customerWorkflow(marker, graph)
}

async function withSeatRequests(
  marker: string,
  body: (id: string, key: string, routes: SeatRoute[]) => Promise<void>
) {
  const sql = supportDb()
  const key = await createAttributeDefinition({
    key: 'plan_' + Date.now().toString(36),
    label: 'Plan ' + marker,
    fieldType: 'text',
  })
  const routes: SeatRoute[] = []
  try {
    for (const plan of plans) {
      const team = await createTeam(marker, plan.name + ' ' + marker.slice(-12))
      const tag = await seedTag(plan.name + ' ' + marker)
      const instructions = 'Explain seat access for ' + plan.name + ' ' + marker
      routes.push({
        ...plan,
        team,
        tag,
        instructions,
        confirmation: 'We logged your ' + plan.name + ' seat request.',
      })
      await fakeAi.script({ marker: instructions, reply: plan.answer })
    }
    await withWorkflows([seatRequests(marker, key, routes)], ([id]) => body(id, key, routes))
  } finally {
    for (const route of routes) {
      await fakeAi.clear(route.instructions)
      await sql`UPDATE teams SET deleted_at=now() WHERE id=${toUuid(route.team.id as TeamId)}`
      await sql`DELETE FROM conversation_tags WHERE id=${route.tag.uuid}`
    }
    await sql`DELETE FROM conversation_attribute_definitions WHERE key=${key}`
  }
}

async function startAssistant(request: APIRequestContext, pauseAssistantTurns = false) {
  await patchSettings({
    widget_config: { 'messenger.assistant.enabled': true, 'messenger.assistant.respond': true },
  })
  await app.start(request, { pauseAssistantTurns })
}

async function enterPlan(page: Page, route: SeatRoute, opening: string, id: string, key: string) {
  const chat = await widgetStartConversation(page, opening)
  await page.getByRole('button', { name: 'Add seats', exact: true }).click()
  await expect(page.getByText(question, { exact: true })).toBeVisible({ timeout: 15000 })
  await page.locator('input:visible').last().fill(route.name)
  await page.getByRole('button', { name: 'Submit' }).click()
  await dispatched(chat, 'message.created', 3, 'visitor')
  expect(await attributeOf(chat, key)).toMatchObject({ v: route.name, src: 'customer' })
  const run = await waitForRun(chat, id, 'waiting', 10000)
  expect(run.cursor).toMatchObject({ waitKind: 'assistant', waitSeq: 3 })
  return { page, route, chat, run, opening }
}

type SeatRequest = Awaited<ReturnType<typeof enterPlan>>

async function waitForFollowUp(request: APIRequestContext, customers: SeatRequest[]) {
  for (const { page, route, chat } of customers) {
    await expect(page.getByText(route.answer, { exact: true })).toBeVisible({ timeout: 20000 })
    await dispatched(chat, 'message.created', 3, 'agent')
  }
  // No further questions. Expire just these assistant waits to take the follow-up paths.
  for (const { run } of customers) {
    const expired =
      await supportDb()`UPDATE workflow_runs SET cursor=jsonb_set(cursor,'{expiresAt}',to_jsonb(now()-interval '1 minute'))
      WHERE id=${run.id} AND state='waiting' AND cursor->>'waitKind'='assistant' RETURNING id`
    expect(expired).toHaveLength(1)
  }
  await runSweep(request, 'workflow-sweep')
  for (const { chat, run, route } of customers) {
    expect(await runsFor(chat)).toMatchObject([
      {
        id: run.id,
        state: 'waiting',
        cursor: { waitKind: 'timer', waitSeq: 4, resumeNodeId: route.name + 'Team' },
      },
    ])
    expect(await waitJobsOf(run.id)).toMatchObject([{ status: 'pending' }])
    expect(await tagsOf(chat)).toEqual([])
    expect(await conversationRow(chat)).toMatchObject({
      status: 'open',
      priority: 'none',
      assigned_team_id: null,
    })
  }
}

function tagsOf(chat: string) {
  return supportDb()`SELECT conversation_tag_id FROM conversation_tag_assignments
    WHERE conversation_id=${toUuid(chat as ConversationId)}`
}

async function checkFollowUp({ page, route, chat, run, opening }: SeatRequest) {
  await expect
    .poll(() => waitJobsOf(run.id), { timeout: 20000 })
    .toMatchObject([{ status: 'succeeded' }])
  await dispatched(chat, 'conversation.status_changed')
  await dispatched(chat, 'message.created', 4, 'agent')
  await expect(page.getByText(route.confirmation, { exact: true })).toBeVisible({ timeout: 15000 })
  expect(await transcript(chat)).toEqual([
    opening,
    choices,
    'Add seats',
    question,
    route.name,
    route.answer,
    route.confirmation,
    'Conversation ended',
  ])
  await expect(page.getByRole('status').filter({ hasText: 'Conversation ended' })).toBeVisible({
    timeout: 15000,
  })
  expect(await conversationRow(chat)).toMatchObject({
    status: 'closed',
    priority: route.priority,
    assigned_team_id: toUuid(route.team.id as TeamId),
  })
  const tags = await tagsOf(chat)
  expect(tags).toEqual([{ conversation_tag_id: route.tag.uuid }])
  expect(await systemNotices(chat)).toMatchObject([
    {
      kind: 'team_assigned',
      isInternal: true,
      content: 'Conversation assigned to the ' + route.team.name + ' team',
    },
    {
      kind: 'priority_changed',
      isInternal: true,
      content: expect.stringContaining('changed the priority to ' + route.priority),
    },
    { kind: 'chat_ended', isInternal: false },
  ])
  expect(await runsFor(chat)).toMatchObject([{ id: run.id, state: 'done' }])
  expect(await runEventKinds(run.id)).toEqual([
    'started',
    'block_sent',
    'waiting',
    'block_engaged',
    'block_sent',
    'waiting',
    'block_engaged',
    'waiting',
    'swept_assistant_expired',
    'waiting',
    'block_sent',
    'completed',
  ])
}

test(
  'three customers take separate paths through nested plan checks at the same time',
  { tag: '@core' },
  async ({ browser, request, marker, newTeammate }) => {
    await startAssistant(request)
    await withSeatRequests(marker, async (id, key, routes) => {
      const customers = await Promise.all(
        routes.map(async (route, i) =>
          enterPlan(
            await browser.newPage(),
            route,
            'I need more seats ' + i + ' ' + marker,
            id,
            key
          )
        )
      )
      await waitForFollowUp(request, customers)
      for (const { run } of customers) expect(await fireWaitJobsNow(run.id)).toBe(1)
      await Promise.all(customers.map(checkFollowUp))

      const admin = await (await newTeammate({ roleKey: 'admin' })).newPage(browser)
      await admin.setViewportSize({ width: 1920, height: 1080 })
      for (const { chat, route } of customers) {
        await openInboxThread(admin, chat)
        await expect(threadMessages(admin, route.confirmation)).toBeVisible()
        await expect(
          threadMessages(admin, 'Conversation assigned to the ' + route.team.name + ' team')
        ).toBeVisible()
        await expect(
          threadMessages(admin, 'changed the priority to ' + route.priority)
        ).toBeVisible()
        await expect(
          detailsPanel(admin).getByRole('button', { name: 'Remove ' + route.tag.name })
        ).toBeVisible()
      }
    })
  }
)

test(
  'a number entered in the widget selects the matching seat limit',
  { tag: '@core' },
  async ({ page, marker, request }) => {
    await app.start(request)
    const key = await createAttributeDefinition({
      key: 'seats_' + Date.now().toString(36),
      label: 'Seats ' + marker,
      fieldType: 'number',
    })
    const prompt = 'How many seats do you need?'
    const answer = 'You qualify for the group rate.'
    const graph = markerChain(
      marker,
      [
        {
          id: 'count',
          type: 'collect_data',
          body: doc(prompt),
          fieldType: 'number',
          required: true,
          attributeKey: key,
        },
        branch('rate', { field: 'conversation.attr.' + key, op: 'gte', value: 10 }),
        reply('group', answer),
        reply('single', 'You qualify for the standard rate.'),
      ],
      [
        { from: 'count', to: 'rate' },
        { from: 'rate', branch: 'yes', to: 'group' },
        { from: 'rate', branch: 'other', to: 'single' },
      ]
    )
    try {
      await withWorkflows([customerWorkflow(marker, graph)], async ([id]) => {
        const chat = await widgetStartConversation(page, marker)
        await expect(page.getByText(prompt, { exact: true })).toBeVisible({ timeout: 15000 })
        await page.getByRole('spinbutton').fill('10')
        await page.getByRole('button', { name: 'Submit' }).click()
        await dispatched(chat, 'message.created', 2, 'visitor')
        const [run] = await runsFor(chat, id)
        expect({
          state: run.state,
          events: await runEventKinds(run.id),
          seats: await attributeOf(chat, key),
          transcript: await transcript(chat),
        }).toMatchObject({
          state: 'done',
          events: ['started', 'block_sent', 'waiting', 'block_engaged', 'block_sent', 'completed'],
          seats: { v: 10, src: 'customer' },
          transcript: [marker, prompt, '10', answer],
        })
        await expect(page.getByText(answer, { exact: true })).toBeVisible()
      })
    } finally {
      await supportDb()`DELETE FROM conversation_attribute_definitions WHERE key=${key}`
    }
  }
)

test(
  'a field the team filled or archived while the customer answers does not stop the workflow',
  { tag: '@core' },
  async ({ page, marker, request }) => {
    await app.start(request)
    const stamp = Date.now().toString(36)
    const options = [
      { id: 'opt_pro', label: 'Pro' },
      { id: 'opt_free', label: 'Free' },
    ]
    const field = (name: string, fieldType: 'text' | 'date' | 'select') =>
      createAttributeDefinition({
        key: name + '_' + stamp,
        label: name + ' ' + marker,
        fieldType,
        ...(fieldType === 'select' ? { options } : {}),
      })
    const company = await field('company', 'text')
    const renewal = await field('renewal', 'date')
    const plan = await field('plan', 'select')
    const ask = (id: string, body: string, fieldType: string, attributeKey: string) => ({
      id,
      type: 'collect_data',
      body: doc(body),
      fieldType,
      attributeKey,
      required: true,
      ...(fieldType === 'select' ? { options } : {}),
    })
    const graph = markerChain(marker, [
      ask('company', 'Which company?', 'text', company),
      ask('renewal', 'When do you renew?', 'date', renewal),
      ask('plan', 'Which plan?', 'select', plan),
      reply('thanks', 'Thanks, we have everything.'),
    ])
    try {
      await withWorkflows([customerWorkflow(marker, graph)], async ([id]) => {
        const chat = await widgetStartConversation(page, marker)
        const submit = page.getByRole('button', { name: 'Submit' }).last()

        await expect(page.getByText('Which company?', { exact: true })).toBeVisible()
        await page.locator('input:visible').last().fill('Acme')
        await submit.click()

        await expect(page.getByText('When do you renew?', { exact: true })).toBeVisible()
        // The field is archived while the customer is answering it.
        await supportDb()`UPDATE conversation_attribute_definitions SET archived_at = now()
          WHERE key = ${renewal}`
        await page.locator('input[type=date]:visible').fill('2027-03-01')
        await submit.click()

        // A teammate fills the last field while the customer is choosing.
        await expect(page.getByText('Which plan?', { exact: true })).toBeVisible()
        await setScopeAttribute(chat, plan, 'opt_pro')
        await page.getByRole('combobox').last().click()
        await page.getByRole('option', { name: 'Free' }).click()
        await submit.click()

        await expect(page.getByText('Thanks, we have everything.', { exact: true })).toBeVisible({
          timeout: 15000,
        })
        await dispatched(chat, 'message.created', 4, 'visitor')
        const [run] = await runsFor(chat, id)
        expect({
          state: run.state,
          company: await attributeOf(chat, company),
          renewal: await attributeOf(chat, renewal),
          plan: await attributeOf(chat, plan),
          transcript: await transcript(chat),
        }).toMatchObject({
          state: 'done',
          company: { v: 'Acme', src: 'customer' },
          renewal: undefined,
          plan: { v: 'opt_pro', src: 'teammate' },
          transcript: [
            marker,
            'Which company?',
            'Acme',
            'When do you renew?',
            '2027-03-01',
            'Which plan?',
            'Free',
            'Thanks, we have everything.',
          ],
        })
      })
    } finally {
      await supportDb()`DELETE FROM conversation_attribute_definitions
        WHERE key IN (${company}, ${renewal}, ${plan})`
    }
  }
)

test(
  'publishing changes during a wait only changes the next customer’s follow-up',
  { tag: '@core' },
  async ({ page, browser, newTeammate, request, marker }) => {
    await startAssistant(request)
    await withSeatRequests(marker, async (id, key, routes) => {
      const original = routes[1]
      const first = await enterPlan(page, original, 'First order ' + marker, id, key)
      await waitForFollowUp(request, [first])

      const admin = await (await newTeammate({ roleKey: 'admin' })).newPage(browser)
      await admin.goto('/admin/settings/workflows/' + id)
      await waitForHydration(admin.getByRole('textbox', { name: 'Workflow name' }))
      const graph = admin.getByRole('textbox', { name: 'Workflow graph JSON' })
      if (!(await graph.isVisible())) {
        await admin.getByRole('button', { name: 'Workflow options' }).click()
        await admin.getByRole('menuitem', { name: 'Workflow graph JSON' }).click()
      }
      await expect(graph).toHaveValue(/We logged your Team seat request/)
      const revised = {
        ...original,
        priority: 'urgent',
        confirmation: 'We expedited your Team seat request.',
      }
      const changed = routes.map((route) => (route === original ? revised : route))
      await graph.fill(JSON.stringify(seatRequests(marker, key, changed).graph))
      const publish = { name: 'Publish changes', exact: true }
      await admin.getByRole('button', publish).click()
      await admin.getByRole('alertdialog').getByRole('button', publish).click()
      await expect(admin.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
      expect(
        await supportDb()`SELECT id FROM workflow_versions WHERE workflow_id=${first.run.workflow_id}`
      ).toHaveLength(2)

      const second = await enterPlan(
        await browser.newPage(),
        revised,
        'Second order ' + marker,
        id,
        key
      )
      await waitForFollowUp(request, [second])
      for (const customer of [second, first]) {
        expect(await fireWaitJobsNow(customer.run.id)).toBe(1)
        await checkFollowUp(customer)
      }
    })
  }
)

async function reopenThread(page: Page, preview: string) {
  await page.goto('/widget')
  await widgetTab(page, 'Messages').click()
  await page.getByText(preview).first().click()
}

test(
  'a crash at the queued AI step and another at the timer deliver each message once',
  { tag: '@nightly' },
  async ({ page, request, marker }) => {
    await startAssistant(request, true)
    await withSeatRequests(marker, async (id, key, routes) => {
      const customer = await enterPlan(page, routes[2], 'More seats ' + marker, id, key)
      const { chat, route, run } = customer
      const turn =
        () => supportDb()`SELECT status FROM job_queue WHERE queue='workflow-assistant-turn'
      AND payload->>'conversationId'=${chat} AND dedupe_key LIKE 'assistant-turn:step:%'`
      expect(await turn()).toEqual([{ status: 'pending' }])
      expect(await transcript(chat)).toEqual([
        customer.opening,
        choices,
        'Add seats',
        question,
        route.name,
      ])
      await app.crash()
      await app.start(request)
      await expect.poll(turn, { timeout: 20000 }).toEqual([{ status: 'succeeded' }])
      await reopenThread(page, route.answer)
      await waitForFollowUp(request, [customer])
      await app.crash()
      expect(await fireWaitJobsNow(run.id)).toBe(1)
      await app.start(request)
      await dispatched(chat, 'conversation.status_changed')
      await reopenThread(page, route.confirmation)
      await checkFollowUp(customer)
      await expect(page.getByText(route.answer, { exact: true })).toBeVisible()
    })
  }
)

test(
  'free text interrupts the menu while a returning customer can still choose',
  { tag: '@core' },
  async ({ browser, page, request, marker }) => {
    await app.start(request)
    await withSeatRequests(marker, async (id) => {
      const leaving = await browser.newPage()
      const opening = 'Question about plans ' + marker
      const away = await widgetStartConversation(leaving, opening)
      await expect(leaving.getByRole('button', { name: 'Other', exact: true })).toBeVisible({
        timeout: 15000,
      })
      const original = await waitForRun(away, id, 'waiting')
      const storageState = await leaving.context().storageState()
      await leaving.context().close()

      const here = await widgetStartConversation(page, 'Question about seats ' + marker)
      const button = page.getByRole('button', { name: 'Add seats', exact: true })
      await expect(button).toBeVisible({ timeout: 15000 })
      const typed = 'I need help with a different account.'
      await widgetSend(page, typed)
      await dispatched(here, 'message.created', 2, 'visitor')
      await expect(button).toBeDisabled()
      await expect(page.getByRole('button', { name: 'Other', exact: true })).toBeDisabled()
      expect(await runsFor(here, id)).toMatchObject([{ state: 'interrupted' }])

      const returned = await browser.newPage({ storageState })
      await reopenThread(returned, menu)
      await returned.getByRole('button', { name: 'Other', exact: true }).click()
      await dispatched(away, 'message.created', 2, 'visitor')
      const answer = 'Tell us more about your question.'
      await expect(returned.getByText(answer, { exact: true })).toBeVisible()
      expect(await runsFor(away)).toMatchObject([{ id: original.id, state: 'done' }])
      expect(await transcript(away)).toEqual([opening, choices, 'Other', answer])
      expect(await transcript(here)).toEqual(['Question about seats ' + marker, choices, typed])
      await expect(page.getByText(question)).toHaveCount(0)
      await expect(page.getByText(answer)).toHaveCount(0)
    })
  }
)

test(
  'a teammate taking over during the timer prevents all follow-up actions',
  { tag: '@core' },
  async ({ page, browser, newTeammate, request, marker }) => {
    await startAssistant(request)
    await withSeatRequests(marker, async (id, key, routes) => {
      const customer = await enterPlan(page, routes[0], 'Add my colleague ' + marker, id, key)
      const { chat, run, route } = customer
      await waitForFollowUp(request, [customer])
      const teammate = await newTeammate({ roleKey: 'admin' })
      const admin = await teammate.newPage(browser)
      const text = 'I can handle the invitations from here.'
      await replyInInbox(admin, chat, text)
      await dispatched(chat, 'message.created', 4, 'agent')
      await expect(page.getByText(text, { exact: true })).toBeVisible()
      expect(await runsFor(chat)).toMatchObject([{ id: run.id, state: 'interrupted' }])
      expect(await fireWaitJobsNow(run.id)).toBe(1)
      await expect
        .poll(() => waitJobsOf(run.id), { timeout: 15000 })
        .toMatchObject([{ status: 'succeeded' }])
      expect(await transcript(chat)).toEqual([
        customer.opening,
        choices,
        'Add seats',
        question,
        route.name,
        route.answer,
        text,
      ])
      expect(await conversationRow(chat)).toMatchObject({
        status: 'open',
        assigned_team_id: null,
        assigned_agent_principal_id: toUuid(teammate.principalId as PrincipalId),
        priority: 'none',
      })
      expect(await tagsOf(chat)).toEqual([])
      expect(await runsFor(chat)).toMatchObject([{ id: run.id, state: 'interrupted' }])
      await expect(page.getByText(route.confirmation)).toHaveCount(0)
      await expect(admin.getByRole('button', { name: 'Close', exact: true }).first()).toBeVisible()
    })
  }
)

test(
  'the first matching reply and team win alongside a skipped ticket action',
  { tag: '@core' },
  async ({ page, request, browser, newTeammate, marker }) => {
    await app.start(request)
    const primary = await createTeam(marker, 'Renewals ' + marker.slice(-12))
    const fallback = await createTeam(marker, 'Accounts ' + marker.slice(-12))
    const opening = 'Renewal question ' + marker
    const followUp = 'I have a new address ' + marker
    const answer = 'Your renewal is due in March.'
    const confirmation = 'We can update your address before renewal.'
    const review = 'Review the annual renewal.'
    const address = 'Check the address on file.'
    const assign = (teamId: string) => action('assign', { type: 'assign_team', teamId })
    const note = (body: string) => action('note', { type: 'add_note', body })
    try {
      // Create the lower priority rules first so creation order cannot decide either winner.
      const rules = [
        messageRule(opening, 20, [reply('other', 'Please check your account.')], 'customer_facing'),
        messageRule(opening, 10, [reply('renew', answer)], 'customer_facing'),
        messageRule(opening, 30, [assign(fallback.id), note(address)]),
        messageRule(opening, 5, [
          action('ticket', { type: 'set_ticket_status', statusId: await statusId('Resolved') }),
          note('Check the ticket.'),
        ]),
        messageRule(opening, 10, [assign(primary.id), note(review)]),
        messageRule(opening, 40, [action('rush', { type: 'set_priority', priority: 'high' })]),
        messageRule(followUp, 1, [reply('address', confirmation)], 'customer_facing'),
      ]
      await withWorkflows(rules, async ([other, winner, lower, ticket, higher, rush, later]) => {
        const chat = await widgetStartConversation(page, opening)
        await dispatched(chat, 'message.created', 1, 'visitor')
        await dispatched(chat, 'message.created', 1, 'agent')
        await expect(page.getByText(answer, { exact: true })).toBeVisible()
        expect(await runsFor(chat, other)).toEqual([])
        expect(await runsFor(chat, later)).toEqual([])
        expect((await conversationRow(chat)).priority).toBe('high')
        const [ticketRun] = await runsFor(chat, ticket)
        expect(ticketRun.state).toBe('done')
        expect(await runEventKinds(ticketRun.id)).toEqual([
          'started',
          'ticket_skipped:no_ticket',
          'completed',
        ])
        const [skipped] = await runsFor(chat, lower)
        expect(await runEventKinds(skipped.id)).toEqual([
          'started',
          'assignment_skipped:priority:' + higher,
          'completed',
        ])
        expect(await transcript(chat)).toEqual([opening, answer])
        expect((await notes(chat)).sort()).toEqual([address, 'Check the ticket.', review].sort())
        await widgetSend(page, followUp)
        await dispatched(chat, 'message.created', 2, 'visitor')
        await dispatched(chat, 'message.created', 2, 'agent')
        await expect(page.getByText(confirmation, { exact: true })).toBeVisible()
        expect(await transcript(chat)).toEqual([opening, answer, followUp, confirmation])
        expect((await notes(chat)).sort()).toEqual([address, 'Check the ticket.', review].sort())
        expect(await runsFor(chat)).toHaveLength(6)
        for (const id of [winner, lower, higher, rush, later])
          expect(await runsFor(chat, id)).toMatchObject([{ state: 'done' }])
        expect((await conversationRow(chat)).assigned_team_id).toBe(toUuid(primary.id as TeamId))
        const notices = await systemNotices(chat)
        expect(notices.map((n) => n.kind).sort()).toEqual(['priority_changed', 'team_assigned'])
        expect(notices.find((n) => n.kind === 'team_assigned')?.content).toBe(
          'Conversation assigned to the ' + primary.name + ' team'
        )
        const admin = await (await newTeammate({ roleKey: 'admin' })).newPage(browser)
        await openInboxThread(admin, chat)
        for (const text of [review, address]) {
          await expect(threadMessages(admin, text)).toBeVisible()
          await expect(page.getByText(text)).toHaveCount(0)
        }
      })
    } finally {
      await supportDb()`UPDATE teams SET deleted_at=now() WHERE id IN (${toUuid(primary.id as TeamId)},${toUuid(fallback.id as TeamId)})`
    }
  }
)

test(
  'collecting a reference starts an attribute rule and only teammate notes start the next rules',
  { tag: '@core' },
  async ({ page, browser, newTeammate, request, marker }) => {
    await app.start(request)
    const key = await createAttributeDefinition({
      key: 'order_' + Date.now().toString(36),
      label: 'Order ' + marker,
      fieldType: 'text',
    })
    const order = 'REF-' + marker.slice(-9)
    const prompt = 'What is your order reference?'
    const receipt = 'We have your reference.'
    const check = 'Check the shipping address for ' + order
    const confirm = 'Confirm the shipping date for ' + order
    const note = (body: string) => action('note', { type: 'add_note', body })
    const intake = messageRule(
      marker,
      1,
      [
        { id: 'collect', type: 'collect_reply', attributeKey: key, body: doc(prompt) },
        reply('receipt', receipt),
      ],
      'customer_facing'
    )
    const onChange: WorkflowSpec = {
      name: 'Shipping ' + marker,
      class: 'background',
      triggerType: 'conversation.attribute_changed',
      live: true,
      graph: attrChain(key, order, [note(check)]),
    }
    // Each note would start the other rule if automated notes counted as human ones.
    const onNote = (text: string, next: string): WorkflowSpec => ({
      name: text,
      class: 'background',
      triggerType: 'message.note_created',
      live: true,
      graph: markerChain(text, [note(next)]),
    })
    try {
      await withWorkflows(
        [intake, onChange, onNote(check, confirm), onNote(confirm, check)],
        async ([ask, changed, checked, confirmed]) => {
          const chat = await widgetStartConversation(page, marker)
          await expect(page.getByText(prompt, { exact: true })).toBeVisible({ timeout: 15000 })
          await widgetSend(page, order)
          await dispatched(chat, 'message.created', 2, 'visitor')
          await dispatched(chat, 'conversation.attribute_changed')
          await dispatched(chat, 'message.note_created')
          expect(await attributeOf(chat, key)).toMatchObject({ v: order, src: 'customer' })
          await expect(page.getByText(receipt, { exact: true })).toBeVisible()
          expect(await notes(chat)).toEqual([check])
          expect(await runsFor(chat)).toHaveLength(2)
          const admin = await (await newTeammate({ roleKey: 'admin' })).newPage(browser)
          await openInboxThread(admin, chat)
          await expect(threadMessages(admin, check)).toBeVisible()
          await setComposerMode(admin, 'note')
          await sendFromComposer(admin, check, 'note')
          await dispatched(chat, 'message.note_created', 3)
          await expect(threadMessages(admin, confirm)).toBeVisible()
          expect(await runsFor(chat, confirmed)).toEqual([])
          await sendFromComposer(admin, confirm, 'note')
          await dispatched(chat, 'message.note_created', 5)
          expect(await notes(chat)).toEqual([check, check, confirm, confirm, check])
          for (const id of [ask, changed, checked, confirmed])
            expect(await runsFor(chat, id)).toMatchObject([{ state: 'done' }])
          await expect(threadMessages(admin, check)).toHaveCount(3)
          await expect(threadMessages(admin, confirm)).toHaveCount(2)
          expect(await transcript(chat)).toEqual([marker, prompt, order, receipt])
          await expect(page.getByText(check)).toHaveCount(0)
          await expect(page.getByText(confirm)).toHaveCount(0)
        }
      )
    } finally {
      await supportDb()`DELETE FROM conversation_attribute_definitions WHERE key=${key}`
    }
  }
)

test(
  'a five-star rating after an AI answer starts the resolution rule exactly once',
  { tag: '@core' },
  async ({ page, browser, newTeammate, request, marker }) => {
    await startAssistant(request)
    const opening = 'Where do I find my invoice? ' + marker
    const instructions = 'Explain invoice downloads for ' + marker
    const answer = 'Choose Download in the Invoices tab.'
    const note = 'Invoice instructions confirmed helpful.'
    const respond = messageRule(
      marker,
      1,
      [{ id: 'answer', type: 'let_assistant_answer', instructions }],
      'customer_facing'
    )
    const resolved: WorkflowSpec = {
      name: 'Confirmed ' + marker,
      class: 'background',
      triggerType: 'assistant.resolved',
      live: true,
      triggerSettings: { audience: { field: 'csat.rating', op: 'eq', value: 5 } },
      graph: attrChain('invoice', marker, [action('note', { type: 'add_note', body: note })]),
    }
    await fakeAi.script({ marker: instructions, reply: answer })
    try {
      await withWorkflows([respond, resolved], async ([first, second]) => {
        const chat = await widgetStartConversation(page, opening)
        await expect(page.getByText(answer, { exact: true })).toBeVisible({ timeout: 20000 })
        const involvement = () =>
          supportDb()`SELECT status FROM assistant_involvements WHERE conversation_id=${toUuid(chat as ConversationId)} AND last_assistant_answer_at IS NOT NULL`
        await expect.poll(involvement).toEqual([{ status: 'active' }])
        const admin = await (await newTeammate({ roleKey: 'admin' })).newPage(browser)
        await setScopeAttribute(chat, 'invoice', marker)
        await closeInInbox(admin, chat)
        await dispatched(chat, 'conversation.status_changed')
        expect(await runsFor(chat, first)).toMatchObject([{ state: 'done' }])
        expect(await involvement()).toEqual([{ status: 'active' }])
        expect(await runsFor(chat, second)).toEqual([])
        await page.getByRole('button', { name: 'Great', exact: true }).click()
        await expect(page.getByText('Thanks! Anything we could improve?')).toBeVisible()
        await dispatched(chat, 'conversation.csat_submitted')
        await dispatched(chat, 'assistant.resolved')
        expect(await involvement()).toEqual([{ status: 'resolved_confirmed' }])
        expect(await runsFor(chat, second)).toMatchObject([{ state: 'done' }])
        expect(await notes(chat)).toEqual([note])
        await expect(
          threadMessages(admin, 'The customer rated this conversation Great (5 out of 5)')
        ).toBeVisible()
        await expect(threadMessages(admin, note)).toBeVisible()
        await expect(page.getByText(note)).toHaveCount(0)
        expect(await transcript(chat)).toEqual([opening, answer, 'Conversation ended'])
        expect(await conversationRow(chat)).toMatchObject({ status: 'closed', csat_rating: 5 })
      })
    } finally {
      await fakeAi.clear(instructions)
    }
  }
)

test(
  'segment, tag, country and seat count each select the right reply for two customers',
  { tag: '@core' },
  async ({ browser, marker, request, newTeammate }) => {
    await app.start(request)
    const admin = await (await newTeammate({ roleKey: 'admin' })).newPage(browser)
    const sql = supportDb()
    const key = await createAttributeDefinition({
      key: 'seats_' + Date.now().toString(36),
      label: 'Seats ' + marker,
      fieldType: 'number',
    })
    const beta = await createSegment(marker)
    const renewal = await seedTag(marker)
    const rules = [
      {
        field: 'person.segments',
        op: 'includes_any',
        value: [beta.id],
        yes: 'You have early access.',
        no: 'You have standard access.',
      },
      {
        field: 'conversation.tags',
        op: 'includes_any',
        value: [renewal.id],
        yes: 'We can renew your plan.',
        no: 'We can start a new plan.',
      },
      {
        field: 'person.country',
        op: 'eq',
        value: 'GB',
        yes: 'Prices are in pounds.',
        no: 'Prices are in euros.',
      },
      {
        field: 'conversation.attr.' + key,
        op: 'gte',
        value: 10,
        yes: 'The group rate applies.',
        no: 'The standard rate applies.',
      },
    ]
    const graph = markerChain(marker, [])
    let previous = ['scope']
    for (const [index, { field, op, value, yes, no }] of rules.entries()) {
      const id = 'rule' + index
      graph.nodes.push(
        branch(id, { field, op, value }),
        reply(id + 'Yes', yes),
        reply(id + 'No', no)
      )
      for (const from of previous) graph.edges.push({ from, to: id })
      graph.edges.push(
        { from: id, branch: 'yes', to: id + 'Yes' },
        { from: id, branch: 'other', to: id + 'No' }
      )
      previous = [id + 'Yes', id + 'No']
    }
    try {
      await withWorkflows([customerWorkflow(marker, graph)], async ([id]) => {
        for (const [country, seats, expected] of [
          [
            'GB',
            9,
            [
              'You have early access.',
              'We can start a new plan.',
              'Prices are in pounds.',
              'The standard rate applies.',
            ],
          ],
          [
            'IE',
            10,
            [
              'You have standard access.',
              'We can renew your plan.',
              'Prices are in euros.',
              'The group rate applies.',
            ],
          ],
        ] as const) {
          const page = await browser.newPage()
          const opening = 'Looking at plans ' + country + ' ' + marker.slice(-12)
          const chat = await widgetStartConversation(page, opening)
          await dispatched(chat, 'message.created', 1, 'visitor')
          const uuid = toUuid(chat as ConversationId)
          const [person] =
            await sql`UPDATE "user" u SET country=${country} FROM principal p, conversations c
          WHERE c.id=${uuid} AND p.id=c.visitor_principal_id AND u.id=p.user_id RETURNING p.id`
          if (country === 'GB') await addToSegment(beta, person.id)
          else await tagConversation(uuid, renewal.uuid)
          await fnOk(admin.request, 'setConversationAttributeValueFn', {
            conversationId: chat,
            key,
            value: seats,
          })
          await dispatched(chat, 'conversation.attribute_changed')
          const question = 'What are my options? ' + country + ' ' + marker
          await widgetSend(page, question)
          await dispatched(chat, 'message.created', 2, 'visitor')
          expect(await transcript(chat)).toEqual([opening, question, ...expected])
          for (const answer of expected)
            await expect(page.getByText(answer, { exact: true })).toBeVisible()
          expect(await runsFor(chat, id)).toMatchObject([{ state: 'done' }])
        }
      })
    } finally {
      await sql`DELETE FROM segments WHERE id=${beta.uuid}`
      await sql`DELETE FROM conversation_tags WHERE id=${renewal.uuid}`
      await sql`DELETE FROM conversation_attribute_definitions WHERE key=${key}`
    }
  }
)
