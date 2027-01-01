import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { seedPerson, seedTicket, SCOPED_KEYS } from '@/lib/server/__tests__/scope-seed'
import { principal, ticketSubscriptions, eq } from '@/lib/server/db'
import { requestAs } from './route-fixture'
import { personalContext } from './personal-context'
import { Route as watchers } from '@/routes/api/v1/tickets/$ticketId.watchers'
import { Route as removeWatcher } from '@/routes/api/v1/tickets/$ticketId.watchers.remove'
import { Route as watch } from '@/routes/api/v1/tickets/$ticketId.watch'
import { Route as unwatch } from '@/routes/api/v1/tickets/$ticketId.unwatch'
import { Route as read } from '@/routes/api/v1/tickets/$ticketId.read'
import { Route as unread } from '@/routes/api/v1/tickets/$ticketId.unread'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const fixture = await createDbTestFixture()
const manager = personalContext(['write:chat'], P.TICKET_VIEW, P.TICKET_VIEW_ALL, P.TICKET_ASSIGN)

describe.skipIf(!fixture.available)('ticket participants and read state', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)
  it('only adds active teammates who can see the ticket', async () => {
    // The timeline entry names the key's own principal, which a real key has.
    await testDb.insert(principal).values({
      id: manager.principalId,
      role: 'admin',
      type: 'service',
      displayName: 'Test key',
      createdAt: new Date(),
    })
    const portal = await seedPerson('requester', 'user')
    const blocked = await seedPerson('blocked', 'member')
    await testDb
      .update(principal)
      .set({ blockedAt: new Date() })
      .where(eq(principal.id, blocked.id))
    const other = await seedPerson('other', 'member', { keys: SCOPED_KEYS })
    const owner = await seedPerson('assigned', 'member', { keys: SCOPED_KEYS })
    const { id: ticketId } = await seedTicket({ requester: portal.id, assignee: owner.id })
    const add = (principalId: string) =>
      requestAs(watchers, manager, {
        params: { ticketId },
        path: 'tickets/' + ticketId + '/watchers',
        method: 'POST',
        body: { principalId },
      })
    const subscriptions = () =>
      testDb
        .select({ principalId: ticketSubscriptions.principalId })
        .from(ticketSubscriptions)
        .where(eq(ticketSubscriptions.ticketId, ticketId))
    for (const denied of [portal, blocked, other]) {
      const res = await add(denied.id)
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({
        error: {
          code: 'INVALID_WATCHER',
          message: 'Can only add active team members who can view this ticket',
        },
      })
      expect(await subscriptions()).toEqual([])
    }
    const reader = personalContext(['write:chat'], P.TICKET_VIEW, P.TICKET_VIEW_ALL)
    const edit = {
      params: { ticketId },
      path: 'tickets/' + ticketId + '/watchers',
      method: 'POST',
      body: { principalId: owner.id },
    } as const
    expect((await requestAs(watchers, reader, edit)).status).toBe(403)
    expect(await subscriptions()).toEqual([])
    expect((await add(owner.id)).status).toBe(200)
    const remove = { ...edit, path: edit.path + '/remove' }
    expect((await requestAs(removeWatcher, reader, remove)).status).toBe(403)
    expect(await subscriptions()).toEqual([{ principalId: owner.id }])
    expect((await requestAs(removeWatcher, manager, remove)).status).toBe(200)
    expect(await subscriptions()).toEqual([])
  })
  it('requires account access to check or change your own watch', async () => {
    const person = await seedPerson('requester', 'user')
    const { id: ticketId } = await seedTicket({ requester: person.id })
    const entry = { params: { ticketId }, path: 'tickets/' + ticketId + '/watch' }
    expect((await requestAs(watch, manager, entry)).status).toBe(403)
    const readOnly = personalContext(
      ['write:chat', 'read:account'],
      P.TICKET_VIEW,
      P.TICKET_VIEW_ALL
    )
    for (const caller of [manager, readOnly]) {
      expect((await requestAs(watch, caller, { ...entry, method: 'POST' })).status).toBe(403)
      expect(
        (
          await requestAs(unwatch, caller, {
            ...entry,
            path: entry.path.replace('/watch', '/unwatch'),
            method: 'POST',
          })
        ).status
      ).toBe(403)
    }
  })
  it('checks both visibility and permissions before adjusting a ticket’s read state', async () => {
    const person = await seedPerson('requester', 'user')
    const owner = await seedPerson('assigned', 'member')
    const { id: ticketId } = await seedTicket({ requester: person.id, assignee: owner.id })
    const denied = personalContext(['write:chat'], P.TICKET_SET_STATUS, P.CONVERSATION_REPLY)
    const unassigned = personalContext(
      ['write:chat'],
      P.TICKET_VIEW,
      P.TICKET_SET_STATUS,
      P.CONVERSATION_REPLY
    )
    for (const [route, action, body] of [
      [read, 'read', undefined],
      [unread, 'unread', { messageId: createId('conversation_message') }],
    ] as const) {
      const req = {
        params: { ticketId },
        method: 'POST',
        path: 'tickets/' + ticketId + '/' + action,
        body,
      } as const
      expect((await requestAs(route, denied, req)).status).toBe(403)
      const hidden = await requestAs(route, unassigned, req)
      expect(hidden.status).toBe(404)
      // The HTTP layer normalizes TICKET_NOT_FOUND to NOT_FOUND. Ensure
      // the ticket check ran before any lookup of the unread anchor.
      expect(await hidden.json()).toEqual({
        error: { code: 'NOT_FOUND', message: 'Ticket not found' },
      })
    }
  })
})
