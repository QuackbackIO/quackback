import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  principal,
  sql,
  statusComponents,
  statusIncidentComponents,
  statusIncidentSubscriptions,
  statusIncidentUpdates,
  statusIncidents,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import { listStatusIncidents } from '../status.service'
import { listOpenIncidentFollows } from '../status.subscription-admin'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: statusIncidentSubscriptions.id })
      .from(statusIncidentSubscriptions)
      .limit(0)
  },
})

describe.skipIf(!fixture.available)('status pagination in PostgreSQL', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('keeps incidents created one microsecond apart on consecutive pages', async () => {
    const title = 'Paging ' + createId('status_incident')
    const [older, newer] = await testDb
      .insert(statusIncidents)
      .values([
        {
          kind: 'incident',
          status: 'investigating',
          title,
          createdAt: sql`timestamptz '2026-01-02 08:01:00.000001+00'`,
        },
        {
          kind: 'incident',
          status: 'investigating',
          title,
          createdAt: sql`timestamptz '2026-01-02 08:01:00.000002+00'`,
        },
      ])
      .returning()
    const page = await listStatusIncidents({ search: title, limit: 1 })
    expect(page.items.map((row) => row.id)).toEqual([newer.id])
    expect(page.nextCursor).toBe(newer.id)
    const rest = await listStatusIncidents({ search: title, limit: 1, cursor: newer.id })
    expect(rest.items.map((row) => row.id)).toEqual([older.id])
    const restart = await listStatusIncidents({
      search: title,
      limit: 1,
      cursor: createId('status_incident'),
    })
    expect(restart).toEqual(page)
    expect(rest.hasMore).toBe(false)
  })

  it('keeps the incident followers list strict when a cursor is gone', async () => {
    await expect(listOpenIncidentFollows(4, createId('status_inc_sub'))).rejects.toMatchObject({
      code: 'INVALID_CURSOR',
    })
  })

  it('groups shared, deleted and missing services and simultaneous updates by incident', async () => {
    const title = 'Batch ' + createId('status_incident')
    const [a, b, empty] = await testDb
      .insert(statusIncidents)
      .values(
        ['a', 'b', 'empty'].map((suffix) => ({
          kind: 'incident' as const,
          title: title + suffix,
          status: 'investigating' as const,
        }))
      )
      .returning()
    const [first, second, removed] = await testDb
      .insert(statusComponents)
      .values([
        { name: 'One', position: 1 },
        { name: 'Two', position: 2 },
        { name: 'Removed', position: 0, deletedAt: new Date() },
      ])
      .returning()
    await testDb.insert(statusIncidentComponents).values([
      { incidentId: a.id, componentId: second.id, componentStatus: 'major_outage' },
      { incidentId: a.id, componentId: first.id, componentStatus: 'partial_outage' },
      { incidentId: b.id, componentId: second.id, componentStatus: 'partial_outage' },
      { incidentId: b.id, componentId: removed.id, componentStatus: 'major_outage' },
    ])
    const [earlier, later] = [createId('status_update'), createId('status_update')].sort()
    const createdAt = new Date()
    await testDb.insert(statusIncidentUpdates).values([
      { id: later, incidentId: a.id, status: 'investigating', body: 'Second', createdAt },
      { incidentId: b.id, status: 'investigating', body: 'Other', createdAt },
      { id: earlier, incidentId: a.id, status: 'investigating', body: 'First', createdAt },
    ])
    const { items } = await listStatusIncidents({ search: title })
    expect(items).toHaveLength(3)
    const details = (id: typeof a.id) => {
      const item = items.find((row) => row.id === id)!
      return {
        services: item.affectedComponents.map((c) => [c.componentId, c.componentStatus]),
        updates: item.updates.map((u) => u.body),
      }
    }
    expect(details(a.id)).toEqual({
      services: [
        [first.id, 'partial_outage'],
        [second.id, 'major_outage'],
      ],
      updates: ['First', 'Second'],
    })
    expect(details(b.id)).toEqual({ services: [[second.id, 'partial_outage']], updates: ['Other'] })
    expect(details(empty.id)).toEqual({ services: [], updates: [] })
  })

  it('orders simultaneous incident follows by the same ID used for the cursor', async () => {
    const [incident] = await testDb
      .insert(statusIncidents)
      .values({
        kind: 'incident',
        title: 'Following',
        status: 'investigating',
      })
      .returning()
    const ids = Array.from({ length: 9 }, () => createId('status_inc_sub')).sort()
    const rows = ids.map((id) => ({
      id,
      principalId: createId('principal'),
      incidentId: incident.id,
      source: 'self_serve' as const,
      createdAt: new Date('2099-01-02T08:01:00.000Z'),
    }))
    await testDb.insert(principal).values(
      rows.map(({ principalId }) => ({
        id: principalId,
        type: 'anonymous' as const,
        role: 'user' as const,
        createdAt: new Date(),
      }))
    )
    await testDb.insert(statusIncidentSubscriptions).values(rows)
    const first = await listOpenIncidentFollows(4)
    const second = await listOpenIncidentFollows(5, first[3].id)
    expect([...first, ...second].map((row) => row.id)).toEqual(ids.reverse())
  })
})
