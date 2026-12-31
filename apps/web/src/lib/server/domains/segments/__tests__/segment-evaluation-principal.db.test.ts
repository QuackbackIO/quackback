/**
 * Real-DB coverage for re-evaluating dynamic segments for one person after
 * their details change. The global `db` is the guarded test handle, so any
 * use of it inside the evaluator's transactions throws: on a pool of one
 * connection that use would deadlock.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import {
  createId,
  type CompanyId,
  type PrincipalId,
  type SegmentId,
  type UserId,
} from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  companies,
  eq,
  principal,
  segments,
  user,
  userSegments,
  type SegmentRules,
} from '@/lib/server/db'

// Counts the transactions the code under test opens on the global `db`.
const opened = vi.hoisted(() => ({ transactions: 0 }))
vi.mock('@/lib/server/db', async (importOriginal) => {
  const { guardedTestDb } = await import('@/lib/server/__tests__/db-test-fixture')
  return {
    ...(await importOriginal<typeof import('@/lib/server/db')>()),
    db: new Proxy(guardedTestDb, {
      get(target, prop) {
        if (prop === 'transaction') opened.transactions += 1
        return Reflect.get(target, prop)
      },
    }),
  }
})

const notify = vi.hoisted(() => ({ calls: [] as unknown[][] }))
vi.mock('@/lib/server/integrations/user-sync-notify', () => ({
  notifyUserSyncIntegrations: vi.fn(async (...args: unknown[]) => {
    notify.calls.push(args)
  }),
}))

const forget = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/lib/server/auth/request-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/auth/request-session')>()),
  forgetRequestSegmentIds: () => {
    forget.count += 1
  },
}))

const logged = vi.hoisted(() => ({ warn: [] as unknown[][], error: [] as unknown[][] }))
vi.mock('@/lib/server/logger', () => {
  const noop = () => {}
  const sink = {
    info: noop,
    debug: noop,
    trace: noop,
    warn: (...args: unknown[]) => void logged.warn.push(args),
    error: (...args: unknown[]) => void logged.error.push(args),
  }
  const child = () => ({ ...sink, child })
  return { logger: { ...sink, child } }
})

import { evaluateDynamicSegmentsForPrincipal } from '../segment-person.evaluation'
import { EVERY_PERSON_FIELD, type PersonField } from '../segment-person-fields'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: segments.id }).from(segments).limit(0)
    await db.select({ id: userSegments.segmentId }).from(userSegments).limit(0)
    await db.select({ id: principal.testOwnerPrincipalId }).from(principal).limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

async function seedPerson(opts: {
  metadata?: Record<string, unknown>
  role?: 'user' | 'member' | 'admin'
  type?: 'user' | 'anonymous'
  email?: string
  companyId?: CompanyId
}): Promise<{ principalId: PrincipalId; userId: UserId }> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({
    id: userId,
    name: 'Person',
    email: opts.email ?? `${suffix()}@example.com`,
    metadata: opts.metadata ? JSON.stringify(opts.metadata) : null,
  })
  await testDb.insert(principal).values({
    id: principalId,
    userId,
    role: opts.role ?? 'user',
    type: opts.type ?? 'user',
    displayName: 'Person',
    companyId: opts.companyId ?? null,
    createdAt: new Date(),
  })
  return { principalId, userId }
}

async function seedSegment(rules: SegmentRules): Promise<SegmentId> {
  const id = createId('segment') as SegmentId
  const name = `seg ${suffix()}`
  await testDb
    .insert(segments)
    .values({ id, name, slug: name.replace(/\W+/g, '-'), type: 'dynamic', rules })
  return id
}

const planIs = (value: string): SegmentRules => ({
  match: 'all',
  conditions: [{ attribute: 'plan', operator: 'eq', value }],
})

async function addMembership(
  principalId: PrincipalId,
  segmentId: SegmentId,
  addedBy: 'dynamic' | 'manual'
): Promise<void> {
  await testDb.insert(userSegments).values({ principalId, segmentId, addedBy })
}

async function membership(principalId: PrincipalId, segmentId: SegmentId) {
  const rows = await testDb
    .select({ segmentId: userSegments.segmentId, addedBy: userSegments.addedBy })
    .from(userSegments)
    .where(eq(userSegments.principalId, principalId))
  return rows.find((r) => r.segmentId === segmentId)?.addedBy ?? null
}

describe.skipIf(!fixture.available)('evaluateDynamicSegmentsForPrincipal (real DB)', () => {
  beforeEach(async () => {
    await fixture.begin()
    notify.calls = []
    forget.count = 0
    logged.warn = []
    logged.error = []
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('adds a dynamic row when the person now matches', async () => {
    const plan = `pro-${suffix()}`
    const seg = await seedSegment(planIs(plan))
    const { principalId } = await seedPerson({ metadata: { plan } })

    const result = await evaluateDynamicSegmentsForPrincipal(principalId, ['metadata_key:plan'])

    expect(result).toEqual({ added: [seg], removed: [], deferred: [] })
    expect(await membership(principalId, seg)).toBe('dynamic')
    expect(forget.count).toBe(1)
  })

  it('removes only a dynamic row when the person no longer matches', async () => {
    const seg = await seedSegment(planIs(`pro-${suffix()}`))
    const { principalId } = await seedPerson({ metadata: { plan: 'free' } })
    await testDb.insert(userSegments).values({ principalId, segmentId: seg, addedBy: 'dynamic' })

    const result = await evaluateDynamicSegmentsForPrincipal(principalId, ['metadata_key:plan'])

    expect(result).toEqual({ added: [], removed: [seg], deferred: [] })
    expect(await membership(principalId, seg)).toBeNull()
  })

  it.each(['manual', 'api', 'widget', 'sso'] as const)(
    'leaves a %s row in place whether or not the person matches',
    async (addedBy) => {
      const plan = `pro-${suffix()}`
      const seg = await seedSegment(planIs(plan))
      const outside = await seedPerson({ metadata: { plan: 'free' } })
      const inside = await seedPerson({ metadata: { plan } })
      for (const p of [outside, inside]) {
        await testDb
          .insert(userSegments)
          .values({ principalId: p.principalId, segmentId: seg, addedBy })
      }

      for (const p of [outside, inside]) {
        await expect(
          evaluateDynamicSegmentsForPrincipal(p.principalId, ['metadata_key:plan'])
        ).resolves.toEqual({ added: [], removed: [], deferred: [] })
        expect(await membership(p.principalId, seg)).toBe(addedBy)
      }
      expect(notify.calls).toEqual([])
    }
  )

  it('ignores a segment whose rules do not read the changed field', async () => {
    const plan = `pro-${suffix()}`
    const seg = await seedSegment(planIs(plan))
    const { principalId } = await seedPerson({ metadata: { plan } })

    const result = await evaluateDynamicSegmentsForPrincipal(principalId, [
      'name',
      'metadata_key:seats',
    ])

    expect(result).toEqual({ added: [], removed: [], deferred: [] })
    expect(await membership(principalId, seg)).toBeNull()
  })

  it('does nothing, and reads nothing, when no field changed', async () => {
    const plan = `pro-${suffix()}`
    const seg = await seedSegment(planIs(plan))
    const { principalId } = await seedPerson({ metadata: { plan } })

    await expect(evaluateDynamicSegmentsForPrincipal(principalId, [])).resolves.toEqual({
      added: [],
      removed: [],
      deferred: [],
    })
    expect(await membership(principalId, seg)).toBeNull()
  })

  it('skips deleted and manual segments', async () => {
    const plan = `pro-${suffix()}`
    const deleted = await seedSegment(planIs(plan))
    await testDb.update(segments).set({ deletedAt: new Date() }).where(eq(segments.id, deleted))
    const manual = await seedSegment(planIs(plan))
    await testDb.update(segments).set({ type: 'manual' }).where(eq(segments.id, manual))
    const { principalId } = await seedPerson({ metadata: { plan } })

    const result = await evaluateDynamicSegmentsForPrincipal(principalId, ['metadata_key:plan'])

    expect(result).toEqual({ added: [], removed: [], deferred: [] })
  })

  it('never matches teammates, anonymous visitors or test customers', async () => {
    const plan = `pro-${suffix()}`
    const seg = await seedSegment(planIs(plan))
    const teammate = await seedPerson({ metadata: { plan }, role: 'admin' })
    const anonymous = await seedPerson({ metadata: { plan }, type: 'anonymous' })
    const owner = await seedPerson({ metadata: { plan }, role: 'admin' })
    const testCustomer = await seedPerson({ metadata: { plan } })
    await testDb
      .update(principal)
      .set({ testOwnerPrincipalId: owner.principalId })
      .where(eq(principal.id, testCustomer.principalId))

    for (const p of [teammate, anonymous, testCustomer]) {
      await expect(
        evaluateDynamicSegmentsForPrincipal(p.principalId, ['metadata_key:plan'])
      ).resolves.toEqual({ added: [], removed: [], deferred: [] })
      expect(await membership(p.principalId, seg)).toBeNull()
    }
  })

  it('evaluates a rule mixing activity with the changed attribute using the full rule', async () => {
    const plan = `pro-${suffix()}`
    const seg = await seedSegment({
      match: 'all',
      conditions: [
        { attribute: 'plan', operator: 'eq', value: plan },
        { attribute: 'post_count', operator: 'gte', value: 1 },
      ],
    })
    const { principalId } = await seedPerson({ metadata: { plan } })

    // The plan matches but the person has no posts: the activity half fails.
    await expect(
      evaluateDynamicSegmentsForPrincipal(principalId, ['metadata_key:plan'])
    ).resolves.toEqual({ added: [], removed: [], deferred: [] })
    expect(await membership(principalId, seg)).toBeNull()
  })

  it('evaluates company predicates when the company link changes', async () => {
    const companyId = createId('company') as CompanyId
    await testDb
      .insert(companies)
      .values({ id: companyId, name: `Co ${suffix()}`, plan: 'enterprise' })
    const seg = await seedSegment({
      match: 'all',
      conditions: [{ attribute: 'company_plan', operator: 'eq', value: 'enterprise' }],
    })
    const { principalId } = await seedPerson({ companyId })

    await expect(evaluateDynamicSegmentsForPrincipal(principalId, ['company'])).resolves.toEqual({
      added: [seg],
      removed: [],
      deferred: [],
    })
  })

  it('tells user-sync integrations, on the evaluation transaction', async () => {
    const plan = `pro-${suffix()}`
    const seg = await seedSegment(planIs(plan))
    const [{ name }] = await testDb
      .select({ name: segments.name })
      .from(segments)
      .where(eq(segments.id, seg))
    const { principalId, userId } = await seedPerson({ metadata: { plan } })

    await evaluateDynamicSegmentsForPrincipal(principalId, ['metadata_key:plan'])
    expect(notify.calls).toHaveLength(1)
    const [segmentName, added, removed, options] = notify.calls[0] as [
      string,
      PrincipalId[],
      PrincipalId[],
      { executor: unknown; segmentId: SegmentId },
    ]
    expect({ segmentName, added, removed, segmentId: options.segmentId }).toEqual({
      segmentName: name,
      added: [principalId],
      removed: [],
      segmentId: seg,
    })
    // The executor is the evaluation's transaction, not the shared handle.
    expect(options.executor).not.toBe(testDb)
    expect(typeof (options.executor as { execute?: unknown }).execute).toBe('function')

    // Leaving notifies a removal.
    notify.calls = []
    await testDb.update(user).set({ metadata: '{}' }).where(eq(user.id, userId))
    await evaluateDynamicSegmentsForPrincipal(principalId, ['metadata_key:plan'])
    expect(notify.calls.map((c) => [c[1], c[2]])).toEqual([[[], [principalId]]])
  })

  describe('stored rules of the wrong shape', () => {
    const malformed: Array<[string, unknown]> = [
      ['conditions is a string', { match: 'all', conditions: 'oops' }],
      ['conditions is an object', { match: 'all', conditions: { attribute: 'plan' } }],
      ['a condition is null', { match: 'all', conditions: [null, 'PLACEHOLDER'] }],
      ['a condition is a string', { match: 'all', conditions: ['plan', 'PLACEHOLDER'] }],
      ['a condition has no attribute', { match: 'all', conditions: [{ operator: 'eq' }] }],
      ['rules is an array', ['PLACEHOLDER']],
      ['rules is a string', 'a string'],
      ['rules is a number', 7],
      ['rules has no conditions', { match: 'all' }],
    ]

    async function seedMalformed(plan: string): Promise<SegmentId[]> {
      const good = { attribute: 'plan', operator: 'eq', value: plan }
      const ids: SegmentId[] = []
      for (const [, shape] of malformed) {
        const rules = JSON.parse(
          JSON.stringify(shape).replaceAll('"PLACEHOLDER"', JSON.stringify(good))
        )
        ids.push(await seedSegment(rules as SegmentRules))
      }
      return ids
    }

    it.each([
      ['a field one segment reads', ['metadata_key:plan'] as PersonField[]],
      ['every field', [EVERY_PERSON_FIELD] as PersonField[]],
    ])('skips each such segment and still evaluates the good ones, for %s', async (_, fields) => {
      const plan = `pro-${suffix()}`
      const bad = await seedMalformed(plan)
      const goodBefore = await seedSegment(planIs(plan))
      const goodAfter = await seedSegment(planIs(plan))
      const { principalId } = await seedPerson({ metadata: { plan } })

      const result = await evaluateDynamicSegmentsForPrincipal(principalId, fields)

      expect([...result.added].sort()).toEqual([goodBefore, goodAfter].sort())
      expect(result.removed).toEqual([])
      for (const id of bad) expect(await membership(principalId, id)).toBeNull()
      // One warning per malformed segment, naming it and nothing of the person's.
      // Segments come back in no promised order, so compare as sets.
      const warned = logged.warn.filter((args) =>
        bad.includes((args[0] as { segment_id: SegmentId }).segment_id)
      )
      expect(
        warned.map((args) => (args[0] as { segment_id: SegmentId }).segment_id).sort()
      ).toEqual([...bad].sort())
      for (const args of warned) expect(Object.keys(args[0] as object)).toEqual(['segment_id'])
      expect(JSON.stringify(warned)).not.toContain(plan)
      expect(logged.error).toEqual([])
    })

    it('leaves a dynamic membership of such a segment in place', async () => {
      const plan = `pro-${suffix()}`
      const bad = await seedMalformed(plan)
      const { principalId } = await seedPerson({ metadata: { plan: 'free' } })
      await testDb
        .insert(userSegments)
        .values(bad.map((segmentId) => ({ principalId, segmentId, addedBy: 'dynamic' as const })))

      await expect(
        evaluateDynamicSegmentsForPrincipal(principalId, [EVERY_PERSON_FIELD])
      ).resolves.toEqual({ added: [], removed: [], deferred: [] })
      for (const id of bad) expect(await membership(principalId, id)).toBe('dynamic')
    })
  })

  describe('many segments for one person', () => {
    it('settles them all in one transaction', async () => {
      const plan = `pro-${suffix()}`
      const joins: SegmentId[] = []
      const leaves: SegmentId[] = []
      const stays: SegmentId[] = []
      for (let i = 0; i < 6; i++) joins.push(await seedSegment(planIs(plan)))
      for (let i = 0; i < 6; i++) leaves.push(await seedSegment(planIs(`other-${suffix()}`)))
      for (let i = 0; i < 6; i++) stays.push(await seedSegment(planIs(plan)))
      const { principalId } = await seedPerson({ metadata: { plan } })
      for (const id of leaves) await addMembership(principalId, id, 'dynamic')
      for (const id of stays) await addMembership(principalId, id, 'manual')

      opened.transactions = 0
      const result = await evaluateDynamicSegmentsForPrincipal(principalId, ['metadata_key:plan'])
      expect([...result.added].sort()).toEqual([...joins].sort())
      expect([...result.removed].sort()).toEqual([...leaves].sort())
      expect(result.deferred).toEqual([])
      expect(opened.transactions).toBe(1)
      for (const id of joins) expect(await membership(principalId, id)).toBe('dynamic')
      for (const id of leaves) expect(await membership(principalId, id)).toBeNull()
      for (const id of stays) expect(await membership(principalId, id)).toBe('manual')
      expect(notify.calls).toHaveLength(12)
      expect(logged.error).toEqual([])
    })

    it('still settles the rest when one rule cannot be evaluated for this person', async () => {
      // A numeric comparison on a key where this person holds text fails in the
      // database, for this person, on every write.
      const secret = `tier-${suffix()}`
      const bad = await seedSegment({
        match: 'all',
        conditions: [{ attribute: 'metadata_key', metadataKey: 'plan', operator: 'gt', value: 5 }],
      })
      const good = [await seedSegment(planIs(secret)), await seedSegment(planIs(secret))]
      const gone = await seedSegment(planIs(`other-${suffix()}`))
      const { principalId } = await seedPerson({ metadata: { plan: secret } })
      await addMembership(principalId, gone, 'dynamic')

      const result = await evaluateDynamicSegmentsForPrincipal(principalId, ['metadata_key:plan'])
      expect([...result.added].sort()).toEqual([...good].sort())
      expect(result.removed).toEqual([gone])
      expect(result.deferred).toEqual([])
      expect(await membership(principalId, bad)).toBeNull()

      // One line, for the bad segment, saying what kind of failure and nothing
      // of what the person holds or the rule compares.
      expect(logged.error).toHaveLength(1)
      expect(logged.error[0]![0]).toEqual({
        error_name: expect.any(String),
        error_code: expect.stringMatching(/^22/),
        segment_id: bad,
        principal_id: principalId,
      })
      expect(JSON.stringify(logged.error)).not.toContain(secret)
      // And one line saying the person's segments went one at a time, which
      // is what the whole write then costs.
      expect(logged.warn).toEqual([
        [
          {
            error_name: expect.any(String),
            error_code: expect.stringMatching(/^22/),
            principal_id: principalId,
            segments: 4,
          },
          'segments for person could not be evaluated together; evaluating one at a time',
        ],
      ])
      expect(JSON.stringify(logged.warn)).not.toContain(secret)
    })
  })

  describe('stored rules that name something the evaluator does not know', () => {
    // Names every object inherits: a lookup that is not own-key-only finds a function.
    const inherited = ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__']

    it.each([
      ['a field one segment reads', ['metadata_key:plan'] as PersonField[]],
      ['every field', [EVERY_PERSON_FIELD] as PersonField[]],
    ])('still evaluates the good segments, for %s', async (_, fields) => {
      const plan = `pro-${suffix()}`
      const good = { attribute: 'plan', operator: 'eq', value: plan }
      const odd: SegmentId[] = []
      for (const name of [...inherited, 'removed_attribute']) {
        const condition = { attribute: name, operator: 'eq', value: 'x' }
        odd.push(await seedSegment({ match: 'all', conditions: [condition] } as never))
        odd.push(await seedSegment({ match: 'any', conditions: [condition, good] } as never))
      }
      for (const name of inherited) {
        odd.push(
          await seedSegment({ match: 'all', conditions: [{ ...good, operator: name }] } as never)
        )
      }
      const goodBefore = await seedSegment(planIs(plan))
      const { principalId } = await seedPerson({ metadata: { plan } })

      const result = await evaluateDynamicSegmentsForPrincipal(principalId, fields)

      expect(result.added).toContain(goodBefore)
      expect(result.removed).toEqual([])
      // Whatever an odd segment does, it does alone: any error names one of them.
      for (const args of logged.error) {
        expect(odd).toContain((args[0] as { segment_id: SegmentId }).segment_id)
      }
    })
  })
})
