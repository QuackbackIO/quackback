import type { APIRequestContext, Browser } from '@playwright/test'
import {
  WORKFLOW_TEMPLATES,
  type WorkflowTemplatePayload,
} from '../../../src/components/admin/automation/workflow-templates'
import type { WorkflowDTO } from '../../../src/lib/server/domains/workflows/workflow-management'
import { linkCompany, seedCompany } from '../../product/people-segments'
import {
  attributeOf,
  createAttributeDefinition,
  fireWaitJobsNow,
  conversationRow,
  conversationWithMessage,
  emailConversation,
  messagesOf,
  runEventKinds,
  runsFor,
  waitForDispatch,
  waitForRun,
  waitJobsOf,
} from '../../support/automation'
import { supportDb } from '../../support/db'
import { rawMime, sendRawMime } from '../../support/email-journeys'
import { fakeAi, scriptAssistantOutcome } from '../../support/fake-ai-client'
import { expect, test } from '../../support/fixtures'
import { supportInboxAddress } from '../../support/inbound-email'
import { RecoveryApp } from '../../support/recovery-app'
import {
  assignmentNotices,
  clearAllPresence,
  conversationEvents,
  conversationState,
  createCustomer,
  customerSays,
  type TestCustomer,
} from '../../support/routing'
import {
  conversationTypeId,
  createSlaPolicy,
  DEFAULT_SLA_TARGETS,
  fnOk,
  setStampFields,
  slaEventsFor,
  slaStampOf,
  ticketConversationUuid,
  ticketStatusId,
  uuidOf,
  waitForStamp,
} from '../../support/sla-csat'
import { minutesFromNow, runSweep } from '../../support/sweeps'
import { createVisitor, openWidgetAs, type TestVisitor } from '../../support/visitors'
import { createTeam } from '../../support/teammates'
import { adminWrite } from '../../support/widget-portal'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(() => app.setup())
test.afterEach(() => app.teardown())

interface Outcome {
  team?: string
  priority?: 'high' | 'urgent'
  sla?: boolean
  closed?: boolean
  messages?: string[]
  events?: string[]
  skipped?: boolean
  interrupted?: boolean
  agent?: boolean
  seconds?: number
  tag?: boolean
  ticket?: boolean
  rating?: number
  reopened?: boolean
}

interface Scenario {
  id: string
  acts: Outcome
  other: Outcome
}

const handoff = 'Connecting you to the team'
const welcome = [
  'Hi Visitor! What can we help with today?',
  'Choose the option that fits best:\n[Product question] [Report a bug] [Billing] [Talk to sales]',
]
const prompt = ['block_sent', 'waiting', 'block_engaged']
const emailPrompt = "What's the best email to reach you?"
const reminder = ['Is it working now?', 'Do you still need help? Just reply here.']
const faces = '\n😞 🙁 😐 🙂 😄'
const resolved = [
  'The receipt is in your account.',
  'Conversation ended',
  'Glad that is sorted {code}',
  'How did that go?' + faces,
]

// Each assignment gets its own team. The expected destination names the
// assignment step, independently of the template's branch conditions and edges.
const cases: Scenario[] = [
  { id: 'route-by-channel', acts: { team: 'assign_1' }, other: { team: 'assign_0' } },
  { id: 'route-by-inbound-address', acts: { team: 'assign_0' }, other: { team: 'assign_1' } },
  { id: 'route-by-keywords', acts: { team: 'assign_0' }, other: { team: 'assign_1' } },
  {
    id: 'route-by-issue-type',
    acts: { team: 'assign_bug', priority: 'high', messages: [handoff] },
    other: { team: 'assign_billing', messages: [handoff] },
  },
  {
    id: 'handoff-triage',
    acts: { team: 'error_assign', priority: 'urgent', messages: [handoff] },
    other: { skipped: true, messages: ['A teammate will pick this up {marker}', handoff] },
  },
  {
    id: 'vip-concierge-lane',
    acts: {
      team: 'assign_concierge_team',
      priority: 'high',
      sla: true,
      events: ['block_sent'],
      messages: ["Hi Customer, you've reached our priority line. Thanks for getting in touch."],
    },
    other: { skipped: true },
  },
  {
    id: 'prioritize-by-ai-urgency',
    acts: { priority: 'urgent', sla: true },
    other: { skipped: true },
  },
  {
    id: 'close-the-loop-ticket',
    acts: {
      closed: true,
      ticket: true,
      events: ['block_sent'],
      messages: [
        'Status updated to Resolved',
        'Your ticket is now closed. If you still need help, reply here.',
        'Conversation ended',
      ],
    },
    other: { skipped: true, ticket: true, messages: ['Status updated to Awaiting your reply'] },
  },
  {
    id: 'rescue-approaching-breaches',
    acts: { team: 'assign_escalation', priority: 'urgent', sla: true },
    other: { skipped: true, sla: true, agent: true, messages: ['Here is your receipt.'] },
  },
  {
    id: 'auto-close-idle',
    acts: {
      closed: true,
      agent: true,
      messages: [...reminder, 'Conversation ended'],
      events: ['block_sent', 'waiting'],
      seconds: 172_800,
    },
    other: {
      interrupted: true,
      agent: true,
      messages: reminder,
      events: ['block_sent', 'waiting'],
      seconds: 172_800,
    },
  },
  {
    id: 'post-resolution-follow-up',
    acts: {
      closed: true,
      messages: ['Conversation ended', 'How did we do?' + faces],
      rating: 5,
      events: ['waiting', ...prompt],
      seconds: 120,
    },
    other: {
      closed: true,
      messages: ['Conversation ended'],
      rating: 5,
      events: ['waiting', 'block_skipped'],
      seconds: 120,
    },
  },
  {
    id: 'front-door-triage-bot',
    acts: {
      team: 'assign_bug_team',
      priority: 'high',
      sla: true,
      ticket: true,
      messages: [
        ...welcome,
        'Which area is this about?',
        'Ticket #{ticket} created from this conversation',
        "Thanks, we've logged the details.",
      ],
      events: ['block_sent', ...prompt, ...prompt, 'block_sent'],
    },
    other: {
      team: 'assign_sales_team',
      tag: true,
      messages: [...welcome, emailPrompt, 'Thanks. We’ve received your sales enquiry.'],
      events: ['block_sent', ...prompt, ...prompt, 'block_sent'],
    },
  },
  {
    id: 'after-hours-front-door',
    acts: {
      messages: [
        "Thanks for writing in. The team is away right now. We'll pick this up when we're back.",
        "We're away right now. We'll get back to you as soon as we're back online.",
        emailPrompt,
      ],
      events: ['block_sent', 'block_sent', ...prompt],
    },
    other: { skipped: true },
  },
  {
    id: 'ai-first-support',
    acts: {
      team: 'assign_low_2',
      tag: true,
      rating: 2,
      reopened: true,
      seconds: 600,
      messages: [
        ...resolved,
        'Sorry that didn’t help. We’ll pass this on to the team.',
        'Conversation reopened',
      ],
      events: ['waiting', 'waiting', ...prompt, 'block_sent'],
    },
    other: {
      closed: true,
      rating: 5,
      seconds: 600,
      messages: [...resolved, 'Glad that helped. Thanks for the rating.'],
      events: ['waiting', 'waiting', ...prompt, 'block_sent'],
    },
  },
]

test.beforeAll(() => {
  // No customer starts a date template. workflow-date.db.test.ts runs those two.
  const started = WORKFLOW_TEMPLATES.filter((t) => t.payload.triggerType !== 'date.reached')
  expect(cases.map((t) => t.id).sort()).toEqual(started.map((t) => t.id).sort())
})

function revision({ status, updatedAt }: WorkflowDTO) {
  return { status, updatedAt }
}

async function option(key: string, label: string) {
  const [row] = await supportDb()<{ id: string }[]>`SELECT choice->>'id' AS id
    FROM conversation_attribute_definitions, jsonb_array_elements(options) choice
    WHERE key=${key} AND choice->>'label'=${label}`
  expect(row, key + ' ' + label).toBeDefined()
  return row.id
}

interface TemplateResources {
  teams: Record<string, Awaited<ReturnType<typeof createTeam>>>
  fields: Record<string, string>
  tagId?: string
}

async function publish(
  api: APIRequestContext,
  draft: WorkflowDTO,
  payload: WorkflowTemplatePayload,
  marker: string,
  resources: TemplateResources,
  policyId?: string
) {
  const graph = structuredClone(payload.graph)
  const address = marker + '@help.example'
  for (const node of graph.nodes) {
    if (node.type === 'action') {
      const action = node.action
      if (action.type === 'assign_team') {
        const team = await createTeam(node.id + ' ' + marker.slice(-12))
        resources.teams[node.id] = team
        action.teamId = team.id
      }
      if (action.type === 'add_tag') {
        resources.tagId ??= (
          await fnOk<{ id: string }>(api, 'createConversationTagFn', { name: marker })
        ).id
        action.tagId = resources.tagId
      }
      if (action.type === 'apply_sla') action.policyId = policyId!
    }
    if (node.type === 'collect_data') {
      const options =
        node.fieldType === 'select'
          ? [
              { id: 'opt_search', label: 'Search' },
              { id: 'opt_login', label: 'Login' },
            ]
          : undefined
      node.attributeKey = await createAttributeDefinition({
        key: 'e2e_' + node.fieldType + '_' + marker.slice(-12).replaceAll('-', '_'),
        label: node.id + ' ' + marker.slice(-12),
        fieldType: options ? 'select' : 'text',
        options,
      })
      if (options) node.options = options
      resources.fields[node.id] = node.attributeKey
    }
    if (node.type === 'branch') {
      for (const { key, condition } of node.branches) {
        if (!('field' in condition)) continue
        switch (condition.field) {
          case 'conversation.inbound_address':
            await fnOk(api, 'createInboundRouteFn', { forwardingTarget: address, previous: null })
            condition.value = address
            break
          case 'conversation.attr.issue_type':
            condition.value = await option(
              'issue_type',
              key.startsWith('billing') ? 'Billing' : 'Bug report'
            )
            break
          case 'conversation.attr.assistant_escalation_reason':
            condition.value = 'system_error'
            break
          case 'conversation.attr.sentiment':
            condition.value = await option('sentiment', 'Negative')
            break
        }
      }
    }
    if (node.type === 'condition' && node.id === 'is_urgent' && 'field' in node.condition)
      node.condition.value = await option('urgency', 'Urgent')
  }
  const saved = await fnOk<WorkflowDTO>(api, 'updateWorkflowFn', {
    id: draft.id,
    graph,
    revision: revision(draft),
  })
  await fnOk(api, 'setWorkflowStatusFn', {
    id: draft.id,
    status: 'live',
    revision: revision(saved),
  })
  return {
    ...resources,
    address,
    policyId,
    workflowId: draft.id,
    type: payload.triggerType,
  }
}

function confirmation(marker: string) {
  return 'solved' + marker.slice(-9)
}

async function restartApp(request: APIRequestContext) {
  await app.crash()
  await app.start(request)
}

async function waitForSilence(request: APIRequestContext, api: APIRequestContext, chat: string) {
  await adminWrite(api, 'reply', chat, 'Is it working now?')
  await waitForDispatch(chat, 'message.created', 'succeeded', 'Is it working now?')
  const uuid = uuidOf(chat)
  // The sweep and the worker compare the silence clock with the transcript.
  const quiet = minutesFromNow(-3 * 24 * 60 - 2)
  await supportDb().begin(async (sql) => {
    const aged = await sql`UPDATE conversations SET last_message_at=${quiet}
      WHERE id=${uuid} AND waiting_since IS NULL RETURNING id`
    expect(aged).toHaveLength(1)
    await sql`UPDATE conversation_messages SET created_at=${quiet} WHERE conversation_id=${uuid}`
  })
  await runSweep(request, 'workflow-sweep')
}

type Setup = Awaited<ReturnType<typeof publish>>

interface Journey {
  id: string
  marker: string
  alternate: boolean
  restart: boolean
  expected: Outcome
  request: APIRequestContext
  api: APIRequestContext
  visitor: APIRequestContext
  setup: Setup
}

async function trigger(
  journey: Journey,
  customer: TestCustomer,
  widget: TestVisitor | null,
  pauseDispatch: boolean
) {
  const { id, marker, request, api, visitor, setup, alternate } = journey
  const { teams, address, policyId, type } = setup
  const rescue = id === 'rescue-approaching-breaches'
  if (type === 'assistant.handed_off' || id === 'ai-first-support') {
    await clearAllPresence()
    await fnOk(api, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
    if (id === 'ai-first-support')
      await fakeAi.script({ marker, reply: 'The receipt is in your account.' })
    else if (id === 'handoff-triage' && alternate)
      await scriptAssistantOutcome(marker, 'explicit_request')
    else await fakeAi.script({ marker, status: 400, holdAnswer: id === 'route-by-issue-type' })
  }
  if (id === 'vip-concierge-lane') {
    const plan = alternate ? 'standard' : 'enterprise'
    await linkCompany(uuidOf(customer.principalId), await seedCompany(marker, { attrs: { plan } }))
  }
  let chat: string
  let ticketId: string | undefined
  let keyword: string | undefined
  if (widget) {
    chat = (await widget.send(marker)).conversationId
  } else if (id === 'route-by-inbound-address' && !alternate) {
    const mail = rawMime({
      from: customer.email,
      to: address,
      subject: 'Help',
      text: marker,
      messageId: '<' + customer.email + '>',
    })
    const response = await sendRawMime(request, mail, { envelopeTo: supportInboxAddress() })
    expect(await response.json()).toEqual({ status: 'ingested' })
    chat = await conversationWithMessage(marker)
    expect((await conversationRow(chat)).inbound_address).toBe(address)
  } else if (alternate && (id === 'route-by-channel' || id === 'route-by-inbound-address')) {
    chat = await emailConversation(request, customer.email, marker)
  } else if (id === 'close-the-loop-ticket') {
    const ticket = await fnOk<{ id: string }>(visitor, 'createMyTicketFn', {
      title: 'Question ' + marker,
      description: 'Can you help?',
    })
    ticketId = ticket.id
    chat = conversationTypeId(await ticketConversationUuid(uuidOf(ticketId)))
    await fnOk(api, 'setTicketStatusFn', {
      ticketId,
      statusId: await ticketStatusId(alternate ? 'pending' : 'closed'),
    })
  } else {
    if (id === 'route-by-keywords')
      keyword = (alternate ? 'Login problem ' : 'A billing question ') + marker
    chat = (await customerSays(visitor, keyword ?? marker)).conversationId
    if (id === 'route-by-issue-type') {
      // Classify the issue before the provider failure releases the handoff.
      await fakeAi.waitForHeldAnswer(marker)
      await fnOk(api, 'setConversationAttributeValueFn', {
        conversationId: chat,
        key: 'issue_type',
        value: await option('issue_type', alternate ? 'Billing' : 'Bug report'),
      })
      await fakeAi.releaseAnswer(marker)
    }
    if (id === 'prioritize-by-ai-urgency')
      await fnOk(api, 'setConversationAttributeValueFn', {
        conversationId: chat,
        key: 'urgency',
        value: await option('urgency', alternate ? 'Normal' : 'Urgent'),
      })
  }
  if (rescue) {
    await waitForStamp(uuidOf(chat), 'first response deadline', (s) => s.policyId === policyId)
    await setStampFields('conversations', uuidOf(chat), {
      firstResponseDueAt: minutesFromNow(14).toISOString(),
    })
    await runSweep(request, 'workflow-sweep')
  }
  if (id === 'post-resolution-follow-up') {
    await waitForDispatch(chat, 'message.created', 'succeeded', marker)
    await fnOk(api, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
  }
  if (id === 'auto-close-idle') await waitForSilence(request, api, chat)
  let pending: string | undefined
  if (pauseDispatch) {
    pending = await waitForDispatch(ticketId ?? chat, type, 'pending', keyword)
    if (rescue && alternate) {
      await adminWrite(api, 'reply', chat, 'Here is your receipt.')
      await waitForStamp(uuidOf(chat), 'first reply settled', (s) => Boolean(s.firstResponseAt))
    }
    await restartApp(request)
  }
  const finished = await waitForDispatch(ticketId ?? chat, type, 'succeeded', keyword)
  if (pending) expect(finished).toBe(pending)
  if (id === 'route-by-keywords' && alternate) {
    // A keyword in a follow-up must not steal a chat from its existing team.
    expect((await conversationState(chat)).assignedTeam).toBe(teams.assign_1.id)
    const reply = 'Is this related to billing?'
    await customerSays(visitor, reply, chat)
    await waitForDispatch(chat, 'message.created', 'succeeded', reply)
  }

  return { chat, subject: ticketId ?? chat, keyword, jobId: finished }
}

async function answerWidget(browser: Browser, widget: TestVisitor, chat: string, journey: Journey) {
  const {
    id,
    alternate,
    setup: { fields },
    marker,
  } = journey
  const menu = id === 'front-door-triage-bot'
  const bug = menu && !alternate
  const page = await openWidgetAs(browser, widget, marker, chat)
  if (menu) {
    for (const name of ['Product question', 'Report a bug', 'Billing', 'Talk to sales'])
      await expect(page.getByRole('button', { name, exact: true })).toHaveCount(1)
    const choice = bug ? 'Report a bug' : 'Talk to sales'
    await page.getByRole('button', { name: choice, exact: true }).click()
    await waitForDispatch(chat, 'message.created', 'succeeded', choice)
  }
  const email = marker + '@example.test'
  if (bug) {
    await page.getByRole('combobox').last().click()
    await page.getByRole('option', { name: 'Search' }).click()
  } else {
    await expect(page.getByText(emailPrompt)).toBeVisible()
    await page.locator('input:visible').last().fill(email)
  }
  await page.getByRole('button', { name: 'Submit' }).click()
  await waitForDispatch(chat, 'message.created', 'succeeded', bug ? 'Search' : email)
  const key = bug ? 'collect_bug_area' : menu ? 'collect_sales_email' : 'collect_email'
  expect(await attributeOf(chat, fields[key])).toMatchObject({
    src: 'customer',
    v: bug ? 'opt_search' : email,
  })
}

async function answerSurvey(
  visitor: APIRequestContext,
  chat: string,
  workflowId: string,
  rating: number
) {
  const run = await waitForRun(chat, workflowId, ['waiting', 'done', 'interrupted'])
  expect(run.cursor).toMatchObject({ waitKind: 'input', blockKind: 'csat' })
  const content = rating === 5 ? '😄' : '🙁'
  await fnOk(visitor, 'sendConversationMessageFn', {
    conversationId: chat,
    content,
    blockReply: { kind: 'csat', inReplyToMessageId: run.cursor.blockMessageId, rating },
  })
  await waitForDispatch(chat, 'message.created', 'succeeded', content)
  await waitForDispatch(chat, 'conversation.csat_submitted')
}

async function finishTimer(chat: string, journey: Journey) {
  const { id, request, visitor, marker, restart, alternate, expected } = journey
  const { workflowId } = journey.setup
  if (id === 'ai-first-support') {
    await expect
      .poll(async () => (await messagesOf(chat)).map((m) => m.content), { timeout: 20000 })
      .toContain('The receipt is in your account.')
    expect((await waitForRun(chat, workflowId, 'waiting')).cursor.waitKind).toBe('assistant')
    const code = confirmation(marker)
    await scriptAssistantOutcome(code, 'resolved')
    await customerSays(visitor, 'That solved it. Thanks. ' + code, chat)
    await waitForDispatch(chat, 'conversation.status_changed')
    await expect
      .poll(async () => (await messagesOf(chat)).map((m) => m.content), { timeout: 20000 })
      .toContain('Glad that is sorted ' + code)
  }
  const run = await waitForRun(chat, workflowId, ['waiting', 'done', 'interrupted'])
  expect(run.cursor).toMatchObject({ waitKind: 'timer', waitSeconds: expected.seconds })
  const jobs = await waitJobsOf(run.id)
  expect(jobs).toMatchObject([{ queue: 'workflow-wait', status: 'pending' }])
  if (restart) await restartApp(request)
  const rated = alternate && id === 'post-resolution-follow-up'
  if (rated) {
    await fnOk(visitor, 'submitCsatFn', { conversationId: chat, rating: 5 })
    await waitForDispatch(chat, 'conversation.csat_submitted')
  }
  if (alternate && id === 'auto-close-idle') {
    const reply = 'I still need help.'
    await customerSays(visitor, reply, chat)
    await waitForDispatch(chat, 'message.created', 'succeeded', reply)
    expect((await runsFor(chat, workflowId))[0].state).toBe('interrupted')
  }
  expect(await fireWaitJobsNow(run.id)).toBe(1)
  await expect
    .poll(() => waitJobsOf(run.id), { timeout: 20000 })
    .toMatchObject([
      { queue: 'workflow-wait', dedupe_key: jobs[0].dedupe_key, status: 'succeeded' },
    ])
  if (expected.rating && !rated) await answerSurvey(visitor, chat, workflowId, expected.rating)
}

async function checkResult(chat: string, journey: Journey, agentId: string) {
  const { setup, expected, marker } = journey
  const { teams, tagId, policyId, workflowId } = setup
  const team = expected.team ? teams[expected.team] : null
  if (expected.team) expect(team).toBeDefined()
  const runs = await runsFor(chat, workflowId)
  expect
    .soft(runs.map((r) => r.state))
    .toEqual(expected.skipped ? [] : [expected.interrupted ? 'interrupted' : 'done'])
  if (runs.length) {
    expect
      .soft(await runEventKinds(runs[0].id))
      .toEqual([
        'started',
        ...(expected.events ?? []),
        ...(expected.interrupted ? [] : ['completed']),
      ])
    expect
      .soft(await waitJobsOf(runs[0].id))
      .toMatchObject(expected.seconds ? [{ queue: 'workflow-wait', status: 'succeeded' }] : [])
  }
  expect.soft(await conversationState(chat)).toMatchObject({
    assignedTeam: team?.id ?? null,
    assignedAgent: expected.agent ? agentId : null,
    status: expected.closed ? 'closed' : 'open',
  })
  const notices = await assignmentNotices(chat)
  expect
    .soft(notices.map((n) => n.content))
    .toEqual(team ? ['Conversation assigned to the ' + team.name + ' team'] : [])
  expect.soft(await conversationRow(chat)).toMatchObject({
    priority: expected.priority ?? 'none',
    csat_rating: expected.rating ?? null,
  })
  expect
    .soft(await conversationEvents(chat, 'conversation.priority_changed'))
    .toHaveLength(expected.priority ? 1 : 0)
  const changes = await conversationEvents(chat, 'conversation.status_changed')
  expect
    .soft(changes.map((e) => e.payload.newStatus))
    .toEqual(expected.reopened ? ['closed', 'open'] : expected.closed ? ['closed'] : [])
  const uuid = uuidOf(chat)
  expect.soft((await slaStampOf(uuid))?.policyId).toBe(expected.sla ? policyId : undefined)
  expect
    .soft((await slaEventsFor({ conversationUuid: uuid }, 'applied')).map((e) => e.policy_id))
    .toEqual(expected.sla ? [uuidOf(policyId!)] : [])
  const tags =
    await supportDb()`SELECT conversation_tag_id FROM conversation_tag_assignments WHERE conversation_id=${uuid}`
  expect.soft(tags.map((t) => t.conversation_tag_id)).toEqual(expected.tag ? [uuidOf(tagId!)] : [])
  const tickets = await supportDb()`SELECT t.number, t.type FROM tickets t
    JOIN ticket_conversations tc ON tc.ticket_id=t.id WHERE tc.conversation_id=${uuid}`
  expect.soft(tickets.map((t) => t.type)).toEqual(expected.ticket ? ['customer'] : [])
  expect
    .soft(await conversationEvents(chat, 'conversation.csat_submitted'))
    .toHaveLength(expected.rating ? 1 : 0)
  const publicReplies = (await messagesOf(chat)).filter(
    (m) => !m.is_internal && m.sender_type !== 'visitor'
  )
  expect
    .soft(publicReplies.map((m) => m.content))
    .toEqual(
      expected.messages?.map((m) =>
        m
          .replace('{marker}', marker)
          .replace('{code}', confirmation(marker))
          .replace('{ticket}', String(tickets[0]?.number))
      ) ?? []
    )
}

for (const scenario of cases) {
  const { id, acts, other } = scenario
  const { payload } = WORKFLOW_TEMPLATES.find((t) => t.id === id)!
  for (const mode of ['acts', 'leaves others alone', 'survives a restart']) {
    test(id + ' ' + mode, async ({ request, playwright, newTeammate, marker, browser }) => {
      const restart = mode === 'survives a restart'
      const alternate = mode === 'leaves others alone'
      const expected = alternate ? other : acts
      const ai = payload.triggerType === 'assistant.handed_off' || id === 'ai-first-support'
      const rescue = id === 'rescue-approaching-breaches'
      const menu = id === 'front-door-triage-bot'
      const away = id === 'after-hours-front-door'
      const widget =
        menu || away
          ? await createVisitor(playwright, menu ? { email: marker + '@example.test' } : {})
          : null
      // Crash on a saved wait when possible. Otherwise hold the trigger in the queue.
      const pauseDispatch = (restart && !expected.seconds && !widget) || (rescue && alternate)
      await app.start(request, { pauseDispatch })
      const admin = await newTeammate({ roleKey: 'admin' })
      const api = await admin.api(playwright)
      const customer = await createCustomer(marker)
      const visitor = await customer.api(playwright)
      const draft = await fnOk<WorkflowDTO>(api, 'createWorkflowFn', payload)
      const needsPolicy =
        rescue ||
        payload.graph.nodes.some((n) => n.type === 'action' && n.action.type === 'apply_sla')
      const policy = needsPolicy
        ? await createSlaPolicy(api, { name: marker, ...DEFAULT_SLA_TARGETS })
        : null
      const previousHours = away
        ? await fnOk(api, 'fetchOfficeHoursFn', undefined, { method: 'GET' })
        : null
      const previousDefault = rescue
        ? await fnOk<{ policyId: string | null }>(api, 'fetchDefaultSlaPolicyFn', undefined, {
            method: 'GET',
          })
        : null
      const resources: TemplateResources = { teams: {}, fields: {} }
      try {
        if (rescue) await fnOk(api, 'updateDefaultSlaPolicyFn', { policyId: policy!.id })
        if (away) {
          // Keep the open window away from midnight, even on a late UTC run.
          const now = new Date()
          const late = now.getUTCHours() >= 18
          const day = now.getUTCDay()
          await fnOk(api, 'updateOfficeHoursFn', {
            enabled: true,
            timezone: late ? 'Etc/GMT+10' : 'UTC',
            intervals: alternate ? [{ day, start: '00:00', end: '23:59' }] : [],
            holidays: [],
          })
        }
        const setup = await publish(api, draft, payload, marker, resources, policy?.id)
        const journey = { id, marker, request, api, visitor, setup, alternate, restart, expected }
        const event = await trigger(journey, customer, widget, pauseDispatch)
        const { chat } = event
        if (widget && !expected.skipped) {
          const run = await waitForRun(chat, draft.id, ['waiting', 'done', 'interrupted'])
          expect(run.cursor.blockKind).toBe(menu ? 'buttons' : 'collect')
          if (restart) await restartApp(request)
          await answerWidget(browser, widget, chat, journey)
        }
        if (expected.seconds) await finishTimer(chat, journey)
        if (restart && !pauseDispatch) {
          expect(await waitForDispatch(event.subject, setup.type, 'succeeded', event.keyword)).toBe(
            event.jobId
          )
        }
        await checkResult(chat, journey, admin.principalId)
      } finally {
        await fnOk(api, 'deleteWorkflowFn', { id: draft.id })
        if (id === 'route-by-inbound-address')
          await fnOk(api, 'clearInboundForwardingFn', { address: marker + '@help.example' })
        if (previousHours) await fnOk(api, 'updateOfficeHoursFn', previousHours)
        if (previousDefault) await fnOk(api, 'updateDefaultSlaPolicyFn', previousDefault)
        if (resources.tagId) await fnOk(api, 'deleteConversationTagFn', { id: resources.tagId })
        for (const team of Object.values(resources.teams))
          await supportDb()`UPDATE teams SET deleted_at=now() WHERE id=${uuidOf(team.id)}`
        for (const key of Object.values(resources.fields))
          await supportDb()`UPDATE conversation_attribute_definitions SET archived_at=now() WHERE key=${key}`
        if (policy) await fnOk(api, 'archiveSlaPolicyFn', { id: policy.id })
        if (ai) await fakeAi.clear(marker)
        if (id === 'ai-first-support') await fakeAi.clear(confirmation(marker))
        await widget?.dispose()
        await visitor.dispose()
        await api.dispose()
      }
    })
  }
}
