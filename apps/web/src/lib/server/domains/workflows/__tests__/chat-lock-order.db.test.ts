import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId, toUuid, type ConversationId, type PrincipalId } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import {
  conversationMessages,
  conversations,
  eq,
  jobQueue,
  principal,
  sql,
  ticketConversations,
  ticketLinks,
  ticketStatuses,
  tickets,
  workflowRuns,
  workflows,
} from '@/lib/server/db'
import type { SlaApproachingBreachEvent } from '@/lib/server/events/types'
import type { Actor } from '@/lib/server/policy/types'
import { resolveActorPermissions } from '@/lib/server/policy/permissions'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { makeConditionContext } from './workflow-test-utils'

const schema = 'chat_lock_' + randomUUID().replaceAll('-', '')
const pool = postgres(requireTestDatabaseUrl(), {
  max: 5,
  prepare: false,
  onnotice: () => {},
  connection: { search_path: schema + ',public' },
})
const db = createDbFromSql(pool)
const applyAction = vi.fn()
let engine: typeof import('../workflow.engine')
let recovery: typeof import('../workflow-recovery')
let links: typeof import('../../tickets/ticket-conversation-link.service')
let messages: typeof import('../../conversation/conversation.service')
let testData: typeof import('../../conversation/conversation.test-data')
let people: typeof import('../../users/user.service')
let edits: typeof import('../../conversation/conversation.edit')
let sync: typeof import('../../tickets/ticket-status-sync')

const mocks: Record<string, () => object | Promise<object>> = {
  '@/lib/server/db': async () => ({
    ...(await vi.importActual<typeof import('@/lib/server/db')>('@/lib/server/db')),
    db,
  }),
  '../action.executor': () => ({ applyAction }),
  '@/lib/server/domains/settings/settings.office-hours': () => ({
    getOfficeHoursSchedule: async () => ({ enabled: false, timezone: 'UTC', intervals: [] }),
  }),
}

beforeAll(async () => {
  // Lock order only shows between real connections, so the single
  // transaction fixture cannot be used.
  await pool`create schema ${pool(schema)}`
  for (const table of [
    'principal',
    'posts',
    'conversations',
    'conversation_messages',
    'tickets',
    'ticket_statuses',
    'ticket_conversations',
    'ticket_links',
    'ticket_activity',
    'events',
    'job_queue',
    'kv_store',
    'workflows',
    'workflow_runs',
    'workflow_run_events',
  ])
    await pool`create table ${pool(schema + '.' + table)} (like public.${pool(table)} including all)`
  // A new message holds its conversation through this one.
  await pool`alter table ${pool(schema + '.conversation_messages')} add foreign key (conversation_id)
    references ${pool(schema + '.conversations')} (id) on delete cascade`
  // Deleting a conversation excludes a new run through this key.
  await pool`alter table ${pool(schema + '.workflow_runs')} add foreign key (conversation_id)
    references ${pool(schema + '.conversations')} (id) on delete cascade`
  await pool`alter table ${pool(schema + '.workflow_runs')} add foreign key (subject_principal_id)
    references ${pool(schema + '.principal')} (id) on delete set null`
  await pool`alter table ${pool(schema + '.workflow_run_events')} add foreign key (subject_principal_id)
    references ${pool(schema + '.principal')} (id) on delete set null`
  // Removing a person clears their assigned conversations through this one.
  await pool`alter table ${pool(schema + '.conversations')} add foreign key (assigned_agent_principal_id)
    references ${pool(schema + '.principal')} (id) on delete set null`
  for (const [path, factory] of Object.entries(mocks)) vi.doMock(path, factory)
  engine = await import('../workflow.engine')
  recovery = await import('../workflow-recovery')
  links = await import('../../tickets/ticket-conversation-link.service')
  messages = await import('../../conversation/conversation.service')
  testData = await import('../../conversation/conversation.test-data')
  people = await import('../../users/user.service')
  edits = await import('../../conversation/conversation.edit')
  sync = await import('../../tickets/ticket-status-sync')
})
beforeEach(() => {
  applyAction.mockReset()
  applyAction.mockResolvedValue({ label: 'ok' })
})
afterAll(async () => {
  for (const path of Object.keys(mocks)) vi.doUnmock(path)
  try {
    await pool`drop schema if exists ${pool(schema)} cascade`
  } finally {
    await pool.end()
  }
})

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000)
const due = ago(-10).toISOString()
const policy = {
  appliedAt: ago(1).toISOString(),
  policyId: createId('sla_policy'),
  policyName: 'Standard',
  pauseOnSnooze: true,
  pauseOnPending: true,
  pauseRevision: 0,
}

const urgent = {
  id: 'urgent',
  type: 'action' as const,
  action: { type: 'set_priority' as const, priority: 'urgent' as const },
}
/** Assigning a team after a wait makes the start watch the team. */
const watching = {
  nodes: [
    { id: 'start', type: 'trigger' as const },
    urgent,
    { id: 'wait', type: 'wait' as const, seconds: 600 },
    {
      id: 'team',
      type: 'action' as const,
      action: { type: 'assign_team' as const, teamId: createId('team') },
    },
  ],
  edges: [
    { from: 'start', to: 'urgent' },
    { from: 'urgent', to: 'wait' },
    { from: 'wait', to: 'team' },
  ],
}
const plain = {
  nodes: [{ id: 'start', type: 'trigger' as const }, urgent],
  edges: [{ from: 'start', to: 'urgent' }],
}

async function rule(
  graph: typeof watching | typeof plain,
  triggerType = 'sla.approaching_breach',
  triggerSettings = {}
) {
  const [row] = await db
    .insert(workflows)
    .values({
      name: 'Reminder',
      class: 'background',
      triggerType,
      status: 'live',
      graph,
      triggerSettings,
    })
    .returning()
  return row!
}

async function seedChat(values: Partial<typeof conversations.$inferInsert> = {}) {
  const [visitor] = await db
    .insert(principal)
    .values({ role: 'user', type: 'anonymous', createdAt: new Date() })
    .returning()
  const [chat] = await db
    .insert(conversations)
    .values({ visitorPrincipalId: visitor!.id, channel: 'messenger', ...values })
    .returning()
  return chat!
}

async function seedTicket(
  chat: typeof conversations.$inferSelect,
  linked: boolean,
  resolved = false
) {
  const [status] = await db
    .insert(ticketStatuses)
    .values({ name: 'Open', slug: randomUUID(), category: 'open', position: 1 })
    .returning()
  const [ticket] = await db
    .insert(tickets)
    .values({
      title: 'Refund',
      statusId: status!.id,
      requesterPrincipalId: chat.visitorPrincipalId,
      slaApplied: {
        ...policy,
        timeToResolveDueAt: due,
        ...(resolved ? { resolvedAt: ago(0).toISOString() } : {}),
      },
    })
    .returning()
  if (linked)
    await db
      .insert(ticketConversations)
      .values({ ticketId: ticket!.id, conversationId: chat.id, ticketType: 'customer' })
  return ticket!.id
}

function warning(
  chat: ConversationId,
  clock: SlaApproachingBreachEvent['data']['clock'],
  ticketId?: string
) {
  return {
    id: randomUUID(),
    type: 'sla.approaching_breach',
    timestamp: new Date().toISOString(),
    data: { clock, conversationId: chat, ticketId, dueAt: due },
  } as unknown as SlaApproachingBreachEvent
}

const admin: Actor = {
  principalId: createId('principal') as PrincipalId,
  role: 'admin',
  principalType: 'user',
  segmentIds: new Set(),
  permissions: resolveActorPermissions('admin'),
}

/** Sign-in and permanent deletion both take the conversation first, then
 * its runs, messages and tickets. A writer that waits for the conversation
 * must not hold any of them. */
async function whileChatIsHeld<T>(chat: ConversationId, start: () => Promise<T>) {
  let result!: Promise<T>
  await db.transaction(async (tx) => {
    await tx.select().from(conversations).where(eq(conversations.id, chat)).for('update')
    const [me] = getExecuteRows<{ pid: number }>(await tx.execute(sql`select pg_backend_pid() pid`))
    // Pause a recovery that has already changed its run, just before it commits.
    await tx.execute(sql`lock table workflow_run_events in access exclusive mode`)
    result = start()
    result.catch(() => {})
    await blockedBy(me!.pid, 1)
    await tx.execute(sql`set local lock_timeout='500ms'`)
    const id = toUuid(chat)
    await tx.execute(sql`update workflow_runs set ended_at=ended_at where conversation_id=${id}`)
    await tx.execute(
      sql`update conversation_messages set updated_at=updated_at where conversation_id=${id}`
    )
    await tx.execute(sql`update tickets set title='moved' where requester_principal_id=
      (select visitor_principal_id from conversations where id=${id})`)
    await tx.execute(
      sql`update ticket_conversations set created_at=created_at where conversation_id=${id}`
    )
  })
  return result
}

async function blockedBy(pid: number, count: number) {
  await vi.waitFor(
    async () => {
      const rows =
        await pool`select 1 from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`
      expect(rows.length).toBeGreaterThanOrEqual(count)
    },
    { timeout: 5000 }
  )
}

it.each([
  ['a resolution reminder', plain],
  ['a resolution reminder that later assigns a team', watching],
] as const)('starts %s without holding the ticket', async (_name, graph) => {
  const chat = await seedChat()
  const ticket = await seedTicket(chat, true)
  const workflow = await rule(graph)
  const run = await whileChatIsHeld(chat.id, () =>
    engine.runWorkflow(workflow, makeConditionContext(), {
      conversationId: chat.id,
      slaWarning: warning(chat.id, 'time_to_resolve', ticket),
    })
  )
  expect(run?.state).toBe(graph === plain ? 'done' : 'waiting')
})

it('links a ticket without holding it', async () => {
  const chat = await seedChat()
  const ticket = await seedTicket(chat, false)
  await whileChatIsHeld(chat.id, () => links.linkTicketToConversation(ticket, chat.id, admin))
  const linked = await db
    .select()
    .from(ticketConversations)
    .where(eq(ticketConversations.ticketId, ticket))
  expect(linked).toMatchObject([{ conversationId: chat.id }])
})

it('deletes a message without holding it while a workflow has the chat', async () => {
  const chat = await seedChat({ lastMessagePreview: 'Please ignore this' })
  const [message] = await db
    .insert(conversationMessages)
    .values({
      conversationId: chat.id,
      principalId: chat.visitorPrincipalId,
      senderType: 'visitor',
      content: 'Please ignore this',
    })
    .returning()
  await whileChatIsHeld(chat.id, () => messages.deleteConversationMessage(message!.id, admin))
  const [deleted] = await db
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.id, message!.id))
  expect(deleted!.deletedAt).not.toBeNull()
})

it('edits the newest reply without holding it while it is being deleted', async () => {
  const chat = await seedChat({ lastMessagePreview: 'Your refund is on its wya' })
  const [author] = await db
    .insert(principal)
    .values({ role: 'admin', type: 'user', createdAt: new Date() })
    .returning()
  const [reply] = await db
    .insert(conversationMessages)
    .values({
      conversationId: chat.id,
      principalId: author!.id,
      senderType: 'agent',
      content: 'Your refund is on its wya',
    })
    .returning()
  await whileChatIsHeld(chat.id, () =>
    edits.editConversationMessage(reply!.id, 'Your refund is on its way', null, {
      ...admin,
      principalId: author!.id,
    })
  )
  const [after] = await db.select().from(conversations).where(eq(conversations.id, chat.id))
  expect(after!.lastMessagePreview).toBe('Your refund is on its way')
})

it('removes a former teammate without holding their replies', async () => {
  const [former] = await db
    .insert(principal)
    .values({ role: 'user', type: 'user', createdAt: new Date() })
    .returning()
  const chat = await seedChat({ assignedAgentPrincipalId: former!.id })
  await db.insert(conversationMessages).values({
    conversationId: chat.id,
    principalId: former!.id,
    senderType: 'agent',
    content: 'Your refund is on its way',
  })
  await whileChatIsHeld(chat.id, () => people.removePortalUser(former!.id))
  const [after] = await db.select().from(conversations).where(eq(conversations.id, chat.id))
  expect(after!.assignedAgentPrincipalId).toBeNull()
})

it('removes a former teammate without holding the ticket of their test customer', async () => {
  const [former] = await db
    .insert(principal)
    .values({ role: 'user', type: 'user', createdAt: new Date() })
    .returning()
  const chat = await seedChat()
  await db
    .update(principal)
    .set({ testOwnerPrincipalId: former!.id })
    .where(eq(principal.id, chat.visitorPrincipalId))
  await seedTicket(chat, true)
  await whileChatIsHeld(chat.id, () => people.removePortalUser(former!.id))
  expect(await db.select().from(conversations).where(eq(conversations.id, chat.id))).toEqual([])
})

it('deletes test conversations without holding their tickets', async () => {
  const chat = await seedChat()
  await db
    .update(principal)
    .set({ testOwnerPrincipalId: admin.principalId })
    .where(eq(principal.id, chat.visitorPrincipalId))
  const ticket = await seedTicket(chat, true)
  await whileChatIsHeld(chat.id, () => testData.deleteTestConversations(admin))
  expect(await db.select().from(conversations).where(eq(conversations.id, chat.id))).toEqual([])
  expect(await db.select().from(tickets).where(eq(tickets.id, ticket))).toEqual([])
})

it('lets a workflow save its subject while removing the same visitor', async () => {
  const chat = await seedChat()
  const workflow = await rule(plain)
  let run!: ReturnType<typeof engine.runWorkflow>
  let removal!: Promise<void>
  try {
    await db.transaction(async (gate) => {
      // Stop the insert after the chat lock but before its subject foreign key.
      await gate.execute(sql`lock table workflow_runs in share mode`)
      const [me] = getExecuteRows<{ pid: number }>(
        await gate.execute(sql`select pg_backend_pid() pid`)
      )
      run = engine.runWorkflow(workflow, makeConditionContext(), {
        conversationId: chat.id,
        subjectPrincipalId: chat.visitorPrincipalId,
      })
      run.catch(() => {})
      await blockedBy(me!.pid, 1)
      const [writer] =
        await pool`select pid from pg_stat_activity where ${me!.pid} = any(pg_blocking_pids(pid))`
      removal = people.removePortalUser(chat.visitorPrincipalId)
      removal.catch(() => {})
      await blockedBy(writer!.pid, 1)
    })
  } finally {
    await Promise.allSettled([run, removal])
  }
  expect((await run)?.state).toBe('done')
  await removal
  const [saved] = await db
    .select()
    .from(workflowRuns)
    .where(eq(workflowRuns.conversationId, chat.id))
  expect(saved?.subjectPrincipalId).toBeNull()
})

it('lets a run finish its timeline while its subject is being removed', async () => {
  const chat = await seedChat()
  const workflow = await rule(plain)
  const [run] = await db
    .insert(workflowRuns)
    .values({
      workflowId: workflow.id,
      conversationId: chat.id,
      subjectPrincipalId: chat.visitorPrincipalId,
      customerFacing: false,
      state: 'running',
      graph: plain,
      cursor: {},
    })
    .returning()

  let completion!: ReturnType<typeof engine.completeRunning>
  let removal!: Promise<void>
  try {
    await db.transaction(async (gate) => {
      // Completion owns the run until its timeline entry commits.
      await gate.execute(sql`lock table workflow_run_events in share mode`)
      const [me] = getExecuteRows<{ pid: number }>(
        await gate.execute(sql`select pg_backend_pid() pid`)
      )
      completion = engine.completeRunning(run!)
      completion.catch(() => {})
      await blockedBy(me!.pid, 1)
      const [writer] =
        await pool`select pid from pg_stat_activity where ${me!.pid} = any(pg_blocking_pids(pid))`
      removal = people.removePortalUser(chat.visitorPrincipalId)
      removal.catch(() => {})
      await blockedBy(writer!.pid, 1)
    })
  } finally {
    await Promise.allSettled([completion, removal])
  }
  expect((await completion)?.state).toBe('done')
  await removal
  const entries =
    await pool`select kind, subject_principal_id from workflow_run_events where run_id=${toUuid(run!.id)}`
  expect([...entries]).toEqual([{ kind: 'completed', subject_principal_id: null }])
})

it('locks the chat of a guest run before a spam deletion can cascade', async () => {
  const chat = await seedChat({ status: 'closed', endReason: 'spam' })
  const [author] = await db
    .insert(principal)
    .values({ role: 'user', type: 'user', createdAt: new Date() })
    .returning()
  const workflow = await rule(plain)
  await db.insert(conversationMessages).values({
    conversationId: chat.id,
    principalId: author!.id,
    senderType: 'visitor',
    content: 'I have the same issue',
  })
  await db.insert(workflowRuns).values({
    workflowId: workflow.id,
    conversationId: chat.id,
    subjectPrincipalId: author!.id,
    customerFacing: false,
    state: 'done',
    graph: plain,
    cursor: {},
  })
  let removal!: Promise<void>
  let deletion!: Promise<void>
  try {
    await db.transaction(async (gate) => {
      // Pause removal before it moves messages to the placeholder.
      await gate.execute(sql`lock table posts in share mode`)
      const [me] = getExecuteRows<{ pid: number }>(
        await gate.execute(sql`select pg_backend_pid() pid`)
      )
      removal = people.removePortalUser(author!.id)
      removal.catch(() => {})
      await blockedBy(me!.pid, 1)
      const [writer] =
        await pool`select pid from pg_stat_activity where ${me!.pid} = any(pg_blocking_pids(pid))`
      deletion = messages.deleteConversationPermanently(chat.id, admin)
      deletion.catch(() => {})
      await blockedBy(writer!.pid, 1)
    })
  } finally {
    await Promise.allSettled([removal, deletion])
  }
  await removal
  await deletion
  expect(await db.select().from(conversations).where(eq(conversations.id, chat.id))).toEqual([])
})

it('lets an in-flight reply finish before removing the owner of a test chat', async () => {
  const [former] = await db
    .insert(principal)
    .values({ role: 'user', type: 'user', createdAt: new Date() })
    .returning()
  const chat = await seedChat()
  await db
    .update(principal)
    .set({ testOwnerPrincipalId: former!.id })
    .where(eq(principal.id, chat.visitorPrincipalId))

  let removal!: Promise<void>
  try {
    await db.transaction(async (tx) => {
      // The message foreign key holds key share until the preview is updated.
      await tx.insert(conversationMessages).values({
        conversationId: chat.id,
        principalId: admin.principalId,
        senderType: 'agent',
        content: 'Thanks for checking',
      })
      const [me] = getExecuteRows<{ pid: number }>(
        await tx.execute(sql`select pg_backend_pid() pid`)
      )
      removal = people.removePortalUser(former!.id)
      removal.catch(() => {})
      await blockedBy(me!.pid, 1)
      await tx
        .update(conversations)
        .set({ lastMessageAt: new Date() })
        .where(eq(conversations.id, chat.id))
    })
  } finally {
    await removal
  }
  expect(await db.select().from(conversations).where(eq(conversations.id, chat.id))).toEqual([])
})

it.each(['direct', 'tracker'])(
  'lets a %s status sync post its notice before deleting the paired test chat',
  async (source) => {
    const chat = await seedChat()
    await db
      .update(principal)
      .set({ testOwnerPrincipalId: createId('principal') })
      .where(eq(principal.id, chat.visitorPrincipalId))
    const ticket = await seedTicket(chat, true)
    const target = source === 'tracker' ? await seedTicket(chat, false) : ticket
    if (source === 'tracker') {
      await db.update(tickets).set({ type: 'tracker' }).where(eq(tickets.id, target))
      await db.insert(ticketLinks).values({ trackerTicketId: target, linkedTicketId: ticket })
    }
    const [closed] = await db
      .insert(ticketStatuses)
      .values({ name: 'Closed', slug: randomUUID(), category: 'closed', position: 2 })
      .returning()

    let change!: Promise<void>
    let deletion!: Promise<number>
    try {
      await db.transaction(async (gate) => {
        // Stop the real sync after the ticket update, before the notice.
        await gate.execute(sql`lock table ticket_activity in share mode`)
        const [me] = getExecuteRows<{ pid: number }>(
          await gate.execute(sql`select pg_backend_pid() pid`)
        )
        let syncPid = 0
        change = db.transaction(async (tx) => {
          const [writer] = getExecuteRows<{ pid: number }>(
            await tx.execute(sql`select pg_backend_pid() pid`)
          )
          syncPid = writer!.pid
          await sync.applySyncedTicketStatus(tx, target, closed!.id, admin.principalId!)
        })
        change.catch(() => {})
        await blockedBy(me!.pid, 1)
        deletion = testData.deleteTestConversations(admin)
        deletion.catch(() => {})
        await blockedBy(syncPid, 1)
      })
    } finally {
      await Promise.allSettled([change, deletion])
    }
    await change
    expect(await deletion).toBeGreaterThan(0)
    expect(await db.select().from(conversations).where(eq(conversations.id, chat.id))).toEqual([])
    expect(await db.select().from(tickets).where(eq(tickets.id, ticket))).toEqual([])
  }
)

it('lets a ticket sync finish while the same pair is linked again', async () => {
  const chat = await seedChat()
  const ticket = await seedTicket(chat, true)
  const [closed] = await db
    .insert(ticketStatuses)
    .values({ name: 'Closed', slug: randomUUID(), category: 'closed', position: 2 })
    .returning()
  let link!: Promise<void>
  await db.transaction(async (tx) => {
    await tx.select().from(tickets).where(eq(tickets.id, ticket)).for('update')
    const [me] = getExecuteRows<{ pid: number }>(await tx.execute(sql`select pg_backend_pid() pid`))
    link = links.linkTicketToConversation(ticket, chat.id, admin)
    link.catch(() => {})
    await blockedBy(me!.pid, 1)
    await tx.execute(sql`set local lock_timeout='500ms'`)
    // Its notice needs the conversation that the link already holds.
    await sync.applySyncedTicketStatus(tx, ticket, closed!.id, admin.principalId!)
  })
  await expect(link).rejects.toMatchObject({ code: 'ALREADY_LINKED' })
  const notices = await db
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, chat.id))
  expect(notices).toHaveLength(1)
})

it('retires a reminder that no longer applies without holding its ticket', async () => {
  const chat = await seedChat()
  const ticket = await seedTicket(chat, true, true)
  const workflow = await rule(plain)
  const [job] = await db
    .insert(jobQueue)
    .values({
      jobId: randomUUID(),
      queue: 'workflow-dispatch',
      payload: {},
      status: 'running',
      leaseToken: randomUUID(),
      lockedUntil: ago(-10),
      attempts: 2,
      maxAttempts: 3,
    })
    .returning()
  const jobId = String(job!.id)
  const [run] = await db
    .insert(workflowRuns)
    .values({
      workflowId: workflow.id,
      conversationId: chat.id,
      customerFacing: false,
      state: 'running',
      graph: plain,
      cursor: {
        checkpoint: {
          jobId,
          token: randomUUID(),
          next: 0,
          plan: { status: 'done', actions: [urgent.action], visitedNodeIds: ['start', 'urgent'] },
        },
      },
    })
    .returning()
  await whileChatIsHeld(chat.id, () =>
    recovery.recoverJobRun(
      { ...job!, id: jobId, payload: {} } as unknown as Parameters<
        typeof recovery.recoverJobRun
      >[0],
      run!.id,
      warning(chat.id, 'time_to_resolve', ticket)
    )
  )
  const [after] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, run!.id))
  expect(after!.state).toBe('interrupted')
  expect(applyAction).not.toHaveBeenCalled()
})

it.each(['deadline', 'silence', 'manual'] as const)(
  'makes the second of two %s starts wait for the first',
  async (kind) => {
    const chat = await seedChat({
      lastMessageAt: ago(120),
      waitingSince: null,
      slaApplied: { ...policy, firstResponseDueAt: due },
    })
    const rules =
      kind === 'silence'
        ? [1, 2].map(() =>
            rule(watching, 'conversation.customer_unresponsive', {
              inactivityMinutes: 60,
              inactivitySeconds: 3600,
            })
          )
        : [1, 2].map(() => rule(kind === 'manual' ? plain : watching))
    let runs: ReturnType<typeof engine.runWorkflow>[] = []
    await db.transaction(async (tx) => {
      // Every start reads or writes one of these after its first lock on the
      // chat. Two shared locks could then never both become exclusive.
      await tx.execute(
        sql`lock table conversation_messages, events, workflow_runs in access exclusive mode`
      )
      runs = (await Promise.all(rules)).map((workflow) =>
        engine.runWorkflow(workflow, makeConditionContext(), {
          conversationId: chat.id,
          ...(kind === 'deadline'
            ? { slaWarning: warning(chat.id, 'first_response') }
            : kind === 'manual'
              ? { manual: true }
              : { silenceSinceAt: chat.lastMessageAt!.toISOString() }),
        })
      )
      for (const run of runs) run.catch(() => {})
      await vi.waitFor(
        async () => {
          const waiting = await pool`select 1 from pg_stat_activity
            where datname=current_database() and cardinality(pg_blocking_pids(pid)) > 0`
          expect(waiting.length).toBeGreaterThanOrEqual(2)
        },
        { timeout: 5000 }
      )
    })
    expect((await Promise.all(runs)).map((run) => run?.state)).toEqual(
      kind === 'manual' ? ['done', 'done'] : ['waiting', 'waiting']
    )
  }
)
