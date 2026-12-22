/**
 * Real-DB coverage for ticket subscriptions (watchers): subscribe is
 * idempotent with first-reason-wins, unsubscribe deletes the row, mute is a
 * timestamp (future = suppressed from event fan-out, expired = active), and
 * both FKs cascade. Runs inside the db-test-fixture rollback transaction.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { createId, type PrincipalId, type TicketId, type UserId } from '@quackback/ids'

import { seedPerson } from '@/lib/server/__tests__/scope-seed'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { tickets, ticketStatuses, ticketSubscriptions, principal, user, eq } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const seats = vi.hoisted(() => ({ ids: null as string[] | null }))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/plan-limits/plan-limits.service')
  >()),
  seatHolders: async () => seats.ids,
  isSeatPaused: async (id: string) => seats.ids !== null && !seats.ids.includes(id),
}))

import {
  subscribeToTicket,
  unsubscribeFromTicket,
  muteTicket,
  unmuteTicket,
  getTicketWatchStatus,
  getTicketNotifiableWatchers,
  getTicketAgentWatchersForEvent,
  listTicketWatchers,
  listEligibleTicketWatcherIds,
  addManualTicketWatcher,
} from '../ticket-subscription.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: ticketSubscriptions.id }).from(ticketSubscriptions).limit(0)
    await db.select({ id: tickets.id }).from(tickets).limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

async function seedTicket(): Promise<TicketId> {
  const [status] = await testDb
    .insert(ticketStatuses)
    .values({ name: 'Sub-Open', slug: `sub_open_${suffix()}`, category: 'open', position: 200 })
    .returning()
  const [ticket] = await testDb
    .insert(tickets)
    .values({ type: 'customer', title: `Watched ticket ${suffix()}`, statusId: status.id })
    .returning()
  return ticket.id
}

async function seedPrincipal(role: 'admin' | 'member' | 'user' = 'member'): Promise<PrincipalId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: `Watcher-${suffix()}` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role, type: 'user', createdAt: new Date() })
  return principalId
}

async function readRows(ticketId: TicketId) {
  return testDb.select().from(ticketSubscriptions).where(eq(ticketSubscriptions.ticketId, ticketId))
}

describe.skipIf(!fixture.available)('ticket-subscription.service (real DB, rolled back)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterEach(() => {
    seats.ids = null
  })
  afterAll(fixture.close)

  it('subscribe is idempotent and the first reason wins', async () => {
    const ticketId = await seedTicket()
    const principalId = await seedPrincipal()

    expect(await subscribeToTicket(principalId, ticketId, 'requester')).toBe(true)
    expect(await subscribeToTicket(principalId, ticketId, 'assignee')).toBe(false)

    const rows = await readRows(ticketId)
    expect(rows).toHaveLength(1)
    expect(rows[0].reason).toBe('requester')
  })

  it('unsubscribe deletes the row; re-subscribe refreshes the reason', async () => {
    const ticketId = await seedTicket()
    const principalId = await seedPrincipal()

    await subscribeToTicket(principalId, ticketId, 'requester')
    // Resolves the removed row's reason, and null once nothing is left to remove.
    expect(await unsubscribeFromTicket(principalId, ticketId)).toBe('requester')
    expect(await unsubscribeFromTicket(principalId, ticketId)).toBeNull()
    expect(await readRows(ticketId)).toHaveLength(0)

    await subscribeToTicket(principalId, ticketId, 'assignee')
    const rows = await readRows(ticketId)
    expect(rows).toHaveLength(1)
    expect(rows[0].reason).toBe('assignee')
  })

  it('mute sets muted_until, unmute clears it, and status reflects both', async () => {
    const ticketId = await seedTicket()
    const principalId = await seedPrincipal()
    const until = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)

    await subscribeToTicket(principalId, ticketId, 'manual')
    await muteTicket(principalId, ticketId, until)

    let status = await getTicketWatchStatus(principalId, ticketId)
    expect(status).toEqual({ watching: true, reason: 'manual', mutedUntil: until })

    await unmuteTicket(principalId, ticketId)
    status = await getTicketWatchStatus(principalId, ticketId)
    expect(status).toEqual({ watching: true, reason: 'manual', mutedUntil: null })
  })

  it('mute without a subscription no-ops (no row is created)', async () => {
    const ticketId = await seedTicket()
    const principalId = await seedPrincipal()

    await muteTicket(principalId, ticketId, new Date(Date.now() + 1000))
    expect(await readRows(ticketId)).toHaveLength(0)
    expect(await getTicketWatchStatus(principalId, ticketId)).toEqual({
      watching: false,
      reason: null,
      mutedUntil: null,
    })
  })

  it('getTicketNotifiableWatchers excludes future mutes and includes expired ones', async () => {
    const ticketId = await seedTicket()
    const active = await seedPrincipal()
    const mutedNow = await seedPrincipal()
    const muteExpired = await seedPrincipal()

    await subscribeToTicket(active, ticketId, 'replier')
    await subscribeToTicket(mutedNow, ticketId, 'manual')
    await subscribeToTicket(muteExpired, ticketId, 'assignee')
    await muteTicket(mutedNow, ticketId, new Date(Date.now() + 60 * 60 * 1000))
    await muteTicket(muteExpired, ticketId, new Date(Date.now() - 60 * 60 * 1000))

    const watchers = await getTicketNotifiableWatchers(ticketId, null)
    expect(watchers).toHaveLength(2)
    expect(watchers).toContain(active)
    expect(watchers).toContain(muteExpired)
    expect(watchers).not.toContain(mutedNow)
  })

  it('getTicketNotifiableWatchers keeps team members and the requester, drops other watchers', async () => {
    const ticketId = await seedTicket()
    const admin = await seedPrincipal('admin')
    const member = await seedPrincipal('member')
    const former = await seedPrincipal('user')
    const requester = await seedPrincipal('user')
    const stranger = await seedPrincipal('user')
    const mutedRequester = await seedPrincipal('user')
    const notWatching = await seedPrincipal('user')

    await subscribeToTicket(admin, ticketId, 'manual')
    await subscribeToTicket(member, ticketId, 'assignee')
    await subscribeToTicket(former, ticketId, 'assignee')
    await subscribeToTicket(requester, ticketId, 'requester')
    await subscribeToTicket(stranger, ticketId, 'manual')
    await subscribeToTicket(mutedRequester, ticketId, 'requester')
    await muteTicket(mutedRequester, ticketId, new Date(Date.now() + 60 * 60 * 1000))

    const withRequester = await getTicketNotifiableWatchers(ticketId, requester)
    expect([...withRequester].sort()).toEqual([admin, member, requester].sort())

    // The requester only counts while their own row exists and is unmuted.
    expect(await getTicketNotifiableWatchers(ticketId, mutedRequester)).not.toContain(
      mutedRequester
    )
    expect(await getTicketNotifiableWatchers(ticketId, notWatching)).not.toContain(notWatching)

    // With no requester named, only team members remain.
    const teamOnly = await getTicketNotifiableWatchers(ticketId, null)
    expect([...teamOnly].sort()).toEqual([admin, member].sort())
  })

  it('getTicketNotifiableWatchers adds the customers a ticket is shared with, except to the reply email', async () => {
    const ticketId = await seedTicket()
    const requester = await seedPrincipal('user')
    const colleague = await seedPrincipal('user')
    const blocked = await seedPrincipal('user')
    const stranger = await seedPrincipal('user')

    await subscribeToTicket(requester, ticketId, 'requester')
    await subscribeToTicket(colleague, ticketId, 'participant')
    await subscribeToTicket(blocked, ticketId, 'participant')
    await subscribeToTicket(stranger, ticketId, 'manual')
    await testDb.update(principal).set({ blockedAt: new Date() }).where(eq(principal.id, blocked))

    // The reply email's set: the conversation emails a shared customer itself.
    expect(await getTicketNotifiableWatchers(ticketId, requester, 'reply-email')).toEqual([
      requester,
    ])
    // The bells' and the status email's set, never someone we blocked.
    expect([...(await getTicketNotifiableWatchers(ticketId, requester))].sort()).toEqual(
      [requester, colleague].sort()
    )
    expect(await getTicketNotifiableWatchers(ticketId, null)).toEqual([colleague])
  })

  it('getTicketAgentWatchersForEvent keeps team members only, mute-filtered', async () => {
    const ticketId = await seedTicket()
    const agent = await seedPrincipal('member')
    const mutedAgent = await seedPrincipal('member')
    const requester = await seedPrincipal('user')

    await subscribeToTicket(agent, ticketId, 'replier')
    await subscribeToTicket(mutedAgent, ticketId, 'assignee')
    await subscribeToTicket(requester, ticketId, 'requester')
    await muteTicket(mutedAgent, ticketId, new Date(Date.now() + 60 * 60 * 1000))

    expect(await getTicketAgentWatchersForEvent(ticketId)).toEqual([agent])
  })

  it('adds active teammates as manual watchers only on tickets they can see', async () => {
    const id = await seedTicket()
    const agent = await seedPrincipal('admin')
    const blocked = await seedPrincipal('member')
    const visitor = await seedPrincipal('user')
    await testDb.update(principal).set({ blockedAt: new Date() }).where(eq(principal.id, blocked))
    for (const target of [blocked, visitor]) {
      await expect(addManualTicketWatcher(target, id)).rejects.toMatchObject({
        code: 'INVALID_WATCHER',
      })
    }
    await addManualTicketWatcher(agent, id)
    expect((await readRows(id)).map((row) => row.principalId)).toEqual([agent])
    await testDb.update(tickets).set({ deletedAt: new Date() }).where(eq(tickets.id, id))
    await expect(addManualTicketWatcher(await seedPrincipal('admin'), id)).rejects.toMatchObject({
      code: 'INVALID_WATCHER',
    })
  })

  it('drops a scoped teammate when the ticket is reassigned and checks again on save', async () => {
    const id = await seedTicket()
    const agent = await seedPerson('limited', 'member', { keys: ['ticket.view'] })
    await seedPerson('no-access', 'member', { keys: ['conversation.view'] })
    await testDb.update(tickets).set({ assigneePrincipalId: agent.id }).where(eq(tickets.id, id))
    expect(await listEligibleTicketWatcherIds(id)).toEqual([agent.id])
    await testDb.update(tickets).set({ assigneePrincipalId: null }).where(eq(tickets.id, id))
    expect(await listEligibleTicketWatcherIds(id)).toEqual([])
    await expect(addManualTicketWatcher(agent.id, id)).rejects.toMatchObject({
      code: 'INVALID_WATCHER',
    })
    expect(await readRows(id)).toEqual([])
  })

  it('checks the same live eligibility in the picker and when the selection is saved', async () => {
    const id = await seedTicket()
    const active = await seedPrincipal('admin')
    const paused = await seedPrincipal('member')
    const blocked = await seedPrincipal('admin')
    const former = await seedPrincipal('user')
    const service = createId('principal')
    await testDb.insert(principal).values({
      id: service,
      type: 'service',
      role: 'admin',
      displayName: 'API',
      createdAt: new Date(),
    })
    await testDb.update(principal).set({ blockedAt: new Date() }).where(eq(principal.id, blocked))
    expect(new Set(await listEligibleTicketWatcherIds(id))).toEqual(new Set([active, paused]))
    await expect(addManualTicketWatcher(service, id)).rejects.toMatchObject({
      code: 'INVALID_WATCHER',
    })
    seats.ids = [active, blocked, former, service]
    expect(await listEligibleTicketWatcherIds(id)).toEqual([active])
    for (const target of [paused, blocked, former, service]) {
      await expect(addManualTicketWatcher(target, id)).rejects.toMatchObject({
        code: 'INVALID_WATCHER',
      })
    }
    expect(await readRows(id)).toEqual([])
    await addManualTicketWatcher(active, id)
    expect((await readRows(id)).map((r) => r.principalId)).toEqual([active])
    await testDb.update(tickets).set({ deletedAt: new Date() }).where(eq(tickets.id, id))
    expect(await listEligibleTicketWatcherIds(id)).toEqual([])
  })

  it('stops notifying a blocked watcher without treating them as the requester', async () => {
    const id = await seedTicket()
    const agent = await seedPrincipal('member')
    const requester = await seedPrincipal('user')
    await subscribeToTicket(agent, id, 'replier')
    await subscribeToTicket(requester, id, 'requester')
    await testDb.update(principal).set({ blockedAt: new Date() }).where(eq(principal.id, agent))
    expect(await getTicketAgentWatchersForEvent(id)).toEqual([])
    expect(await getTicketNotifiableWatchers(id, requester, 'reply-email')).toEqual([requester])
    expect(await readRows(id)).toHaveLength(2)
  })

  it('listTicketWatchers joins principal identity and role', async () => {
    const ticketId = await seedTicket()
    const agent = await seedPrincipal('member')
    const requester = await seedPrincipal('user')

    await subscribeToTicket(requester, ticketId, 'requester')
    await subscribeToTicket(agent, ticketId, 'replier')

    const watchers = await listTicketWatchers(ticketId)
    expect(watchers).toHaveLength(2)
    const byId = new Map(watchers.map((w) => [w.principalId, w]))
    expect(byId.get(agent)?.role).toBe('member')
    expect(byId.get(agent)?.reason).toBe('replier')
    expect(byId.get(requester)?.role).toBe('user')
    expect(byId.get(requester)?.reason).toBe('requester')
    expect(byId.get(agent)?.displayName).toBeDefined()
  })

  it('cascades: deleting the ticket or the principal removes subscription rows', async () => {
    const ticketId = await seedTicket()
    const keeper = await seedPrincipal()
    const removed = await seedPrincipal()

    await subscribeToTicket(keeper, ticketId, 'manual')
    await subscribeToTicket(removed, ticketId, 'manual')

    await testDb.delete(principal).where(eq(principal.id, removed))
    expect((await readRows(ticketId)).map((r) => r.principalId)).toEqual([keeper])

    await testDb.delete(tickets).where(eq(tickets.id, ticketId))
    expect(await readRows(ticketId)).toHaveLength(0)
  })
})
