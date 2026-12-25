import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { auditLog, boards, segments, eq } from '@/lib/server/db'
import { DEFAULT_BOARD_ACCESS, type BoardAccess } from '@/lib/shared/db-types'
import { getBoardAccess, updateBoardAccess } from '../board-access'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: boards.id }).from(boards).limit(0)
    await db.select({ id: segments.id }).from(segments).limit(0)
    await db.select({ id: auditLog.targetId }).from(auditLog).limit(0)
  },
})

describe.skipIf(!fixture.available)('board access revisions', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  const actor = { type: 'system' } as const
  async function seedBoard() {
    const slug = 'access-' + createId('board').split('_')[1]
    const [board] = await testDb.insert(boards).values({ name: 'Access', slug }).returning()
    return board.id
  }
  function selected(segmentId: string): BoardAccess {
    return {
      ...DEFAULT_BOARD_ACCESS,
      submit: 'segments',
      segments: { ...DEFAULT_BOARD_ACCESS.segments, submit: [segmentId] },
    }
  }
  it('round trips the revision through JSONB, rejects a stale write and audits only the applied change', async () => {
    const id = await seedBoard()
    const segmentId = createId('segment')
    await testDb
      .insert(segments)
      .values({ id: segmentId, name: 'Test', slug: segmentId, type: 'manual' })
    const initial = await getBoardAccess(id)
    const updated = await updateBoardAccess(id, selected(segmentId), actor, initial.revision)
    expect(updated.revision).not.toBe(initial.revision)
    expect(await getBoardAccess(id)).toEqual(updated)
    await expect(
      updateBoardAccess(id, DEFAULT_BOARD_ACCESS, actor, initial.revision)
    ).rejects.toMatchObject({ code: 'REVISION_MISMATCH' })
    expect(await getBoardAccess(id)).toEqual(updated)
    const log = await testDb
      .select({ event: auditLog.eventType })
      .from(auditLog)
      .where(eq(auditLog.targetId, id))
    expect(log).toEqual([{ event: 'board.access.changed' }])
  })
  it('rejects a removed segment without changing the policy', async () => {
    const id = await seedBoard()
    const segmentId = createId('segment')
    await testDb.insert(segments).values({
      id: segmentId,
      name: 'Removed',
      slug: segmentId,
      type: 'manual',
      deletedAt: new Date(),
    })
    const initial = await getBoardAccess(id)
    await expect(
      updateBoardAccess(id, selected(segmentId), actor, initial.revision)
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(await getBoardAccess(id)).toEqual(initial)
  })
})
