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
import {
  createServicePrincipal,
  ensurePrincipalForUser,
  setPrincipalRole,
} from '@/lib/server/domains/principals/principal.factory'
import { deleteCompany } from '@/lib/server/domains/companies/company.service'
import * as personEvaluation from '../segment-person.evaluation'
import { sql } from '@/lib/server/db'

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

  it('a person whose principal is made again joins the segments they match', async () => {
    const domain = `${suffix()}.example`
    const seg = await dynamicSegment({
      match: 'all',
      conditions: [{ attribute: 'email', operator: 'ends_with', value: `@${domain}` }],
    })
    // What an admin's removal leaves: the user row, with no principal.
    const userId = createId('user') as UserId
    await testDb.insert(user).values({ id: userId, name: 'Back', email: `back@${domain}` })

    const { principal: made, created } = await ensurePrincipalForUser({ userId, role: 'user' })
    expect(created).toBe(true)
    expect(await isMember(made.id as PrincipalId, seg)).toBe(true)

    // Found, not made: nothing to evaluate.
    const evaluate = vi.spyOn(personEvaluation, 'evaluateDynamicSegmentsForPrincipal')
    try {
      expect((await ensurePrincipalForUser({ userId, role: 'user' })).created).toBe(false)
      expect(evaluate).not.toHaveBeenCalled()
    } finally {
      evaluate.mockRestore()
    }
  })

  it('a principal made inside a transaction is evaluated after the commit', async () => {
    const domain = `${suffix()}.example`
    const seg = await dynamicSegment({
      match: 'all',
      conditions: [{ attribute: 'email', operator: 'ends_with', value: `@${domain}` }],
    })
    const userId = createId('user') as UserId
    await testDb.insert(user).values({ id: userId, name: 'Back', email: `back@${domain}` })

    let principalId: PrincipalId | null = null
    await guardedTestDb.transaction(async (tx) => {
      principalId = (await ensurePrincipalForUser({ userId, role: 'user' }, tx)).principal
        .id as PrincipalId
      expect(
        (await tx.select().from(userSegments).where(eq(userSegments.segmentId, seg))).length
      ).toBe(0)
    })
    expect(await isMember(principalId!, seg)).toBe(true)
  })

  it('a teammate or a visitor made this way is not evaluated', async () => {
    const evaluate = vi.spyOn(personEvaluation, 'evaluateDynamicSegmentsForPrincipal')
    try {
      for (const input of [
        { role: 'member' as const },
        { role: 'user' as const, type: 'anonymous' as const },
      ]) {
        const userId = createId('user') as UserId
        await testDb
          .insert(user)
          .values({ id: userId, name: 'Other', email: `${suffix()}@example.com` })
        expect((await ensurePrincipalForUser({ userId, ...input })).created).toBe(true)
      }
      expect(evaluate).not.toHaveBeenCalled()
    } finally {
      evaluate.mockRestore()
    }
  })

  it("a service principal's role change evaluates nothing", async () => {
    const service = await createServicePrincipal({
      role: 'admin',
      displayName: 'Key',
      serviceMetadata: { kind: 'api_key' } as never,
    })
    const evaluate = vi.spyOn(personEvaluation, 'evaluateDynamicSegmentsForPrincipal')
    try {
      await setPrincipalRole({ principalId: service.id as PrincipalId }, 'user')
      expect(evaluate).not.toHaveBeenCalled()
    } finally {
      evaluate.mockRestore()
    }
  })

  it('deleting a company queues a full evaluation of the segments that read the company', async () => {
    const companyId = createId('company') as CompanyId
    await testDb.insert(companies).values({ id: companyId, name: `Acme ${suffix()}`, plan: 'pro' })
    const byCompany = await dynamicSegment({
      match: 'all',
      conditions: [{ attribute: 'company_plan', operator: 'eq', value: 'pro' }],
    })
    const byEmail = await dynamicSegment({
      match: 'all',
      conditions: [{ attribute: 'email', operator: 'ends_with', value: '@example.com' }],
    })
    const queued = async () =>
      (
        (await testDb.execute(sql`
          SELECT payload->>'segmentId' AS segment_id, max_attempts
          FROM job_queue WHERE queue = 'segment-evaluation' AND status = 'pending'
        `)) as unknown as Array<{ segment_id: string; max_attempts: number }>
      ).filter((row) => row.segment_id === byCompany || row.segment_id === byEmail)
    expect(await queued()).toEqual([])

    // A company nobody belongs to changes nobody.
    const empty = createId('company') as CompanyId
    await testDb.insert(companies).values({ id: empty, name: `Empty ${suffix()}` })
    await deleteCompany(empty)
    expect(await queued()).toEqual([])

    const member = await seedPerson()
    await testDb.update(principal).set({ companyId }).where(eq(principal.id, member.principalId))
    await deleteCompany(companyId)

    // Only the segment whose rules read the company, with the queue's attempts.
    expect(await queued()).toEqual([{ segment_id: byCompany, max_attempts: 3 }])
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
