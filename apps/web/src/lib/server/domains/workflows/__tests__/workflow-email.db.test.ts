import { ResendEmailError, EmailConfigError } from '@quackback/email'
import { SesEmailError } from '@quackback/email/ses'
import { currentEmailIdempotencyKey } from '@quackback/email/idempotency'
import { createHash, randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationAttributeDefinitions,
  conversationMessages,
  channelAccounts,
  teams,
  jobQueue,
  sql,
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
import { findJobDefinition } from '@/lib/server/jobs/definitions'
import { rateBucketCount } from '@/lib/server/kv/pg-kv'
import { runJob } from '@/lib/server/jobs/runner'
import * as senders from '../../channel-accounts/sender-resolver'
import * as limits from '../../plan-limits/plan-limits.service'
import * as spam from '../../conversation/conversation.spam-filter'
import * as queue from '@/lib/server/jobs/job-queue'
import { clearPresence, markPresent } from '@/lib/server/realtime/presence'
import { createEmailConversation } from '../../conversation/conversation.email-cold-inbound'
import { ingestParsedEmail } from '../../conversation/conversation.email-inbound.service'
import { parseRawEmail } from '../../conversation/conversation.email-inbound'
import { isEmailPurposeOn } from '../../settings/settings.email-switches'
import { invalidateSettingsCache } from '../../settings/settings.helpers'
import { dispatchWorkflowsForEvent } from '../event-trigger'
import { runWorkflow, recoverConversationRun, resumeWorkflowRun } from '../workflow.engine'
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
interface Mail {
  subject: string
  key?: string
  to: string
  text: string
  html: string
  purpose: string | null
  messageId: string
  inReplyTo?: string
  references?: string[]
  replyTo: string
}
const transport = vi.hoisted(() => ({ hold: undefined as Promise<void> | undefined }))
const mail = vi.hoisted(() => [] as Mail[])
vi.mock('@quackback/email', async (original) => {
  const actual = await original<typeof import('@quackback/email')>()
  const { previewEmail } = await import('@quackback/email/preview')
  const capture =
    <
      T extends {
        to: string
        messageId?: string
        replyTo?: string
        inReplyTo?: string
        references?: string[]
      },
    >(
      send: (opts: T) => Promise<unknown>
    ) =>
    async (opts: T) => {
      const rendered = await previewEmail(() => send(opts))
      mail.push({
        ...rendered,
        key: currentEmailIdempotencyKey(),
        to: opts.to,
        messageId: opts.messageId!,
        replyTo: opts.replyTo!,
        inReplyTo: opts.inReplyTo,
        references: opts.references,
      })
      if (transport.hold) await transport.hold
      return { sent: true }
    }
  return {
    ...actual,
    sendConversationMessageEmail: capture(actual.sendConversationMessageEmail),
  }
})

const fixture = await createDbTestFixture()
beforeEach(async () => {
  await fixture.begin()
  mail.length = 0
  transport.hold = undefined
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
async function customer(emailVerified = false, email = address()) {
  const [account] = await testDb
    .insert(user)
    .values({ name: 'Visitor', email, emailVerified })
    .returning()
  const [person] = await testDb
    .insert(principal)
    .values({ type: 'user', userId: account.id, role: 'user', createdAt: new Date() })
    .returning()
  return { id: person.id, email }
}
async function inboundRoute() {
  const [team] = await testDb.insert(teams).values({ name: 'Support' }).returning()
  const [route] = await testDb
    .insert(channelAccounts)
    .values({
      owningTeamId: team.id,
      role: 'inbound',
      channel: 'email',
      address: 'team@help.test',
    })
    .returning()
  return route
}

async function inbound(email: string, verdict: string, id: string) {
  await inboundRoute()
  const result = await ingestParsedEmail(
    parseRawEmail(
      [
        'From: ' + email,
        'To: team@help.test',
        'Message-ID: <' + id + '>',
        'Authentication-Results: mx.test; dmarc=' + verdict,
        'Subject: Directions',
        '',
        'Away',
      ].join('\r\n')
    )
  )
  if (result.status !== 'ingested') throw new Error(result.status)
  const [chat] = await testDb
    .select()
    .from(conversations)
    .where(eq(conversations.id, result.conversationId))
  return chat
}

async function start(
  question: Record<string, unknown> = free,
  channel: 'email' | 'messenger' | 'github' = 'email',
  recipient?: Awaited<ReturnType<typeof customer>>,
  header?: string
) {
  const owner = recipient ?? (await customer())
  let coldId
  if (header) {
    const route = await inboundRoute()
    coldId = await createEmailConversation({
      parsed: parseRawEmail(['From: ' + owner.email, header, '', 'Away'].join('\r\n')),
      channelAccountId: route.id,
      principalId: owner.id,
      unverified: true,
      content: 'Away',
      quarantine: { cause: 'mail_loop_suspected', note: 'Review' },
    })
  }
  const [chat] = coldId
    ? await testDb
        .update(conversations)
        .set({
          status: 'open',
          spamReason: null,
          endReason: null,
          resolvedAt: null,
        })
        .where(eq(conversations.id, coldId))
        .returning()
    : await testDb
        .insert(conversations)
        .values({ visitorPrincipalId: owner.id, channel, subject: 'Directions' })
        .returning()
  return runInChat(chat, owner, question)
}

async function runInChat(
  chat: typeof conversations.$inferSelect,
  owner: Awaited<ReturnType<typeof customer>>,
  question: Record<string, unknown> = free
) {
  await testDb
    .insert(conversationAttributeDefinitions)
    .values({ key: 'destination', label: 'Destination', fieldType: 'text' })
    .onConflictDoNothing()
  const [rule] = await testDb
    .insert(workflows)
    .values({
      name: 'Directions' + randomUUID(),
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
  const messages = () =>
    testDb
      .select()
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, chat.id))
      .orderBy(conversationMessages.id)
  const read = async () =>
    (await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run!.id)))[0]
  return { chat, owner, read, messages, run }
}

const jobs = () =>
  testDb.select().from(jobQueue).where(eq(jobQueue.queue, 'workflow-email')).orderBy(jobQueue.id)

async function claim(index = 0, late = false) {
  const rows = await jobs()
  expect(rows).toHaveLength(index + 1)
  const row = rows[index]
  await testDb
    .update(jobQueue)
    .set({ runAt: late ? sql`now() - interval '61 minutes'` : sql`now()` })
    .where(eq(jobQueue.id, row.id))
  const job = await queue.claimById(row.jobId, 60000)
  expect(job).toBeTruthy()
  return job!
}

async function deliver(job: queue.ClaimedJob) {
  const handler = await findJobDefinition('workflow-email')!.handler()
  await handler(job)
  await queue.completeJob(job)
}

it.each(['messenger', 'email'] as const)(
  'queues one ordered batch for %s with the question, options, conversation link and reply instructions',
  async (channel) => {
    const before = Date.now()
    const { messages, owner, chat } = await start(buttons, channel)
    await markPresent(owner.id, 'customer', false)
    if (channel === 'messenger') await clearPresence(owner.id, 'customer', false)
    const [row] = await jobs()
    expect(row?.runAt.getTime()).toBeGreaterThanOrEqual(
      before + (channel === 'email' ? 2000 : 55000)
    )
    expect(row.runAt.getTime()).toBeLessThanOrEqual(
      Date.now() + (channel === 'email' ? 5000 : 65000)
    )
    expect(await queue.claimById(row.jobId, 60000)).toBeNull()
    expect(mail).toHaveLength(0)
    const job = await claim()
    await deliver(job)
    expect(mail).toHaveLength(1)
    const [message] = mail
    expect(message.to).toBe(owner.email)
    expect(message.purpose).toBe('support.workflow_message')
    expect(message.html).toContain(chat.id)
    expect(message.text).toContain((await messages())[1].content)
    expect(message.text).toMatch(
      /Welcome aboard[\s\S]*Open a ticket[\s\S]*Where to\?[\s\S]*North side[\s\S]*South/
    )
    expect(message.text.split('Open a ticket')).toHaveLength(2)
    expect(message.text).toMatch(/Reply in the conversation/i)
    expect(message.text).toContain('Reply to this email to continue the conversation')
    expect(message.subject).toBe('New reply from Help')
    expect(message.html).not.toContain('Directions')
    expect(message.key).toBe(
      'qb-' +
        createHash('sha256')
          .update(job.dedupeKey + ':' + owner.email)
          .digest('hex')
    )
  }
)

it('leaves an emailed answer for the team and interrupts the wait', async () => {
  const { messages, owner, chat, read } = await start()
  await deliver(await claim())
  const reply = await ingestParsedEmail(
    parseRawEmail(
      [
        'From: ' + owner.email,
        'Authentication-Results: mx.test; dmarc=pass',
        'To: ' + mail[0].replyTo,
        'Message-ID: <' + address() + '>',
        'In-Reply-To: <' + mail[0].messageId + '>',
        '',
        'Hilltop',
      ].join('\r\n')
    )
  )
  expect(reply.status).toBe('ingested')
  const replyMetadata = (await messages()).at(-1)?.metadata
  expect(replyMetadata?.blockReply).toBeUndefined()
  expect(replyMetadata).toMatchObject({ authenticatedSender: owner.email })
  const event = (await testDb.select().from(events).where(eq(events.entityId, chat.id))).find(
    (e) => e.type === 'message.created' && e.actorType === 'user'
  )!
  await dispatchWorkflowsForEvent(toLegacyEvent(hydrateEvent(event), 'workflow'))
  expect((await read()).state).toBe('interrupted')
})

it.each([
  'read',
  'visitor',
  'agent',
  'closed',
  'spam',
  'held',
  'deleted',
  'paused',
  'blocked',
  'off',
  'late',
])('checks at delivery when %s', async (gate) => {
  const { chat, owner, messages } = await start(free, 'messenger')
  const posted = await messages()
  const after = new Date(posted.at(-1)!.createdAt.getTime() + 1000)
  const target = eq(conversations.id, chat.id)
  if (gate === 'read')
    await testDb.update(conversations).set({ visitorLastReadAt: after }).where(target)
  if (gate === 'visitor' || gate === 'agent')
    await testDb.insert(conversationMessages).values({
      conversationId: chat.id,
      senderType: gate,
      content: 'Later',
      createdAt: after,
    })
  if (gate === 'closed')
    await testDb.update(conversations).set({ status: 'closed', resolvedAt: after }).where(target)
  if (gate === 'spam') await testDb.update(conversations).set({ endReason: 'spam' }).where(target)
  if (gate === 'held')
    await testDb.update(conversations).set({ inboundRoutingHeld: true }).where(target)
  if (gate === 'deleted')
    await testDb
      .update(conversationMessages)
      .set({ deletedAt: after })
      .where(eq(conversationMessages.id, posted[1].id))
  if (gate === 'blocked')
    await testDb.update(principal).set({ blockedAt: after }).where(eq(principal.id, owner.id))
  if (gate === 'paused')
    await testDb.insert(notificationPreferences).values({ principalId: owner.id, emailMuted: true })
  if (gate === 'off') {
    expect(await isEmailPurposeOn('support.workflow_message')).toBe(true)
    await testDb.update(settings).set({
      metadata: JSON.stringify({ emailSettings: { off: { 'support.workflow_message': true } } }),
    })
  }
  await deliver(await claim(0, gate === 'late'))
  expect(mail).toHaveLength(0)
})

it.each(['Auto-Submitted: auto-replied', 'Precedence: bulk', 'List-Id: weekly'])(
  'never answers released mail with %s',
  async (header) => {
    await start(free, 'email', undefined, header)
    await deliver(await claim())
    expect(mail).toHaveLength(0)
  }
)

it('keeps the receipt exclusion for mail from our own domain', async () => {
  const owner = await customer(false, 'sender@help.test')
  await start(free, 'email', owner, 'Subject: Directions')
  await deliver(await claim())
  expect(mail).toHaveLength(0)
})

it('keeps a deliberate email follow-up after closing', async () => {
  const { chat, messages } = await start()
  await testDb
    .update(conversations)
    .set({
      status: 'closed',
      resolvedAt: new Date((await messages())[0].createdAt.getTime() - 1000),
    })
    .where(eq(conversations.id, chat.id))
  await deliver(await claim())
  expect(mail).toHaveLength(1)
})

it('skips unanswered questions on interrupted runs', async () => {
  const { read } = await start()
  await testDb
    .update(workflowRuns)
    .set({ state: 'interrupted' })
    .where(eq(workflowRuns.id, (await read()).id))
  await deliver(await claim())
  expect(mail).toHaveLength(0)
})

it('skips an expired question before the sweep interrupts the wait', async () => {
  const { read } = await start()
  const run = await read()
  expect(run.state).toBe('waiting')
  await testDb
    .update(workflowRuns)
    .set({ cursor: { ...run.cursor, expiresAt: new Date(Date.now() - 1000).toISOString() } })
    .where(eq(workflowRuns.id, run.id))
  await deliver(await claim())
  expect(mail).toHaveLength(0)
})

it('leaves GitHub alone', async () => {
  await start(free, 'github')
  expect(await jobs()).toHaveLength(0)
  expect(mail).toHaveLength(0)
})

it('queues a separate batch on resume', async () => {
  const { read } = await start()
  await deliver(await claim())
  const run = await resumeWorkflowRun((await read()).id, {
    blockAnswer: { kind: 'collectReply', value: 'Hilltop' },
  })
  expect(run?.state).toBe('done')
  await deliver(await claim(1))
  expect(mail).toHaveLength(2)
  expect(mail[1].text).toContain('Safe travels')
  expect(mail[1].text).not.toContain('Welcome aboard')
})

it('checks each participant independently', async () => {
  const { owner, chat } = await start()
  const [allowed, blocked, paused] = await Promise.all([customer(), customer(), customer()])
  await testDb.insert(conversationParticipants).values(
    [allowed, blocked, paused].map((p) => ({
      principalId: p.id,
      conversationId: chat.id,
      addedByPrincipalId: owner.id,
    }))
  )
  await testDb.update(principal).set({ blockedAt: new Date() }).where(eq(principal.id, blocked.id))
  await testDb.insert(notificationPreferences).values({ principalId: paused.id, emailMuted: true })
  await deliver(await claim())
  expect(mail.map((m) => m.to)).toEqual([owner.email, allowed.email])
  expect(mail[1].key).not.toBe(mail[0].key)
})

it('sends test mail only to the teammate who owns the test customer', async () => {
  const teammate = await customer()
  const person = await customer()
  await testDb.update(principal).set({ role: 'admin' }).where(eq(principal.id, teammate.id))
  await testDb
    .update(principal)
    .set({ testOwnerPrincipalId: teammate.id })
    .where(eq(principal.id, person.id))
  await start(free, 'messenger', person)
  await deliver(await claim())
  expect(mail.map((m) => m.to)).toEqual([teammate.email])
})

it('caps a typed address across principals, conversations and participant copies', async () => {
  const email = address()
  for (let i = 0; i < 4; i++) {
    const [lead] = await testDb
      .insert(principal)
      .values({
        type: 'anonymous',
        role: 'user',
        createdAt: new Date(),
        contactEmail: i % 2 ? email.toUpperCase() : email,
      })
      .returning()
    const { chat, owner } = await start(
      free,
      'messenger',
      i === 3 ? undefined : { id: lead.id, email }
    )
    if (i === 3)
      await testDb
        .insert(conversationParticipants)
        .values({ principalId: lead.id, conversationId: chat.id, addedByPrincipalId: owner.id })
    await deliver(await claim(i))
  }
  expect(mail.filter((m) => m.to.toLowerCase() === email)).toHaveLength(3)
  expect(mail).toHaveLength(4)
})

it('allows twenty verified deliveries even after unproven mail is capped', async () => {
  const owner = await customer()
  const digest = createHash('sha256').update(owner.email).digest('hex')
  for (let i = 0; i < 4; i++) {
    await start(free, 'email', owner)
    await deliver(await claim(i))
  }
  expect(mail).toHaveLength(3)
  expect(await rateBucketCount('workflow-email:unproven:' + digest)).toBe(3)
  await testDb.update(user).set({ emailVerified: true }).where(eq(user.email, owner.email))
  for (let i = 4; i < 25; i++) {
    await start(free, 'email', owner)
    await deliver(await claim(i))
  }
  expect(mail).toHaveLength(23)
  expect(mail[3].subject).toBe('Re: Directions')
  expect(await rateBucketCount('workflow-email:proven:' + digest)).toBe(20)
}, 30000)

it('keeps the messages and wait when the queue write fails', async () => {
  const enqueue = queue.enqueueJob
  const outage = vi.spyOn(queue, 'enqueueJob').mockImplementation(async (input) => {
    if (input.queue === 'workflow-email') await input.executor!.execute(sql`select 1/0`)
    return enqueue(input)
  })
  try {
    const { messages, run } = await start()
    expect(run?.state).toBe('waiting')
    expect(await messages()).toHaveLength(4)
    expect(await jobs()).toHaveLength(0)
  } finally {
    outage.mockRestore()
  }
})

it('rolls back the first block and job together before the checkpoint commits', async () => {
  let queued = false
  const crash = vi
    .spyOn(checkpoints, 'finishAction')
    .mockImplementationOnce(async (_run, _index, _result, tx) => {
      queued = !!(await tx!.select().from(jobQueue).where(eq(jobQueue.queue, 'workflow-email')))
        .length
      throw new Error('Worker stopped')
    })
  try {
    expect((await start()).run?.state).toBe('interrupted')
  } finally {
    crash.mockRestore()
  }
  expect(queued).toBe(true)
  expect(await jobs()).toHaveLength(0)
  expect(await testDb.select().from(conversationMessages)).toHaveLength(0)
})

it('includes blocks committed between a claim and delivery', async () => {
  const begin = checkpoints.beginAction
  let job: queue.ClaimedJob | undefined
  const early = vi.spyOn(checkpoints, 'beginAction').mockImplementation(async (run, action, tx) => {
    if (checkpoints.checkpoint(run)?.next === 1) job = await claim()
    return begin(run, action, tx)
  })
  try {
    await start()
  } finally {
    early.mockRestore()
  }
  await deliver(job!)
  expect(mail[0].text).toMatch(/Welcome aboard[\s\S]*Where to\?/)
})

it('recovers after the first commit with the whole batch', async () => {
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
  const [rule] = await testDb.select().from(workflows)
  const [run] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.workflowId, rule.id))
  expect(checkpoints.checkpoint(run)?.next).toBe(1)
  const job = await claim()
  expect(await runJob(job)).toBe('retrying')
  expect((await jobs())[0]).toMatchObject({ status: 'pending', attempts: 0 })
  const recovered = await recoverConversationRun(run, rule)
  expect(recovered?.state).toBe('waiting')
  await deliver(await claim())
  expect(mail).toHaveLength(1)
  expect(mail[0].text).toMatch(/Welcome aboard[\s\S]*Where to\?/)
})

it('a second worker cannot repeat a send even if the first dies during delivery', async () => {
  const { read, owner, chat } = await start()
  const participant = await customer()
  await testDb.insert(conversationParticipants).values({
    principalId: participant.id,
    conversationId: chat.id,
    addedByPrincipalId: owner.id,
  })
  const job = await claim()
  expect(await queue.claimById(job.jobId, 60000)).toBeNull()
  let fail!: (error: Error) => void
  transport.hold = new Promise((_, reject) => {
    fail = reject
  })
  const first = deliver(job)
  try {
    await vi.waitFor(() => expect(mail).toHaveLength(1))
    expect((await read()).state).toBe('waiting')
    await testDb
      .update(jobQueue)
      .set({ lockedUntil: sql`now() - interval '1 minute'` })
      .where(eq(jobQueue.jobId, job.jobId))
    await queue.reapExpiredLeases()
    transport.hold = undefined
    await deliver(await claim())
  } finally {
    fail(new Error('Provider timed out'))
    await expect(first).rejects.toThrow('Provider timed out')
  }
  expect(mail.map((m) => m.to)).toEqual([owner.email, participant.email])
})

it.each([
  ['messenger', 'read'],
  ['email', 'read'],
  ['messenger', 'online'],
] as const)('on %s only the primary customer is %s', async (channel, state) => {
  const { owner, chat, messages } = await start(free, channel)
  const participant = await customer()
  await testDb.insert(conversationParticipants).values({
    principalId: participant.id,
    conversationId: chat.id,
    addedByPrincipalId: owner.id,
  })
  if (state === 'read') {
    await testDb
      .update(conversations)
      .set({ visitorLastReadAt: (await messages()).at(-1)!.createdAt })
      .where(eq(conversations.id, chat.id))
  } else await markPresent(owner.id, 'customer', false)
  await runJob(await claim())
  expect(mail.map((m) => m.to)).toEqual([participant.email])
  if (state === 'read') {
    expect((await jobs())[0].status).toBe('succeeded')
    return
  }

  const [pending] = await jobs()
  expect(pending).toMatchObject({ status: 'pending', attempts: 0 })
  expect(pending.runAt.getTime() - Date.now()).toBeGreaterThan(55_000)
  expect(pending.runAt.getTime() - Date.now()).toBeLessThanOrEqual(61_000)
  await testDb
    .update(conversationMessages)
    .set({ createdAt: sql`now() - interval '5 minutes'` })
    .where(eq(conversationMessages.conversationId, chat.id))
  expect(await runJob(await claim())).toBe('succeeded')
  expect(mail.map((m) => m.to)).toEqual([participant.email, owner.email])
})

it('ends the presence wait when the visitor reads the batch', async () => {
  const { owner, chat, messages } = await start(free, 'messenger')
  await markPresent(owner.id, 'customer', false)
  expect(await runJob(await claim())).toBe('retrying')
  await testDb
    .update(conversations)
    .set({ visitorLastReadAt: (await messages()).at(-1)!.createdAt })
    .where(eq(conversations.id, chat.id))
  expect(await runJob(await claim())).toBe('succeeded')
  expect(mail).toHaveLength(0)
})

it.each(['paused', 'deleted', 'different wait'] as const)(
  'skips questions after %s',
  async (state) => {
    const { run } = await start(buttons)
    if (state === 'different wait') {
      await testDb
        .update(workflowRuns)
        .set({ cursor: { waitKind: 'input', blockMessageId: 'other' } })
        .where(eq(workflowRuns.id, run!.id))
    } else {
      await testDb
        .update(workflows)
        .set(state === 'paused' ? { status: 'paused' } : { deletedAt: new Date() })
        .where(eq(workflows.id, run!.workflowId))
    }
    await deliver(await claim())
    expect(mail).toHaveLength(0)
  }
)

it('skips a question when workflows are paused for the workspace', async () => {
  await start()
  const paused = vi.spyOn(limits, 'isFeaturePaused').mockResolvedValue(true)
  try {
    await deliver(await claim())
    expect(mail).toHaveLength(0)
  } finally {
    paused.mockRestore()
  }
})

it('delivers committed text when a later step fails', async () => {
  const finish = checkpoints.finishAction
  const crash = vi.spyOn(checkpoints, 'finishAction').mockImplementation(async (...args) => {
    if (args[1] === 1) throw new Error('Later step failed')
    return finish(...args)
  })
  try {
    expect((await start()).run?.state).toBe('interrupted')
  } finally {
    crash.mockRestore()
  }
  await deliver(await claim())
  expect(mail).toHaveLength(1)
  expect(mail[0].text).toContain('Welcome aboard')
})

it.each(['succeeded', 'failed', 'expired'] as const)(
  'queues later blocks after a %s batch',
  async (status) => {
    let expired: queue.ClaimedJob | undefined
    const begin = checkpoints.beginAction
    const early = vi
      .spyOn(checkpoints, 'beginAction')
      .mockImplementation(async (run, action, tx) => {
        if (checkpoints.checkpoint(run)?.next === 1) {
          if (status === 'expired') {
            await testDb
              .update(jobQueue)
              .set({ payload: sql`jsonb_set(payload, '{due}', '1')` })
              .where(eq(jobQueue.queue, 'workflow-email'))
            expired = await claim()
            await (
              await findJobDefinition('workflow-email')!.handler()
            )(expired)
          } else {
            const job = await claim(0, true)
            if (status === 'failed') await queue.failJob(job, 'Failed', { terminal: true })
            else await deliver(job)
          }
        }
        return begin(run, action, tx)
      })
    try {
      await start()
    } finally {
      early.mockRestore()
    }
    if (expired) await queue.completeJob(expired)
    expect(await jobs()).toMatchObject([
      { status: status === 'failed' ? 'failed' : 'succeeded' },
      { status: 'pending' },
    ])
    await deliver(await claim(1))
    expect(mail[0].text).toMatch(/Open a ticket[\s\S]*Where to\?/)
    expect(mail[0].text).not.toContain('Welcome aboard')
  }
)

it('allows a human turn after automatic mail', async () => {
  const { chat, owner, messages } = await start(
    free,
    'email',
    undefined,
    'Auto-Submitted: auto-replied'
  )
  const [opening, first] = await messages()
  await testDb
    .update(conversationMessages)
    .set({ createdAt: new Date(first.createdAt.getTime() - 2000) })
    .where(eq(conversationMessages.id, opening.id))
  await testDb.insert(conversationMessages).values({
    conversationId: chat.id,
    principalId: owner.id,
    senderType: 'visitor',
    content: 'A human question',
    createdAt: new Date(first.createdAt.getTime() - 1000),
  })
  await deliver(await claim())
  expect(mail).toHaveLength(1)
})

it('delivers to a participant once across repeated primary rejections', async () => {
  const { owner, chat } = await start()
  const participant = await customer()
  await testDb.insert(conversationParticipants).values({
    principalId: participant.id,
    conversationId: chat.id,
    addedByPrincipalId: owner.id,
  })
  const email = await import('@quackback/email')
  const send = email.sendConversationMessageEmail
  const refusal = vi
    .spyOn(email, 'sendConversationMessageEmail')
    .mockImplementation(async (opts) => {
      if (opts.to === owner.email)
        throw new SesEmailError('Rejected', 400, 'MessageRejected', false)
      return send(opts)
    })
  try {
    expect(await runJob(await claim())).toBe('retrying')
    expect(mail.map((m) => m.to)).toEqual([participant.email])
    expect(await runJob(await claim())).toBe('retrying')
    expect(mail.map((m) => m.to)).toEqual([participant.email])
  } finally {
    refusal.mockRestore()
  }
})

it.each(['primary', 'participant'])(
  'retries a sender lookup failure for the %s',
  async (target) => {
    const { owner, chat } = await start()
    const other = await customer()
    const lookup = senders.resolveConversationSender
    const failure = vi.spyOn(senders, 'resolveConversationSender')
    if (target === 'participant') {
      await testDb.insert(conversationParticipants).values({
        principalId: other.id,
        conversationId: chat.id,
        addedByPrincipalId: owner.id,
      })
      failure.mockImplementationOnce(lookup)
    }
    failure.mockRejectedValueOnce(new Error('Database unavailable'))
    try {
      expect(await runJob(await claim())).toBe('retrying')
    } finally {
      failure.mockRestore()
    }
    await deliver(await claim())
    expect(mail.map((m) => m.to)).toEqual(
      target === 'primary' ? [owner.email] : [owner.email, other.email]
    )
  }
)

it.each([
  new SesEmailError('Deferred', 400, 'Throttling', true),
  new SesEmailError('Deferred', 429, 'SendRateQueueFull', true),
  new ResendEmailError('Deferred', 429, 'rate_limit_exceeded', true),
  new EmailConfigError('Missing sender'),
])('retries a definite refusal without spending the recipient allowance: %s', async (error) => {
  const owner = await customer()
  await start(free, 'email', owner)
  const email = await import('@quackback/email')
  const refusal = vi.spyOn(email, 'sendConversationMessageEmail').mockRejectedValueOnce(error)
  try {
    expect(await runJob(await claim())).toBe('retrying')
  } finally {
    refusal.mockRestore()
  }
  await deliver(await claim())
  expect(mail).toHaveLength(1)
  for (let i = 1; i < 3; i++) {
    await start(free, 'email', owner)
    await deliver(await claim(i))
  }
  expect(mail).toHaveLength(3)
})

it('does not charge a send stopped by the workspace switch at dispatch', async () => {
  const { owner } = await start()
  const email = await import('@quackback/email')
  const off = vi.spyOn(email, 'sendConversationMessageEmail').mockResolvedValueOnce({
    sent: false,
    reason: 'workspace_off',
  })
  try {
    await deliver(await claim())
  } finally {
    off.mockRestore()
  }
  const digest = createHash('sha256').update(owner.email).digest('hex')
  expect(await rateBucketCount('workflow-email:unproven:' + digest)).toBe(0)
})

it.each([
  'Name <a@example.test>',
  'a,b@example.test',
  'a@example.test;b@example.test',
  '"a"@example.test',
  'invalid',
])('rejects a non-plain recipient %s', async (email) => {
  await start(free, 'email', await customer(false, email))
  await deliver(await claim())
  expect(mail).toHaveLength(0)
})

it('normalizes the recipient and shares an unproven limit across tags', async () => {
  const local = randomUUID()
  for (let i = 0; i < 4; i++) {
    await start(
      free,
      'email',
      await customer(false, local.toUpperCase() + '+' + i + '@EXAMPLE.TEST')
    )
    await deliver(await claim(i))
  }
  expect(mail.map((m) => m.to)).toEqual([0, 1, 2].map((i) => local + '+' + i + '@example.test'))
})

it.each(['pass', 'none'])('threads the original email with DMARC %s', async (verdict) => {
  const id = address()
  const email = address()
  await testDb.update(settings).set({ spamFilterConfig: JSON.stringify({ aiClassifier: false }) })
  const chat = await inbound(email, verdict, id)
  const owner = { id: chat.visitorPrincipalId, email }
  const { run } = await runInChat(chat, owner)
  await deliver(await claim())
  expect(mail[0].inReplyTo).toBe('<' + id + '>')
  expect(mail[0].references).toContain('<' + id + '>')
  expect(mail[0].subject).toBe(verdict === 'pass' ? 'Re: Directions' : 'New reply from Help')
  const bucket = verdict === 'pass' ? 'proven' : 'unproven'
  const digest = createHash('sha256').update(email).digest('hex')
  expect(await rateBucketCount('workflow-email:' + bucket + ':' + digest)).toBe(1)
  await start(free, 'email', owner)
  await deliver(await claim(1))
  expect(mail[1].subject).toBe('New reply from Help')
  const other = address()
  await testDb.update(principal).set({ contactEmail: other }).where(eq(principal.id, owner.id))
  await resumeWorkflowRun(run!.id, { blockAnswer: { kind: 'collectReply', value: 'Hilltop' } })
  await deliver(await claim(2))
  expect(mail[2]).toMatchObject({ to: other, subject: 'New reply from Help' })
})

it.each(['clean', 'spam', 'disabled', 'timeout'] as const)(
  'holds the first email for classification: %s',
  async (outcome) => {
    const owner = await customer()
    await testDb
      .update(settings)
      .set({ spamFilterConfig: JSON.stringify({ aiClassifier: outcome !== 'disabled' }) })
    const classify = vi.spyOn(spam, 'maybeAutoFileSpam').mockImplementationOnce(async (id) => {
      const [chat] = await testDb.select().from(conversations).where(eq(conversations.id, id))
      await runInChat(chat, owner)
      const result = await runJob(await claim())
      if (outcome === 'disabled') {
        expect(result).toBe('succeeded')
        return false
      }
      expect(result).toBe('retrying')
      expect(mail).toHaveLength(0)
      expect((await jobs())[0]).toMatchObject({ status: 'pending', attempts: 0 })
      if (outcome === 'spam') {
        await testDb
          .update(conversations)
          .set({ endReason: 'spam' })
          .where(eq(conversations.id, id))
        return true
      }
      if (outcome === 'timeout') {
        await testDb.execute(sql`UPDATE kv_store SET expires_at = now()
          WHERE key = ${'inbound-spam-check:' + id} AND expires_at <= now() + interval '30 seconds'`)
        expect(await runJob(await claim())).toBe('succeeded')
      }
      return false
    })
    try {
      await inbound(owner.email, 'pass', address())
    } finally {
      classify.mockRestore()
    }
    if (outcome === 'clean' || outcome === 'spam')
      expect(await runJob(await claim())).toBe('succeeded')
    expect(mail.map((m) => m.to)).toEqual(outcome === 'spam' ? [] : [owner.email])
  }
)
