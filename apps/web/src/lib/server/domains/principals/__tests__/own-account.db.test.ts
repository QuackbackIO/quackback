import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, principal, user } from '@/lib/server/db'

const mocks = vi.hoisted(() => ({ remove: vi.fn(), segments: vi.fn(), failSync: false }))
vi.mock('@/lib/server/db', async (load) => ({
  ...(await load<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/storage/s3', () => ({ deleteObject: mocks.remove }))
vi.mock('../../segments/segment-person-change', () => ({
  reevaluateSegmentsForPerson: mocks.segments,
}))
vi.mock('../principal.service', async () => {
  const { syncPrincipalProfile } = await import('../principal.factory')
  return {
    syncPrincipalProfile: async (...args: Parameters<typeof syncPrincipalProfile>) => {
      expect(args[2]).toBeDefined()
      expect(args[2]).not.toBe(testDb)
      await syncPrincipalProfile(...args)
      if (mocks.failSync) throw new Error('Sync failed')
    },
  }
})

import { block, unblock } from '../blocking'
import { changeOwnAvatar } from '../own-avatar'
import { changeOwnProfile } from '../own-profile'

const fixture = await createDbTestFixture()
const userId = createId('user')
const personId = createId('principal')
const avatar = (name: string, owner = userId) =>
  `avatars/${owner}/2026/02/1342e1d7-04a6-4298-90a8-2b534d910bc2-${name}.png`
const oldKey = avatar('original')
const newKey = avatar('new')

describe.skipIf(!fixture.available)('own account edits', () => {
  beforeEach(async () => {
    await fixture.begin()
    vi.resetAllMocks()
    mocks.failSync = false
    await testDb
      .insert(user)
      .values({ id: userId, name: 'Jess', email: 'jess@example.test', imageKey: oldKey })
    await testDb.insert(principal).values({
      id: personId,
      userId,
      role: 'user',
      type: 'user',
      displayName: 'Jess',
      createdAt: new Date(),
      avatarKey: oldKey,
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  async function state() {
    const [row] = await testDb
      .select({
        name: user.name,
        display: principal.displayName,
        language: user.preferredLanguage,
        key: user.imageKey,
        linked: principal.avatarKey,
      })
      .from(user)
      .innerJoin(principal, eq(principal.userId, user.id))
      .where(eq(user.id, userId))
    return row
  }

  it('changes name and language together and refreshes segments for name changes only', async () => {
    const result = await changeOwnProfile(userId, { name: '  Taylor  ', language: 'fr' })
    expect(result).toMatchObject({ id: userId, name: 'Taylor', hasCustomAvatar: true })
    expect(await state()).toMatchObject({
      name: 'Taylor',
      display: 'Taylor',
      language: 'fr',
      key: oldKey,
      linked: oldKey,
    })
    await changeOwnProfile(userId, { language: null })
    expect(await state()).toMatchObject({ name: 'Taylor', display: 'Taylor', language: null })
    expect(mocks.segments).toHaveBeenCalledExactlyOnceWith({ userId }, ['name'], 'profile_name')
  })
  it('keeps the old avatar on a repeated save and removes only a replaced upload', async () => {
    await changeOwnAvatar(userId, oldKey)
    expect(mocks.remove).not.toHaveBeenCalled()
    await changeOwnAvatar(userId, newKey)
    expect(await state()).toMatchObject({ key: newKey, linked: newKey })
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith(oldKey)
    mocks.remove.mockRejectedValueOnce(new Error('missing object'))
    expect(await changeOwnAvatar(userId, null)).toMatchObject({
      imageKey: null,
      hasCustomAvatar: false,
    })
    expect(await state()).toMatchObject({ key: null, linked: null })
    expect(mocks.remove).toHaveBeenLastCalledWith(newKey)
  })
  it('rejects a stale avatar read without removing or overwriting the winner', async () => {
    const [stale] = await testDb.select().from(user).where(eq(user.id, userId))
    await changeOwnAvatar(userId, newKey)
    mocks.remove.mockClear()
    vi.spyOn(testDb.query.user, 'findFirst').mockResolvedValueOnce(stale)
    await expect(changeOwnAvatar(userId, null)).rejects.toMatchObject({ code: 'AVATAR_CHANGED' })
    expect(await state()).toMatchObject({ key: newKey, linked: newKey })
    expect(mocks.remove).not.toHaveBeenCalled()
  })
  it('allows clearing a legacy block left behind by a promotion', async () => {
    await testDb
      .update(principal)
      .set({ role: 'member', blockedAt: new Date(), blockedByPrincipalId: personId })
      .where(eq(principal.id, personId))
    await unblock(personId)
    const current = await testDb.query.principal.findFirst({ where: eq(principal.id, personId) })
    expect(current).toMatchObject({ role: 'member', blockedAt: null, blockedByPrincipalId: null })
  })
  it.each([
    ['member', 'user', 'CANNOT_BLOCK_TEAM'],
    ['user', 'service', 'CANNOT_BLOCK_SERVICE'],
  ] as const)('refuses a stale block after a change to %s / %s', async (role, type, code) => {
    const [stale] = await testDb.select().from(principal).where(eq(principal.id, personId))
    await testDb.update(principal).set({ role, type }).where(eq(principal.id, personId))
    vi.spyOn(testDb.query.principal, 'findFirst').mockResolvedValueOnce(stale)
    await expect(block(personId, personId)).rejects.toMatchObject({ code })
    const current = await testDb.query.principal.findFirst({ where: eq(principal.id, personId) })
    expect(current).toMatchObject({ role, type, blockedAt: null, blockedByPrincipalId: null })
  })
  it('keeps the first attribution if another teammate blocks after the read', async () => {
    const [stale] = await testDb.select().from(principal).where(eq(principal.id, personId))
    const since = new Date('2026-06-01T00:00:00Z')
    await testDb.update(principal).set({ blockedAt: since }).where(eq(principal.id, personId))
    vi.spyOn(testDb.query.principal, 'findFirst').mockResolvedValueOnce(stale)
    await block(personId, personId)
    const current = await testDb.query.principal.findFirst({ where: eq(principal.id, personId) })
    expect(current).toMatchObject({ blockedAt: since, blockedByPrincipalId: null })
  })
  it('keeps legacy uploads readable without deleting them', async () => {
    const legacy = 'avatars/legacy.png'
    await testDb.update(user).set({ imageKey: legacy }).where(eq(user.id, userId))
    await changeOwnAvatar(userId, legacy)
    await changeOwnAvatar(userId, newKey)
    expect(await state()).toMatchObject({ key: newKey, linked: newKey })
    expect(mocks.remove).not.toHaveBeenCalled()
  })
  it('rejects an upload belonging to someone else before changing either record', async () => {
    await expect(changeOwnAvatar(userId, avatar('other', createId('user')))).rejects.toMatchObject({
      code: 'AVATAR_NOT_YOURS',
    })
    expect(await state()).toMatchObject({ key: oldKey, linked: oldKey })
    expect(mocks.remove).not.toHaveBeenCalled()
  })
  it('rolls both records back on sync failure and skips follow-up work', async () => {
    mocks.failSync = true
    await expect(changeOwnAvatar(userId, newKey)).rejects.toThrow('Sync failed')
    await expect(changeOwnProfile(userId, { name: 'Rae', language: 'fr' })).rejects.toThrow(
      'Sync failed'
    )
    expect(await state()).toMatchObject({
      name: 'Jess',
      display: 'Jess',
      key: oldKey,
      linked: oldKey,
    })
    expect(mocks.remove).not.toHaveBeenCalled()
    expect(mocks.segments).not.toHaveBeenCalled()
  })
})
