import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId, toUuid, type ConversationId, type PrincipalId } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import {
  conversationMessages,
  conversationTagAssignments,
  conversationTags,
  conversations,
  eq,
  events,
  jobQueue,
  principal,
  sql,
  settings,
  teams,
  ticketConversations,
  ticketLinks,
  ticketStatuses,
  tickets,
  workflowRunEvents,
  workflowRuns,
  workflows,
} from '@/lib/server/db'
import type { SlaApproachingBreachEvent } from '@/lib/server/events/types'
import type { Actor } from '@/lib/server/policy/types'
import { resolveActorPermissions } from '@/lib/server/policy/permissions'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import type { WorkflowAction } from '../action.executor'
import { assistantGraph, makeConditionContext } from './workflow-test-utils'

const schema = 'chat_lock_' + randomUUID().replaceAll('-', '')
const pool = postgres(requireTestDatabaseUrl(), {
  max: 5,
  prepare: false,
  onnotice: () => {},
  connection: { search_path: schema + ',public', application_name: schema },
})
const db = createDbFromSql(pool)
const applyAction = vi.fn()
const githubSender = vi.fn()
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
  '../../assistant/assistant-liveness': () => ({ assistantLiveness: async () => 'live' }),
  '../../conversation/conversation.email-store': () => ({
    resolvePrincipalIdByChannelIdentity: githubSender,
  }),
  '../action.executor': async () => ({
    ...(await vi.importActual<typeof import('../action.executor')>('../action.executor')),
    applyAction,
  }),
  '@/lib/server/domains/settings/settings.workflows': () => ({
    getWorkflowAbandonedAutoCloseSettings: async () => ({ enabled: false }),
  }),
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
    'api_keys',
    'teams',
    'settings',
    'posts',
    'conversations',
    'conversation_attribute_definitions',
    'conversation_messages',
    'conversation_tags',
    'conversation_tag_assignments',
    'tickets',
    'ticket_types',
    'ticket_subscriptions',
    'ticket_statuses',
    'ticket_conversations',
    'ticket_links',
    'ticket_activity',
    'events',
    'job_queue',
    'kv_store',
    'workflows',
    'workflow_runs',
    'workflow_versions',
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

async function blockedBy(pid: number, count: number, query = '%') {
  return vi.waitFor(
    async () => {
      const rows = await pool<{ pid: number }[]>`select pid from pg_stat_activity
        where application_name = ${schema} and query ilike ${query}
          and ${pid} = any(pg_blocking_pids(pid))`
      expect(rows.length).toBeGreaterThanOrEqual(count)
      return rows
    },
    { timeout: 5000 }
  )
}

async function waitingSurvey(
  conversationId: ConversationId,
  rating: number,
  action?: WorkflowAction,
  declined = false,
  delayed = false
) {
  const graph = {
    nodes: [
      { id: 'start', type: 'trigger' },
      {
        id: 'ask',
        type: 'request_csat',
        body: { type: 'doc', content: [] },
        allowTypingInterrupt: false,
      },
      ...(declined ? [{ id: 'ai', type: 'let_assistant_answer' }] : []),
      ...(delayed ? [{ id: 'pause', type: 'wait', seconds: 3600 }] : []),
      ...(action ? [{ id: 'follow', type: 'action', action }] : []),
    ],
    edges: [
      { from: 'start', to: 'ask' },
      ...(action
        ? [
            {
              from: 'ask',
              to: declined ? 'ai' : delayed ? 'pause' : 'follow',
              branch: String(rating),
            },
          ]
        : []),
      ...(delayed ? [{ from: 'pause', to: 'follow' }] : []),
      ...(declined ? [{ from: 'ai', to: 'follow', branch: 'escalated' }] : []),
    ],
  }
  const [workflow] = await db
    .insert(workflows)
    .values({
      name: 'Survey',
      class: 'customer_facing',
      triggerType: 'conversation.status_changed',
      status: 'live',
      graph,
    })
    .returning()
  const [run] = await db
    .insert(workflowRuns)
    .values({
      workflowId: workflow.id,
      conversationId,
      customerFacing: true,
      state: 'waiting',
      graph,
      cursor: {
        waitKind: 'input',
        blockKind: 'csat',
        resumeNodeId: 'ask',
        waitSeq: 1,
        waitStartedAt: ago(3).toISOString(),
      },
    })
    .returning()
  return {
    id: run.id,
    resume: (comment?: string) =>
      engine.resumeWorkflowRun(run.id, {
        blockAnswer: { kind: 'csat', rating, comment },
        claimEvent: 'block_engaged',
      }),
  }
}

it.each(['add_tag', 'remove_tag'] as const)(
  'holds the conversation lock through %s after restoring a missing score',
  async (type) => {
    const chat = await seedChat({ status: 'closed', resolvedAt: ago(5) })
    const [tag] = await db.insert(conversationTags).values({ name: randomUUID() }).returning()
    if (type === 'remove_tag')
      await db
        .insert(conversationTagAssignments)
        .values({ conversationId: chat.id, conversationTagId: tag.id })
    const run = await waitingSurvey(chat.id, 5, { type, tagId: tag.id })
    const executor =
      await vi.importActual<typeof import('../action.executor')>('../action.executor')
    applyAction.mockImplementation(executor.applyAction)
    let result!: ReturnType<typeof run.resume>
    const unlocked = await db.transaction(async (tx) => {
      const [me] = getExecuteRows<{ pid: number }>(
        await tx.execute(sql`select pg_backend_pid() pid`)
      )
      await tx.execute(sql`lock table conversation_tag_assignments in share mode`)
      result = run.resume()
      result.catch(() => {})
      await blockedBy(me.pid, 1, '%conversation_tag_assignments%')
      return tx
        .select()
        .from(conversations)
        .where(eq(conversations.id, chat.id))
        .for('update', { skipLocked: true })
    })
    expect((await result)?.state).toBe('done')
    expect(unlocked).toHaveLength(0)
    const [after] = await db.select().from(conversations).where(eq(conversations.id, chat.id))
    expect(after.csatRating).toBe(5)
    const tags = await db
      .select()
      .from(conversationTagAssignments)
      .where(eq(conversationTagAssignments.conversationId, chat.id))
    expect(tags).toHaveLength(type === 'add_tag' ? 1 : 0)
  }
)

it.each([5, 1])('keeps a rating of %i saved while an older 5 is restored', async (newer) => {
  const chat = await seedChat({ status: 'closed', resolvedAt: ago(5) })
  const run = await waitingSurvey(chat.id, 5, { type: 'add_note', body: 'Later' }, false, true)
  const executor = await vi.importActual<typeof import('../action.executor')>('../action.executor')
  let result!: ReturnType<typeof run.resume>
  await db.transaction(async (tx) => {
    const [me] = getExecuteRows<{ pid: number }>(await tx.execute(sql`select pg_backend_pid() pid`))
    applyAction.mockImplementation(async (action, ctx) => {
      if (action.type === 'record_csat')
        await tx
          .update(conversations)
          .set({ csatRating: newer, csatComment: 'Newer', csatSubmittedAt: new Date() })
          .where(eq(conversations.id, chat.id))
      return executor.applyAction(action, ctx)
    })
    result = run.resume('Older')
    result.catch(() => {})
    await blockedBy(me.pid, 1)
  })
  // The branch for the older score may only go on if the newer one agrees.
  expect((await result)?.state).toBe(newer === 5 ? 'waiting' : 'interrupted')
  const [after] = await db.select().from(conversations).where(eq(conversations.id, chat.id))
  expect(after).toMatchObject({ csatRating: newer, csatComment: 'Newer' })
})

it.each([5, 1])('sees a rating of %i saved just before an older 5 is restored', async (newer) => {
  const chat = await seedChat({ status: 'closed', resolvedAt: ago(5) })
  const run = await waitingSurvey(chat.id, 5, { type: 'add_note', body: 'Later' }, false, true)
  const executor = await vi.importActual<typeof import('../action.executor')>('../action.executor')
  applyAction.mockImplementation(async (action, ctx) => {
    if (action.type === 'record_csat')
      await db
        .update(conversations)
        .set({ csatRating: newer, csatComment: 'Newer', csatSubmittedAt: new Date() })
        .where(eq(conversations.id, chat.id))
    return executor.applyAction(action, ctx)
  })
  expect((await run.resume('Older'))?.state).toBe(newer === 5 ? 'waiting' : 'interrupted')
  const [after] = await db.select().from(conversations).where(eq(conversations.id, chat.id))
  expect(after).toMatchObject({ csatRating: newer, csatComment: 'Newer' })
})

it.each([
  ['add_tag', 1, false],
  ['remove_tag', 5, false],
  ['add_tag', 5, true],
  ['remove_tag', 1, true],
  ['add_note', 1, false],
  ['convert_to_ticket', 1, false],
  ['record_csat', 5, false],
] as const)(
  'rechecks the close and score at %s (rating %i, assistant declined %s)',
  async (step, rating, declined) => {
    const repair = step === 'record_csat'
    const chat = await seedChat({
      status: 'closed',
      resolvedAt: ago(5),
      csatRating: repair ? null : rating,
      csatSubmittedAt: repair ? null : ago(1),
    })
    let followUp: WorkflowAction | undefined
    if (step === 'add_tag' || step === 'remove_tag') {
      const [tag] = await db.insert(conversationTags).values({ name: randomUUID() }).returning()
      if (step === 'remove_tag')
        await db
          .insert(conversationTagAssignments)
          .values({ conversationId: chat.id, conversationTagId: tag.id })
      followUp = { type: step, tagId: tag.id }
    } else if (step === 'convert_to_ticket') {
      await db.insert(ticketStatuses).values({
        name: 'Open',
        slug: randomUUID(),
        category: 'open',
        position: 1,
        isDefault: true,
      })
      followUp = { type: step }
    } else if (step === 'add_note') {
      followUp = { type: step, body: 'Check back' }
    }
    const run = await waitingSurvey(chat.id, rating, followUp, declined)
    const executor =
      await vi.importActual<typeof import('../action.executor')>('../action.executor')
    let result!: ReturnType<typeof engine.resumeWorkflowRun>
    await db.transaction(async (tx) => {
      const [me] = getExecuteRows<{ pid: number }>(
        await tx.execute(sql`select pg_backend_pid() pid`)
      )
      // Start the competing write after the engine has selected and checked the branch.
      applyAction.mockImplementation(async (action, ctx) => {
        if (action.type === 'let_assistant_answer') return { assistantDeclined: true }
        if (action.type === step) {
          const target = eq(conversations.id, chat.id)
          if (repair) {
            await tx.update(conversations).set({ status: 'open', resolvedAt: null }).where(target)
            await tx
              .update(conversations)
              .set({ status: 'closed', resolvedAt: new Date() })
              .where(target)
          } else {
            await tx
              .update(conversations)
              .set({ csatRating: rating === 1 ? 5 : 1 })
              .where(target)
            // Also stop an unguarded tag write until the correction commits.
            if (step === 'add_tag' || step === 'remove_tag')
              await tx.execute(sql`lock table conversation_tag_assignments in share mode`)
          }
        }
        return executor.applyAction(action, ctx)
      })
      result = run.resume()
      result.catch(() => {})
      await blockedBy(me.pid, 1)
    })
    const ended = await result
    if (repair) {
      const [after] = await db.select().from(conversations).where(eq(conversations.id, chat.id))
      expect(after).toMatchObject({ csatRating: null, csatSubmittedAt: null })
      expect(await db.select().from(events).where(eq(events.entityId, chat.id))).toHaveLength(0)
    } else if (step === 'add_note') {
      const notes = await db
        .select()
        .from(conversationMessages)
        .where(eq(conversationMessages.conversationId, chat.id))
      expect(notes).toHaveLength(0)
    } else if (step === 'convert_to_ticket') {
      const links = await db
        .select()
        .from(ticketConversations)
        .where(eq(ticketConversations.conversationId, chat.id))
      expect(links).toHaveLength(0)
    } else {
      const tags = await db
        .select()
        .from(conversationTagAssignments)
        .where(eq(conversationTagAssignments.conversationId, chat.id))
      expect(tags).toHaveLength(step === 'remove_tag' ? 1 : 0)
    }
    expect(ended?.state).toBe('interrupted')
    const history = await db
      .select()
      .from(workflowRunEvents)
      .where(eq(workflowRunEvents.runId, run.id))
    expect(history.map((row) => row.kind)).toContain('rating_superseded')
  }
)

it.each(['team', 'ticket'])(
  'observes the concurrent %s change before committing the step',
  async (kind) => {
    const chat = await seedChat()
    if (kind === 'ticket')
      await db.insert(settings).values({ name: 'Support', slug: 'support', createdAt: new Date() })
    const [team, fallback] = await db
      .insert(teams)
      .values([{ name: 'Old' }, { name: 'New' }])
      .returning()
    const ticket = await seedTicket(chat, false)
    const [status] = await db
      .insert(ticketStatuses)
      .values({ name: 'Working', slug: randomUUID(), category: 'open', position: 2 })
      .returning()
    const route = { type: 'assign_team', teamId: team.id } as const
    const change = { type: 'set_ticket_status', statusId: status.id } as const
    const [workflow] = await db
      .insert(workflows)
      .values({
        name: 'Support',
        status: 'live',
        class: 'background',
        triggerType: 'conversation.created',
        graph: {
          ...plain,
          nodes: [plain.nodes[0], { ...urgent, action: kind === 'team' ? route : change }],
        },
      })
      .returning()
    const ctx = makeConditionContext({ ticket: null })
    ctx.conversation.assignedTeamId = null
    const executor =
      await vi.importActual<typeof import('../action.executor')>('../action.executor')
    applyAction.mockImplementation(executor.applyAction)
    const checkpoints = await import('../workflow-checkpoint')
    const { AssignmentOrder } = await import('../workflow-assignment')
    const order = new AssignmentOrder()
    const turn = order.reserve({ status: 'completed', actions: [kind === 'team' ? route : change] })
    let result!: ReturnType<typeof engine.runWorkflow>
    const holds = checkpoints.holdsClaim
    try {
      await db.transaction(async (tx) => {
        const [me] = getExecuteRows<{ pid: number }>(
          await tx.execute(sql`select pg_backend_pid() pid`)
        )
        // Start the competing write after the run insert. A premature skip
        // blocks on history instead of the conversation or target.
        vi.spyOn(checkpoints, 'holdsClaim').mockImplementationOnce(async (run) => {
          await tx.execute(sql`lock table workflow_run_events in access exclusive mode`)
          if (kind === 'team')
            await tx.update(teams).set({ deletedAt: new Date() }).where(eq(teams.id, team.id))
          else {
            await tx
              .select()
              .from(conversations)
              .where(eq(conversations.id, chat.id))
              .for('no key update')
            await tx
              .insert(ticketConversations)
              .values({ ticketId: ticket, conversationId: chat.id, ticketType: 'customer' })
          }
          return holds(run)
        })
        result = engine.runWorkflow(workflow, ctx, { conversationId: chat.id, assignment: turn })
        result.catch(() => {})
        await blockedBy(me.pid, 1)
      })
    } finally {
      vi.restoreAllMocks()
    }
    const run = await result
    const history = await db
      .select()
      .from(workflowRunEvents)
      .where(eq(workflowRunEvents.runId, run!.id))
    expect(history.map((row) => row.kind)).toEqual(
      kind === 'team'
        ? ['started', 'assignment_skipped:missing_team', 'completed']
        : ['started', 'completed']
    )
    if (kind === 'ticket') {
      const [updated] = await db.select().from(tickets).where(eq(tickets.id, ticket))
      expect(updated.statusId).toBe(status.id)
    } else {
      const [current] = await db.select().from(conversations).where(eq(conversations.id, chat.id))
      expect(current.assignedTeamId).toBeNull()
      const [second] = await db
        .insert(workflows)
        .values({
          name: 'Fallback',
          status: 'live',
          class: 'background',
          triggerType: 'conversation.created',
          graph: {
            ...plain,
            nodes: [plain.nodes[0], { ...urgent, action: { ...route, teamId: fallback.id } }],
          },
        })
        .returning()
      await engine.runWorkflow(second, ctx, {
        conversationId: chat.id,
        assignment: order.reserve({
          status: 'completed',
          actions: [{ ...route, teamId: fallback.id }],
        }),
      })
      const [assigned] = await db.select().from(conversations).where(eq(conversations.id, chat.id))
      expect(assigned.assignedTeamId).toBe(fallback.id)
    }
  }
)

it('interrupts before parking when a public reply commits during the first AI wait count', async () => {
  const chat = await seedChat()
  const [workflow] = await db
    .insert(workflows)
    .values({
      name: 'Help',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      status: 'live',
      graph: { ...assistantGraph() },
    })
    .returning()
  await db.insert(conversationMessages).values({
    conversationId: chat.id,
    senderType: 'visitor',
    content: 'Where is my order?',
    createdAt: ago(1),
  })
  const { previewAssistantTurnForConversation } =
    await import('../../assistant/assistant.orchestrator')
  expect(await previewAssistantTurnForConversation(chat.id, { surface: 'workflow_step' })).toBe(
    'eligible'
  )
  const executor = await vi.importActual<typeof import('../action.executor')>('../action.executor')
  let result!: ReturnType<typeof engine.runWorkflow>
  await db.transaction(async (gate) => {
    const [me] = getExecuteRows<{ pid: number }>(
      await gate.execute(sql`select pg_backend_pid() pid`)
    )
    await gate.execute(sql`lock table api_keys in access exclusive mode`)
    applyAction.mockImplementationOnce((action, ctx) =>
      executor.applyAction(action, { ...ctx, deferAssistant: true })
    )
    result = engine.runWorkflow(workflow, makeConditionContext(), {
      conversationId: chat.id,
      fromConversationCreated: true,
    })
    result.catch(() => {})
    await blockedBy(me.pid, 1, '%count(%conversation_messages%api_keys%')
    await db
      .insert(conversationMessages)
      .values({ conversationId: chat.id, senderType: 'agent', content: 'On the way.' })
  })
  const run = await result
  expect(await previewAssistantTurnForConversation(chat.id, { surface: 'workflow_step' })).toBe(
    'declined'
  )
  expect(run?.state).toBe('interrupted')
  await engine.resumeWorkflowRun(run!.id, {
    assistantOutcome: 'escalated',
    claimEvent: 'swept_assistant_expired',
  })
  const history = await db
    .select()
    .from(workflowRunEvents)
    .where(eq(workflowRunEvents.runId, run!.id))
  expect(history.map((row) => row.kind)).toEqual(['started', 'interrupted:teammate_replied'])
})

it('stops an AI wait when a teammate answers between eligibility and parking', async () => {
  const chat = await seedChat()
  const [workflow] = await db
    .insert(workflows)
    .values({
      name: 'Check an order',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      status: 'live',
      graph: { ...assistantGraph() },
    })
    .returning()
  await db.insert(conversationMessages).values({
    conversationId: chat.id,
    senderType: 'visitor',
    content: 'Where is my order?',
    createdAt: ago(1),
  })
  applyAction.mockImplementationOnce(async () => {
    await db.insert(conversationMessages).values({
      conversationId: chat.id,
      senderType: 'agent',
      content: 'It shipped today.',
    })
    return { label: 'handed to assistant' }
  })
  const run = await engine.runWorkflow(workflow, makeConditionContext(), {
    conversationId: chat.id,
    fromConversationCreated: true,
  })
  await engine.resumeWorkflowRun(run!.id, {
    assistantOutcome: 'escalated',
    claimEvent: 'swept_assistant_expired',
  })
  const [after] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, run!.id))
  expect(after.state).toBe('interrupted')
  const history = await db
    .select()
    .from(workflowRunEvents)
    .where(eq(workflowRunEvents.runId, run!.id))
  expect(history.map((e) => e.kind)).toContain('interrupted:teammate_replied')
})

it('waits for a teammate reply in flight when the assistant declines', async () => {
  const chat = await seedChat()
  await db.insert(conversationMessages).values({
    conversationId: chat.id,
    principalId: chat.visitorPrincipalId,
    senderType: 'visitor',
    content: 'Where is my refund?',
    createdAt: ago(1),
  })
  const [teammate] = await db
    .insert(principal)
    .values({ role: 'member', type: 'user', createdAt: new Date() })
    .returning()
  const [workflow] = await db
    .insert(workflows)
    .values({
      name: 'Refund help',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      status: 'live',
      graph: { ...assistantGraph() },
    })
    .returning()

  let run!: ReturnType<typeof engine.runWorkflow>
  try {
    await db.transaction(async (writer) => {
      const [me] = getExecuteRows<{ pid: number }>(
        await writer.execute(sql`select pg_backend_pid() pid`)
      )
      // Let the run take its initial chat lock first. Only the decline
      // decision should contend with this uncommitted reply.
      applyAction.mockImplementationOnce(async () => {
        await writer
          .select()
          .from(conversations)
          .where(eq(conversations.id, chat.id))
          .for('no key update')
        await writer.insert(conversationMessages).values({
          conversationId: chat.id,
          principalId: teammate!.id,
          senderType: 'agent',
          content: 'Your refund has been sent.',
        })
        return { label: 'assistant declined', assistantDeclined: true }
      })
      run = engine.runWorkflow(workflow!, makeConditionContext(), {
        conversationId: chat.id,
        fromConversationCreated: true,
      })
      run.catch(() => {})
      await blockedBy(me!.pid, 1, '%from "conversations"%for no key update%')
    })
  } finally {
    await Promise.allSettled([run])
  }
  expect((await run)?.state).toBe('interrupted')
  expect(applyAction.mock.calls.map(([action]) => action.type)).toEqual(['let_assistant_answer'])
})

it.each([
  ['answers a question that was deleted', true, 'interrupted'],
  ['opened the chat', false, 'done'],
] as const)('after a decline, a teammate who %s', async (_name, asked, state) => {
  const chat = await seedChat()
  const message = { conversationId: chat.id, content: 'Where is my refund?' }
  if (asked)
    await db.insert(conversationMessages).values({
      ...message,
      principalId: chat.visitorPrincipalId,
      senderType: 'visitor',
      createdAt: ago(2),
      deletedAt: ago(0),
    })
  const [teammate] = await db
    .insert(principal)
    .values({ role: 'member', type: 'user', createdAt: new Date() })
    .returning()
  await db.insert(conversationMessages).values({
    ...message,
    principalId: teammate!.id,
    senderType: 'agent',
    createdAt: ago(1),
  })
  const [workflow] = await db
    .insert(workflows)
    .values({
      name: 'Refund help',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      status: 'live',
      graph: { ...assistantGraph() },
    })
    .returning()
  applyAction.mockResolvedValueOnce({ label: 'assistant declined', assistantDeclined: true })
  const run = await engine.runWorkflow(workflow!, makeConditionContext(), {
    conversationId: chat.id,
    fromConversationCreated: true,
  })
  expect(run?.state).toBe(state)
})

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

it.each([
  'GitHub comment',
  'visitor reply',
  'handoff note',
  'agent note',
  'assistant reply',
  'proposal note',
  'ticket note',
  'ticket notice',
  'status sync',
  'post suggestion',
  'agent reply',
] as const)('locks the parent before inserting the %s', async (kind) => {
  const chat = await seedChat({ status: 'closed', endReason: 'spam' })
  const [agent] = await db
    .insert(principal)
    .values({ role: 'admin', type: 'user', createdAt: new Date() })
    .returning()
  const author = { principalId: agent!.id }
  const actor = { ...admin, principalId: agent!.id }
  const ticketId =
    kind === 'ticket note' || kind === 'ticket notice' ? await seedTicket(chat, false) : null
  const write = async () => {
    switch (kind) {
      case 'visitor reply': {
        const visitor = { principalId: chat.visitorPrincipalId! }
        return messages.sendVisitorMessage(
          { conversationId: chat.id, content: 'Thanks' },
          visitor,
          { ...visitor, role: 'user', principalType: 'anonymous', segmentIds: new Set() }
        )
      }
      case 'handoff note':
        return db.transaction(async (tx) => {
          await tx
            .select()
            .from(conversations)
            .where(eq(conversations.id, chat.id))
            .for('no key update')
          await messages.appendAssistantHandoffNote(
            chat.id,
            {
              reason: 'explicit_request',
              customerNeed: 'Help',
              attempted: [],
              recommendedNextStep: 'Check',
            },
            author,
            tx
          )
        })
      case 'GitHub comment': {
        githubSender.mockResolvedValueOnce(chat.visitorPrincipalId)
        const { appendGitHubComment } =
          await import('../../conversation/conversation.github-inbound-store')
        return appendGitHubComment({
          conversationId: chat.id,
          comment: { id: 42, body: 'Hello' },
          issueNumber: '5',
          commenter: { id: 9 },
        })
      }
      case 'agent note':
        return messages.addAgentNote(chat.id, 'Check this', author, actor)
      case 'agent reply':
        return messages.sendAgentMessage(
          chat.id,
          'Hello',
          author,
          actor,
          undefined,
          undefined,
          undefined,
          { notifyCustomer: false }
        )
      case 'status sync': {
        const target = await seedTicket(chat, true)
        const [closed] = await db
          .insert(ticketStatuses)
          .values({ name: 'Closed', slug: randomUUID(), category: 'closed', position: 2 })
          .returning()
        return db.transaction((tx) =>
          sync.applySyncedTicketStatus(tx, target, closed!.id, author.principalId)
        )
      }
      case 'ticket notice': {
        const { emitTicketSystemMessage } = await import('../../tickets/ticket-message.service')
        return db.transaction(async (tx) => {
          await tx.select().from(tickets).where(eq(tickets.id, ticketId!)).for('update')
          await emitTicketSystemMessage(ticketId!, 'ticket_status_changed', 'Closed', { exec: tx })
        })
      }
      case 'ticket note': {
        const { insertTicketMessage } = await import('../../tickets/ticket-message.service')
        return insertTicketMessage(
          { ticketId: ticketId!, content: 'Check this' },
          author.principalId,
          { actor, senderType: 'agent', isInternal: true }
        )
      }
      case 'post suggestion': {
        const { suggestPost } = await import('../../conversation/conversation.cards')
        return suggestPost(
          {
            conversationId: chat.id,
            boardId: createId('board'),
            title: 'Question',
            content: 'Hello',
          },
          { agentActor: actor, agentPrincipalId: author.principalId, agent: author }
        )
      }
      case 'assistant reply':
        return messages.appendAssistantReply(chat.id, 'Hello', author, { waiting: true })
      case 'proposal note':
        return messages.appendAssistantPendingActionNote(
          chat.id,
          { pendingActionId: randomUUID(), toolName: 'refund', summary: 'Refund' },
          author
        )
    }
  }

  let pending!: Promise<unknown>
  try {
    await db.transaction(async (gate) => {
      if (ticketId)
        await gate.select().from(tickets).where(eq(tickets.id, ticketId)).for('no key update')
      else
        await gate
          .select()
          .from(conversations)
          .where(eq(conversations.id, chat.id))
          .for(kind === 'status sync' ? 'update' : 'no key update')
      // Stop even a bare insert. No writer should reach the message table yet.
      await gate.execute(sql`lock table conversation_messages in share mode`)
      const [me] = getExecuteRows<{ pid: number }>(
        await gate.execute(sql`select pg_backend_pid() pid`)
      )
      pending = write()
      pending.catch(() => {})
      const [writer] = await blockedBy(me!.pid, 1)
      const inserts = await pool`select pid from pg_locks where pid = ${writer!.pid}
        and relation = 'conversation_messages'::regclass and mode = 'RowExclusiveLock'`
      expect(inserts).toEqual([])
      // The first writer posts its answer after the other transaction began.
      await gate.insert(conversationMessages).values({
        ...(ticketId ? { ticketId } : { conversationId: chat.id }),
        senderType: 'agent',
        content: 'First answer',
        createdAt: sql`statement_timestamp()`,
      })
    })
  } finally {
    await pending
  }
  const parent = ticketId
    ? eq(conversationMessages.ticketId, ticketId)
    : eq(conversationMessages.conversationId, chat.id)
  const rows = await db
    .select()
    .from(conversationMessages)
    .where(parent)
    .orderBy(conversationMessages.createdAt)
  expect(rows).toHaveLength(2)
  expect(rows[0]!.content).toBe('First answer')
  if (kind === 'visitor reply' || kind === 'GitHub comment') {
    const [updated] = await db.select().from(conversations).where(eq(conversations.id, chat.id))
    expect(updated!.lastMessageAt).toEqual(rows[1]!.createdAt)
  }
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

it('lets removal lock an assigned chat while a workflow waits for the former teammate', async () => {
  const [former] = await db
    .insert(principal)
    .values({ role: 'user', type: 'user', createdAt: new Date() })
    .returning()
  const chat = await seedChat({ assignedAgentPrincipalId: former.id })
  let assignment!: ReturnType<typeof messages.assignConversation>
  await db.transaction(async (tx) => {
    await tx.select().from(principal).where(eq(principal.id, former.id)).for('no key update')
    const [me] = getExecuteRows<{ pid: number }>(await tx.execute(sql`select pg_backend_pid() pid`))
    assignment = messages.assignConversation(chat.id, former.id, admin, undefined, {
      onTarget: async () => {},
    })
    await blockedBy(me.pid, 1)
    await tx
      .select()
      .from(conversations)
      .where(eq(conversations.id, chat.id))
      .for('no key update', { noWait: true })
    await tx.delete(principal).where(eq(principal.id, former.id))
  })
  expect((await assignment).assignedAgentPrincipalId).toBeNull()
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
      const [writer] = await blockedBy(me!.pid, 1)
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
      const [writer] = await blockedBy(me!.pid, 1)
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

it.each(['before', 'after'])(
  'locks the guest chat %s a run is saved when spam deletion can cascade',
  async (when) => {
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
    if (when === 'after')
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
        const [writer] = await blockedBy(me!.pid, 1)
        deletion = messages.deleteConversationPermanently(chat.id, admin)
        deletion.catch(() => {})
        // Other suites can be waiting on removal's database-wide team lock.
        await blockedBy(writer!.pid, 1, 'delete from "conversations"%')
      })
    } finally {
      await Promise.allSettled([removal, deletion])
    }
    await removal
    await deletion
    expect(await db.select().from(conversations).where(eq(conversations.id, chat.id))).toEqual([])
  }
)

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

async function olderTimer() {
  const chat = await seedChat()
  const workflow = await rule(plain, 'conversation.teammate_unresponsive')
  const [run] = await db
    .insert(workflowRuns)
    .values({
      workflowId: workflow.id,
      conversationId: chat.id,
      state: 'waiting',
      graph: plain,
      cursor: { waitKind: 'timer', resumeNodeId: 'urgent', waitSeq: 1 },
    })
    .returning()
  return { chat, run }
}

it.each([true, false])(
  'holds a legacy reminder when a visitor transaction commits after start (manual %s)',
  async (manual) => {
    const chat = await seedChat()
    const workflow = await rule(
      plain,
      manual ? 'conversation.customer_unresponsive' : 'conversation.teammate_unresponsive'
    )
    const run = await db.transaction(async (writer) => {
      // now() is fixed by the first statement, before the other connection starts the run.
      await writer.execute(sql`select now()`)
      const [parked] = await db
        .insert(workflowRuns)
        .values({
          workflowId: workflow.id,
          conversationId: chat.id,
          subjectPrincipalId: manual ? null : chat.visitorPrincipalId,
          state: 'waiting',
          graph: plain,
          cursor: { waitKind: 'timer', resumeNodeId: 'urgent', waitSeq: 1 },
        })
        .returning()
      await writer
        .insert(conversationMessages)
        .values({ conversationId: chat.id, senderType: 'visitor', content: 'Please wait' })
      return parked
    })
    const [after] =
      await pool`select m.created_at < r.started_at as earlier from conversation_messages m
    join workflow_runs r on r.conversation_id=m.conversation_id where r.id=${toUuid(run.id)}`
    expect(after.earlier).toBe(true)
    await engine.resumeWorkflowRun(run.id)
    const [held] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
    expect(held).toMatchObject({ state: 'waiting', cursor: { reminderReview: 'held' } })
    expect(held.cursor).not.toHaveProperty('silenceReplies')
    // Deliver the delayed interrupt so no hold leaks into the operator's list.
    await engine.interruptWaitingRuns(chat.id)
  }
)

it('waits for a public reply before claiming an older inactivity timer', async () => {
  const { chat, run } = await olderTimer()
  let claim: ReturnType<typeof engine.resumeWorkflowRun> | undefined
  await db.transaction(async (tx) => {
    await tx
      .update(conversations)
      .set({ lastMessageAt: new Date() })
      .where(eq(conversations.id, chat.id))
    await tx
      .insert(conversationMessages)
      .values({ conversationId: chat.id, senderType: 'visitor', content: 'Wait' })
    const [me] = getExecuteRows<{ pid: number }>(await tx.execute(sql`select pg_backend_pid() pid`))
    claim = engine.resumeWorkflowRun(run.id)
    await blockedBy(me.pid, 1)
    await tx.execute(sql`set local lock_timeout='500ms'`)
    await tx.execute(
      sql`update workflow_runs set subject_principal_id=null where id=${toUuid(run.id)}`
    )
  })
  expect((await claim)?.state).toBe('interrupted')
  const history = await pool`select kind from workflow_run_events where run_id=${toUuid(run.id)}`
  expect(history).toEqual([{ kind: 'silence_ended' }])
})

it('lists only unresolved holds and removes the reason on ordinary release', async () => {
  const { run } = await olderTimer()
  await db
    .update(workflowRuns)
    .set({
      cursor: {
        waitKind: 'timer',
        reminderReview: 'verify_trigger',
        reminderHoldReason: 'unknown_trigger',
      },
    })
    .where(eq(workflowRuns.id, run.id))
  const [event] = await db
    .insert(workflowRunEvents)
    .values({ runId: run.id, workflowId: run.workflowId, kind: 'reminder_review_required' })
    .returning()
  const url = new URL(requireTestDatabaseUrl())
  url.searchParams.set('search_path', schema)
  const script = resolve(
    import.meta.dirname,
    '../../../../../../scripts/review-workflow-reminders.ts'
  )
  const review = (...args: string[]) =>
    execFileSync('bun', ['--no-env-file', script, ...args], {
      env: { PATH: process.env.PATH, DATABASE_URL: url.href },
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim()
  expect(JSON.parse(review('list'))).toMatchObject({
    hold: event.id,
    run: run.id,
    reason: 'unknown_trigger',
  })
  expect(() => review('release', event.id, '0')).toThrow()
  review('release-ordinary', event.id)
  const [after] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
  expect(after.cursor).toEqual({ waitKind: 'timer', reminderReview: 'unnecessary' })
  expect(review('list')).toBe('')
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

it('two date workers starting the same day share a durable claim', async () => {
  const { runDateSweep } = await import('../workflow-date-sweep')
  const { setWorkflowStatus } = await import('../workflow.service')
  const { conversationAttributeDefinitions } = await import('@/lib/server/db')
  await db
    .insert(conversationAttributeDefinitions)
    .values({ key: 'deadline', label: 'Deadline', fieldType: 'date' })
  const chat = await seedChat({ customAttributes: { deadline: '2031-05-10' } })
  const workflow = await rule(plain, 'date.reached', {
    dateField: 'workspace.deadline',
    dateDays: 0,
  })
  await setWorkflowStatus(workflow.id, 'live')
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2031-05-10T09:00Z') })
  try {
    await Promise.all([runDateSweep(), runDateSweep()])
    const rows = await db
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.workflowId, workflow.id))
    expect(rows.map((row) => row.conversationId)).toEqual([chat.id])
  } finally {
    vi.useRealTimers()
  }
})
