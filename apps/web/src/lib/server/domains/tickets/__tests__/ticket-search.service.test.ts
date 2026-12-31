/**
 * Real-DB coverage for searchTickets (§4.2 "one primitive, every surface"): FTS
 * over the title + message search_vector, audience scoping (agent via ticketFilter
 * vs requester own-customer), the internal-note strip for requesters, and the
 * <mark> snippet. Runs inside the db-test-fixture rollback transaction.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import {
  createId,
  type ConversationId,
  type PrincipalId,
  type UserId,
  type TicketId,
  type TicketStatusId,
} from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

// Neutralize the real Postgres-backed realtime publish (unified inbox §3.2, M3):
// seedWorld posts messages via sendTicketMessage/addTicketNote, which now
// fire it too; this suite isn't exercising that behavior.
vi.mock('@/lib/server/realtime/conversation-channels', () => ({ publishTicketEvent: vi.fn() }))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  tickets,
  ticketStatuses,
  principal,
  user,
  settings,
  conversations,
  conversationMessages,
  ticketConversations,
  eq,
  PERMISSIONS,
  type PermissionKey,
} from '@/lib/server/db'
import { ANONYMOUS_ACTOR, type Actor } from '@/lib/server/policy/types'
import { searchTickets } from '../ticket-search.service'
import { listTickets } from '../ticket.service'
import { sendTicketMessage, addTicketNote } from '../ticket-message.service'

const statements: string[] = []
const fixture = await createDbTestFixture({
  logger: { logQuery: (query) => statements.push(query) },
  probe: async (db) => {
    await db.select({ id: tickets.id }).from(tickets).limit(0)
    await db.select({ id: settings.id }).from(settings).limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

async function seedPrincipal(): Promise<PrincipalId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: `U-${suffix()}` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'member', type: 'user', createdAt: new Date() })
  return principalId
}

function requesterActor(principalId: PrincipalId): Actor {
  return { ...ANONYMOUS_ACTOR, principalId, principalType: 'user' }
}

/** An agent who sees all tickets (view_all) + can post messages, for seeding. */
function agentActor(principalId: PrincipalId): Actor {
  return {
    ...ANONYMOUS_ACTOR,
    principalId,
    principalType: 'user',
    permissions: new Set<PermissionKey>([
      PERMISSIONS.TICKET_VIEW,
      PERMISSIONS.TICKET_VIEW_ALL,
      PERMISSIONS.TICKET_REPLY,
      PERMISSIONS.TICKET_NOTE,
    ]),
  }
}

async function seedWorld() {
  await testDb
    .insert(settings)
    .values({ name: 'WS', slug: `ws_${suffix()}`, createdAt: new Date() })
  const me = await seedPrincipal()
  const other = await seedPrincipal()
  const agentP = await seedPrincipal()
  const agent = agentActor(agentP)
  const statusId = createId('ticket_status') as TicketStatusId
  await testDb.insert(ticketStatuses).values({ id: statusId, name: 'New', slug: `s_${suffix()}` })

  const mineTitled = createId('ticket') as TicketId // title match
  const mineMsg = createId('ticket') as TicketId // message match
  const theirs = createId('ticket') as TicketId // another requester's
  const myInternal = createId('ticket') as TicketId // back_office
  await testDb.insert(tickets).values([
    {
      id: mineTitled,
      title: 'Payment declined',
      statusId,
      type: 'customer',
      requesterPrincipalId: me,
    },
    {
      id: mineMsg,
      title: 'General question',
      statusId,
      type: 'customer',
      requesterPrincipalId: me,
    },
    {
      id: theirs,
      title: 'Payment refund',
      statusId,
      type: 'customer',
      requesterPrincipalId: other,
    },
    {
      id: myInternal,
      title: 'Payment reconciliation',
      statusId,
      type: 'back_office',
      requesterPrincipalId: me,
    },
  ])
  // A customer-visible message + an internal note on mineMsg.
  await sendTicketMessage(agent, { ticketId: mineMsg, content: 'the checkout page kept spinning' })
  await addTicketNote(agent, { ticketId: mineMsg, content: 'escalate to billing internally' })

  return { me, other, agent, mineTitled, mineMsg, theirs, myInternal }
}

describe.skipIf(!fixture.available)('searchTickets (real DB, rolled back)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('an agent finds tickets by title across all types', async () => {
    const w = await seedWorld()
    const ids = (await searchTickets(w.agent, { query: 'payment', audience: 'agent' })).map(
      (r) => r.ticket.id
    )
    expect(ids).toContain(w.mineTitled)
    expect(ids).toContain(w.theirs) // agents see other requesters' tickets
    expect(ids).toContain(w.myInternal) // and back-office tickets
  })

  it('finds a ticket by a message-content match', async () => {
    const w = await seedWorld()
    const ids = (await searchTickets(w.agent, { query: 'checkout', audience: 'agent' })).map(
      (r) => r.ticket.id
    )
    expect(ids).toContain(w.mineMsg)
  })

  it('a requester only searches their own customer tickets', async () => {
    const w = await seedWorld()
    const ids = (
      await searchTickets(requesterActor(w.me), { query: 'payment', audience: 'requester' })
    ).map((r) => r.ticket.id)
    expect(ids).toContain(w.mineTitled)
    expect(ids).not.toContain(w.theirs) // another requester's
    expect(ids).not.toContain(w.myInternal) // not a customer ticket
  })

  it('a requester never matches on internal notes', async () => {
    const w = await seedWorld()
    const ids = (
      await searchTickets(requesterActor(w.me), { query: 'internally', audience: 'requester' })
    ).map((r) => r.ticket.id)
    expect(ids).not.toContain(w.mineMsg) // the match was an internal note
  })

  it('returns a highlighted snippet', async () => {
    const w = await seedWorld()
    const [top] = await searchTickets(w.agent, { query: 'checkout', audience: 'agent' })
    expect(top.snippet).toMatch(/<mark>/)
  })

  it('ranks and gets snippets together, falling back to the title for title-only hits', async () => {
    const w = await seedWorld()
    statements.length = 0
    const results = await searchTickets(requesterActor(w.me), {
      query: 'payment OR checkout',
      audience: 'requester',
    })
    expect(results.find((r) => r.ticket.id === w.mineTitled)?.snippet).toBe('Payment declined')
    expect(results.find((r) => r.ticket.id === w.mineMsg)?.snippet).toContain(
      '<mark>checkout</mark>'
    )
    expect(statements.filter((q) => q.includes('websearch_to_tsquery'))).toHaveLength(1)
  })

  it('an empty query returns nothing', async () => {
    const w = await seedWorld()
    expect(await searchTickets(w.agent, { query: '   ', audience: 'agent' })).toEqual([])
  })

  // --- Convergence Phase 0: pair-union FTS (the linked conversation's messages) ---

  /** Link mineMsg to a conversation carrying one visible + one internal message. */
  async function seedLinkedConversation(w: Awaited<ReturnType<typeof seedWorld>>) {
    const conversationId = createId('conversation') as ConversationId
    await testDb
      .insert(conversations)
      .values({ id: conversationId, visitorPrincipalId: w.me, channel: 'messenger' })
    await testDb
      .insert(ticketConversations)
      .values({ ticketId: w.mineMsg, conversationId, ticketType: 'customer' })
    await testDb.insert(conversationMessages).values([
      {
        conversationId,
        principalId: w.agent.principalId,
        senderType: 'agent',
        content: 'the zanzibar workaround is confirmed',
        isInternal: false,
      },
      {
        conversationId,
        principalId: w.agent.principalId,
        senderType: 'agent',
        content: 'cloakroom handling stays internal',
        isInternal: true,
      },
    ])
    return conversationId
  }

  it('counts a title and both message parents once, ranked by the strongest visible hit', async () => {
    const w = await seedWorld()
    const conversationId = await seedLinkedConversation(w)
    await testDb.update(tickets).set({ title: 'Lapwing' }).where(eq(tickets.id, w.mineMsg))
    await testDb
      .update(tickets)
      .set({ title: 'Lapwing lapwing' })
      .where(eq(tickets.id, w.mineTitled))
    await testDb.insert(conversationMessages).values([
      {
        ticketId: w.mineMsg,
        senderType: 'agent',
        content: 'Lapwing delivery',
      },
      {
        conversationId,
        senderType: 'agent',
        content: 'Lapwing lapwing lapwing lapwing escalation',
        isInternal: true,
      },
    ])

    const agent = await searchTickets(w.agent, { query: 'lapwing', audience: 'agent', limit: 2 })
    expect(agent.map((r) => r.ticket.id)).toEqual([w.mineMsg, w.mineTitled])
    expect(agent[0].snippet).toContain('escalation')

    const customer = await searchTickets(requesterActor(w.me), {
      query: 'lapwing',
      audience: 'requester',
      limit: 2,
    })
    expect(customer.map((r) => r.ticket.id)).toEqual([w.mineTitled, w.mineMsg])
    expect(customer[1].snippet).toContain('delivery')

    const page = await listTickets({ search: 'lapwing', limit: 2 }, w.agent)
    expect(page.tickets.map((t) => t.id).sort()).toEqual([w.mineMsg, w.mineTitled].sort())
    expect(page.hasMore).toBe(false)
  })

  it('keeps deleted messages and back-office context links out of both search paths', async () => {
    const w = await seedWorld()
    const conversationId = await seedLinkedConversation(w)
    await testDb.insert(ticketConversations).values({
      conversationId,
      ticketId: w.myInternal,
      ticketType: 'back_office',
    })
    await testDb.insert(conversationMessages).values([
      { ticketId: w.theirs, senderType: 'agent', content: 'zanzibar', deletedAt: new Date() },
      { conversationId, senderType: 'agent', content: 'tamarind', deletedAt: new Date() },
    ])

    for (const query of ['zanzibar', 'tamarind']) {
      const expected = query === 'zanzibar' ? [w.mineMsg] : []
      const ranked = await searchTickets(w.agent, { query, audience: 'agent' })
      expect(ranked.map((r) => r.ticket.id)).toEqual(expected)
      const page = await listTickets({ search: query }, w.agent)
      expect(page.tickets.map((t) => t.id)).toEqual(expected)
    }

    // The unified inbox lists the linked ticket as a conversation. A
    // back-office context link still allows that ticket's own notes.
    await testDb.insert(conversationMessages).values({
      ticketId: w.myInternal,
      senderType: 'agent',
      content: 'zanzibar',
      isInternal: true,
    })
    const inbox = await listTickets(
      { search: 'zanzibar', excludeConversationLinked: true },
      w.agent
    )
    expect(inbox.tickets.map((t) => t.id)).toEqual([w.myInternal])
  })

  it('applies the agent’s ticket scope before limiting the matches', async () => {
    const w = await seedWorld()
    const scoped = { ...w.agent, permissions: new Set([PERMISSIONS.TICKET_VIEW]) }
    await testDb
      .update(tickets)
      .set({ assigneePrincipalId: w.agent.principalId })
      .where(eq(tickets.id, w.myInternal))
    await testDb.insert(conversationMessages).values({
      ticketId: w.theirs,
      senderType: 'agent',
      content: 'payment payment payment',
    })

    const ranked = await searchTickets(scoped, { query: 'payment', audience: 'agent', limit: 1 })
    expect(ranked.map((r) => r.ticket.id)).toEqual([w.myInternal])
    const page = await listTickets({ search: 'payment', limit: 1 }, scoped)
    expect(page.tickets.map((t) => t.id)).toEqual([w.myInternal])
    expect(page.hasMore).toBe(false)
  })

  it('finds a ticket by a LINKED CONVERSATION message (pair union), per audience', async () => {
    const w = await seedWorld()
    await seedLinkedConversation(w)

    // Agent: matches the customer-visible conversation message...
    const agentVisible = (
      await searchTickets(w.agent, { query: 'zanzibar', audience: 'agent' })
    ).map((r) => r.ticket.id)
    expect(agentVisible).toContain(w.mineMsg)
    // ...and the conversation parent's internal note.
    const agentInternal = (
      await searchTickets(w.agent, { query: 'cloakroom', audience: 'agent' })
    ).map((r) => r.ticket.id)
    expect(agentInternal).toContain(w.mineMsg)

    // Requester: the visible conversation message matches their ticket...
    const requesterVisible = (
      await searchTickets(requesterActor(w.me), { query: 'zanzibar', audience: 'requester' })
    ).map((r) => r.ticket.id)
    expect(requesterVisible).toContain(w.mineMsg)
    // ...but the linked conversation's internal notes never leak — the strip
    // applies to both parents.
    const requesterInternal = (
      await searchTickets(requesterActor(w.me), { query: 'cloakroom', audience: 'requester' })
    ).map((r) => r.ticket.id)
    expect(requesterInternal).not.toContain(w.mineMsg)
  })

  it('a requester never matches on a legacy public assignment notice', async () => {
    const w = await seedWorld()
    await seedLinkedConversation(w)
    const [{ conversationId }] = await testDb
      .select({ conversationId: ticketConversations.conversationId })
      .from(ticketConversations)
      .where(eq(ticketConversations.ticketId, w.mineMsg))
    // Written public before assignment notices became team-only; the team
    // notice carried no structured kind.
    await testDb.insert(conversationMessages).values({
      conversationId,
      principalId: null,
      senderType: 'system',
      content: 'Conversation assigned to the Quarterdeck team',
      isInternal: false,
    })

    const agent = (await searchTickets(w.agent, { query: 'quarterdeck', audience: 'agent' })).map(
      (r) => r.ticket.id
    )
    expect(agent).toContain(w.mineMsg)
    const requester = (
      await searchTickets(requesterActor(w.me), { query: 'quarterdeck', audience: 'requester' })
    ).map((r) => r.ticket.id)
    expect(requester).not.toContain(w.mineMsg)
  })

  it("a requester's snippet never comes from a legacy public assignment notice", async () => {
    const w = await seedWorld()
    await seedLinkedConversation(w)
    // The title matches, so the ticket is found either way; the notice must
    // not be the snippet the requester sees.
    await testDb
      .update(tickets)
      .set({ title: 'Quarterdeck billing question' })
      .where(eq(tickets.id, w.mineMsg))
    const [{ conversationId }] = await testDb
      .select({ conversationId: ticketConversations.conversationId })
      .from(ticketConversations)
      .where(eq(ticketConversations.ticketId, w.mineMsg))
    await testDb.insert(conversationMessages).values({
      conversationId,
      principalId: null,
      senderType: 'system',
      content: 'Conversation assigned to the Quarterdeck team',
      isInternal: false,
    })

    const [agentHit] = await searchTickets(w.agent, { query: 'quarterdeck', audience: 'agent' })
    expect(agentHit.snippet).toContain('assigned')
    const [requesterHit] = await searchTickets(requesterActor(w.me), {
      query: 'quarterdeck',
      audience: 'requester',
    })
    expect(requesterHit.ticket.id).toBe(w.mineMsg)
    expect(requesterHit.snippet).toBe('Quarterdeck billing question')
  })

  it('snippets come from the linked conversation when only it matches', async () => {
    const w = await seedWorld()
    await seedLinkedConversation(w)

    const [hit] = await searchTickets(w.agent, { query: 'zanzibar', audience: 'agent' })
    expect(hit.ticket.id).toBe(w.mineMsg)
    expect(hit.snippet).toMatch(/<mark>/)
    expect(hit.snippet).toContain('zanzibar')
  })
})
