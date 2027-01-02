import { afterAll, afterEach, beforeEach, expect, it, describe, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { testDb, createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'
import { ticketStatuses, ticketTypes } from '@/lib/server/db'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { requestAs } from './route-fixture'
import { personalContext } from './personal-context'
import { Route as types } from '@/routes/api/v1/ticket-types/index'
import { Route as tickets } from '@/routes/api/v1/tickets/index'
import { Route as ticketType } from '@/routes/api/v1/ticket-types/$ticketTypeId'
import { Route as ticketStatus } from '@/routes/api/v1/ticket-statuses/$ticketStatusId'
import { Route as order } from '@/routes/api/v1/ticket-statuses/order'
import { listTicketStatuses } from '../../tickets/ticket-status.service'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
const fixture = await createDbTestFixture()
const manager = personalContext(['write:chat'], P.TICKET_MANAGE_TYPES)
function reorder(orderedIds: string[], caller = manager) {
  return requestAs(order, caller, {
    path: 'ticket-statuses/order',
    method: 'PUT',
    body: { orderedIds },
  })
}
describe.skipIf(!fixture.available)('ticket status order', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)
  it('requires every active status exactly once and persists the new order', async () => {
    const first = createId('ticket_status'),
      second = createId('ticket_status'),
      retired = createId('ticket_status')
    await testDb.insert(ticketStatuses).values(
      [first, second, retired].map((id, position) => ({
        id,
        name: 'Review ' + id.slice(-12),
        slug: 'review_' + id.slice(-12),
        position: 1000 + position,
        deletedAt: id === retired ? new Date() : null,
      }))
    )
    const initial = await listTicketStatuses()
    const others = initial.map((row) => row.id).filter((id) => id !== first && id !== second)
    for (const ids of [
      [first],
      [first, first],
      [first, retired],
      [second, createId('ticket_status')],
    ]) {
      expect((await reorder([...ids, ...others])).status).toBe(400)
    }
    expect(await listTicketStatuses()).toEqual(initial)
    const orderedIds = [second, first, ...others]
    const viewer = personalContext(['write:chat'], P.TICKET_VIEW)
    expect((await reorder(orderedIds, viewer)).status).toBe(403)
    expect(await listTicketStatuses()).toEqual(initial)
    expect((await reorder(orderedIds)).status).toBe(200)
    const saved = await listTicketStatuses()
    expect(saved.findIndex((row) => row.id === second)).toBeLessThan(
      saved.findIndex((row) => row.id === first)
    )
    expect(saved.map((row) => row.id)).not.toContain(retired)
  })
  it('accepts a repeated ticket type setting but still rejects an empty patch', async () => {
    const ticketTypeId = createId('ticket_type')
    await testDb.insert(ticketTypes).values({
      id: ticketTypeId,
      name: 'Help',
      slug: 'help_' + ticketTypeId.slice(-12),
      category: 'customer',
      isDefault: false,
    })
    const patch = (body: object, caller = manager) =>
      requestAs(ticketType, caller, {
        method: 'PATCH',
        path: 'ticket-types/' + ticketTypeId,
        params: { ticketTypeId },
        body,
      })
    const repeated = await patch({ isDefault: false })
    expect(repeated.status).toBe(200)
    expect(await repeated.json()).toMatchObject({
      data: { id: ticketTypeId, isDefault: false, category: 'customer' },
    })
    expect((await patch({})).status).toBe(400)
    for (const caller of [
      personalContext(['read:chat'], P.TICKET_MANAGE_TYPES),
      personalContext(['write:chat'], P.TICKET_VIEW),
    ]) {
      expect((await patch({ isDefault: false }, caller)).status).toBe(403)
    }
  })
  it('accepts explicit option renames and refuses duplicates, swaps and earlier names', async () => {
    const ticketTypeId = createId('ticket_type')
    const field = {
      key: 'tree',
      label: 'Tree',
      type: 'select',
      required: false,
      visibleToCustomer: true,
      order: 0,
      options: ['Oak', 'Elm'],
    } as const
    await testDb.insert(ticketTypes).values({
      id: ticketTypeId,
      name: 'Request',
      slug: 'trees_' + ticketTypeId.slice(-12),
      category: 'customer',
      fields: [{ ...field, options: [...field.options] }],
    })
    const patch = (options: string[], optionRenames?: { from: string; to: string }[]) =>
      requestAs(ticketType, manager, {
        method: 'PATCH',
        path: 'ticket-types/' + ticketTypeId,
        params: { ticketTypeId },
        body: { fields: [{ ...field, options, optionRenames }] },
      })
    expect((await patch(['Oak', ' Oak '])).status).toBe(400)
    expect(
      (
        await patch(
          ['Elm', 'Oak'],
          [
            { from: 'Oak', to: 'Elm' },
            { from: 'Elm', to: 'Oak' },
          ]
        )
      ).status
    ).toBe(400)
    const changed = await patch(['Birch', 'Elm'], [{ from: 'Oak', to: 'Birch' }])
    expect(changed.status).toBe(200)
    expect(await changed.json()).toMatchObject({
      data: { fields: [{ options: ['Birch', 'Elm'], optionAliases: { Oak: 'Birch' } }] },
    })
    expect((await patch(['Birch', 'Elm', 'Oak'])).status).toBe(400)
  })
  it('rejects an empty status patch before looking up the status', async () => {
    const ticketStatusId = createId('ticket_status')
    const res = await requestAs(ticketStatus, manager, {
      method: 'PATCH',
      path: 'ticket-statuses/' + ticketStatusId,
      params: { ticketStatusId },
      body: {},
    })
    expect(res.status).toBe(400)
  })
  it('lists active types and reports unavailable types consistently on lookup and ticket creation', async () => {
    const ticketTypeId = createId('ticket_type')
    const activeId = createId('ticket_type')
    await testDb.insert(ticketTypes).values([
      {
        id: ticketTypeId,
        name: 'Old',
        slug: 'old_' + ticketTypeId.slice(-12),
        category: 'customer',
        deletedAt: new Date(),
      },
      {
        id: activeId,
        name: 'Current',
        slug: 'active_' + activeId.slice(-12),
        category: 'customer',
      },
    ])
    const reader = personalContext(['read:chat'], P.TICKET_VIEW)
    const list = await requestAs(types, reader, { path: 'ticket-types' })
    expect(list.status).toBe(200)
    const ids = (await list.json()).data.map((row: { id: string }) => row.id)
    expect(ids).toContain(activeId)
    expect(ids).not.toContain(ticketTypeId)
    const writer = personalContext(['write:chat'], P.TICKET_CREATE)
    for (const id of [ticketTypeId, createId('ticket_type')]) {
      const lookup = await requestAs(ticketType, reader, {
        params: { ticketTypeId: id },
        path: 'ticket-types/' + id,
      })
      const create = await requestAs(tickets, writer, {
        method: 'POST',
        path: 'tickets',
        body: { ticketTypeId: id, title: 'Example' },
      })
      for (const res of [lookup, create]) {
        expect(res.status).toBe(404)
        expect(await res.json()).toMatchObject({
          error: { code: 'TICKET_TYPE_NOT_FOUND', message: 'Ticket type not found' },
        })
      }
    }
  })
})
