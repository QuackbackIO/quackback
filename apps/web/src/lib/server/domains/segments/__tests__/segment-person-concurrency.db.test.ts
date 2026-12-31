/**
 * Real-Postgres proof that re-evaluating one person's dynamic segments is
 * safe when runs meet: runs for different people never skip or wait on each
 * other, two runs for the same person apply in order, a run that meets a full
 * evaluation returns at once and leaves a job that settles the person once
 * the full evaluation is done, and a deleted segment keeps no membership.
 *
 * The runs need their own connections and committed rows, so they go into
 * copies of the tables in a schema of this suite's own, which no other suite
 * reads and which is dropped at the end. Where an interleaving must be exact,
 * the test parks a writer on an uncommitted row with the same key, waits
 * until the others queue on their locks, then lets it go.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId, toUuid, type PrincipalId, type SegmentId, type UserId } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'

const race = vi.hoisted(() => ({
  schema: `segment_person_race_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  db: null as unknown,
  /** Runs once, just before the next transaction the code under test opens. */
  beforeNextTransaction: null as null | (() => Promise<void>),
}))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const target = race.db as Record<string | symbol, unknown>
        const value = target[prop]
        if (typeof value !== 'function') return value
        if (prop !== 'transaction') return value.bind(target)
        return async (...args: unknown[]) => {
          const hook = race.beforeNextTransaction
          race.beforeNextTransaction = null
          await hook?.()
          return (value as (...a: unknown[]) => unknown).apply(target, args)
        }
      },
    }
  ),
}))

// The copy has no integration tables; the hand-off to them is not under test.
// It is the last step of a run that changed a membership, inside the run's
// transaction, so a test can hold a run open there: locks taken, row written,
// nothing committed, and no database wait for `lock_timeout` to cut short.
const notify = vi.hoisted(() => ({
  gate: null as null | { reached: () => void; released: Promise<void> },
}))
vi.mock('@/lib/server/integrations/user-sync-notify', () => ({
  notifyUserSyncIntegrations: vi.fn(async () => {
    const gate = notify.gate
    if (!gate) return
    notify.gate = null
    gate.reached()
    await gate.released
  }),
}))

const log = vi.hoisted(() => ({ warn: [] as unknown[][], error: [] as unknown[][] }))
vi.mock('@/lib/server/logger', () => {
  const noop = () => {}
  const sink = {
    info: noop,
    debug: noop,
    trace: noop,
    warn: (...args: unknown[]) => void log.warn.push(args),
    error: (...args: unknown[]) => void log.error.push(args),
  }
  const child = () => ({ ...sink, child })
  return { logger: { ...sink, child } }
})

import {
  and,
  eq,
  inArray,
  principal,
  segments,
  user,
  userSegments,
  type SegmentRules,
} from '@/lib/server/db'
import {
  SEGMENT_PERSON_EVALUATION_QUEUE,
  evaluateDynamicSegmentsForPrincipal,
} from '../segment-person.evaluation'
import { evaluateDynamicSegment } from '../segment.evaluation'
import { deleteSegment } from '../segment.service'
import { runSegmentPersonEvaluation } from '../segment-person-evaluation-queue'
import { jobDefinitions, maxAttemptsFor } from '@/lib/server/jobs/definitions'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'

const { schema } = race
// `boards`: deleting a segment first checks no board's access depends on it.
const TABLES = [
  'user',
  'companies',
  'principal',
  'segments',
  'user_segments',
  'job_queue',
  'boards',
]

let admin: postgres.Sql | null = null
let pool: postgres.Sql | null = null
let holderPool: postgres.Sql | null = null
let available = false
try {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('no test database')
  admin = postgres(url, { max: 2, onnotice: () => {} })
  await admin.unsafe(`create schema ${schema}`)
  for (const table of TABLES) {
    await admin.unsafe(`create table ${schema}."${table}" (like public."${table}" including all)`)
  }
  pool = postgres(url, {
    max: 12,
    prepare: false,
    onnotice: () => {},
    connection: { search_path: schema, application_name: schema },
  })
  race.db = createDbFromSql(pool)
  holderPool = postgres(url, {
    max: 2,
    onnotice: () => {},
    connection: { search_path: schema, application_name: `${schema}_h` },
  })
  available = true
} catch (error) {
  // A test database that cannot be used fails this file. It never skips.
  throw testDatabaseUnusable(error)
}

const db = pool ? createDbFromSql(pool) : null

afterAll(async () => {
  await pool?.end()
  await holderPool?.end()
  await admin?.unsafe(`drop schema if exists ${schema} cascade`).catch(() => {})
  await admin?.end()
})

const KEY = 'tier'
const tierIsGold: SegmentRules = {
  match: 'all',
  conditions: [{ attribute: 'metadata_key', metadataKey: KEY, operator: 'eq', value: 'gold' }],
}
const FIELD = `metadata_key:${KEY}` as const

let serial = 0
async function seedPerson(
  tier: 'gold' | 'free'
): Promise<{ principalId: PrincipalId; userId: UserId }> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await db!.insert(user).values({
    id: userId,
    name: 'Person',
    email: `p${serial++}-${userId}@example.com`,
    metadata: JSON.stringify({ [KEY]: tier }),
  })
  await db!.insert(principal).values({
    id: principalId,
    userId,
    role: 'user',
    type: 'user',
    displayName: 'Person',
    createdAt: new Date(),
  })
  return { principalId, userId }
}

async function seedSegment(rules: SegmentRules = tierIsGold): Promise<SegmentId> {
  const id = createId('segment') as SegmentId
  await db!.insert(segments).values({ id, name: id, slug: id, type: 'dynamic', rules })
  return id
}

async function setTier(userIds: UserId[], tier: 'gold' | 'free'): Promise<void> {
  await db!
    .update(user)
    .set({ metadata: JSON.stringify({ [KEY]: tier }) })
    .where(inArray(user.id, userIds))
}

/** principal id → the source of its membership row in `segmentId`. */
async function members(segmentId: SegmentId): Promise<Map<string, string>> {
  const rows = await db!
    .select({ principalId: userSegments.principalId, addedBy: userSegments.addedBy })
    .from(userSegments)
    .where(eq(userSegments.segmentId, segmentId))
  // The key is unique, so a second row for one person would be a second entry here.
  expect(new Set(rows.map((r) => r.principalId)).size).toBe(rows.length)
  return new Map(rows.map((r) => [r.principalId, r.addedBy]))
}

/** How many connections of the code under test wait on a lock right now. */
async function waitingCount(): Promise<number> {
  const [row] = await admin!<{ waiting: number }[]>`
    select count(*)::int as waiting from pg_stat_activity
     where application_name = ${schema} and wait_event_type = 'Lock'`
  return row!.waiting
}

/**
 * Resolves once `count` connections wait on a lock. A run that should have
 * waited and instead finished ends the wait early, so the assertions after it
 * report the wrong state instead of this timing out.
 */
async function queued(count: number, ...shouldWait: Promise<unknown>[]): Promise<void> {
  let finished = false
  for (const p of shouldWait) void p.then(() => (finished = true)).catch(() => (finished = true))
  for (let i = 0; i < 750; i++) {
    if (finished || (await waitingCount()) >= count) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`fewer than ${count} connections queued on a lock`)
}

/**
 * Hold an uncommitted membership row for (segment, person) on another
 * connection. Whoever inserts the same key next waits on it, after having
 * read whatever it read. `release` rolls the row back, so it never existed.
 */
async function parkInsertOf(
  segmentId: SegmentId,
  principalId: PrincipalId
): Promise<{ release: () => Promise<void> }> {
  const letGo = new Error('rolled back on purpose')
  let release!: () => void
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  let parked!: () => void
  const isParked = new Promise<void>((resolve) => {
    parked = resolve
  })
  const held = holderPool!
    .begin(async (tx) => {
      await tx`insert into user_segments (principal_id, segment_id, added_by)
               values (${toUuid(principalId)}, ${toUuid(segmentId)}, 'manual')`
      parked()
      await released
      throw letGo
    })
    .catch((err) => {
      if (err !== letGo) throw err
    })
  await isParked
  return {
    release: async () => {
      release()
      await held
    },
  }
}

/**
 * Hold the next run that changes a membership open just before it commits.
 * `reached` resolves once it is there; `release` lets it commit.
 */
function holdNextRunOpen(): { reached: Promise<void>; release: () => void } {
  let release!: () => void
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  let reached!: () => void
  const isReached = new Promise<void>((resolve) => {
    reached = resolve
  })
  notify.gate = { reached, released }
  return { reached: isReached, release }
}

interface QueuedJob {
  id: string
  payload: { principalId: string; segmentIds: string[] }
  maxAttempts: number
}

/** The deferred re-evaluations waiting on the queue, oldest first. */
async function queuedJobs(): Promise<QueuedJob[]> {
  const rows = await admin!.unsafe<
    { job_id: string; payload: QueuedJob['payload']; max_attempts: number }[]
  >(
    `select job_id, payload, max_attempts from ${schema}.job_queue
      where queue = $1 and status = 'pending' order by id`,
    [SEGMENT_PERSON_EVALUATION_QUEUE]
  )
  return rows.map((r) => ({ id: r.job_id, payload: r.payload, maxAttempts: r.max_attempts }))
}

/** Run one queued job's handler as the worker would; a throw is a retry. */
function runJob(job: QueuedJob): Promise<void> {
  return runSegmentPersonEvaluation({
    jobId: job.id,
    payload: job.payload,
  } as unknown as ClaimedJob)
}

/** Hold the segment's sync lock on another connection: exclusive as a full run does, or shared as a run for one person does. */
async function holdSegmentLock(
  segmentId: SegmentId,
  mode: 'exclusive' | 'shared' = 'exclusive'
): Promise<{ release: () => Promise<void> }> {
  let release!: () => void
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  let locked!: () => void
  const isLocked = new Promise<void>((resolve) => {
    locked = resolve
  })
  const held = holderPool!.begin(async (tx) => {
    const key = `segment-sync:${segmentId}`
    if (mode === 'shared')
      await tx`select pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`
    else await tx`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`
    locked()
    await released
  })
  await isLocked
  return {
    release: async () => {
      release()
      await held
    },
  }
}

describe.skipIf(!available)('re-evaluating one person under races', { timeout: 60_000 }, () => {
  beforeEach(async () => {
    for (const table of [...TABLES].reverse()) {
      await admin!.unsafe(`delete from ${schema}."${table}"`)
    }
    log.warn = []
    log.error = []
    notify.gate = null
    race.beforeNextTransaction = null
  })

  it('settles every one of many people evaluated at once on one segment', async () => {
    const seg = await seedSegment()
    const people = await Promise.all(Array.from({ length: 40 }, () => seedPerson('free')))
    const kept = people.slice(0, 3)
    for (const p of kept) {
      await db!
        .insert(userSegments)
        .values({ principalId: p.principalId, segmentId: seg, addedBy: 'manual' })
    }
    const everyone = people.map((p) => p.principalId)
    const others = people.slice(3).map((p) => p.principalId)
    const evaluateAll = () =>
      Promise.all(people.map((p) => evaluateDynamicSegmentsForPrincipal(p.principalId, [FIELD])))

    for (let round = 0; round < 3; round++) {
      await setTier(
        people.map((p) => p.userId),
        'gold'
      )
      const joined = await evaluateAll()
      const afterJoin = await members(seg)
      expect([...afterJoin.keys()].sort()).toEqual([...everyone].sort())
      expect(others.filter((id) => afterJoin.get(id) !== 'dynamic')).toEqual([])
      expect(joined.filter((r) => r.added.length === 1)).toHaveLength(others.length)

      await setTier(
        people.map((p) => p.userId),
        'free'
      )
      const left = await evaluateAll()
      const afterLeave = await members(seg)
      // Only the rows another source holds are left, still under that source.
      expect([...afterLeave.entries()].sort()).toEqual(
        kept.map((p) => [p.principalId, 'manual']).sort()
      )
      expect(left.filter((r) => r.removed.length === 1)).toHaveLength(others.length)
    }
    // Nobody was busy for anybody else: nothing was handed to a job.
    expect(await queuedJobs()).toEqual([])
    expect(log.warn).toEqual([])
    expect(log.error).toEqual([])
  })

  it("does not skip, or wait for, another person's run that is still open", async () => {
    const seg = await seedSegment()
    const slow = await seedPerson('gold')
    const quick = await seedPerson('gold')

    const open = holdNextRunOpen()
    const slowRun = evaluateDynamicSegmentsForPrincipal(slow.principalId, [FIELD])
    try {
      await open.reached
      // The slow person's run is mid-transaction; the quick person's finishes.
      await expect(
        evaluateDynamicSegmentsForPrincipal(quick.principalId, [FIELD])
      ).resolves.toEqual({ added: [seg], removed: [], deferred: [] })
    } finally {
      open.release()
    }
    await expect(slowRun).resolves.toEqual({ added: [seg], removed: [], deferred: [] })
    expect(await members(seg)).toEqual(
      new Map([
        [slow.principalId, 'dynamic'],
        [quick.principalId, 'dynamic'],
      ])
    )
  })

  it('applies two runs for the same person in the order their writes committed', async () => {
    const seg = await seedSegment()
    const person = await seedPerson('gold')

    // The first run reads "matches", writes its row and stays open.
    const open = holdNextRunOpen()
    const first = evaluateDynamicSegmentsForPrincipal(person.principalId, [FIELD])
    try {
      await open.reached
      // The person stops matching. The run for that write cannot go before
      // the first one finishes, so it leaves a job and returns.
      await setTier([person.userId], 'free')
      await expect(
        evaluateDynamicSegmentsForPrincipal(person.principalId, [FIELD])
      ).resolves.toEqual({ added: [], removed: [], deferred: [seg] })
    } finally {
      open.release()
    }
    await expect(first).resolves.toEqual({ added: [seg], removed: [], deferred: [] })
    const jobs = await queuedJobs()
    expect(jobs.map((j) => j.payload)).toEqual([
      { principalId: person.principalId, segmentIds: [seg] },
    ])
    await runJob(jobs[0]!)
    // The later write wins: the person is out.
    expect(await members(seg)).toEqual(new Map())
  })

  it('adds a person whose write a running full evaluation was too early to see', async () => {
    const seg = await seedSegment()
    const earlier = await seedPerson('gold')
    const person = await seedPerson('free')

    // The full run reads its matches (only `earlier`), then parks on its insert.
    const parked = await parkInsertOf(seg, earlier.principalId)
    const full = evaluateDynamicSegment(seg)
    let jobs: QueuedJob[] = []
    try {
      await queued(1, full)
      await setTier([person.userId], 'gold')
      // The write's run does not wait for the full run: it leaves a job.
      await expect(
        evaluateDynamicSegmentsForPrincipal(person.principalId, [FIELD])
      ).resolves.toEqual({ added: [], removed: [], deferred: [seg] })
      jobs = await queuedJobs()
      expect(jobs).toHaveLength(1)
      // While the full run is open the job cannot go either; it asks for a retry.
      await expect(runJob(jobs[0]!)).rejects.toMatchObject({
        name: 'WaitingRetryError',
        message: expect.stringMatching(/still busy/),
      })
    } finally {
      await parked.release()
    }
    await expect(full).resolves.toMatchObject({ added: 1, removed: 0 })
    expect((await members(seg)).has(person.principalId)).toBe(false)
    await runJob(jobs[0]!)
    expect(await members(seg)).toEqual(
      new Map([
        [earlier.principalId, 'dynamic'],
        [person.principalId, 'dynamic'],
      ])
    )
    expect(log.warn).toEqual([])
    expect(log.error).toEqual([])
  })

  it('removes a person whose write a running full evaluation was too early to see', async () => {
    const seg = await seedSegment()
    const earlier = await seedPerson('gold')
    const person = await seedPerson('gold')
    const manual = await seedPerson('gold')
    await db!.insert(userSegments).values([
      { principalId: person.principalId, segmentId: seg, addedBy: 'dynamic' },
      { principalId: manual.principalId, segmentId: seg, addedBy: 'manual' },
    ])

    const parked = await parkInsertOf(seg, earlier.principalId)
    const full = evaluateDynamicSegment(seg)
    try {
      await queued(1, full)
      await setTier([person.userId, manual.userId], 'free')
      for (const p of [person, manual]) {
        await expect(evaluateDynamicSegmentsForPrincipal(p.principalId, [FIELD])).resolves.toEqual({
          added: [],
          removed: [],
          deferred: [seg],
        })
      }
    } finally {
      await parked.release()
    }
    await full
    for (const job of await queuedJobs()) await runJob(job)
    expect(await members(seg)).toEqual(
      new Map([
        [earlier.principalId, 'dynamic'],
        [manual.principalId, 'manual'],
      ])
    )
  })

  it('does not wait for a segment a full evaluation holds, and still runs the rest', async () => {
    const held = await seedSegment()
    const free = await seedSegment()
    const person = await seedPerson('gold')

    const lock = await holdSegmentLock(held)
    let jobs: QueuedJob[] = []
    try {
      const started = Date.now()
      await expect(
        evaluateDynamicSegmentsForPrincipal(person.principalId, [FIELD])
      ).resolves.toEqual({ added: [free], removed: [], deferred: [held] })
      // The lock is still held: the run cannot have waited for it.
      expect(Date.now() - started).toBeLessThan(2_000)
      jobs = await queuedJobs()
      expect(jobs.map((j) => j.payload)).toEqual([
        { principalId: person.principalId, segmentIds: [held] },
      ])
      const definition = jobDefinitions().find((d) => d.name === SEGMENT_PERSON_EVALUATION_QUEUE)!
      expect(jobs[0]!.maxAttempts).toBe(maxAttemptsFor(definition))
      await expect(runJob(jobs[0]!)).rejects.toMatchObject({
        name: 'WaitingRetryError',
        message: expect.stringMatching(/still busy/),
      })
    } finally {
      await lock.release()
    }
    expect(await members(held)).toEqual(new Map())
    expect(log.warn).toEqual([])
    expect(log.error).toEqual([])

    // Once the lock is free the job settles the person, and again changes nothing.
    await runJob(jobs[0]!)
    expect(await members(held)).toEqual(new Map([[person.principalId, 'dynamic']]))
    await runJob(jobs[0]!)
    expect(await members(held)).toEqual(new Map([[person.principalId, 'dynamic']]))
  })

  it('says so when a busy segment cannot be handed to a job', async () => {
    const held = await seedSegment()
    const person = await seedPerson('gold')
    await admin!.unsafe(`alter table ${schema}.job_queue rename to job_queue_gone`)
    const lock = await holdSegmentLock(held)
    try {
      await expect(
        evaluateDynamicSegmentsForPrincipal(person.principalId, [FIELD])
      ).resolves.toEqual({ added: [], removed: [], deferred: [held] })
    } finally {
      await lock.release()
      await admin!.unsafe(`alter table ${schema}.job_queue_gone rename to job_queue`)
    }
    expect(log.error).toHaveLength(1)
    expect(log.error[0]![0]).toMatchObject({
      principal_id: person.principalId,
      segment_ids: [held],
    })
  })

  it('makes a full evaluation wait for a run for one person that is still open', async () => {
    const seg = await seedSegment()
    const person = await seedPerson('gold')

    // A run for one person holds the sync lock shared until it commits.
    const open = await holdSegmentLock(seg, 'shared')
    let settled = false
    const full = evaluateDynamicSegment(seg).finally(() => (settled = true))
    try {
      await queued(1, full)
      expect(settled).toBe(false)
      expect(await waitingCount()).toBe(1)
    } finally {
      await open.release()
    }
    await expect(full).resolves.toMatchObject({ added: 1, removed: 0 })
    expect(await members(seg)).toEqual(new Map([[person.principalId, 'dynamic']]))
  })

  it('hands a segment to a job when a row it needs stays locked', async () => {
    const seg = await seedSegment()
    const person = await seedPerson('gold')

    // Another writer holds an uncommitted row for the same membership.
    const parked = await parkInsertOf(seg, person.principalId)
    try {
      const started = Date.now()
      await expect(
        evaluateDynamicSegmentsForPrincipal(person.principalId, [FIELD])
      ).resolves.toEqual({ added: [], removed: [], deferred: [seg] })
      expect(Date.now() - started).toBeLessThan(3_000)
    } finally {
      await parked.release()
    }
    const jobs = await queuedJobs()
    expect(jobs.map((j) => j.payload)).toEqual([
      { principalId: person.principalId, segmentIds: [seg] },
    ])
    await runJob(jobs[0]!)
    expect(await members(seg)).toEqual(new Map([[person.principalId, 'dynamic']]))
    expect(log.error).toEqual([])
  })

  it('uses the new rules when it meets a rules edit that has not committed yet', async () => {
    const seg = await seedSegment()
    const person = await seedPerson('free')
    const tierIsFree = {
      match: 'all',
      conditions: [{ attribute: 'metadata_key', metadataKey: KEY, operator: 'eq', value: 'free' }],
    }

    let commit!: () => void
    const committed = new Promise<void>((resolve) => {
      commit = resolve
    })
    let edited!: () => void
    const isEdited = new Promise<void>((resolve) => {
      edited = resolve
    })
    const edit = holderPool!.begin(async (tx) => {
      await tx`update segments set rules = ${JSON.stringify(tierIsFree)}::text::jsonb
                where id = ${toUuid(seg)}`
      edited()
      await committed
    })
    await isEdited
    const run = evaluateDynamicSegmentsForPrincipal(person.principalId, [FIELD])
    try {
      await queued(1, run)
    } finally {
      commit()
      await edit
    }
    // Under load the run may have given up on the row and left a job instead;
    // either way the person ends up where the new rules put them.
    const { added, deferred } = await run
    expect([...added, ...deferred]).toEqual([seg])
    for (const job of await queuedJobs()) await runJob(job)
    expect(await members(seg)).toEqual(new Map([[person.principalId, 'dynamic']]))
  })

  it('does not act on rules that were edited after it read them', async () => {
    const seg = await seedSegment()
    const person = await seedPerson('free')
    const tierIsFree = {
      match: 'all',
      conditions: [{ attribute: 'metadata_key', metadataKey: KEY, operator: 'eq', value: 'free' }],
    }
    // The edit commits after the run chose its segments and read their rules,
    // and before the run's transaction opens.
    race.beforeNextTransaction = async () => {
      await admin!.unsafe(`update ${schema}.segments set rules = $1::text::jsonb where id = $2`, [
        JSON.stringify(tierIsFree),
        toUuid(seg),
      ])
    }

    // Under the old rules this person does not match and nothing would happen.
    // The run sees the row moved on and leaves the segment to a job.
    await expect(evaluateDynamicSegmentsForPrincipal(person.principalId, [FIELD])).resolves.toEqual(
      { added: [], removed: [], deferred: [seg] }
    )
    expect(await members(seg)).toEqual(new Map())
    const jobs = await queuedJobs()
    expect(jobs).toHaveLength(1)
    await runJob(jobs[0]!)
    expect(await members(seg)).toEqual(new Map([[person.principalId, 'dynamic']]))
  })

  it('drops a segment that was deleted after it read the rules, with no job', async () => {
    const seg = await seedSegment()
    const person = await seedPerson('gold')
    race.beforeNextTransaction = async () => {
      await admin!.unsafe(`update ${schema}.segments set deleted_at = now() where id = $1`, [
        toUuid(seg),
      ])
    }
    await expect(evaluateDynamicSegmentsForPrincipal(person.principalId, [FIELD])).resolves.toEqual(
      { added: [], removed: [], deferred: [] }
    )
    expect(await members(seg)).toEqual(new Map())
    expect(await queuedJobs()).toEqual([])
  })

  it('settles the free segments now and hands only the busy one to a job', async () => {
    const busy = await seedSegment()
    const free = [await seedSegment(), await seedSegment(), await seedSegment()]
    const person = await seedPerson('gold')

    const held = await holdSegmentLock(busy)
    try {
      const result = await evaluateDynamicSegmentsForPrincipal(person.principalId, [FIELD])
      expect([...result.added].sort()).toEqual([...free].sort())
      expect(result.deferred).toEqual([busy])
    } finally {
      await held.release()
    }
    for (const seg of free) {
      expect(await members(seg)).toEqual(new Map([[person.principalId, 'dynamic']]))
    }
    expect((await queuedJobs()).map((j) => j.payload)).toEqual([
      { principalId: person.principalId, segmentIds: [busy] },
    ])
    expect(log.error).toEqual([])
  })

  it('leaves a held segment to the job when the segments go one at a time', async () => {
    // A rule that cannot be evaluated for this person fails the combined
    // statement, so every segment is taken on its own, each under its own
    // try-lock: the held one must still not be read.
    await seedSegment({
      match: 'all',
      conditions: [{ attribute: 'metadata_key', metadataKey: KEY, operator: 'gt', value: 5 }],
    })
    const busy = await seedSegment()
    const free = await seedSegment()
    const person = await seedPerson('gold')

    const held = await holdSegmentLock(busy)
    try {
      const result = await evaluateDynamicSegmentsForPrincipal(person.principalId, [FIELD])
      expect(result.added).toEqual([free])
      expect(result.deferred).toEqual([busy])
      expect(await members(busy)).toEqual(new Map())
    } finally {
      await held.release()
    }
    expect((await queuedJobs()).map((j) => j.payload)).toEqual([
      { principalId: person.principalId, segmentIds: [busy] },
    ])
  })

  it('fails a job that names no person, for good', async () => {
    await expect(
      runSegmentPersonEvaluation({ payload: { segmentIds: [] } } as unknown as ClaimedJob)
    ).rejects.toMatchObject({ name: 'TerminalJobError' })
  })

  it('leaves no membership on a segment deleted while a run was open', async () => {
    const seg = await seedSegment()
    const person = await seedPerson('gold')

    const open = holdNextRunOpen()
    const run = evaluateDynamicSegmentsForPrincipal(person.principalId, [FIELD])
    let deletion: Promise<void> | null = null
    try {
      await open.reached
      deletion = deleteSegment(seg)
      await queued(1, deletion)
    } finally {
      open.release()
    }
    await expect(run).resolves.toEqual({ added: [seg], removed: [], deferred: [] })
    await deletion
    const [row] = await db!
      .select({ deletedAt: segments.deletedAt })
      .from(segments)
      .where(eq(segments.id, seg))
    expect(row!.deletedAt).not.toBeNull()
    expect(await members(seg)).toEqual(new Map())

    // A later run for the person adds nothing to the deleted segment.
    await evaluateDynamicSegmentsForPrincipal(person.principalId, [FIELD])
    const rows = await db!
      .select({ principalId: userSegments.principalId })
      .from(userSegments)
      .where(and(eq(userSegments.segmentId, seg)))
    expect(rows).toEqual([])
  })
})
