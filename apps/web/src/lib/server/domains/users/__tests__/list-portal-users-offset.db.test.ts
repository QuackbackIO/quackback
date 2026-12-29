/**
 * Real-DB coverage for listPortalUsers paging by row offset.
 *
 * The REST users cursor carries a row offset. Paging by page number instead
 * repeats or skips rows as soon as a caller changes the limit between pages.
 * Runs inside the db-test-fixture rollback transaction.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { createId, type PrincipalId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, principal, user, segments, userSegments } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import { listPortalUsers } from '../user.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: principal.id }).from(principal).limit(0)
    await db.select({ id: user.id }).from(user).limit(0)
  },
})

const marker = `offset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

async function seedUser(n: number): Promise<PrincipalId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  const name = `${marker} ${n}`
  await testDb.insert(user).values({ id: userId, name, email: `${marker}-${n}@example.com` })
  await testDb.insert(principal).values({
    id: principalId,
    userId,
    role: 'user',
    type: 'user',
    displayName: name,
    createdAt: new Date(),
  })
  return principalId
}

describe.skipIf(!fixture.available)('listPortalUsers offset paging (real DB, rolled back)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('keeps rows and counts usable without exposing segment names or accepting segment filters', async () => {
    const principalId = await seedUser(1)
    await seedUser(2)
    const segmentId = createId('segment')
    await testDb
      .insert(segments)
      .values({ id: segmentId, name: marker, slug: marker, type: 'manual' })
    await testDb.insert(userSegments).values({ principalId, segmentId, addedBy: 'manual' })
    const filter = { search: marker, segmentIds: [segmentId] }
    const page = await listPortalUsers({ search: marker }, ['people.view'])
    expect(page.total).toBe(2)
    expect(page.items.map((row) => row.segments)).toEqual([[], []])
    for (const countOnly of [true, false]) {
      await expect(listPortalUsers(filter, ['people.view'], { countOnly })).rejects.toMatchObject({
        code: 'SEGMENT_VIEW_REQUIRED',
        requiredPermission: 'segment.view',
      })
    }
    const allowed = await listPortalUsers(
      filter,
      new Set(['people.view', 'segment.view'] as const).values()
    )
    expect(allowed.total).toBe(1)
    await testDb.update(segments).set({ deletedAt: new Date() }).where(eq(segments.id, segmentId))
    const hidden = await listPortalUsers(filter, ['people.view', 'segment.view'])
    expect(hidden.total).toBe(0)
    expect(hidden.items).toEqual([])
    expect(allowed.items).toMatchObject([
      { principalId, segments: [{ id: segmentId, name: marker }] },
    ])
  })

  it('applies directory segment visibility to a single person and the inbox detail as well', async () => {
    const { getPortalUserDetail } = await import('../user.detail')
    const principalId = await seedUser(1)
    const segmentId = createId('segment')
    await testDb
      .insert(segments)
      .values({ id: segmentId, name: marker, slug: marker, type: 'manual' })
    await testDb.insert(userSegments).values({ principalId, segmentId, addedBy: 'manual' })
    for (const includeTeammates of [false, true]) {
      const hidden = await getPortalUserDetail(principalId, {
        includeTeammates,
        permissions: ['people.view'],
      })
      expect(hidden?.segments).toEqual([])
      const permissions = new Set(['people.view', 'segment.view'] as const).values()
      const allowed = await getPortalUserDetail(principalId, { includeTeammates, permissions })
      expect(allowed?.segments).toMatchObject([{ id: segmentId, name: marker }])
    }
  })

  it('starts at the given row offset whatever the limit', async () => {
    const seeded: PrincipalId[] = []
    for (const n of [1, 2, 3, 4, 5, 6]) seeded.push(await seedUser(n))

    const page = await listPortalUsers({ search: marker, sort: 'name', offset: 2, limit: 3 }, [])

    expect(page.items.map((u) => u.principalId)).toEqual(seeded.slice(2, 5))
    expect(page.total).toBe(6)
    expect(page.hasMore).toBe(true)

    const last = await listPortalUsers({ search: marker, sort: 'name', offset: 5, limit: 3 }, [])
    expect(last.items.map((u) => u.principalId)).toEqual(seeded.slice(5))
    expect(last.hasMore).toBe(false)
  })
})
