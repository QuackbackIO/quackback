import { createId } from '@quackback/ids'
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationAttributeDefinitions,
  conversationMessages,
  conversationOutboundEmails,
  conversationParticipants,
  conversations,
  eq,
  events,
  principal,
  notificationPreferences,
  settings,
  user,
  workflowRuns,
  workflows,
} from '@/lib/server/db'
import { hydrateEvent } from '@/lib/server/events/outbox'
import { toLegacyEvent } from '@/lib/server/events/to-legacy-event'
import { ingestParsedEmail } from '../../conversation/conversation.email-inbound.service'
import { parseRawEmail } from '../../conversation/conversation.email-inbound'
import { notifyWorkflowMessages } from '../../conversation/conversation.notify'
import { invalidateSettingsCache } from '../../settings/settings.helpers'
import { maybeSendColdInboundAck } from '../../conversation/conversation.auto-ack'
import { dispatchWorkflowsForEvent } from '../event-trigger'
import { runWorkflow, recoverConversationRun } from '../workflow.engine'
import * as checkpoints from '../workflow-checkpoint'
import { claimedDispatch } from './dispatch-fixture'
import { makeConditionContext } from './workflow-test-utils'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: async () => ({ enabled: false, timezone: 'UTC', intervals: [] }),
}))
vi.mock('../../settings/settings.workflows', () => ({
  getWorkflowAbandonedAutoCloseSettings: async () => ({ enabled: false }),
}))
vi.mock('../../settings/settings.assistant', () => ({
  getAssistantRuntimeConfig: async () => ({ config: { identity: { name: 'Helper' } } }),
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationMessage: vi.fn(),
  publishConversationUpdate: vi.fn(),
}))
vi.mock('@/lib/server/events/hook-context', () => ({
  buildHookContext: async () => ({ workspaceName: 'Help', portalBaseUrl: 'https://help.test' }),
}))
vi.mock('@/lib/server/utils/rate-bucket', () => ({ incrementBucket: async () => ({ count: 1 }) }))
vi.mock('../../settings/settings.email-auto-ack', async (original) => ({
  ...(await original<typeof import('../../settings/settings.email-auto-ack')>()),
  getEmailAutoAck: async () => ({ enabled: true }),
}))
const presence = vi.hoisted(() => ({ online: false }))
vi.mock('@/lib/server/realtime/presence', () => ({
  isPrincipalOnline: async () => presence.online,
  readAvailableAgentIds: async () => null,
}))
interface Mail {
  to: string
  text: string
  html: string
  purpose: string | null
  messageId: string
  replyTo: string
}
const transport = vi.hoisted(() => ({ hold: undefined as Promise<void> | undefined }))
const mail = vi.hoisted(() => [] as Mail[])
vi.mock('@quackback/email', async (original) => {
  const actual = await original<typeof import('@quackback/email')>()
  const { previewEmail } = await import('@quackback/email/preview')
  const capture =
    <T extends { to: string; messageId?: string; replyTo?: string }>(
      send: (opts: T) => Promise<unknown>
    ) =>
    async (opts: T) => {
      const rendered = await previewEmail(() => send(opts))
      mail.push({ ...rendered, to: opts.to, messageId: opts.messageId!, replyTo: opts.replyTo! })
      if (transport.hold) await transport.hold
      return { sent: true }
    }
  return {
    ...actual,
    sendConversationMessageEmail: capture(actual.sendConversationMessageEmail),
    sendConversationAutoAckEmail: capture(actual.sendConversationAutoAckEmail),
  }
})

const fixture = await createDbTestFixture()
beforeEach(async () => {
  await fixture.begin()
  mail.length = 0
  transport.hold = undefined
  presence.online = false
  vi.stubEnv('BASE_URL', 'https://help.test')
  vi.stubEnv('EMAIL_FROM', 'team@help.test')
  vi.stubEnv('EMAIL_INBOUND_DOMAIN', 'in.help.test')
  vi.stubEnv('EMAIL_INBOUND_SIGNING_SECRET', 'made-up-secret')
  await testDb.insert(settings).values({ name: 'Help', slug: 'help', createdAt: new Date() })
})
afterEach(async () => {
  await invalidateSettingsCache()
  await fixture.rollback()
  vi.unstubAllEnvs()
})
afterAll(fixture.close)

const body = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})
const free = { type: 'collect_reply', attributeKey: 'destination' }
const buttons = {
  type: 'reply_buttons',
  allowTyping: false,
  options: [
    { key: 'one', label: 'North side' },
    { key: 'two', label: 'South' },
  ],
}
const address = () => randomUUID() + '@example.test'
async function customer() {
  const email = address()
  const [account] = await testDb.insert(user).values({ name: 'Visitor', email }).returning()
  const [person] = await testDb
    .insert(principal)
    .values({ type: 'user', userId: account.id, role: 'user', createdAt: new Date() })
    .returning()
  return { id: person.id, email }
}
async function start(
  question: Record<string, unknown> = free,
  channel: 'email' | 'messenger' | 'github' = 'email'
) {
  const owner = await customer()
  const [chat] = await testDb
    .insert(conversations)
    .values({ visitorPrincipalId: owner.id, channel, subject: 'Directions' })
    .returning()
  await testDb
    .insert(conversationAttributeDefinitions)
    .values({ key: 'destination', label: 'Destination', fieldType: 'text' })
  const [rule] = await testDb
    .insert(workflows)
    .values({
      name: 'Directions',
      class: 'customer_facing',
      status: 'live',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 'start', type: 'trigger' },
          { id: 'hello', type: 'message', body: body('Welcome aboard') },
          { id: 'time', type: 'show_reply_time' },
          { id: 'form', type: 'send_ticket_form', body: body('Open a ticket') },
          { id: 'ask', body: body('Where to?'), ...question },
          { id: 'end', type: 'message', body: body('Safe travels') },
        ],
        edges: [
          { from: 'start', to: 'hello' },
          { from: 'hello', to: 'time' },
          { from: 'time', to: 'form' },
          { from: 'form', to: 'ask' },
          { from: 'ask', to: 'end', ...(question === buttons ? { branch: 'one' } : {}) },
        ],
      },
    })
    .returning()
  const run = await runWorkflow(rule, makeConditionContext(), {
    conversationId: chat.id,
    progress: await (await claimedDispatch())(),
  })
  expect(run?.state).toBe('waiting')
  const messages = () =>
    testDb
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, chat.id))
      .orderBy(conversationMessages.id)
  const read = async () =>
    (await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run!.id)))[0]
  const outbound = () =>
    testDb
      .select()
      .from(conversationOutboundEmails)
      .where(eq(conversationOutboundEmails.conversationId, chat.id))
  const delivered = async () => {
    await vi.waitFor(async () => expect(await outbound()).toHaveLength(1))
    return mail[0]!
  }
  const reply = (text: string, from = owner.email, extra = '', parent = mail[0].messageId) =>
    ingestParsedEmail(
      parseRawEmail(
        [
          'From: ' + from,
          'To: ' + mail[0].replyTo,
          'Message-ID: <' + address() + '>',
          'In-Reply-To: <' + parent + '>',
          ...(extra ? [extra] : []),
          '',
          text,
        ].join('\r\n')
      )
    )
  return { chat, owner, read, messages, delivered, reply }
}

it.each(['messenger', 'email'] as const)(
  'sends one ordered automatic %s email with a link and readable buttons',
  async (channel) => {
    presence.online = channel === 'email'
    const { delivered, messages, owner, chat, reply } = await start(buttons, channel)
    const message = await delivered()
    expect(mail).toHaveLength(1)
    expect(message.to).toBe(owner.email)
    expect(message.purpose).toBe('support.workflow_message')
    expect(message.html).toContain(chat.id)
    const posted = await messages()
    expect(message.text).toContain(posted[1].content)
    expect(message.text).toMatch(
      /Welcome aboard[\s\S]*Open a ticket[\s\S]*Where to\?[\s\S]*North side[\s\S]*South/
    )
    expect(message.text.split('Open a ticket')).toHaveLength(2)
    expect((await reply('  “NORTH side!” ')).status).toBe('ingested')
    expect((await messages()).at(-1)?.metadata?.blockReply).toEqual({
      kind: 'buttons',
      buttonKey: 'one',
      inReplyToMessageId: posted[3].id,
    })
  }
)

it('suppresses an out-of-office reply and resumes once on the cleaned customer answer', async () => {
  const { delivered, messages, owner, chat, reply, read } = await start()
  await delivered()
  const participant = await customer()
  await testDb
    .insert(conversationParticipants)
    .values({ conversationId: chat.id, principalId: participant.id, addedByPrincipalId: owner.id })
  expect((await reply('Away', owner.email, 'Auto-Submitted: auto-replied')).status).toBe(
    'suppressed'
  )
  expect((await reply('Away', participant.email)).status).toBe('from_mismatch')
  expect((await reply('Away', address())).status).toBe('from_mismatch')
  expect(await messages()).toHaveLength(4)
  expect((await read()).state).toBe('waiting')
  const visitorEvents = async () =>
    (await testDb.select().from(events).where(eq(events.entityId, chat.id))).filter(
      (e) => e.type === 'message.created' && e.actorType === 'user'
    )
  expect(await visitorEvents()).toHaveLength(0)
  expect((await reply('Hilltop\n-- \nPat\nOn Tuesday someone wrote:\n> Where to?')).status).toBe(
    'ingested'
  )
  const posted = await messages()
  expect(posted[4].metadata?.blockReply).toEqual({
    kind: 'collectReply',
    value: 'Hilltop',
    inReplyToMessageId: posted[3].id,
  })
  const [event] = await visitorEvents()
  const progress = await claimedDispatch()
  await dispatchWorkflowsForEvent(toLegacyEvent(hydrateEvent(event), 'workflow'), await progress())
  await dispatchWorkflowsForEvent(toLegacyEvent(hydrateEvent(event), 'workflow'), await progress())
  expect((await read()).state).toBe('done')
  const [updated] = await testDb.select().from(conversations).where(eq(conversations.id, chat.id))
  expect(updated.customAttributes.destination).toMatchObject({ v: 'Hilltop', src: 'customer' })
  expect((await messages()).filter((m) => m.content === 'Safe travels')).toHaveLength(1)
  await vi.waitFor(() =>
    expect(mail.map((m) => m.to)).toEqual([owner.email, owner.email, participant.email])
  )
})

it('leaves a reply to an older prompt as an interruption', async () => {
  const { delivered, messages, owner, chat, reply, read } = await start()
  await delivered()
  expect((await reply('Hilltop', owner.email, '', address())).status).toBe('ingested')
  expect((await messages()).at(-1)?.metadata?.blockReply).toBeUndefined()
  const event = (await testDb.select().from(events).where(eq(events.entityId, chat.id))).find(
    (e) => e.type === 'message.created' && e.actorType === 'user'
  )!
  await dispatchWorkflowsForEvent(toLegacyEvent(hydrateEvent(event), 'workflow'))
  expect((await read()).state).toBe('interrupted')
})

it('does not add a cold acknowledgement to an opening workflow email', async () => {
  const { delivered, owner, chat } = await start()
  await delivered()
  await maybeSendColdInboundAck({
    parsed: parseRawEmail('From: ' + owner.email + '\r\n\r\nHello'),
    conversationId: chat.id,
    conversationSubject: chat.subject,
    senderPrincipalId: owner.id,
  })
  expect(mail).toHaveLength(1)
})

it.each(['customer_facing', 'background', null] as const)(
  'holds the receipt only for a possible opening workflow (%s)',
  async (live) => {
    if (live)
      await testDb.insert(workflows).values({
        name: 'Opening',
        class: live,
        triggerType: 'conversation.created',
        status: 'live',
        graph: {
          nodes: [
            { id: 'start', type: 'trigger' },
            { id: 'welcome', type: 'message', body: body('Hello') },
          ],
          edges: [{ from: 'start', to: 'welcome' }],
        },
      })
    const owner = await customer()
    const [chat] = await testDb
      .insert(conversations)
      .values({ visitorPrincipalId: owner.id, channel: 'email' })
      .returning()
    const eventId = createId('event')
    await testDb.insert(events).values({
      eventId,
      type: 'conversation.created',
      entityId: chat.id,
      entityType: 'conversation',
      actorType: 'user',
      actorId: owner.id,
      payload: {},
      dispatchOwner: 'relay',
    })
    const ack = maybeSendColdInboundAck({
      parsed: parseRawEmail('From: ' + owner.email + '\r\n\r\nHello'),
      conversationId: chat.id,
      conversationSubject: null,
      senderPrincipalId: owner.id,
    })
    try {
      if (live) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        expect(mail).toHaveLength(0)
      } else {
        await vi.waitFor(() => expect(mail).toHaveLength(1))
      }
    } finally {
      await testDb
        .update(events)
        .set({ publishedAt: new Date() })
        .where(eq(events.eventId, eventId))
      await ack
    }
    expect(mail.map((m) => m.purpose)).toEqual(['support.automatic_reply'])
  }
)

it.each(['online', 'paused', 'blocked', 'off', 'github', 'offline'])(
  'checks delivery for %s',
  async (gate) => {
    const owner = await customer()
    const [chat] = await testDb
      .insert(conversations)
      .values({ visitorPrincipalId: owner.id, channel: gate === 'github' ? 'github' : 'messenger' })
      .returning()
    const [prompt] = await testDb
      .insert(conversationMessages)
      .values({
        conversationId: chat.id,
        senderType: 'agent',
        content: 'Choose a seat',
        metadata: {
          block: {
            v: 1,
            kind: 'collect',
            attributeKey: 'seat',
            fieldType: 'select',
            required: true,
            options: [{ id: 'east', label: 'Window' }],
            nodeId: 'ask',
            runId: 'run',
            waiting: true,
          },
        },
      })
      .returning()
    presence.online = gate === 'online'
    if (gate === 'blocked')
      await testDb
        .update(principal)
        .set({ blockedAt: new Date() })
        .where(eq(principal.id, owner.id))
    if (gate === 'paused')
      await testDb
        .insert(notificationPreferences)
        .values({ principalId: owner.id, emailMuted: true })
    if (gate === 'off') {
      await testDb.update(settings).set({
        metadata: JSON.stringify({
          emailSettings: { off: { 'support.workflow_message': true } },
        }),
      })
      await invalidateSettingsCache()
    }
    await notifyWorkflowMessages(chat.id, [prompt.id])
    if (gate === 'offline') expect(mail[0]?.text).toContain('Window')
    else expect(mail).toHaveLength(0)
  }
)

it('recovers after the first commit without emailing the first block again', async () => {
  const begin = checkpoints.beginAction
  const crash = vi.spyOn(checkpoints, 'beginAction').mockImplementation(async (run, action, tx) => {
    if (checkpoints.checkpoint(run)?.next === 1) throw new Error('Worker stopped')
    return begin(run, action, tx)
  })
  try {
    await expect(start()).rejects.toThrow('Worker stopped')
  } finally {
    crash.mockRestore()
  }
  const [rule] = await testDb.select().from(workflows).where(eq(workflows.name, 'Directions'))
  const [run] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.workflowId, rule.id))
  expect(checkpoints.checkpoint(run)?.next).toBe(1)
  const recovered = await recoverConversationRun(run, rule)
  expect(recovered?.state).toBe('waiting')
  await vi.waitFor(() => expect(mail.some((m) => m.text.includes('Where to?'))).toBe(true))
  expect(mail).toHaveLength(1)
  expect(mail[0].text).not.toContain('Welcome aboard')
})

it('parks before delivery and keeps the question available when the provider fails', async () => {
  let fail!: (error: Error) => void
  transport.hold = new Promise((_, reject) => {
    fail = reject
  })
  const { read, messages } = await start()
  await vi.waitFor(() => expect(mail).toHaveLength(1))
  fail(new Error('Delivery failed'))
  expect((await read()).state).toBe('waiting')
  expect((await messages()).at(-1)?.metadata?.block?.kind).toBe('collectReply')
})
