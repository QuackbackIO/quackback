/**
 * Identify and the REST update move a person between dynamic segments at once,
 * not on the next scheduled evaluation: an upgraded customer sees the boards
 * and roadmaps their new plan's segment opens on their next request. Real
 * writer, real re-evaluation, real database.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { createId, type PrincipalId, type SegmentId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  account,
  eq,
  principal,
  segments,
  user,
  userAttributeDefinitions,
  userSegments,
  type SegmentRules,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@/lib/server/cache', () => ({
  cacheDel: vi.fn(),
  CACHE_KEYS: { PRINCIPAL_BY_USER: (id: string) => `principal:user:${id}` },
}))

// Outbound user sync has its own coverage; here it only has to not run.
vi.mock('@/lib/server/integrations/user-sync-notify', () => ({
  notifyUserSyncIntegrations: vi.fn(async () => {}),
}))

import { identifyPortalUser, updatePortalUser } from '../user.identify'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: user.id, metadata: user.metadata }).from(user).limit(0)
    await db.select({ id: principal.testOwnerPrincipalId }).from(principal).limit(0)
    await db.select({ id: segments.id }).from(segments).limit(0)
    await db.select({ id: userSegments.segmentId }).from(userSegments).limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

async function dynamicSegment(rules: SegmentRules): Promise<SegmentId> {
  const id = createId('segment') as SegmentId
  const slug = `seg-${suffix()}`
  await testDb.insert(segments).values({ id, name: slug, slug, type: 'dynamic', rules })
  return id
}

async function sourceOf(principalId: PrincipalId, segmentId: SegmentId) {
  const rows = await testDb
    .select({ segmentId: userSegments.segmentId, addedBy: userSegments.addedBy })
    .from(userSegments)
    .where(eq(userSegments.principalId, principalId))
  return rows.find((r) => r.segmentId === segmentId)?.addedBy ?? null
}

describe.skipIf(!fixture.available)('identify re-evaluates dynamic segments at once', () => {
  let plan: string
  let pro: SegmentId

  beforeEach(async () => {
    await fixture.begin()
    await testDb.insert(userAttributeDefinitions).values([
      { key: 'plan', label: 'Plan', type: 'string' },
      { key: 'seats', label: 'Seats', type: 'number' },
    ])
    plan = `pro-${suffix()}`
    pro = await dynamicSegment({
      match: 'all',
      conditions: [{ attribute: 'plan', operator: 'eq', value: plan }],
    })
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it('an upgrade joins the plan segment and a downgrade leaves it', async () => {
    const email = `upgrade-${suffix()}@example.com`
    const first = await identifyPortalUser({ email, name: 'Una', attributes: { plan: 'free' } })
    expect(await sourceOf(first.principalId, pro)).toBeNull()

    await identifyPortalUser({ email, attributes: { plan } })
    expect(await sourceOf(first.principalId, pro)).toBe('dynamic')

    await identifyPortalUser({ email, attributes: { plan: 'free' } })
    expect(await sourceOf(first.principalId, pro)).toBeNull()
  })

  it('a new person who already matches joins on their first identify', async () => {
    const result = await identifyPortalUser({
      email: `new-${suffix()}@example.com`,
      name: 'Nia',
      attributes: { plan },
    })
    expect(result.created).toBe(true)
    expect(await sourceOf(result.principalId, pro)).toBe('dynamic')
  })

  it('a downgrade never removes a membership an admin gave', async () => {
    const email = `manual-${suffix()}@example.com`
    const person = await identifyPortalUser({ email, name: 'Mo', attributes: { plan } })
    await testDb
      .update(userSegments)
      .set({ addedBy: 'manual' })
      .where(eq(userSegments.principalId, person.principalId))

    await identifyPortalUser({ email, attributes: { plan: 'free' } })
    expect(await sourceOf(person.principalId, pro)).toBe('manual')
  })

  it('the REST update moves the person too', async () => {
    const person = await identifyPortalUser({
      email: `rest-${suffix()}@example.com`,
      name: 'Rae',
      attributes: { plan: 'free' },
    })

    await updatePortalUser(person.principalId, { attributes: { plan } })
    expect(await sourceOf(person.principalId, pro)).toBe('dynamic')

    await updatePortalUser(person.principalId, { attributes: { plan: null } })
    expect(await sourceOf(person.principalId, pro)).toBeNull()
  })

  it('a first proof of the address that removes the sign-ins moves the person by sign-up source', async () => {
    // Signed up with a password, address never verified.
    const email = `unproven-${suffix()}@example.com`
    const userId = createId('user') as UserId
    const principalId = createId('principal') as PrincipalId
    await testDb.insert(user).values({ id: userId, name: 'Uri', email, emailVerified: false })
    await testDb.insert(principal).values({
      id: principalId,
      userId,
      role: 'user',
      type: 'user',
      displayName: 'Uri',
      createdAt: new Date(),
    })
    await testDb.insert(account).values({
      accountId: userId,
      providerId: 'credential',
      userId,
      password: 'stored-hash',
      updatedAt: new Date(),
    })
    const bySource = (value: string) =>
      dynamicSegment({
        match: 'all',
        conditions: [{ attribute: 'signup_source', operator: 'eq', value }],
      })
    const fromPassword = await bySource('credential')
    const fromEmail = await bySource('email')
    await testDb
      .insert(userSegments)
      .values({ principalId, segmentId: fromPassword, addedBy: 'dynamic' })

    // The host app vouches for the address: the unproven password goes, and
    // with it the account the sign-up source rule read.
    await identifyPortalUser({ email, emailVerified: true })
    expect(await testDb.select().from(account).where(eq(account.userId, userId))).toEqual([])
    expect(await sourceOf(principalId, fromPassword)).toBeNull()
    expect(await sourceOf(principalId, fromEmail)).toBe('dynamic')
  })

  it('a name change re-evaluates a segment that reads the name', async () => {
    const vip = await dynamicSegment({
      match: 'all',
      conditions: [{ attribute: 'name', operator: 'starts_with', value: 'VIP' }],
    })
    const person = await identifyPortalUser({ email: `name-${suffix()}@example.com`, name: 'Al' })
    expect(await sourceOf(person.principalId, vip)).toBeNull()

    await identifyPortalUser({ email: person.email, name: 'VIP Al' })
    expect(await sourceOf(person.principalId, vip)).toBe('dynamic')
  })
})
