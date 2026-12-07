/**
 * Writers of a person's details move them between dynamic segments at once.
 * Real writers, real re-evaluation, real database. The global `db` is the
 * guarded handle: a writer's transaction that touched it, rather than its own
 * `tx`, would throw here (and deadlock a pool of one in production).
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import {
  createId,
  type CompanyId,
  type PrincipalId,
  type SegmentId,
  type UserId,
} from '@quackback/ids'
import { createDbTestFixture, guardedTestDb, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  companies,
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
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

vi.mock('@/lib/server/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/cache')>()),
  cacheDel: vi.fn(),
}))

vi.mock('@/lib/server/integrations/user-sync-notify', () => ({
  notifyUserSyncIntegrations: vi.fn(async () => {}),
}))

import { updatePortalUserProfile } from '@/lib/server/domains/users/user.update'
import { createPortalUser } from '@/lib/server/domains/users/user.create'
import { attachPrincipal, detachPrincipal } from '@/lib/server/domains/companies/company.service'
import { mergeUserAttributes } from '@/lib/server/integrations/user-sync-handler'
import { setPrincipalRole } from '@/lib/server/domains/principals/principal.factory'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: principal.testOwnerPrincipalId }).from(principal).limit(0)
    await db.select({ id: segments.id }).from(segments).limit(0)
    await db.select({ id: userSegments.segmentId }).from(userSegments).limit(0)
    await db.select({ id: companies.id }).from(companies).limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

async function dynamicSegment(rules: SegmentRules): Promise<SegmentId> {
  const id = createId('segment') as SegmentId
  const slug = `seg-${suffix()}`
  await testDb.insert(segments).values({ id, name: slug, slug, type: 'dynamic', rules })
  return id
}

async function seedPerson(metadata?: Record<string, unknown>) {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  const email = `${suffix()}@example.com`
  await testDb.insert(user).values({
    id: userId,
    name: 'Person',
    email,
    emailVerified: true,
    metadata: metadata ? JSON.stringify(metadata) : null,
  })
  await testDb.insert(principal).values({
    id: principalId,
    userId,
    role: 'user',
    type: 'user',
    displayName: 'Person',
    createdAt: new Date(),
  })
  return { userId, principalId, email }
}

async function isMember(principalId: PrincipalId, segmentId: SegmentId): Promise<boolean> {
  const rows = await testDb
    .select({ segmentId: userSegments.segmentId })
    .from(userSegments)
    .where(eq(userSegments.principalId, principalId))
  return rows.some((r) => r.segmentId === segmentId)
}

describe.skipIf(!fixture.available)('person-detail writers re-evaluate (real DB)', () => {
  beforeEach(() => fixture.begin())
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it("an admin's email edit moves the person by email domain", async () => {
    const domain = `${suffix()}.example`
    const seg = await dynamicSegment({
      match: 'all',
      conditions: [{ attribute: 'email', operator: 'ends_with', value: `@${domain}` }],
    })
    const person = await seedPerson()

    await updatePortalUserProfile({ principalId: person.principalId, email: `pat@${domain}` })
    expect(await isMember(person.principalId, seg)).toBe(true)

    await updatePortalUserProfile({
      principalId: person.principalId,
      email: `pat@elsewhere.example`,
    })
    expect(await isMember(person.principalId, seg)).toBe(false)
  })

  it('a person an admin creates joins a segment they already match', async () => {
    const domain = `${suffix()}.example`
    const seg = await dynamicSegment({
      match: 'all',
      conditions: [{ attribute: 'email', operator: 'ends_with', value: `@${domain}` }],
    })

    const created = await createPortalUser({ name: 'New Person', email: `new@${domain}` })
    expect(await isMember(created.principalId as PrincipalId, seg)).toBe(true)
  })

  it('linking and unlinking a company moves the person by company plan', async () => {
    const companyId = createId('company') as CompanyId
    const plan = `ent-${suffix()}`
    await testDb.insert(companies).values({ id: companyId, name: `Co ${suffix()}`, plan })
    const seg = await dynamicSegment({
      match: 'all',
      conditions: [{ attribute: 'company_plan', operator: 'eq', value: plan }],
    })
    const person = await seedPerson()

    await attachPrincipal(companyId, person.principalId)
    expect(await isMember(person.principalId, seg)).toBe(true)

    await detachPrincipal(person.principalId)
    expect(await isMember(person.principalId, seg)).toBe(false)
  })

  it('leaving the team enters the segment audience, and joining it leaves', async () => {
    const domain = `${suffix()}.example`
    const seg = await dynamicSegment({
      match: 'all',
      conditions: [{ attribute: 'email', operator: 'ends_with', value: `@${domain}` }],
    })
    const person = await seedPerson()
    await testDb
      .update(user)
      .set({ email: `sam@${domain}` })
      .where(eq(user.id, person.userId))
    await testDb
      .update(principal)
      .set({ role: 'member' })
      .where(eq(principal.id, person.principalId))

    await setPrincipalRole({ principalId: person.principalId }, 'user')
    expect(await isMember(person.principalId, seg)).toBe(true)

    await setPrincipalRole({ principalId: person.principalId }, 'member')
    expect(await isMember(person.principalId, seg)).toBe(false)
  })

  it('a CDP attribute sync inside its transaction re-evaluates after the commit', async () => {
    await testDb
      .insert(userAttributeDefinitions)
      .values({ key: 'plan', label: 'Plan', type: 'string' })
    const plan = `pro-${suffix()}`
    const seg = await dynamicSegment({
      match: 'all',
      conditions: [{ attribute: 'plan', operator: 'eq', value: plan }],
    })
    const person = await seedPerson({ plan: 'free' })

    // The sync ledger applies identify claims on its own transaction.
    await guardedTestDb.transaction(async (tx) => {
      await mergeUserAttributes(person.email, { plan }, {}, tx)
      // Not yet: the re-evaluation waits for the commit.
      expect(
        (await tx.select().from(userSegments).where(eq(userSegments.segmentId, seg))).length
      ).toBe(0)
    })
    expect(await isMember(person.principalId, seg)).toBe(true)
  })
})
