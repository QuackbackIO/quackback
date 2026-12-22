import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  statusComponents,
  statusIncidentComponents,
  statusIncidentUpdates,
  statusIncidents,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import { listStatusIncidents } from '../status.service'

const statements: string[] = []
const fixture = await createDbTestFixture({
  logger: { logQuery: (query) => statements.push(query) },
  probe: async (db) => {
    await db.select({ id: statusIncidentUpdates.id }).from(statusIncidentUpdates).limit(0)
  },
})

describe.skipIf(!fixture.available)('team incident pages in PostgreSQL', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('reads the whole page in at most four statements as the page grows', async () => {
    const title = 'List ' + createId('status_incident')
    await testDb.insert(statusIncidents).values(
      Array.from({ length: 101 }, (_, i) => ({
        kind: 'incident' as const,
        title: title + i,
        status: 'investigating' as const,
        createdAt: new Date(Date.UTC(2026, 5, 1, 0, 0, i)),
      }))
    )
    const counts: number[] = []
    for (const limit of [1, 20, 100]) {
      statements.length = 0
      const { items, nextCursor, hasMore } = await listStatusIncidents({ search: title, limit })
      counts.push(statements.length)
      expect(items.map((item) => item.title)).toEqual(
        Array.from({ length: limit }, (_, i) => title + (100 - i))
      )
      expect(hasMore).toBe(true)
      expect(nextCursor).toBe(items[limit - 1].id)
    }
    // Select the page, check which incidents still exist, then read the
    // services and updates. The cost must stay bounded for a full page.
    expect(Math.min(...counts)).toBeGreaterThan(0)
    expect(Math.max(...counts), JSON.stringify(counts)).toBeLessThanOrEqual(4)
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
})
