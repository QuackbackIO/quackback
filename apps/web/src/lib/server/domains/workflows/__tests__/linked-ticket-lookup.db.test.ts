/**
 * Real-DB coverage for how a workflow or macro action finds a conversation's
 * paired ticket. The lookup is a system read, so it finds the pair even when
 * the action runs as a scoped teammate who cannot see that ticket: a macro's
 * `convert_to_ticket` reports "already a ticket" and files no second one.
 *
 * Real here: the executor, the pair lookup and the rows. Stood in for:
 * realtime and the webhook bridges.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import {
  createId,
  type ConversationId,
  type PrincipalId,
  type TeamId,
  type TicketId,
  type TicketStatusId,
  type UserId,
} from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishTicketEvent: vi.fn(),
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
  publishTyping: vi.fn(),
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversations,
  events,
  workflowRuns,
  workflows,
  settings,
  sql,
  eq,
  principal,
  teamMembers,
  teams,
  ticketConversations,
  tickets,
  ticketStatuses,
  user,
  PERMISSIONS,
} from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import * as activity from '../../tickets/ticket-activity.service'
import { claimedDispatch } from './dispatch-fixture'
import { makeConditionContext } from './workflow-test-utils'
import { createWorkflow } from '../workflow.service'
import { claimById } from '@/lib/server/jobs/job-queue'
import { beginAction } from '../workflow-checkpoint'
import { recoverJobRun } from '../workflow-recovery'
import { runWorkflow } from '../workflow.engine'
import { applyAction } from '../action.executor'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: ticketConversations.ticketId }).from(ticketConversations).limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

async function seedPerson(role: 'member' | 'user'): Promise<PrincipalId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb
    .insert(user)
    .values({ id: userId, name: `P-${suffix()}`, email: `p-${suffix()}@example.com` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role, type: 'user', createdAt: new Date() })
  return principalId
}

describe('the paired ticket lookup in workflow and macro actions (real DB, rolled back)', () => {
  beforeEach(async () => {
    expect(fixture.available).toBe(true)
    await fixture.begin()
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  async function conversion() {
    const visitor = await seedPerson('user')
    const [chat] = await testDb
      .insert(conversations)
      .values({
        visitorPrincipalId: visitor,
        channel: 'messenger',
        subject: 'Missing receipt',
      })
      .returning()
    await testDb
      .insert(ticketStatuses)
      .values({ name: 'Open', slug: 'open-' + suffix(), isDefault: true })
    const wf = await createWorkflow({
      name: 'Follow up',
      class: 'background',
      triggerType: 'conversation.created',
      graph: {
        nodes: [
          { id: 'start', type: 'trigger' },
          { id: 'convert', type: 'action', action: { type: 'convert_to_ticket' } },
          { id: 'close', type: 'action', action: { type: 'close' } },
        ],
        edges: [
          { from: 'start', to: 'convert' },
          { from: 'convert', to: 'close' },
        ],
      },
    })
    return { chat, wf }
  }

  it.each(['new', 'linked', 'uncertain'])(
    'recovers a conversion before insertion (%s)',
    async (kind) => {
      await testDb
        .insert(settings)
        .values({ name: 'Support', slug: 'support', createdAt: new Date() })
      const { chat, wf } = await conversion()
      await testDb.update(workflows).set({ status: 'live' }).where(eq(workflows.id, wf.id))
      if (kind === 'linked') {
        const [status] = await testDb.select().from(ticketStatuses).limit(1)
        const [ticket] = await testDb
          .insert(tickets)
          .values({
            title: 'Receipt',
            statusId: status.id,
            type: 'customer',
            requesterPrincipalId: chat.visitorPrincipalId,
          })
          .returning()
        await testDb
          .insert(ticketConversations)
          .values({ ticketId: ticket.id, conversationId: chat.id, ticketType: 'customer' })
      }
      const id = crypto.randomUUID()
      await testDb.execute(sql`insert into job_queue (job_id,queue,status,attempts,max_attempts)
      values (${id},'workflow-dispatch','pending',1,3)`)
      const job = await claimById(id, 30_000)
      const action = { type: 'convert_to_ticket' } as const
      const plan = { actions: [action, { type: 'close' }], status: 'completed' }
      const uncertain = kind === 'uncertain'
      const [run] = await testDb
        .insert(workflowRuns)
        .values({
          workflowId: wf.id,
          conversationId: chat.id,
          state: 'running',
          graph: wf.graph,
          cursor: {
            checkpoint: {
              jobId: job!.id,
              token: crypto.randomUUID(),
              plan,
              next: 0,
              ...(uncertain ? { inFlight: action.type } : {}),
            },
          },
        })
        .returning()
      if (!uncertain) expect(await beginAction(run, action)).toBe(true)
      await recoverJobRun(job!, run.id)
      const [after] = await testDb.select().from(workflowRuns).where(eq(workflowRuns.id, run.id))
      expect(after.state).toBe(uncertain ? 'interrupted' : 'done')
      const [updated] = await testDb
        .select()
        .from(conversations)
        .where(eq(conversations.id, chat.id))
      expect(updated.status).toBe(uncertain ? 'open' : 'closed')
      const pairs = await testDb
        .select()
        .from(ticketConversations)
        .where(eq(ticketConversations.conversationId, chat.id))
      expect(pairs).toHaveLength(uncertain ? 0 : 1)
    }
  )

  it('commits the conversion event and next step with the ticket', async () => {
    const { chat, wf } = await conversion()
    const barrier = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const stop = vi
      .spyOn(activity, 'recordTicketActivityAwaited')
      .mockImplementationOnce(async () => {
        barrier.resolve()
        await resume.promise
        throw new Error('Stopped after ticket commit')
      })
    const progress = await (await claimedDispatch())()
    const run = runWorkflow(wf, makeConditionContext(), { conversationId: chat.id, progress })
    try {
      await Promise.race([barrier.promise, run])
      const [pair] = await testDb
        .select()
        .from(ticketConversations)
        .where(eq(ticketConversations.conversationId, chat.id))
      expect(pair).toBeDefined()
      const created = await testDb.select().from(events).where(eq(events.entityId, pair.ticketId))
      expect.soft(created.map((e) => e.type)).toEqual(['ticket.created'])
      const [row] = await testDb
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.workflowId, wf.id))
      expect.soft(row.cursor.checkpoint).toMatchObject({ next: 1 })
    } finally {
      resume.resolve()
      stop.mockRestore()
      await run
    }
    const [updated] = await testDb.select().from(conversations).where(eq(conversations.id, chat.id))
    expect(updated.status).toBe('closed')
  })

  it.each([
    ['a pair it cannot see', false],
    ['a soft-deleted pair', true],
  ])("a scoped teammate's convert_to_ticket finds %s and files nothing", async (_, deleted) => {
    const teammate = await seedPerson('member')
    const visitor = await seedPerson('user')
    const teamX = createId('team') as TeamId
    const teamY = createId('team') as TeamId
    await testDb.insert(teams).values([
      { id: teamX, name: `X-${suffix()}` },
      { id: teamY, name: `Y-${suffix()}` },
    ])
    await testDb.insert(teamMembers).values({ teamId: teamX, principalId: teammate })
    const statusId = createId('ticket_status') as TicketStatusId
    await testDb
      .insert(ticketStatuses)
      .values({ id: statusId, name: 'Acme open', slug: `lt-${suffix()}`, isDefault: true })

    // My team's conversation; its paired ticket sits on another team.
    const conversationId = createId('conversation') as ConversationId
    await testDb.insert(conversations).values({
      id: conversationId,
      visitorPrincipalId: visitor,
      channel: 'messenger',
      assignedTeamId: teamX,
    })
    const ticketId = createId('ticket') as TicketId
    await testDb.insert(tickets).values({
      id: ticketId,
      title: 'Acme cannot sign in',
      statusId,
      type: 'customer',
      assigneeTeamId: teamY,
      requesterPrincipalId: visitor,
      deletedAt: deleted ? new Date() : null,
    })
    await testDb
      .insert(ticketConversations)
      .values({ ticketId, conversationId, ticketType: 'customer' })

    const actor: Actor = {
      principalId: teammate,
      role: 'member',
      principalType: 'user',
      segmentIds: new Set(),
      permissions: new Set([
        PERMISSIONS.TICKET_VIEW,
        PERMISSIONS.TICKET_CREATE,
        PERMISSIONS.CONVERSATION_VIEW,
        PERMISSIONS.CONVERSATION_REPLY,
      ]),
    }
    const result = await applyAction({ type: 'convert_to_ticket' }, { conversationId, actor })
    expect(result).toMatchObject({ label: 'already a ticket' })
    const forRequester = await testDb
      .select({ id: tickets.id })
      .from(tickets)
      .where(eq(tickets.requesterPrincipalId, visitor))
    expect(forRequester).toEqual([{ id: ticketId }])
  })
})
