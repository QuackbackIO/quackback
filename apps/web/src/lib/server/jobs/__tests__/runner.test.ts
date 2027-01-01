/**
 * The runner: scheduling, draining, and the property the whole piece exists for
 * — a handler that runs far longer than any transaction should be held open.
 *
 * Real Postgres, real commits, unique queue names. On a database of this
 * suite's own: the reaper and the prune act on every queue's rows, so on the
 * shared test database they would requeue, fail or delete the rows of the
 * suites running beside this one.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cleanupQueues,
  closeHarness,
  ensureJobQueueSchema,
  expireLease,
  rowsFor,
  testDb,
  testSql,
  uniqueQueue,
} from './harness'
import { OWN_DATABASE_TIMEOUT_MS, createOwnDatabase, dropOwnDatabase } from './own-database'

// The suite's own database (see ./own-database).
const own = await vi.hoisted(async () => {
  const { claimOwnDatabase } = await import('./own-database')
  return claimOwnDatabase('job_runner')
})

vi.mock('@/lib/server/db', () => ({
  db: new Proxy(
    {},
    {
      get(_t, prop) {
        const handle = testDb()
        const value = Reflect.get(handle as object, prop, handle)
        return typeof value === 'function' ? value.bind(handle) : value
      },
    }
  ),
}))

const { jobLogLines, stubLogger } = vi.hoisted(() => {
  const jobLogLines: Array<{
    level: string
    msg: string
    fields: Record<string, unknown>
  }> = []
  const capture = (level: string) => (fields: object | string, msg?: string) => {
    if (typeof fields === 'string') jobLogLines.push({ level, msg: fields, fields: {} })
    else jobLogLines.push({ level, msg: msg ?? '', fields: fields as Record<string, unknown> })
  }
  const stubLogger = {
    info: capture('info'),
    warn: capture('warn'),
    error: capture('error'),
    debug: capture('debug'),
    child() {
      return stubLogger
    },
  }
  return { jobLogLines, stubLogger }
})
vi.mock('@/lib/server/logger', () => ({
  logger: stubLogger,
}))

let currentWorkspaceKey: string | null = null
vi.mock('@/lib/server/workspaces/workspace-context', () => ({
  getCurrentWorkspace: () =>
    currentWorkspaceKey === null ? null : { workspaceKey: currentWorkspaceKey },
}))

import {
  TerminalJobError,
  RetryAfterError,
  WaitingRetryError,
  __setJobDefinitionsForTests,
  findJobDefinition,
} from '../definitions'
import { slotKey } from '../cron'
import { claimJobs, enqueueJob, failJob, reapExpiredLeases } from '../job-queue'
import {
  awaitPool,
  claimSpecsFor,
  createJobPool,
  createScheduleState,
  dispatchPass,
  drainOnce,
  poolSize,
  resetJobHandlers,
  runJob,
  runMaintenanceTick,
  runScheduleTick,
  runnerConfig,
  scheduleOffsetMs,
  startJobsById,
  totalDeclaredConcurrency,
} from '../runner'

const created: string[] = []
function queue(label: string): string {
  const q = uniqueQueue(label)
  created.push(q)
  return q
}

const CONFIG = { ...runnerConfig(), batchSize: 10 }

beforeAll(async () => {
  await createOwnDatabase(own)
  await ensureJobQueueSchema()
}, OWN_DATABASE_TIMEOUT_MS)

afterEach(() => {
  currentWorkspaceKey = null
  __setJobDefinitionsForTests(null)
  resetJobHandlers()
  jobLogLines.length = 0
})

afterAll(async () => {
  await cleanupQueues(created)
  await closeHarness()
  await dropOwnDatabase(own)
}, OWN_DATABASE_TIMEOUT_MS)

/** Every row of the queue ran, so nothing waits when the next slot comes. */
async function settleRows(q: string): Promise<void> {
  await testSql()`
    UPDATE job_queue SET status = 'succeeded', finished_at = now()
    WHERE queue = ${q} AND status = 'pending'
  `
}

describe('the schedule tick', () => {
  let state = createScheduleState()
  beforeEach(() => {
    state = createScheduleState()
  })

  it('enqueues the current slot once, however many times it ticks', async () => {
    const q = queue('sched')
    __setJobDefinitionsForTests([
      { name: q, cron: '* * * * *', handler: async () => async () => {} },
    ])

    // The first pass ADOPTS the slot in progress rather than running it, which
    // is what a repeatable job does on registration.
    const first = await runScheduleTick(state, new Date(2026, 7, 9, 14, 37, 12))
    expect(first.enqueued).toBe(0)
    expect(await rowsFor(q)).toHaveLength(0)

    // Same minute, a second later. Still the adopted slot, so nothing.
    const second = await runScheduleTick(state, new Date(2026, 7, 9, 14, 37, 55))
    expect(second.enqueued).toBe(0)
    expect(await rowsFor(q)).toHaveLength(0)

    // Next minute is a new slot, and it runs.
    const third = await runScheduleTick(state, new Date(2026, 7, 9, 14, 38, 1))
    expect(third.enqueued).toBe(1)
    // WHICH slot, not just how many. Counting alone cannot distinguish "this
    // slot" from "the next one" — an earlier version of this test passed with
    // the scheduler emitting the slot AFTER now, which would run every sweep a
    // full period late forever.
    expect((await rowsFor(q))[0].dedupe_key).toBe(slotKey(q, new Date(2026, 7, 9, 14, 38)))

    // And a fourth tick in the same minute adds nothing.
    expect((await runScheduleTick(state, new Date(2026, 7, 9, 14, 38, 30))).enqueued).toBe(0)
    expect(await rowsFor(q)).toHaveLength(1)
  })

  it('runs the slot in progress on a first pass when the job asks to, once', async () => {
    // A daily job on a loop that starts at 14:00, as a workspace woken from
    // dormancy does: without the opt-in it would wait until tomorrow's 03:00.
    const q = queue('sched-first-pass')
    __setJobDefinitionsForTests([
      { name: q, cron: '0 3 * * *', runOnFirstPass: true, handler: async () => async () => {} },
    ])
    const boot = await runScheduleTick(state, new Date(2026, 7, 9, 14, 0, 0))
    expect(boot.enqueued).toBe(1)
    expect((await rowsFor(q)).map((r) => r.dedupe_key)).toEqual([
      slotKey(q, new Date(2026, 7, 9, 3, 0)),
    ])

    // The same loop does not run it again.
    expect((await runScheduleTick(state, new Date(2026, 7, 9, 14, 1, 0))).enqueued).toBe(0)

    // Nor does a second scheduler (a restart, or a loop started again after
    // parking): it tries the same slot and the dedupe key refuses it.
    const restarted = await runScheduleTick(createScheduleState(), new Date(2026, 7, 9, 16, 0, 0))
    expect(restarted).toMatchObject({ attempted: 1, enqueued: 0 })
    expect(await rowsFor(q)).toHaveLength(1)

    // The next slot runs as usual.
    await settleRows(q)
    expect((await runScheduleTick(state, new Date(2026, 7, 10, 3, 0, 0))).enqueued).toBe(1)
  })

  it('does not run a slot that passed before this process started', async () => {
    // The divergence this seed exists to prevent, stated as a test: a tier
    // booting at 14:00 must NOT immediately run the 03:00 daily sweep. Caught by
    // running the old and new builds side by side, not by reasoning.
    const q = queue('sched-boot')
    __setJobDefinitionsForTests([
      { name: q, cron: '0 3 * * *', handler: async () => async () => {} },
    ])
    const boot = await runScheduleTick(state, new Date(2026, 7, 9, 14, 0, 0))
    expect(boot.enqueued).toBe(0)
    expect(await rowsFor(q)).toHaveLength(0)

    // It runs at the next 03:00, and only then.
    expect((await runScheduleTick(state, new Date(2026, 7, 10, 2, 59, 0))).enqueued).toBe(0)
    expect((await runScheduleTick(state, new Date(2026, 7, 10, 3, 0, 5))).enqueued).toBe(1)
    expect((await rowsFor(q))[0].dedupe_key).toBe(slotKey(q, new Date(2026, 7, 10, 3, 0)))
  })

  it('keeps one waiting row per schedule while the queue is behind', async () => {
    const q = queue('sched-behind')
    __setJobDefinitionsForTests([
      { name: q, cron: '* * * * *', maxAttempts: 3, handler: async () => async () => {} },
    ])
    const at = (minute: number) => runScheduleTick(state, new Date(2026, 7, 9, 14, minute, 1))
    await at(0)
    expect((await at(1)).enqueued).toBe(1)
    // Nothing claims the 14:01 row, so the slots after it are not written.
    expect(await at(2)).toMatchObject({ attempted: 1, enqueued: 0 })
    expect(await at(3)).toMatchObject({ attempted: 1, enqueued: 0 })
    expect((await rowsFor(q)).map((r) => r.dedupe_key)).toEqual([
      slotKey(q, new Date(2026, 7, 9, 14, 1)),
    ])

    // A running row is not a waiting one: what changes after it started is the next slot's.
    const [running] = await claimJobs({ specs: [{ queue: q, limit: 1, leaseMs: 30_000 }] })
    expect((await at(4)).enqueued).toBe(1)

    // Nor is a row waiting to retry, whose backoff can outlast many slots.
    await failJob(running!, 'boom', { backoffMs: 0 })
    await testSql()`delete from job_queue where queue = ${q} and attempts = 0`
    expect((await at(5)).enqueued).toBe(1)
  })

  it('does not let one schedule hold back another on the same queue', async () => {
    const q = queue('sched-siblings')
    let schedules = [{ key: 'a', cron: '* * * * *', payload: { segment: 'a' } }]
    __setJobDefinitionsForTests([
      { name: q, dynamicSchedules: async () => schedules, handler: async () => async () => {} },
    ])
    const at = (minute: number) => runScheduleTick(state, new Date(2026, 7, 9, 14, minute, 1))
    await at(0)
    expect((await at(1)).enqueued).toBe(1)
    schedules = [...schedules, { key: 'b', cron: '* * * * *', payload: { segment: 'b' } }]
    await at(2)
    // `a` still waits; `b` has nothing waiting and gets its row.
    expect(await at(3)).toMatchObject({ attempted: 2, enqueued: 1 })
    expect((await rowsFor(q)).map((r) => (r.payload as { segment: string }).segment)).toEqual([
      'a',
      'b',
    ])
  })

  it('reports the next slot so the loop can sleep to it instead of polling', async () => {
    const q = queue('sched-next')
    __setJobDefinitionsForTests([
      { name: q, cron: '*/5 * * * *', handler: async () => async () => {} },
    ])
    const tick = await runScheduleTick(state, new Date(2026, 7, 9, 14, 37, 0))
    expect(tick.nextSlotAt).toEqual(new Date(2026, 7, 9, 14, 40, 0))
    expect(tick.nextEnabledSlotAt).toEqual(new Date(2026, 7, 9, 14, 40, 0))
  })

  it('does not report a gated-off per-minute cron as the next enabled slot', async () => {
    const gated = queue('gated-min')
    const daily = queue('ungated-daily')
    __setJobDefinitionsForTests([
      {
        name: gated,
        cron: '* * * * *',
        cronEnabled: async () => false,
        handler: async () => async () => {},
      },
      {
        name: daily,
        cron: '0 3 * * *',
        handler: async () => async () => {},
      },
    ])
    const tick = await runScheduleTick(createScheduleState(), new Date(2026, 7, 9, 14, 37, 0))
    // The attached listener may still ask the gate next minute.
    expect(tick.nextSlotAt).toEqual(new Date(2026, 7, 9, 14, 38, 0))
    // The process scheduler must heap the ungated daily, not the gated minute.
    expect(tick.nextEnabledSlotAt).toEqual(new Date(2026, 7, 10, 3, 0, 0))
  })

  it('reports no enabled slot when every cron is gated off', async () => {
    const gated = queue('gated-only')
    __setJobDefinitionsForTests([
      {
        name: gated,
        cron: '* * * * *',
        cronEnabled: async () => false,
        handler: async () => async () => {},
      },
    ])
    const tick = await runScheduleTick(createScheduleState(), new Date(2026, 7, 9, 14, 37, 0))
    expect(tick.nextSlotAt).toEqual(new Date(2026, 7, 9, 14, 38, 0))
    expect(tick.nextEnabledSlotAt).toBeNull()
  })

  it('does not backfill missed slots after an outage', async () => {
    // A worker down for three hours must run an hourly sweep ONCE on restart, not
    // three times — the behaviour the repeatable jobs had.
    const q = queue('sched-outage')
    __setJobDefinitionsForTests([
      { name: q, cron: '0 * * * *', handler: async () => async () => {} },
    ])
    await runScheduleTick(state, new Date(2026, 7, 9, 14, 5, 0)) // boot: adopt 14:00
    await runScheduleTick(state, new Date(2026, 7, 9, 17, 5, 0)) // three hours later
    const rows = await rowsFor(q)
    // ONE row, for the 17:00 slot — not a backfill of 15:00 and 16:00.
    expect(rows).toHaveLength(1)
    expect(rows[0].dedupe_key).toBe(slotKey(q, new Date(2026, 7, 9, 17, 0)))
    expect(rows[0].payload.scheduledFor).toBe(new Date(2026, 7, 9, 17, 0).toISOString())
  })

  it("gives every workspace every slot — one scheduler must not consume another's", async () => {
    // The defect this pins: a module-scope `seen` map keyed on the schedule name
    // alone is shared by every workspace loop in the process, so whichever workspace
    // reached a slot first advanced a counter the rest read as "already done".
    // Measured live on two workspaces before the fix: each minute's sweep
    // landed on exactly one workspace, never both.
    const q = queue('sched-two-workspaces')
    __setJobDefinitionsForTests([
      { name: q, cron: '* * * * *', handler: async () => async () => {} },
    ])

    // Two schedulers, as `loops.ts` builds one per workspace loop.
    const alpha = createScheduleState()
    const bravo = createScheduleState()
    const minute = (m: number) => new Date(2026, 7, 9, 14, m, 5)

    // Both boot and adopt the slot in progress.
    await runScheduleTick(alpha, minute(0))
    await runScheduleTick(bravo, minute(0))

    // Then they interleave, which is what two independent loops do.
    const alphaKeys: string[] = []
    const bravoKeys: string[] = []
    for (const m of [1, 2, 3]) {
      // `attempted`, not `enqueued`: both schedulers share one test database, so
      // the second writer of each slot is legitimately deduped by the unique
      // index. Production gives each workspace its own database and both insert.
      // What must hold either way is that each scheduler DECIDED the slot was
      // due — which is exactly what shared state destroys.
      //
      // Asserted as an exact count rather than for truthiness. Reading it as a
      // boolean leaves the whole guard hanging on a counter nothing pins: an
      // `attempted` hardcoded to 1 passed this file, and passed it even with the
      // shared-state defect restored underneath.
      currentWorkspaceKey = 'workspace-alpha'
      const a = await runScheduleTick(alpha, minute(m))
      expect(a.attempted, `alpha attempted at minute ${m}`).toBe(1)
      alphaKeys.push(slotKey(q, new Date(2026, 7, 9, 14, m)))

      currentWorkspaceKey = 'workspace-bravo'
      const b = await runScheduleTick(bravo, minute(m))
      expect(b.attempted, `bravo attempted at minute ${m}`).toBe(1)
      bravoKeys.push(slotKey(q, new Date(2026, 7, 9, 14, m)))
      await settleRows(q)
    }

    // The other pole, and the reason the count is asserted at all: a tick with
    // no new slot due must attempt NOTHING. Without this, `attempted` could be
    // any always-truthy value and the guard above would still pass.
    currentWorkspaceKey = 'workspace-alpha'
    expect((await runScheduleTick(alpha, minute(3))).attempted).toBe(0)
    currentWorkspaceKey = 'workspace-bravo'
    expect((await runScheduleTick(bravo, minute(3))).attempted).toBe(0)
    currentWorkspaceKey = null

    // Each scheduler saw all three slots. With shared state the second caller of
    // each minute finds the counter already advanced and never attempts.
    const expected = [1, 2, 3].map((m) => slotKey(q, new Date(2026, 7, 9, 14, m)))
    expect(alphaKeys).toEqual(expected)
    expect(bravoKeys).toEqual(expected)

    // Only one row per slot survives here because both schedulers write to the
    // same test database; in production each workspace has its own. The rows prove
    // the enqueue was attempted for every slot by both. Compared in slot order
    // (the keys end in the slot's ISO instant): the row id is insertion order,
    // which is not what this asserts, and it has come back out of slot order
    // on a busy shared database.
    expect(
      (await rowsFor(q)).map((r) => r.dedupe_key).sort((x, y) => String(x).localeCompare(String(y)))
    ).toEqual(expected)
  })

  it('carries the definition maxAttempts onto the enqueued row', async () => {
    const q = queue('sched-attempts')
    __setJobDefinitionsForTests([
      { name: q, cron: '* * * * *', maxAttempts: 3, handler: async () => async () => {} },
    ])
    await runScheduleTick(state, new Date(2026, 7, 9, 14, 37, 0))
    await runScheduleTick(state, new Date(2026, 7, 9, 14, 38, 0))
    expect((await rowsFor(q))[0].max_attempts).toBe(3)
  })
})

describe('spreading a fleet across each slot', () => {
  // One process runs a loop per workspace, and every loop evaluates the same
  // cron. Without an offset, an hourly sweep starts in every workspace in the
  // same second, and the shared database takes the whole fleet's work at once.
  const HOUR = 3_600_000

  it("runs a pooled workspace's slot at its own offset, keyed by the slot", async () => {
    const q = queue('spread-hourly')
    __setJobDefinitionsForTests([
      { name: q, cron: '0 * * * *', handler: async () => async () => {} },
    ])
    const offset = scheduleOffsetMs('workspace-alpha', '0 * * * *')
    expect(offset).toBeGreaterThan(1_000)
    expect(offset).toBeLessThan(HOUR)

    const slot = new Date(2026, 7, 9, 15, 0, 0)
    const at = (ms: number) => new Date(slot.getTime() + ms)
    const state = createScheduleState({ spreadKey: 'workspace-alpha' })

    // Boot two minutes before this workspace's 15:00 is due: the 14:00 slot is
    // the one in progress, so it is adopted, and the next one is 15:00 plus
    // the offset rather than 15:00.
    const boot = await runScheduleTick(state, at(offset - 120_000))
    expect(boot.attempted).toBe(0)
    expect(boot.nextSlotAt).toEqual(at(offset))

    // At 15:00 itself, and up to a second before the offset, nothing is due.
    expect((await runScheduleTick(state, at(0))).attempted).toBe(0)
    expect((await runScheduleTick(state, at(offset - 1_000))).attempted).toBe(0)
    expect(await rowsFor(q)).toHaveLength(0)

    // Past the offset the 15:00 slot runs, keyed and stamped as 15:00, so a
    // replica without the offset still dedupes against it.
    expect((await runScheduleTick(state, at(offset + 1_000))).attempted).toBe(1)
    const rows = await rowsFor(q)
    expect(rows).toHaveLength(1)
    expect(rows[0].dedupe_key).toBe(slotKey(q, slot))
    expect(rows[0].payload.scheduledFor).toBe(slot.toISOString())
  })

  it("keeps an unpooled scheduler on the cron's own minute", async () => {
    expect(scheduleOffsetMs(null, '0 * * * *')).toBe(0)
    const q = queue('spread-single')
    __setJobDefinitionsForTests([
      { name: q, cron: '0 * * * *', handler: async () => async () => {} },
    ])
    const state = createScheduleState()
    await runScheduleTick(state, new Date(2026, 7, 9, 14, 30, 0))
    expect((await runScheduleTick(state, new Date(2026, 7, 9, 15, 0, 1))).attempted).toBe(1)
  })

  it('spreads a fleet across the interval rather than stacking it on one minute', () => {
    const keys = Array.from({ length: 200 }, (_, i) => `inst_${i.toString(36).padStart(8, '0')}`)
    const perMinute = new Map<number, number>()
    for (const key of keys) {
      const offset = scheduleOffsetMs(key, '0 * * * *')
      expect(offset).toBeGreaterThanOrEqual(0)
      expect(offset).toBeLessThan(HOUR)
      const minute = Math.floor(offset / 60_000)
      perMinute.set(minute, (perMinute.get(minute) ?? 0) + 1)
    }
    // 200 workspaces over 60 minutes is about 3 a minute. Measured against
    // Math.random over 500 fleets, a uniform spread's busiest minute holds 8
    // (11 at p99, 14 at worst); the unspread fleet put all 200 in minute 0.
    expect(Math.max(...perMinute.values())).toBeLessThanOrEqual(14)
    expect(perMinute.size).toBeGreaterThanOrEqual(45)
  })

  it("keeps one workspace's schedules of a cadence on one tick", async () => {
    // Each tick asks every schedule's gate, and some gates query the database.
    // Per-schedule offsets would wake a loop once per per-minute sweep instead
    // of once a minute, multiplying those queries across the fleet.
    const a = queue('spread-same-tick-a')
    const b = queue('spread-same-tick-b')
    __setJobDefinitionsForTests([
      { name: a, cron: '* * * * *', handler: async () => async () => {} },
      { name: b, cron: '* * * * *', handler: async () => async () => {} },
    ])
    const state = createScheduleState({ spreadKey: 'workspace-alpha' })
    const offset = scheduleOffsetMs('workspace-alpha', '* * * * *')
    const minute = new Date(2026, 7, 9, 14, 0, 0).getTime()
    await runScheduleTick(state, new Date(minute + offset + 1_000))
    const both = await runScheduleTick(state, new Date(minute + 60_000 + offset + 1_000))
    expect(both.attempted).toBe(2)
    expect(both.nextSlotAt).toEqual(new Date(minute + 120_000 + offset))
  })

  it('runs a gated slot whose gate opens between the slot and its offset', async () => {
    // A shut gate adopts the slot it is in. Adopting by the cron's own clock
    // rather than this scheduler's would mark 15:00 spent before it was due,
    // and the open gate at 15:00 plus the offset would find nothing to run.
    const q = queue('spread-gated')
    let open = true
    __setJobDefinitionsForTests([
      {
        name: q,
        cron: '0 * * * *',
        cronEnabled: async () => open,
        handler: async () => async () => {},
      },
    ])
    const offset = scheduleOffsetMs('workspace-alpha', '0 * * * *')
    expect(offset).toBeGreaterThan(2_000)
    const slot = new Date(2026, 7, 9, 15, 0, 0).getTime()
    const state = createScheduleState({ spreadKey: 'workspace-alpha' })

    await runScheduleTick(state, new Date(slot + offset - 120_000))
    open = false
    expect((await runScheduleTick(state, new Date(slot + offset / 2))).attempted).toBe(0)
    open = true
    expect((await runScheduleTick(state, new Date(slot + offset + 1_000))).attempted).toBe(1)
    expect((await rowsFor(q))[0].dedupe_key).toBe(slotKey(q, new Date(slot)))
  })

  it('bounds the offset by the interval, so a slot runs before the next one is due', () => {
    for (let i = 0; i < 50; i++) {
      const key = `workspace-${i}`
      expect(scheduleOffsetMs(key, '* * * * *')).toBeLessThan(60_000)
      expect(scheduleOffsetMs(key, '*/5 * * * *')).toBeLessThan(5 * 60_000)
      // A daily sweep spreads across an hour, not across its whole day.
      expect(scheduleOffsetMs(key, '0 3 * * *')).toBeLessThan(HOUR)
    }
  })
})

describe('draining', () => {
  it('runs the registered handler and records success', async () => {
    const q = queue('drain-ok')
    const seen: string[] = []
    __setJobDefinitionsForTests([
      {
        name: q,
        // Two jobs in one pass needs two slots. Per-queue concurrency is what
        // bounds a pass now (runner.ts's pool), so the default of 1 would claim
        // one job per call — the same shape its BullMQ Worker had.
        concurrency: 2,
        handler: async () => async (job) => {
          seen.push(String((job.payload as { n?: number }).n))
        },
      },
    ])
    await enqueueJob({ queue: q, payload: { n: 1 } })
    await enqueueJob({ queue: q, payload: { n: 2 } })

    const result = await drainOnce(CONFIG)
    expect(result.claimed).toBe(2)
    expect(result.succeeded).toBe(2)
    expect(seen.sort()).toEqual(['1', '2'])
    expect((await rowsFor(q)).every((r) => r.status === 'succeeded')).toBe(true)
  })

  it('records a throwing handler as failed, with the message', async () => {
    const q = queue('drain-throw')
    __setJobDefinitionsForTests([
      {
        name: q,
        maxAttempts: 1,
        handler: async () => async () => {
          throw new Error('handler exploded')
        },
      },
    ])
    await enqueueJob({ queue: q })

    const result = await drainOnce(CONFIG)
    expect(result.failed).toBe(1)
    const [row] = await rowsFor(q)
    expect(row.status).toBe('failed')
    expect(row.last_error).toMatch(/handler exploded/)
  })

  it('retries a throwing handler while attempts remain, then gives up', async () => {
    const q = queue('drain-retry')
    let calls = 0
    __setJobDefinitionsForTests([
      {
        name: q,
        maxAttempts: 2,
        retryBackoffMs: 0,
        handler: async () => async () => {
          calls += 1
          throw new Error('still broken')
        },
      },
    ])
    await enqueueJob({ queue: q, maxAttempts: 2 })

    expect((await drainOnce(CONFIG)).retrying).toBe(1)
    expect((await rowsFor(q))[0].status).toBe('pending')
    expect((await drainOnce(CONFIG)).failed).toBe(1)
    expect((await rowsFor(q))[0].status).toBe('failed')
    expect(calls).toBe(2)
    expect(await drainOnce(CONFIG)).toMatchObject({ claimed: 0 })
  })

  it('honors a provider retry delay without sleeping in the worker', async () => {
    const q = queue('provider-rate-limit')
    __setJobDefinitionsForTests([
      {
        name: q,
        maxAttempts: 2,
        retryBackoffMs: 0,
        handler: async () => async () => {
          throw new RetryAfterError('Rate limited', 60_000)
        },
      },
    ])
    await enqueueJob({ queue: q, maxAttempts: 2 })
    const before = Date.now()
    expect((await drainOnce(CONFIG)).retrying).toBe(1)
    const [row] = await rowsFor(q)
    expect(new Date(row.run_at).getTime()).toBeGreaterThanOrEqual(before + 60_000)
    expect(await drainOnce(CONFIG)).toMatchObject({ claimed: 0 })
  })

  it('fails a job whose queue has no registered handler instead of losing it', async () => {
    // The shape a half-finished rename produces: a row exists for a queue name
    // the running definition list no longer knows. Losing it silently would be
    // worse than failing it, because nothing would ever surface the mismatch.
    const q = queue('drain-orphan')
    __setJobDefinitionsForTests([{ name: q, maxAttempts: 1, handler: async () => async () => {} }])
    await enqueueJob({ queue: q, maxAttempts: 1 })
    const [job] = await claimJobs({ specs: [{ queue: q, limit: 1, leaseMs: 30_000 }] })

    __setJobDefinitionsForTests([])
    expect(await runJob(job)).toBe('failed')

    const [row] = await rowsFor(q)
    expect(row.status).toBe('failed')
    expect(row.last_error).toMatch(/no handler registered/)
  })
})

describe('job execution logs', () => {
  function linesFor(event: string) {
    return jobLogLines.filter((line) => line.fields.event === event)
  }

  it('emits started then finished on success, with ids and no payload', async () => {
    const q = queue('log-ok')
    currentWorkspaceKey = 'ws_log_ok'
    __setJobDefinitionsForTests([{ name: q, handler: async () => async () => {} }])
    await enqueueJob({ queue: q, payload: { secret: 'must-not-appear' } })

    expect((await drainOnce(CONFIG)).succeeded).toBe(1)

    const started = linesFor('job.started')
    const finished = linesFor('job.finished')
    expect(started).toHaveLength(1)
    expect(finished).toHaveLength(1)
    expect(started[0].level).toBe('info')
    expect(started[0].msg).toBe('job started')
    expect(started[0].fields).toMatchObject({
      workspace_key: 'ws_log_ok',
      queue: q,
      attempt: 1,
      max_attempts: 1,
    })
    expect(typeof started[0].fields.job_id).toBe('string')
    expect(finished[0].fields).toMatchObject({
      event: 'job.finished',
      outcome: 'succeeded',
      workspace_key: 'ws_log_ok',
      queue: q,
    })
    expect(finished[0].fields.duration_ms).toBeGreaterThanOrEqual(0)
    expect(JSON.stringify(jobLogLines)).not.toContain('must-not-appear')
  })

  it('logs a job that is only waiting at debug, and once at warn if it gives up', async () => {
    const q = queue('log-waiting')
    currentWorkspaceKey = 'ws_log_waiting'
    __setJobDefinitionsForTests([
      {
        name: q,
        maxAttempts: 2,
        retryBackoffMs: 0,
        handler: async () => async () => {
          throw new WaitingRetryError('the segment is busy')
        },
      },
    ])
    await enqueueJob({ queue: q, maxAttempts: 2 })

    expect((await drainOnce(CONFIG)).retrying).toBe(1)
    const waiting = linesFor('job.waiting')
    expect(waiting).toHaveLength(1)
    expect(waiting[0].level).toBe('debug')
    expect(waiting[0].fields).toMatchObject({
      outcome: 'retrying',
      reason: 'the segment is busy',
      queue: q,
    })
    // No stack, and nothing a filter on retries or failures would catch.
    expect(waiting[0].fields).not.toHaveProperty('err')
    expect(linesFor('job.retrying')).toHaveLength(0)

    expect((await drainOnce(CONFIG)).failed).toBe(1)
    const gaveUp = linesFor('job.gave_up')
    expect(gaveUp).toHaveLength(1)
    expect(gaveUp[0].level).toBe('warn')
    expect(gaveUp[0].msg).toBe('job gave up waiting')
    expect(gaveUp[0].fields).toMatchObject({ outcome: 'failed', reason: 'the segment is busy' })
    expect(gaveUp[0].fields).not.toHaveProperty('err')
    expect(linesFor('job.failed')).toHaveLength(0)
    expect(jobLogLines.filter((line) => line.fields.queue === q && line.level === 'error')).toEqual(
      []
    )
  })

  it('emits retrying at warn while attempts remain, then failed at error', async () => {
    const q = queue('log-retry')
    currentWorkspaceKey = 'ws_log_retry'
    __setJobDefinitionsForTests([
      {
        name: q,
        maxAttempts: 2,
        retryBackoffMs: 0,
        handler: async () => async () => {
          throw new Error('still broken')
        },
      },
    ])
    await enqueueJob({ queue: q, maxAttempts: 2 })

    expect((await drainOnce(CONFIG)).retrying).toBe(1)
    const retrying = linesFor('job.retrying')
    expect(retrying).toHaveLength(1)
    expect(retrying[0].level).toBe('warn')
    expect(retrying[0].msg).toBe('job retrying')
    expect(retrying[0].fields).toMatchObject({
      outcome: 'retrying',
      workspace_key: 'ws_log_retry',
      queue: q,
    })
    expect(linesFor('job.failed')).toHaveLength(0)

    expect((await drainOnce(CONFIG)).failed).toBe(1)
    const failed = linesFor('job.failed')
    expect(failed).toHaveLength(1)
    expect(failed[0].level).toBe('error')
    expect(failed[0].msg).toBe('job failed')
    expect(failed[0].fields).toMatchObject({
      outcome: 'failed',
      workspace_key: 'ws_log_retry',
      queue: q,
    })
  })
})

describe('work that outlives a transaction', () => {
  it('holds a job through work longer than its initial lease, by heartbeat alone', async () => {
    const q = queue('long-work')
    // A 3s lease and 5s of work: without the heartbeat the reaper would take
    // this job away mid-flight. The heartbeat runs at a third of the lease.
    __setJobDefinitionsForTests([
      {
        name: q,
        leaseMs: 3_000,
        maxAttempts: 1,
        handler: async () => async () => {
          // Reap repeatedly *while the handler runs*. Nothing may take the job.
          for (let i = 0; i < 5; i++) {
            await new Promise((r) => setTimeout(r, 1_000))
            await reapExpiredLeases()
          }
        },
      },
    ])
    await enqueueJob({ queue: q, maxAttempts: 1 })

    const result = await drainOnce(CONFIG)
    expect(result.succeeded).toBe(1)

    const [row] = await rowsFor(q)
    expect(row.status).toBe('succeeded')
    // One attempt: the job was never handed to anybody else.
    expect(row.attempts).toBe(1)
  }, 30_000)
})

describe('maintenance', () => {
  it('reaps a stranded lease and prunes an aged terminal row in one pass', async () => {
    const q = queue('maintenance')
    __setJobDefinitionsForTests([{ name: q, maxAttempts: 1, handler: async () => async () => {} }])

    // A job a dead process left leased.
    await enqueueJob({ queue: q, dedupeKey: 'stranded', maxAttempts: 1 })
    await claimJobs({ specs: [{ queue: q, limit: 1, leaseMs: 30_000 }] })
    await expireLease(q)

    // And a terminal row older than any retention window.
    await enqueueJob({ queue: q, dedupeKey: 'ancient', maxAttempts: 1 })
    await testSql()`
      UPDATE job_queue SET status = 'succeeded', finished_at = now() - interval '400 days'
      WHERE queue = ${q} AND dedupe_key = 'ancient'
    `

    const result = await runMaintenanceTick(CONFIG)
    expect(result.terminated).toBeGreaterThanOrEqual(1)
    expect(result.pruned).toBeGreaterThanOrEqual(1)

    const rows = await rowsFor(q)
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('failed')
    expect(rows[0].last_error).toMatch(/no attempts remaining/)
  })

  it('leaves aged terminal rows alone when the prune is not due', async () => {
    const q = queue('maintenance-no-prune')
    __setJobDefinitionsForTests([{ name: q, maxAttempts: 1, handler: async () => async () => {} }])

    await enqueueJob({ queue: q, dedupeKey: 'stranded', maxAttempts: 1 })
    await claimJobs({ specs: [{ queue: q, limit: 1, leaseMs: 30_000 }] })
    await expireLease(q)
    await enqueueJob({ queue: q, dedupeKey: 'ancient', maxAttempts: 1 })
    await testSql()`
      UPDATE job_queue SET status = 'succeeded', finished_at = now() - interval '400 days'
      WHERE queue = ${q} AND dedupe_key = 'ancient'
    `

    const result = await runMaintenanceTick(CONFIG, { prune: false })
    expect(result.terminated).toBeGreaterThanOrEqual(1)
    expect(result.pruned).toBe(0)
    expect((await rowsFor(q)).map((r) => r.status).sort()).toEqual(['failed', 'succeeded'])
  })
})

describe('the bounded pool', () => {
  it('starts work and returns, so the caller can tick the schedule', async () => {
    // This is the JOBS.md §10 hand-off. On a serial drain the caller does not
    // come back until the batch finishes, and slots that elapse meanwhile are
    // never enqueued at all — dropped, not delayed.
    const q = queue('pool-nonblocking')
    let released: (() => void) | null = null
    const started = new Promise<void>((resolve) => {
      __setJobDefinitionsForTests([
        {
          name: q,
          maxAttempts: 1,
          leaseMs: 30_000,
          handler: async () => async () => {
            resolve()
            await new Promise<void>((r) => {
              released = r
            })
          },
        },
      ])
    })
    await enqueueJob({ queue: q })

    const pool = createJobPool()
    const dispatchedAt = Date.now()
    const result = await dispatchPass({ pool, config: CONFIG, run: runJob })
    // The pass returned while the handler is still parked.
    expect(result.claimed).toBe(1)
    expect(Date.now() - dispatchedAt).toBeLessThan(2_000)
    await started
    expect(poolSize(pool)).toBe(1)

    released!()
    await awaitPool(pool)
    expect(poolSize(pool)).toBe(0)
    expect((await rowsFor(q))[0].status).toBe('succeeded')
  })

  it('keeps five ordinary event slots and reserves at most one extra for workflow hooks', async () => {
    const events = findJobDefinition('events')
    if (!events) throw new Error('Missing events queue')
    const pool = createJobPool()
    const work = { pool, config: CONFIG, run: runJob }
    const release = new Map<string, () => void>()
    let stopping = false
    const useEvents = (fleetConcurrency?: number) =>
      __setJobDefinitionsForTests([
        {
          ...events,
          fleetConcurrency,
          handler:
            async () =>
            async ({ jobId }) => {
              if (!stopping) await new Promise<void>((resolve) => release.set(jobId, resolve))
            },
        },
      ])
    const enqueue = (id: string, hookType: string) =>
      enqueueJob({
        queue: 'events',
        dedupeKey: `event_${id}:${hookType}:target`,
        payload: { hookType },
      })
    useEvents()
    try {
      const first = await enqueue('first', 'webhook')
      for (let i = 1; i < 5; i++) await enqueue(String(i), 'webhook')
      const sixth = await enqueue('sixth', 'webhook')
      // A key alone must not let another delivery consume the reservation.
      await enqueueJob({
        queue: 'events',
        dedupeKey: 'event_fake:workflow:target',
        payload: { hookType: 'webhook' },
      })
      expect((await dispatchPass(work)).claimed).toBe(5)
      await vi.waitFor(() => expect(release.size).toBe(5))
      expect(await startJobsById({ ...work, jobIds: [sixth.jobId] })).toBe(0)
      expect(claimSpecsFor(pool, { ...CONFIG, maxConcurrency: 5 })).toEqual([])
      useEvents(5)
      expect(claimSpecsFor(pool, CONFIG)).toEqual([])
      expect(claimSpecsFor(createJobPool(), CONFIG)).toEqual([])
      useEvents(6)
      vi.stubEnv('QUACKBACK_DISABLED_JOBS', 'events')
      expect(claimSpecsFor(pool, CONFIG)).toEqual([])
      vi.unstubAllEnvs()

      // An empty poll must give back the fleet reservation.
      expect((await dispatchPass(work)).claimed).toBe(0)
      expect(poolSize(pool)).toBe(5)
      const one = await enqueue('one', 'workflow')
      const two = await enqueue('two', 'workflow')
      expect((await dispatchPass(work)).claimed).toBe(1)
      await vi.waitFor(() => expect(release.has(one.jobId)).toBe(true))
      expect(poolSize(pool)).toBe(6)
      expect((await dispatchPass(work)).claimed).toBe(0)
      // Settling an ordinary delivery first must free an ordinary slot.
      release.get(first.jobId)!()
      await vi.waitFor(() => expect(poolSize(pool)).toBe(5))
      expect(await startJobsById({ ...work, jobIds: [sixth.jobId] })).toBe(1)
      await vi.waitFor(() => expect(release.has(sixth.jobId)).toBe(true))
      expect((await dispatchPass(work)).claimed).toBe(0)
      release.get(one.jobId)!()
      await vi.waitFor(() => expect(poolSize(pool)).toBe(5))
      expect((await dispatchPass(work)).claimed).toBe(1)
      await vi.waitFor(() => expect(release.has(two.jobId)).toBe(true))
    } finally {
      vi.unstubAllEnvs()
      stopping = true
      for (const resume of release.values()) resume()
      await awaitPool(pool)
      await cleanupQueues(['events'])
    }
  })

  it('asks each queue only for its free slots, and stops asking at capacity', () => {
    const busy = 'pool-cap-busy'
    __setJobDefinitionsForTests([
      { name: busy, concurrency: 2, handler: async () => async () => {} },
      { name: 'pool-cap-other', concurrency: 1, handler: async () => async () => {} },
    ])
    const pool = createJobPool()
    expect(claimSpecsFor(pool, CONFIG).map((s) => [s.queue, s.limit])).toEqual([
      [busy, 2],
      ['pool-cap-other', 1],
    ])

    pool.inFlight.set(busy, 2)
    expect(claimSpecsFor(pool, CONFIG).map((s) => s.queue)).toEqual(['pool-cap-other'])

    pool.inFlight.set('pool-cap-other', 1)
    expect(claimSpecsFor(pool, CONFIG)).toEqual([])
  })

  it('keeps all queues eligible below the default ceiling, limiting each to the free slots', () => {
    __setJobDefinitionsForTests([
      { name: 'ceil-a', concurrency: 3, handler: async () => async () => {} },
      { name: 'ceil-b', concurrency: 4, handler: async () => async () => {} },
    ])
    // The default binds nothing: it is exactly what the reference allowed.
    expect(totalDeclaredConcurrency()).toBe(7)
    const pool = createJobPool()
    expect(
      claimSpecsFor(pool, { ...CONFIG, maxConcurrency: 7 }).reduce((n, s) => n + s.limit, 0)
    ).toBe(7)
    // The actual five-row ceiling is exercised against PostgreSQL below.
    expect(claimSpecsFor(pool, { ...CONFIG, maxConcurrency: 5 }).map((s) => s.limit)).toEqual([
      3, 4,
    ])
    pool.inFlight.set('ceil-a', 2)
    expect(claimSpecsFor(pool, { ...CONFIG, maxConcurrency: 5 }).map((s) => s.limit)).toEqual([
      1, 3,
    ])
  })

  it('does not spend the worker limit on empty queues or on unclaimed rows', async () => {
    const [idle, a, b] = ['empty', 'first', 'second'].map((label) => queue('claim-limit-' + label))
    __setJobDefinitionsForTests(
      [idle, a, b].map((name) => ({
        name,
        concurrency: 5,
        handler: async () => async () => {},
      }))
    )
    for (const name of [a, b]) {
      for (let i = 0; i < 4; i++) await enqueueJob({ queue: name, payload: { i } })
    }
    const pool = createJobPool()
    const pass = async () => {
      const { claimed } = await dispatchPass({
        pool,
        config: { ...CONFIG, maxConcurrency: 5 },
        run: runJob,
      })
      await awaitPool(pool)
      return claimed
    }
    expect(await pass()).toBe(5)
    const first = await rowsFor(a)
    const second = await rowsFor(b)
    expect(
      [first, second].map((rows) => rows.filter((r) => r.status === 'succeeded').length).sort()
    ).toEqual([2, 3])
    const remaining = [...first, ...second].filter((r) => r.status === 'pending')
    expect(remaining).toHaveLength(3)
    for (const job of remaining) expect(job).toMatchObject({ attempts: 0, lease_token: null })
    expect(await pass()).toBe(3)
    for (const name of [a, b]) {
      for (const row of await rowsFor(name))
        expect(row).toMatchObject({ status: 'succeeded', attempts: 1 })
    }
  })

  it('skips locked rows before sharing slots and leases each selected job only once', async () => {
    const names = ['held', 'ready', 'other'].map((label) => queue('caps-' + label))
    const specs = names.map((queue) => ({ queue, limit: 2, leaseMs: 30_000 }))
    for (const name of names) {
      for (let i = 0; i < 4; i++) await enqueueJob({ queue: name, payload: { i } })
    }
    // The lock is already held when both independent connections poll.
    await testSql().begin(async (tx) => {
      await tx`SELECT id FROM job_queue WHERE queue = ${names[0]} FOR UPDATE`
      const claim = () => claimJobs({ specs, totalLimit: 2 })
      const batches = await Promise.all([claim(), claim()])
      const ids = batches.flat().map((job) => job.id)
      for (const batch of batches) {
        expect(batch.map((job) => job.queue).sort()).toEqual(names.slice(1).sort())
      }
      expect(new Set(ids).size).toBe(4)
    })
    expect((await rowsFor(names[0])).map((row) => row.attempts)).toEqual([0, 0, 0, 0])
    for (const name of names.slice(1)) {
      const rows = await rowsFor(name)
      expect(rows.filter((row) => row.status === 'running' && row.attempts === 1)).toHaveLength(2)
      expect(
        rows.filter(
          (row) => row.status === 'pending' && row.attempts === 0 && row.lease_token === null
        )
      ).toHaveLength(2)
    }
  })

  it('shares one available slot while an earlier queue stays backlogged', async () => {
    const names = ['busy', 'later', 'last'].map((label) => queue('fair-' + label))
    const served: string[] = []
    __setJobDefinitionsForTests(
      names.map((name) => ({
        name,
        handler: async () => async () => {
          served.push(name)
        },
      }))
    )
    // Keep the first queue runnable for all three polls.
    for (let i = 0; i < 5; i++) await enqueueJob({ queue: names[0], payload: { i } })
    for (const name of names.slice(1)) await enqueueJob({ queue: name })
    const pool = createJobPool()
    for (let pass = 0; pass < 3; pass++) {
      const { claimed } = await dispatchPass({
        pool,
        config: { ...CONFIG, maxConcurrency: 1 },
        run: runJob,
      })
      await awaitPool(pool)
      expect(claimed).toBe(1)
    }
    expect([...served].sort()).toEqual([...names].sort())
    expect((await rowsFor(names[0])).map((r) => r.attempts)).toEqual([1, 0, 0, 0, 0])
  })

  it('keeps a reserved workflow hook reachable with one slot left across all queues', async () => {
    const events = findJobDefinition('events')!
    const pool = createJobPool()
    const idle = queue('cap-empty')
    const served: string[] = []
    __setJobDefinitionsForTests([
      { name: idle, handler: async () => async () => {} },
      {
        ...events,
        handler:
          async () =>
          async ({ jobId }) => {
            served.push(jobId)
          },
      },
    ])
    pool.inFlight.set('events', 5)
    const work = { pool, config: { ...CONFIG, maxConcurrency: 6 }, run: runJob }
    try {
      await enqueueJob({
        queue: 'events',
        dedupeKey: 'event_one:webhook:target',
        payload: { hookType: 'webhook' },
      })
      const hook = await enqueueJob({
        queue: 'events',
        dedupeKey: 'event_two:workflow:target',
        payload: { hookType: 'workflow' },
      })
      expect(await startJobsById({ ...work, jobIds: [hook.jobId] })).toBe(0)
      expect((await dispatchPass(work)).claimed).toBe(1)
      await awaitPool(pool)
      expect(served).toEqual([hook.jobId])
      expect((await rowsFor('events'))[0]).toMatchObject({
        status: 'pending',
        attempts: 0,
        lease_token: null,
      })
      expect(poolSize(pool)).toBe(5)
    } finally {
      await awaitPool(pool)
      await cleanupQueues(['events'])
    }
  })

  it('shares the last slot with an immediate start and returns spare fleet capacity', async () => {
    const names = ['alpha', 'bravo'].map((name) => queue('last-slot-' + name))
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    __setJobDefinitionsForTests(
      names.map((name) => ({
        name,
        concurrency: 2,
        fleetConcurrency: 1,
        handler: async () => async () => {
          await gate
        },
      }))
    )
    const first = await enqueueJob({ queue: names[0] })
    const second = await enqueueJob({ queue: names[1] })
    const a = createJobPool()
    const b = createJobPool()
    const opts = { pool: a, config: { ...CONFIG, maxConcurrency: 1 }, run: runJob }
    try {
      const [pass, byId] = await Promise.all([
        dispatchPass(opts),
        startJobsById({ ...opts, jobIds: [second.jobId] }),
      ])
      expect(pass.claimed + byId).toBe(1)
      expect(poolSize(a)).toBe(1)
      const spare = names.find((name) => !a.inFlight.get(name))!
      expect((await rowsFor(spare))[0]).toMatchObject({
        status: 'pending',
        attempts: 0,
        lease_token: null,
      })
      expect(await startJobsById({ ...opts, pool: b, jobIds: [first.jobId, second.jobId] })).toBe(1)
      expect(b.inFlight.get(spare)).toBe(1)
      for (const name of names)
        expect((await rowsFor(name))[0]).toMatchObject({ status: 'running', attempts: 1 })
    } finally {
      release()
      await Promise.all([awaitPool(a), awaitPool(b)])
    }
  })

  it('frees a slot when a job fails, not only when it succeeds', async () => {
    const q = queue('pool-free-on-fail')
    __setJobDefinitionsForTests([
      {
        name: q,
        maxAttempts: 1,
        handler: async () => async () => {
          throw new Error('nope')
        },
      },
    ])
    await enqueueJob({ queue: q })
    const pool = createJobPool()
    await dispatchPass({ pool, config: CONFIG, run: runJob })
    await awaitPool(pool)
    expect(poolSize(pool)).toBe(0)
  })
})

describe('the fleet-wide cap', () => {
  // A pooled process runs one pool per workspace, so `concurrency` binds per
  // workspace and the process total is that times the fleet. `fleetConcurrency`
  // holds a heavy queue to a total across every pool in the process. Two pools
  // over the shared test database stand in for two workspaces.

  /** A queue whose jobs park until released, so a slot stays held. */
  function parkedQueue(label: string, caps: { concurrency: number; fleetConcurrency: number }) {
    const q = queue(label)
    const releases: Array<() => void> = []
    __setJobDefinitionsForTests([
      {
        name: q,
        ...caps,
        maxAttempts: 1,
        leaseMs: 30_000,
        handler: async () => async () => {
          await new Promise<void>((r) => releases.push(r))
        },
      },
    ])
    const releaseAll = () => releases.splice(0).forEach((r) => r())
    return { q, releases, releaseAll }
  }

  it('holds a queue to its cap across every workspace pool', async () => {
    const { q, releases, releaseAll } = parkedQueue('fleet-cap', {
      concurrency: 1,
      fleetConcurrency: 1,
    })
    await enqueueJob({ queue: q })
    await enqueueJob({ queue: q })
    const alpha = createJobPool()
    const bravo = createJobPool()

    expect((await dispatchPass({ pool: alpha, config: CONFIG, run: runJob })).claimed).toBe(1)
    // Bravo's own pool has room, but the process does not.
    expect((await dispatchPass({ pool: bravo, config: CONFIG, run: runJob })).claimed).toBe(0)
    expect((await rowsFor(q)).map((r) => r.status).sort()).toEqual(['pending', 'running'])

    // The slot comes back when alpha's job settles, and bravo takes it.
    await vi.waitFor(() => expect(releases).toHaveLength(1))
    releaseAll()
    await awaitPool(alpha)
    expect((await dispatchPass({ pool: bravo, config: CONFIG, run: runJob })).claimed).toBe(1)
    await vi.waitFor(() => expect(releases).toHaveLength(1))
    releaseAll()
    await awaitPool(bravo)
  })

  it('leaves the rest of the cap free when a claim finds fewer rows than it could take', async () => {
    const { q, releases, releaseAll } = parkedQueue('fleet-cap-unused', {
      concurrency: 2,
      fleetConcurrency: 2,
    })
    await enqueueJob({ queue: q })
    const alpha = createJobPool()
    // Alpha could take two and finds one, so one slot is still free.
    expect((await dispatchPass({ pool: alpha, config: CONFIG, run: runJob })).claimed).toBe(1)

    await enqueueJob({ queue: q })
    await enqueueJob({ queue: q })
    const bravo = createJobPool()
    // Exactly one: two would ignore the cap, none would hold alpha's spare.
    expect((await dispatchPass({ pool: bravo, config: CONFIG, run: runJob })).claimed).toBe(1)

    await vi.waitFor(() => expect(releases).toHaveLength(2))
    releaseAll()
    await Promise.all([awaitPool(alpha), awaitPool(bravo)])
  })

  it('frees the slot when a job fails, not only when it succeeds', async () => {
    const q = queue('fleet-cap-fail')
    __setJobDefinitionsForTests([
      {
        name: q,
        fleetConcurrency: 1,
        maxAttempts: 1,
        handler: async () => async () => {
          throw new Error('nope')
        },
      },
    ])
    await enqueueJob({ queue: q })
    await enqueueJob({ queue: q })
    const alpha = createJobPool()
    expect((await dispatchPass({ pool: alpha, config: CONFIG, run: runJob })).claimed).toBe(1)
    await awaitPool(alpha)
    const bravo = createJobPool()
    expect((await dispatchPass({ pool: bravo, config: CONFIG, run: runJob })).claimed).toBe(1)
    await awaitPool(bravo)
  })

  it('counts a job started by id against the cap', async () => {
    const { q, releases, releaseAll } = parkedQueue('fleet-cap-by-id-holds', {
      concurrency: 1,
      fleetConcurrency: 1,
    })
    const first = await enqueueJob({ queue: q })
    await enqueueJob({ queue: q })
    const bravo = createJobPool()
    expect(
      await startJobsById({ pool: bravo, config: CONFIG, jobIds: [first.jobId], run: runJob })
    ).toBe(1)
    const alpha = createJobPool()
    expect((await dispatchPass({ pool: alpha, config: CONFIG, run: runJob })).claimed).toBe(0)

    await vi.waitFor(() => expect(releases).toHaveLength(1))
    releaseAll()
    await awaitPool(bravo)
    expect((await dispatchPass({ pool: alpha, config: CONFIG, run: runJob })).claimed).toBe(1)
    await vi.waitFor(() => expect(releases).toHaveLength(1))
    releaseAll()
    await awaitPool(alpha)
  })

  it('holds start-by-id to the same cap, leaving the row for the sweeper', async () => {
    const { q, releases, releaseAll } = parkedQueue('fleet-cap-by-id', {
      concurrency: 1,
      fleetConcurrency: 1,
    })
    await enqueueJob({ queue: q })
    const alpha = createJobPool()
    expect((await dispatchPass({ pool: alpha, config: CONFIG, run: runJob })).claimed).toBe(1)

    const second = await enqueueJob({ queue: q })
    const bravo = createJobPool()
    const byId = () =>
      startJobsById({ pool: bravo, config: CONFIG, jobIds: [second.jobId], run: runJob })
    expect(await byId()).toBe(0)
    // Rows come back in insertion order, so the second job is the second row.
    expect((await rowsFor(q))[1].status).toBe('pending')

    await vi.waitFor(() => expect(releases).toHaveLength(1))
    releaseAll()
    await awaitPool(alpha)
    expect(await byId()).toBe(1)
    await vi.waitFor(() => expect(releases).toHaveLength(1))
    releaseAll()
    await awaitPool(bravo)
  })
})

describe('terminal handler errors', () => {
  it('fails the job on the spot, however many attempts remain', async () => {
    const q = queue('terminal-handler')
    let calls = 0
    __setJobDefinitionsForTests([
      {
        name: q,
        maxAttempts: 3,
        retryBackoffMs: 0,
        handler: async () => async () => {
          calls += 1
          throw new TerminalJobError('unknown hook type')
        },
      },
    ])
    await enqueueJob({ queue: q, maxAttempts: 3 })

    expect((await drainOnce(CONFIG)).failed).toBe(1)
    expect((await rowsFor(q))[0].status).toBe('failed')
    // The control: an ordinary error on the same definition retries.
    expect(calls).toBe(1)
    expect(await drainOnce(CONFIG)).toMatchObject({ claimed: 0 })
  })

  it('retries an ordinary error on the same definition — the control', async () => {
    const q = queue('terminal-control')
    let calls = 0
    __setJobDefinitionsForTests([
      {
        name: q,
        maxAttempts: 3,
        retryBackoffMs: 0,
        handler: async () => async () => {
          calls += 1
          throw new Error('transient')
        },
      },
    ])
    await enqueueJob({ queue: q, maxAttempts: 3 })
    expect((await drainOnce(CONFIG)).retrying).toBe(1)
    expect((await rowsFor(q))[0].status).toBe('pending')
    expect(calls).toBe(1)
  })

  it('treats a BullMQ-shaped UnrecoverableError as terminal too', async () => {
    // Handlers moved off BullMQ still call into services that throw it.
    const q = queue('terminal-unrecoverable')
    __setJobDefinitionsForTests([
      {
        name: q,
        maxAttempts: 3,
        retryBackoffMs: 0,
        handler: async () => async () => {
          const err = new Error('deleted segment')
          err.name = 'UnrecoverableError'
          throw err
        },
      },
    ])
    await enqueueJob({ queue: q, maxAttempts: 3 })
    expect((await drainOnce(CONFIG)).failed).toBe(1)
    expect((await rowsFor(q))[0].status).toBe('failed')
  })
})

describe('the failure hook', () => {
  it('reports permanent only when the attempt was the last one', async () => {
    const q = queue('onfailure')
    const seen: boolean[] = []
    __setJobDefinitionsForTests([
      {
        name: q,
        maxAttempts: 2,
        retryBackoffMs: 0,
        handler: async () => async () => {
          throw new Error('boom')
        },
        onFailure: async (_job, _err, permanent) => {
          seen.push(permanent)
        },
      },
    ])
    await enqueueJob({ queue: q, maxAttempts: 2 })
    await drainOnce(CONFIG)
    await drainOnce(CONFIG)
    // The webhook auto-disable counter rides on this distinction: counting the
    // first (retryable) failure would disable a flaky endpoint after ~17 events
    // instead of 50.
    expect(seen).toEqual([false, true])
  })

  it('does not let a throwing hook change the job’s outcome', async () => {
    const q = queue('onfailure-throws')
    __setJobDefinitionsForTests([
      {
        name: q,
        maxAttempts: 1,
        handler: async () => async () => {
          throw new Error('boom')
        },
        onFailure: async () => {
          throw new Error('hook itself exploded')
        },
      },
    ])
    await enqueueJob({ queue: q })
    expect((await drainOnce(CONFIG)).failed).toBe(1)
    expect((await rowsFor(q))[0].status).toBe('failed')
  })
})

describe('schedule gating and dynamic schedules', () => {
  it('writes nothing while the cron gate is closed, and starts when it opens', async () => {
    // `email-imap` uses this: an unconfigured mailbox must write no rows at all,
    // not enqueue 1,440 no-ops a day whose handler returns immediately.
    const q = queue('cron-gate')
    let enabled = false
    __setJobDefinitionsForTests([
      {
        name: q,
        cron: '* * * * *',
        maxAttempts: 1,
        cronEnabled: async () => enabled,
        handler: async () => async () => {},
      },
    ])
    const state = createScheduleState()
    const base = new Date('2026-03-01T10:00:30Z')
    await runScheduleTick(state, base)
    const closed = await runScheduleTick(state, new Date(base.getTime() + 120_000))
    expect(closed.attempted).toBe(0)
    expect(await rowsFor(q)).toHaveLength(0)

    // The first tick after the gate opens RUNS. A shut gate spends its slots
    // silently rather than forgetting them, so the schedule has a memory to be
    // newer than.
    //
    // It used to skip that slot: a schedule with no state reads as a first pass,
    // and a first pass adopts rather than runs (or a restart would replay one of
    // everything). Losing one minute of a per-minute cron was invisible. Losing
    // the first slot of a gate that can now stay shut for hours means the work
    // never runs at all — measured against a real workspace, a snooze due in ninety
    // seconds was never swept.
    enabled = true
    const open = await runScheduleTick(state, new Date(base.getTime() + 180_000))
    expect(open.attempted).toBe(1)
    expect(await rowsFor(q)).toHaveLength(1)
  })

  it('treats a throwing gate as closed rather than as open', async () => {
    const q = queue('cron-gate-throws')
    __setJobDefinitionsForTests([
      {
        name: q,
        cron: '* * * * *',
        maxAttempts: 1,
        cronEnabled: async () => {
          throw new Error('cannot read config')
        },
        handler: async () => async () => {},
      },
    ])
    const state = createScheduleState()
    const base = new Date('2026-03-01T10:00:30Z')
    await runScheduleTick(state, base)
    expect((await runScheduleTick(state, new Date(base.getTime() + 120_000))).attempted).toBe(0)
  })

  it('gives every dynamic schedule its own slot, on one queue', async () => {
    // `segment-evaluation`: many segments, one queue, each with its own cron.
    // A dedupe key that did not separate them would let the first segment's
    // slot spend every other segment's.
    const q = queue('dynamic')
    let schedules = [
      { key: 'seg_a', cron: '* * * * *', payload: { segmentId: 'seg_a' } },
      { key: 'seg_b', cron: '* * * * *', payload: { segmentId: 'seg_b' } },
    ]
    __setJobDefinitionsForTests([
      {
        name: q,
        maxAttempts: 1,
        dynamicSchedules: async () => schedules,
        handler: async () => async () => {},
      },
    ])
    const state = createScheduleState()
    const base = new Date('2026-03-01T10:00:30Z')
    await runScheduleTick(state, base)
    const tick = await runScheduleTick(state, new Date(base.getTime() + 120_000))
    expect(tick.attempted).toBe(2)
    const rows = await rowsFor(q)
    expect(rows.map((r) => r.payload.segmentId).sort()).toEqual(['seg_a', 'seg_b'])

    // A schedule that goes away stops being ticked, and leaves no state behind.
    schedules = [schedules[0]]
    const after = await runScheduleTick(state, new Date(base.getTime() + 180_000))
    expect(after.attempted).toBe(1)
    expect(state.seen.has(`${q}:seg_b`)).toBe(false)
  })
})
