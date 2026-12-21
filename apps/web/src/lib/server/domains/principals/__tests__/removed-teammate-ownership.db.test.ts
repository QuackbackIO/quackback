/**
 * Removing a teammate keeps their name on the work they owned, but current
 * work stops treating them as its owner. Their open conversations and
 * tickets list under Unassigned, show no owner, can be routed or claimed,
 * and can no longer be newly given to them. Nothing is cleared, so adding
 * them back gives the items back to them. Only removed teammates are
 * affected: API keys and the AI agent own work exactly as before.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId, type TicketId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  conversations,
  eq,
  inArray,
  principal,
  ticketConversations,
  ticketStatuses,
  tickets,
} from '@/lib/server/db'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { Actor } from '@/lib/server/policy/types'
import {
  SCOPED_KEYS,
  seedConversation,
  seedPerson,
  seedTeam,
  seedTicket,
  type SeededPerson,
} from '@/lib/server/__tests__/scope-seed'

const spies = vi.hoisted(() => ({ routeConversation: vi.fn() }))

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/cache', async (original) => ({
  ...(await original<typeof import('@/lib/server/cache')>()),
  cacheDel: vi.fn(),
}))
vi.mock('@/lib/server/domains/principals/membership-sync', () => ({
  enqueueMembershipSync: vi.fn(async () => {}),
}))
vi.mock('@/lib/server/realtime/conversation-channels', async (original) => ({
  ...(await original<typeof import('@/lib/server/realtime/conversation-channels')>()),
  publishTicketEvent: vi.fn(),
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
  publishTyping: vi.fn(),
}))
vi.mock('@/lib/server/domains/conversation/conversation.webhooks', () => ({
  emitConversationCreated: vi.fn(),
  emitMessageCreated: vi.fn(),
  emitMessageNoteCreated: vi.fn(),
  emitMessageDeleted: vi.fn(),
  emitConversationStatusChanged: vi.fn(),
  emitConversationAssigned: vi.fn(),
  emitConversationPriorityChanged: vi.fn(),
  emitConversationCsatSubmitted: vi.fn(),
  emitConversationCsatCommentAdded: vi.fn(),
}))
vi.mock('@/lib/server/domains/settings/settings.tickets', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.tickets')>()),
  getStageLabels: async () => ({ received: 'Received', resolved: 'Resolved' }),
}))
vi.mock('@/lib/server/domains/conversation/routing', () => ({
  routeConversation: spies.routeConversation,
}))

import { removeTeamMember } from '../principal.service'
import {
  currentOwnerPrincipal,
  joinCurrentOwner,
  ownerIsRemovedTeammateJoinedSql,
  ownerIsRemovedTeammateSql,
  removedTeammateIds,
} from '@/lib/server/policy/current-owner'
import { getAdminOverview } from '@/lib/server/domains/admin-overview/admin-overview.query'
import { inScopeRecipients } from '@/lib/server/domains/notifications/recipient-scope'
import { readInboxItemScope } from '@/lib/server/realtime/inbox-scope-read'
import { getAssistantHandedOffTargets } from '@/lib/server/events/targets'
import type { EventData } from '@/lib/server/events/types'
import { isRemovedTeammate } from '@/lib/shared/roles'
import { countOpenWorkOwnedBy } from '../open-work'
import {
  assignConversation,
  routeUnassignedConversation,
} from '@/lib/server/domains/conversation/conversation.service'
import {
  conversationToDTO,
  listConversationsForAgent,
} from '@/lib/server/domains/conversation/conversation.query'
import { countInboxScopes } from '@/lib/server/domains/inbox/inbox.query'
import { assertConversationVisible } from '@/lib/server/domains/conversation/conversation-visibility'
import {
  buildRequesterTicketContext,
  toRequesterTicketDTO,
} from '@/lib/server/domains/tickets/requester-ticket.dto'
import {
  assignTicket,
  createTicket,
  getTicket,
  listTickets,
} from '@/lib/server/domains/tickets/ticket.service'

const fixture = await createDbTestFixture()

let admin: SeededPerson
let leaving: SeededPerson
let colleague: SeededPerson
let requester: SeededPerson

function actorOf(id: PrincipalId, role: 'admin' | 'member' = 'admin'): Actor {
  return { principalId: id, principalType: 'user', role, segmentIds: new Set() }
}

async function storedOwner(id: string) {
  const [row] = await testDb
    .select({ owner: conversations.assignedAgentPrincipalId })
    .from(conversations)
    .where(eq(conversations.id, id as never))
  return row!.owner
}

async function setRole(id: PrincipalId, role: 'admin' | 'member' | 'user') {
  await testDb.update(principal).set({ role }).where(eq(principal.id, id))
}

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  vi.clearAllMocks()
  spies.routeConversation.mockResolvedValue({ assignedPrincipalId: null })
  admin = await seedPerson('admin', 'admin')
  leaving = await seedPerson('leaving', 'member')
  colleague = await seedPerson('colleague', 'member')
  requester = await seedPerson('requester', 'user')
})
afterEach(fixture.rollback)
afterAll(fixture.close)

describe('the assignee needs the matching inbox permission', () => {
  it('checks custom roles for creating and reassigning tickets and assigning conversations', async () => {
    const onlyTickets = await seedPerson('tickets', 'member', { keys: [PERMISSIONS.TICKET_VIEW] })
    const onlyConversations = await seedPerson('conversations', 'member', {
      keys: [PERMISSIONS.CONVERSATION_VIEW],
    })
    const owner = actorOf(admin.id)
    const ticket = await seedTicket({ requester: requester.id })
    const { conversation } = await seedConversation({})
    const id = ticket.id as TicketId
    const invalid = { code: 'INVALID_ASSIGNEE' }

    await expect(assignConversation(conversation.id, onlyTickets.id, owner)).rejects.toMatchObject(
      invalid
    )
    await expect(
      assignTicket(id, { assigneePrincipalId: onlyConversations.id }, owner)
    ).rejects.toMatchObject(invalid)
    await expect(
      createTicket(
        {
          title: 'Private follow-up',
          type: 'back_office',
          assigneePrincipalId: onlyConversations.id,
        },
        owner
      )
    ).rejects.toMatchObject(invalid)
    expect(await storedOwner(conversation.id)).toBeNull()
    expect((await getTicket(id)).assignee.principalId).toBeNull()

    await assignConversation(conversation.id, onlyConversations.id, owner)
    expect(await storedOwner(conversation.id)).toBe(onlyConversations.id)
    const moved = await assignTicket(id, { assigneePrincipalId: onlyTickets.id }, owner)
    expect(moved.assignee.principalId).toBe(onlyTickets.id)
  })

  it('allows an unchanged ticket assignee but rejects handing them another ticket after access changes', async () => {
    const target = await seedPerson('restricted', 'member', {
      keys: [PERMISSIONS.CONVERSATION_VIEW],
    })
    const held = await seedTicket({ requester: requester.id, assignee: target.id })
    const free = await seedTicket({ requester: requester.id })
    const update = { assigneePrincipalId: target.id }
    const same = await assignTicket(held.id as TicketId, update, actorOf(admin.id))
    expect(same.assignee.principalId).toBe(target.id)
    await expect(
      assignTicket(free.id as TicketId, update, actorOf(admin.id))
    ).rejects.toMatchObject({ code: 'INVALID_ASSIGNEE' })
  })
})

describe('after a teammate is removed', () => {
  it('their open conversation lists under Unassigned with no owner, and keeps the stored owner', async () => {
    const { conversation } = await seedConversation({ assignee: leaving.id })

    await removeTeamMember(leaving.id, admin.id)

    const page = await listConversationsForAgent(
      { status: 'open', unassignedOnly: true, limit: 50 },
      actorOf(admin.id)
    )
    const row = page.conversations.find((c) => c.id === conversation.id)
    expect(row).toBeDefined()
    expect(row!.assignedAgent).toBeNull()
    expect((await conversationToDTO(conversation, 'agent')).assignedAgent).toBeNull()
    expect(await storedOwner(conversation.id)).toBe(leaving.id)
  })

  it('their open conversation counts in the Unassigned badge', async () => {
    const before = (await countInboxScopes(actorOf(admin.id))).unassigned
    await seedConversation({ assignee: leaving.id })

    await removeTeamMember(leaving.id, admin.id)

    expect((await countInboxScopes(actorOf(admin.id))).unassigned).toBe(before + 1)
  })

  it('a teammate whose scope holds the Unassigned queue sees it there', async () => {
    const scoped = await seedPerson('scoped', 'member', { keys: SCOPED_KEYS })
    const { conversation } = await seedConversation({ assignee: leaving.id })

    await removeTeamMember(leaving.id, admin.id)

    const page = await listConversationsForAgent(
      { status: 'open', unassignedOnly: true, limit: 50 },
      {
        ...actorOf(scoped.id, 'member'),
        permissions: new Set(SCOPED_KEYS),
      }
    )
    expect(page.conversations.map((c) => c.id)).toContain(conversation.id)
    // ...and can open it.
    await expect(
      assertConversationVisible(conversation.id, {
        ...actorOf(scoped.id, 'member'),
        permissions: new Set(SCOPED_KEYS),
      })
    ).resolves.toMatchObject({ id: conversation.id })
  })

  it('their open ticket lists under Unassigned with no owner', async () => {
    const ticket = await seedTicket({ requester: requester.id, assignee: leaving.id })

    await removeTeamMember(leaving.id, admin.id)

    const page = await listTickets({ assignee: 'unassigned', limit: 50 }, actorOf(admin.id))
    expect(page.tickets.map((t) => t.id)).toContain(ticket.id)
    expect((await getTicket(ticket.id as TicketId)).assignee.principalId).toBeNull()
    // The customer's own view of the ticket names no one either.
    const [row] = await testDb.select().from(tickets).where(eq(tickets.id, ticket.id))
    const forRequester = toRequesterTicketDTO(row, await buildRequesterTicketContext([row]))
    expect(forRequester.assignee).toEqual({ principalId: null, displayName: null })
  })

  it('routing takes their conversation', async () => {
    const { conversation } = await seedConversation({ assignee: leaving.id })
    await removeTeamMember(leaving.id, admin.id)
    spies.routeConversation.mockResolvedValue({ assignedPrincipalId: colleague.id })

    expect(await routeUnassignedConversation(conversation)).toBe(colleague.id)
    expect(await storedOwner(conversation.id)).toBe(colleague.id)
  })

  it('nothing can be newly assigned to them', async () => {
    const { conversation } = await seedConversation({})
    const ticket = await seedTicket({ requester: requester.id })
    await removeTeamMember(leaving.id, admin.id)

    await expect(
      assignConversation(conversation.id, leaving.id, actorOf(admin.id))
    ).rejects.toMatchObject({
      code: 'INVALID_ASSIGNEE',
    })
    await expect(
      assignTicket(ticket.id as TicketId, { assigneePrincipalId: leaving.id }, actorOf(admin.id))
    ).rejects.toMatchObject({ code: 'INVALID_ASSIGNEE' })
  })

  it('a ticket opened from their conversation goes to the person opening it', async () => {
    const { conversation } = await seedConversation({ assignee: leaving.id })
    await removeTeamMember(leaving.id, admin.id)

    const ticket = await createTicket(
      { type: 'back_office', title: 'Follow up', sourceConversationId: conversation.id },
      actorOf(admin.id)
    )

    expect(ticket.assignee.principalId).toBe(admin.id)
  })

  it('adding them back gives them their items again', async () => {
    const { conversation } = await seedConversation({ assignee: leaving.id })
    const ticket = await seedTicket({ requester: requester.id, assignee: leaving.id })
    await removeTeamMember(leaving.id, admin.id)

    await setRole(leaving.id, 'member')

    expect((await conversationToDTO(conversation, 'agent')).assignedAgent?.principalId).toBe(
      leaving.id
    )
    expect((await getTicket(ticket.id as TicketId)).assignee.principalId).toBe(leaving.id)
    const unassigned = await listConversationsForAgent(
      { status: 'open', unassignedOnly: true, limit: 50 },
      actorOf(admin.id)
    )
    expect(unassigned.conversations.map((c) => c.id)).not.toContain(conversation.id)
  })
})

describe('readers of current work see no owner', () => {
  async function removedTeammatesConversation() {
    const { conversation } = await seedConversation({ assignee: leaving.id })
    await removeTeamMember(leaving.id, admin.id)
    return conversation
  }

  it('Home lists their waiting conversation with no owner', async () => {
    const { conversation } = await seedConversation({ assignee: leaving.id })
    await testDb
      .update(conversations)
      .set({ waitingSince: new Date() })
      .where(eq(conversations.id, conversation.id))
    await removeTeamMember(leaving.id, admin.id)

    const overview = await getAdminOverview({
      actor: actorOf(admin.id),
      flags: { supportInbox: true, supportTickets: true },
    })
    const item = overview.attention.find((i) => i.id === conversation.id)
    expect(item).toBeDefined()
    expect(item!.ownerName).toBeNull()
  })

  it('a teammate whose scope holds the Unassigned queue is told about it', async () => {
    const scoped = await seedPerson('scoped', 'member', { keys: SCOPED_KEYS })
    const conversation = await removedTeammatesConversation()

    expect(
      await inScopeRecipients({ kind: 'conversation', id: conversation.id }, [scoped.id])
    ).toEqual([scoped.id])
  })

  it('the live inbox reads it as having no owner', async () => {
    const conversation = await removedTeammatesConversation()

    expect(await readInboxItemScope({ kind: 'conversation', id: conversation.id })).toEqual({
      assigneePrincipalId: null,
      teamId: null,
    })
  })

  it('a hand-off from the AI agent reaches a teammate whose scope holds the Unassigned queue', async () => {
    const scoped = await seedPerson('scoped', 'member', { keys: SCOPED_KEYS })
    const aiAgent = await seedPerson('ai-agent', 'member', { type: 'service' })
    const conversation = await removedTeammatesConversation()

    const target = await getAssistantHandedOffTargets({
      id: 'evt-handoff',
      type: 'assistant.handed_off',
      timestamp: new Date().toISOString(),
      actor: { type: 'service', principalId: aiAgent.id, displayName: 'AI agent' },
      data: { conversationId: conversation.id, reason: 'escalation requested' },
    } as EventData)

    expect(target?.target).toMatchObject({ principalIds: expect.arrayContaining([scoped.id]) })
    // A removed teammate is never belled for work they no longer own.
    expect((target?.target as { principalIds: string[] }).principalIds).not.toContain(leaving.id)
  })
})

describe('service principals keep owning work', () => {
  // The AI agent is a service principal on the member tier; an API key one
  // on the tier it was made with. Revoking a key moves it to the user tier,
  // the tier a removed teammate has, and it still owns its work.
  async function servicePrincipals() {
    return [...(await assignableServicePrincipals()), await revokedKey()]
  }
  async function assignableServicePrincipals() {
    return [
      await seedPerson('ai-agent', 'member', { type: 'service' }),
      await seedPerson('api-key', 'admin', { type: 'service' }),
    ]
  }
  function revokedKey() {
    return seedPerson('revoked-key', 'user', { type: 'service' })
  }

  it('their conversations are not Unassigned and still show them as the owner', async () => {
    for (const holder of await servicePrincipals()) {
      const before = (await countInboxScopes(actorOf(admin.id))).unassigned
      const { conversation } = await seedConversation({ assignee: holder.id })

      const page = await listConversationsForAgent(
        { status: 'open', unassignedOnly: true, limit: 50 },
        actorOf(admin.id)
      )
      expect(page.conversations.map((c) => c.id)).not.toContain(conversation.id)
      expect((await countInboxScopes(actorOf(admin.id))).unassigned).toBe(before)
      expect((await conversationToDTO(conversation, 'agent')).assignedAgent?.principalId).toBe(
        holder.id
      )
      const all = await listConversationsForAgent({ status: 'open', limit: 50 }, actorOf(admin.id))
      expect(
        all.conversations.find((c) => c.id === conversation.id)?.assignedAgent?.principalId
      ).toBe(holder.id)
    }
  })

  it('the live inbox still reads them as the owner', async () => {
    for (const holder of await servicePrincipals()) {
      const { conversation } = await seedConversation({ assignee: holder.id })

      expect(await readInboxItemScope({ kind: 'conversation', id: conversation.id })).toEqual({
        assigneePrincipalId: holder.id,
        teamId: null,
      })
    }
  })

  it('their tickets are not Unassigned and still name them as the assignee', async () => {
    for (const holder of await servicePrincipals()) {
      const ticket = await seedTicket({ requester: requester.id, assignee: holder.id })

      const page = await listTickets({ assignee: 'unassigned', limit: 50 }, actorOf(admin.id))
      expect(page.tickets.map((t) => t.id)).not.toContain(ticket.id)
      expect((await getTicket(ticket.id as TicketId)).assignee.principalId).toBe(holder.id)
      const [row] = await testDb.select().from(tickets).where(eq(tickets.id, ticket.id))
      const forRequester = toRequesterTicketDTO(row, await buildRequesterTicketContext([row]))
      expect(forRequester.assignee.principalId).toBe(holder.id)
    }
  })

  it('routing leaves their conversations with them', async () => {
    for (const holder of await servicePrincipals()) {
      const { conversation } = await seedConversation({ assignee: holder.id })
      spies.routeConversation.mockResolvedValue({ assignedPrincipalId: colleague.id })

      expect(await routeUnassignedConversation(conversation)).toBe(holder.id)
      expect(await storedOwner(conversation.id)).toBe(holder.id)
    }
    expect(spies.routeConversation).not.toHaveBeenCalled()
  })

  // A revoked key can no longer be given new work; it only keeps what it has.
  it('they can still be assigned conversations and tickets', async () => {
    for (const holder of await assignableServicePrincipals()) {
      const { conversation } = await seedConversation({})
      const ticket = await seedTicket({ requester: requester.id })

      await assignConversation(conversation.id, holder.id, actorOf(admin.id))
      await assignTicket(
        ticket.id as TicketId,
        { assigneePrincipalId: holder.id },
        actorOf(admin.id)
      )

      expect(await storedOwner(conversation.id)).toBe(holder.id)
      expect((await getTicket(ticket.id as TicketId)).assignee.principalId).toBe(holder.id)
    }
  })

  it('key callers cannot explicitly route work to service principals', async () => {
    const { conversation } = await seedConversation({})
    const ticket = await seedTicket({ requester: requester.id })
    const key = await seedPerson('caller', 'admin', { type: 'service' })
    const owner = await storedOwner(conversation.id)
    const original = (await getTicket(ticket.id as TicketId)).assignee.principalId
    for (const holder of await assignableServicePrincipals()) {
      for (const actor of [
        { ...actorOf(key.id), principalType: 'service' as const, apiKeyScopes: null },
        {
          ...actorOf(key.id),
          principalType: 'service' as const,
          apiKeyScopes: ['write:chat'],
          scopePrincipalId: admin.id,
        },
      ]) {
        await expect(assignConversation(conversation.id, holder.id, actor)).rejects.toMatchObject({
          code: 'INVALID_ASSIGNEE',
        })
        await expect(
          assignTicket(ticket.id as TicketId, { assigneePrincipalId: holder.id }, actor)
        ).rejects.toMatchObject({ code: 'INVALID_ASSIGNEE' })
        await expect(
          createTicket(
            { type: 'back_office', title: 'Follow up', assigneePrincipalId: holder.id },
            actor
          )
        ).rejects.toMatchObject({ code: 'INVALID_ASSIGNEE' })
      }
    }
    expect(await storedOwner(conversation.id)).toBe(owner)
    expect((await getTicket(ticket.id as TicketId)).assignee.principalId).toBe(original)
  })

  it('revoked service principals cannot be given new assignments, even by a teammate', async () => {
    const { conversation } = await seedConversation({})
    const ticket = await seedTicket({ requester: requester.id })
    const holder = await revokedKey()
    await expect(
      assignConversation(conversation.id, holder.id, actorOf(admin.id))
    ).rejects.toMatchObject({ code: 'INVALID_ASSIGNEE' })
    await expect(
      assignTicket(ticket.id as TicketId, { assigneePrincipalId: holder.id }, actorOf(admin.id))
    ).rejects.toMatchObject({ code: 'INVALID_ASSIGNEE' })
  })

  it('a ticket opened from their conversation keeps them as the owner', async () => {
    for (const holder of await servicePrincipals()) {
      const { conversation } = await seedConversation({ assignee: holder.id })

      const ticket = await createTicket(
        { type: 'back_office', title: 'Follow up', sourceConversationId: conversation.id },
        actorOf(admin.id)
      )

      expect(ticket.assignee.principalId).toBe(holder.id)
    }
  })
})

describe('the removed-teammate rule', () => {
  it('reads the same in TypeScript and SQL for every kind and tier', async () => {
    const kinds = ['user', 'support', 'service', 'anonymous'] as const
    const tiers = ['admin', 'member', 'user'] as const
    const seeded: Array<{ id: PrincipalId; type: string; role: string }> = []
    for (const type of kinds) {
      for (const role of tiers) {
        const id = createId('principal') as PrincipalId
        await testDb.insert(principal).values({ id, type, role, createdAt: new Date() })
        seeded.push({ id, type, role })
      }
    }

    const batch = await removedTeammateIds(seeded.map((p) => p.id))
    const sqlRows = await testDb
      .select({ id: principal.id })
      .from(principal)
      .where(
        and(
          inArray(
            principal.id,
            seeded.map((p) => p.id)
          ),
          ownerIsRemovedTeammateSql(principal.id)
        )
      )
    const viaSql = new Set(sqlRows.map((r) => r.id))
    // The joined form, as the counts and lists read it.
    const joinedRows = await testDb
      .select({ id: principal.id })
      .from(principal)
      .leftJoin(currentOwnerPrincipal(), joinCurrentOwner(principal.id))
      .where(
        and(
          inArray(
            principal.id,
            seeded.map((p) => p.id)
          ),
          ownerIsRemovedTeammateJoinedSql()
        )
      )
    const viaJoin = new Set(joinedRows.map((r) => r.id))

    const expected = seeded
      .filter((p) => (p.type === 'user' || p.type === 'support') && p.role === 'user')
      .map((p) => p.id)
    for (const p of seeded) {
      const removed = expected.includes(p.id)
      expect({ ...p, ts: isRemovedTeammate(p) }).toEqual({ ...p, ts: removed })
      expect({ ...p, batch: batch.has(p.id) }).toEqual({ ...p, batch: removed })
      expect({ ...p, sql: viaSql.has(p.id) }).toEqual({ ...p, sql: removed })
      expect({ ...p, joined: viaJoin.has(p.id) }).toEqual({ ...p, joined: removed })
    }
  })
})

describe('countOpenWorkOwnedBy', () => {
  it('counts open conversations and standalone open tickets, once per linked pair', async () => {
    const team = await seedTeam('Billing', [leaving.id])
    const { conversation: open } = await seedConversation({ assignee: leaving.id, team })
    const { conversation: closed } = await seedConversation({ assignee: leaving.id })
    await testDb
      .update(conversations)
      .set({ status: 'closed' })
      .where(eq(conversations.id, closed.id))
    await seedConversation({ assignee: colleague.id })
    await seedTicket({ requester: requester.id, assignee: leaving.id, type: 'back_office' })
    await seedTicket({ requester: requester.id, assignee: leaving.id, deleted: true })
    const pairTicket = await seedTicket({ requester: requester.id, assignee: leaving.id })
    await testDb.insert(ticketConversations).values({
      ticketId: pairTicket.id,
      conversationId: open.id,
      ticketType: 'customer',
    })
    const done = await seedTicket({ requester: requester.id, assignee: leaving.id })
    const [closedStatus] = await testDb
      .insert(ticketStatuses)
      .values({
        name: 'Done',
        slug: `done_${createId('ticket')}`,
        category: 'closed',
        position: 900,
      })
      .returning()
    await testDb.update(tickets).set({ statusId: closedStatus!.id }).where(eq(tickets.id, done.id))

    // The open conversation (with its linked ticket) and the back-office ticket.
    expect(await countOpenWorkOwnedBy(leaving.id)).toBe(2)
  })

  it('is zero for someone who owns nothing', async () => {
    expect(await countOpenWorkOwnedBy(colleague.id)).toBe(0)
  })
})
