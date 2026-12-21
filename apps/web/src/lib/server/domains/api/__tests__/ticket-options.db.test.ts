import { afterAll, afterEach, beforeEach, expect, it, describe, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { testDb, createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'
import { ticketStatuses } from '@/lib/server/db'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { requestAs } from './route-fixture'
import { personalContext } from './personal-context'
import { Route as order } from '@/routes/api/v1/ticket-statuses/order'
import { listTicketStatuses } from '../../tickets/ticket-status.service'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
const fixture = await createDbTestFixture()
const manager = personalContext(['write:chat'], P.TICKET_MANAGE_TYPES)
function reorder(orderedIds: string[]) {
  return requestAs(order, manager, {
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
    expect((await reorder(orderedIds)).status).toBe(200)
    const saved = await listTicketStatuses()
    expect(saved.findIndex((row) => row.id === second)).toBeLessThan(
      saved.findIndex((row) => row.id === first)
    )
    expect(saved.map((row) => row.id)).not.toContain(retired)
  })
})
