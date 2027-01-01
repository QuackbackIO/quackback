/**
 * What a visit to a parked workspace does, on real Postgres: it runs the month's
 * usage report and the upgrade work to the end without starting the job loop,
 * and still lets a handler's own jobs wake the workspace.
 *
 * The real worker and the real queue, as a pooled process serving one workspace.
 * A visit reaps and claims over the whole queue, so this suite runs on a
 * database of its own.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeHarness, expireLease, rowsFor, testDb, testSql } from './harness'
import { OWN_DATABASE_TIMEOUT_MS, createOwnDatabase, dropOwnDatabase } from './own-database'

const own = await vi.hoisted(async () => {
  if (!process.env.BASE_URL?.startsWith('http')) process.env.BASE_URL = 'http://localhost:3000'
  process.env.SECRET_KEY ??= 'test-secret-key-for-parked-visits-0123456789'
  process.env.QUACKBACK_TENANCY = 'pooled'
  process.env.QUACKBACK_CONTROL_PLANE_URL = 'https://billing.example.com'
  process.env.JOB_POLL_INTERVAL_MS = '50'
  const { claimOwnDatabase } = await import('./own-database')
  return claimOwnDatabase('parked_visits')
})

const KEY = 'ws_parked_visit'

const report = vi.hoisted(() => ({
  months: [] as string[],
  onReport: null as null | (() => Promise<void>),
}))

vi.mock('@/lib/server/config', async (importOriginal) => {
  const { config } = await importOriginal<typeof import('@/lib/server/config')>()
  const fixed: Record<PropertyKey, unknown> = {
    isPooledTenancy: true,
    workspaceDormantAfterHours: 168,
  }
  return {
    config: new Proxy(config, {
      get: (target, prop) => (prop in fixed ? fixed[prop] : Reflect.get(target, prop, target)),
    }),
  }
})
const ledger = vi.hoisted(() => ({ missing: new Set<string>() }))
vi.mock('@/lib/server/fleet/schema-floor', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/server/fleet/schema-floor')>()
  return {
    ...real,
    migrationAppliedIn: async (...args: Parameters<typeof real.migrationAppliedIn>) =>
      !ledger.missing.has(args[1]) && real.migrationAppliedIn(...args),
  }
})
const pools = vi.hoisted(() => [] as JobPool[])
vi.mock('../runner', async (importOriginal) => {
  const real = await importOriginal<typeof import('../runner')>()
  return {
    ...real,
    createJobPool: (...args: Parameters<typeof real.createJobPool>) => {
      const pool = real.createJobPool(...args)
      pools.push(pool)
      return pool
    },
  }
})
/** Runs before a spent report is cancelled, to hold one visit there. */
const beforeCancel = vi.hoisted(() => ({ run: null as null | (() => Promise<void>) }))
vi.mock('../job-queue', async (importOriginal) => {
  const real = await importOriginal<typeof import('../job-queue')>()
  return {
    ...real,
    cancelJob: async (...args: Parameters<typeof real.cancelJob>) => {
      await beforeCancel.run?.()
      return real.cancelJob(...args)
    },
  }
})
vi.mock('@/lib/server/workspaces/resolver', () => ({
  listServedWorkspaces: async () => ({
    workspaces: [{ ...workspace(), lastActiveAt: new Date(0) }],
    refused: [],
  }),
  readWorkspaceById: async () => ({ kind: 'ok', workspace: workspace() }),
}))
vi.mock('@/lib/server/workspaces/fleet', () => ({
  withWorkspaceScopeById: (_key: string, _origin: string, body: () => Promise<unknown>) =>
    runWithWorkspaceScope(
      createWorkspaceScope({
        workspace: workspace(),
        secrets: makeWorkspaceSecrets(KEY),
        db: testDb(),
        sql: testSql(),
        origin: 'test',
      }),
      body
    ),
}))
vi.mock('@/lib/server/events/event-dispatch-queue', () => ({
  convertRelayOwnedEvents: async () => ({ converted: 0, enqueued: 0 }),
}))
vi.mock('@/lib/server/control-plane/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/control-plane/client')>()),
  reportWorkspaceUsage: async ({ month }: { month: string }) => {
    await report.onReport?.()
    report.months.push(month)
  },
}))

import {
  makeWorkspaceDescriptor,
  makeWorkspaceSecrets,
} from '@/lib/server/__tests__/workspace-scope'
import { BATCHED_BACKFILLS } from '@/lib/server/backfills/registry'
import { __setBackfillsForTests } from '@/lib/server/backfills/batched'
import { __setDeferredIndexSpecsForTests } from '@/lib/server/backfills/deferred-indexes'
import {
  createScratchTable,
  flagCounts,
  sampleBackfill,
} from '@/lib/server/backfills/__tests__/harness'
import { previousUtcMonth, usageReportDedupeKey } from '@/lib/server/domains/billing/usage-report'
import {
  createWorkspaceScope,
  runWithWorkspaceScope,
} from '@/lib/server/workspaces/workspace-context'
import { withWorkspaceScopeById } from '@/lib/server/workspaces/fleet'
import { latestSlotAtOrBefore, parseCron, slotKey } from '../cron'
import { JOB_DEFINITIONS, TerminalJobError, __setJobDefinitionsForTests } from '../definitions'
import { enqueueJob, type ClaimedJob, type EnqueueJobInput } from '../job-queue'
import { UPKEEP_QUEUES, visitParkedWorkspace } from '../parked-visits'
import {
  createJobPool,
  isWaitingForTurn,
  runnerConfig,
  startClaimedJob,
  type JobPool,
} from '../runner'
import { getJobWorkerStatus, startJobWorker, stopJobWorker } from '../worker'

const MONTH = previousUtcMonth()
const MAIL = 'visit-mail'
const mailed: string[] = []

function workspace() {
  const descriptor = makeWorkspaceDescriptor(KEY)
  // Nothing listens there, so an index build, which opens a connection of its own, fails.
  return {
    ...descriptor,
    database: { ...descriptor.database, directUrl: 'postgres://127.0.0.1:1/x' },
  }
}

const MIGRATION = '0377_team_invite_sends'

/** A backfill over a scratch table of its own. `onStep` runs in each batch. */
async function oneBackfill(
  name: string,
  opts: { followUp?: false; onStep?: () => Promise<void> } = {}
) {
  const table = `parked_visit_${name}`
  await createScratchTable(table)
  await testSql().unsafe(`INSERT INTO ${table} (title) VALUES ('${name}-1')`)
  const entry = sampleBackfill(name, {
    requiresMigration: MIGRATION,
    table,
    followUp: opts.followUp,
    walk: { onStep: opts.onStep },
  })
  __setBackfillsForTests([entry])
  return entry
}

/** The upkeep jobs, each failing for good on its first error. */
function oneAttemptEach() {
  __setJobDefinitionsForTests(
    JOB_DEFINITIONS.filter((d) => UPKEEP_QUEUES.includes(d.name)).map((d) => ({
      ...d,
      maxAttempts: 1,
    }))
  )
}

const enqueueInWorkspace = (job: EnqueueJobInput) =>
  withWorkspaceScopeById(KEY, 'queue', () => enqueueJob(job))

const settleTime = () => new Promise((resolve) => setTimeout(resolve, 300))

const visit = (mayContinue = () => true) =>
  visitParkedWorkspace({ workspaceKey: KEY, month: MONTH, config: runnerConfig(), mayContinue })

const reportRow = async () =>
  (await rowsFor('usage-report')).find((r) => r.dedupe_key === usageReportDedupeKey(MONTH))

beforeAll(() => createOwnDatabase(own), OWN_DATABASE_TIMEOUT_MS)
afterAll(async () => {
  delete process.env.QUACKBACK_TENANCY
  await closeHarness()
  await dropOwnDatabase(own)
}, OWN_DATABASE_TIMEOUT_MS)

beforeEach(async () => {
  await testSql()`DELETE FROM job_queue`
  report.months.length = 0
  report.onReport = null
  mailed.length = 0
  beforeCancel.run = null
  ledger.missing.clear()
  pools.length = 0
  __setBackfillsForTests([])
  __setDeferredIndexSpecsForTests([])
  __setJobDefinitionsForTests([
    ...JOB_DEFINITIONS.filter((d) => UPKEEP_QUEUES.includes(d.name)),
    { name: MAIL, handler: async () => async (job) => void mailed.push(job.jobId) },
  ])
})

afterEach(async () => {
  await stopJobWorker()
  delete process.env.QUACKBACK_DISABLED_JOBS
  delete process.env.JOB_MAX_SCHEDULED_WORKSPACES
  __setBackfillsForTests(null)
  __setDeferredIndexSpecsForTests(null)
  __setJobDefinitionsForTests(null)
})

describe('a visit to a parked workspace', () => {
  it('runs the report and the upgrade work to the end, and leaves the workspace parked', async () => {
    const table = 'parked_visit_scratch'
    await createScratchTable(table)
    await testSql().unsafe(
      `INSERT INTO ${table} (title) SELECT 'visit-' || g FROM generate_series(1, 5) g`
    )
    __setBackfillsForTests([
      sampleBackfill('visit', {
        requiresMigration: '0377_team_invite_sends',
        table,
        followUp: false,
      }),
    ])

    await startJobWorker()
    await vi.waitFor(async () => {
      expect((await reportRow())?.status).toBe('succeeded')
      expect((await rowsFor('startup-backfill')).map((r) => r.status)).toEqual(['succeeded'])
      expect((await rowsFor('page-view-partitions')).map((r) => r.status)).toEqual(['succeeded'])
    })
    expect(report.months).toEqual([MONTH])
    expect(await flagCounts('visit', 'walked', table)).toEqual([1, 1, 1, 1, 1])

    // A loop started by a late signal would be here by now.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(getJobWorkerStatus()).toMatchObject({ workspaces: [], dormant: 1 })
  })

  it('lets a job that a handler enqueues wake the workspace and run', async () => {
    report.onReport = async () => void (await enqueueJob({ queue: MAIL }))
    await startJobWorker()
    await vi.waitFor(() => {
      expect(mailed).toHaveLength(1)
      expect(getJobWorkerStatus().workspaces.map((w) => w.workspaceKey)).toEqual([KEY])
    })
    expect(getJobWorkerStatus().dormant).toBe(0)
  })

  it('reports nothing twice: a second visit finds the month done', async () => {
    expect(await visit()).toEqual({ settled: true })
    expect(await visit()).toEqual({ settled: true })
    expect(report.months).toEqual([MONTH])
  })

  it('is not settled while the report waits for a retry, and is once a later visit runs it', async () => {
    report.onReport = () => Promise.reject(new Error('billing is away'))
    expect(await visit()).toEqual({ settled: false })
    expect(await reportRow()).toMatchObject({ status: 'pending', attempts: 1 })

    report.onReport = null
    await testSql()`UPDATE job_queue SET run_at = now() WHERE status = 'pending'`
    expect(await visit()).toEqual({ settled: true })
    expect(report.months).toEqual([MONTH])
  })

  it('queues a report that failed for good afresh', async () => {
    await visit()
    await testSql()`UPDATE job_queue SET status = 'failed' WHERE queue = 'usage-report'`
    expect(await visit()).toEqual({ settled: true })
    expect(await reportRow()).toMatchObject({ status: 'succeeded' })
    expect(report.months).toEqual([MONTH, MONTH])
  })

  it('does not replace a report that another worker replaced and sent meanwhile', async () => {
    await visit()
    await testSql()`UPDATE job_queue SET status = 'failed' WHERE queue = 'usage-report'`
    report.months.length = 0

    let arrived!: () => void
    const held = new Promise<void>((resolve) => (arrived = resolve))
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    beforeCancel.run = () => {
      beforeCancel.run = null
      arrived()
      return gate
    }
    const slow = visit()
    await held
    expect(await visit()).toEqual({ settled: true })
    release()
    expect(await slow).toEqual({ settled: true })
    expect(report.months).toEqual([MONTH])
  })

  it('sends a report that failed for good in an earlier month, in a worker that just started', async () => {
    const earlier = previousUtcMonth(new Date(`${MONTH}-01`))
    for (const month of [earlier, MONTH]) {
      const dedupeKey = usageReportDedupeKey(month)
      await enqueueInWorkspace({ queue: 'usage-report', dedupeKey, payload: { month } })
    }
    await testSql()`
      UPDATE job_queue
      SET status = CASE dedupe_key WHEN ${usageReportDedupeKey(MONTH)} THEN 'succeeded' ELSE 'failed' END
    `
    await startJobWorker()
    await vi.waitFor(() => expect(report.months).toEqual([earlier]))
    await stopJobWorker()
    expect(await visit()).toEqual({ settled: true })
    expect(report.months).toEqual([earlier])
  })

  it('is not settled while a report of an earlier month has failed', async () => {
    oneAttemptEach()
    await visit()
    const earlier = previousUtcMonth(new Date(`${MONTH}-01`))
    await enqueueInWorkspace({
      queue: 'usage-report',
      dedupeKey: usageReportDedupeKey(earlier),
      payload: { month: earlier },
    })
    await testSql()`UPDATE job_queue SET status = 'failed' WHERE status = 'pending'`
    report.onReport = () => Promise.reject(new TerminalJobError('refused'))
    expect(await visit()).toEqual({ settled: false })
  })

  it('keeps a failed report when its replacement is interrupted', async () => {
    await visit()
    const earlier = previousUtcMonth(new Date(`${MONTH}-01`))
    await enqueueInWorkspace({
      queue: 'usage-report',
      dedupeKey: usageReportDedupeKey(earlier),
      payload: { month: earlier },
    })
    await testSql()`UPDATE job_queue SET status = 'failed' WHERE queue = 'usage-report'`
    report.months.length = 0
    // The first report is replaced before the second one fails.
    beforeCancel.run = async () => {
      beforeCancel.run = () => Promise.reject(new Error('connection lost'))
    }
    expect(await visit()).toEqual({ settled: false })
    beforeCancel.run = null
    expect(report.months).toEqual([])
    expect((await rowsFor('usage-report')).map((r) => r.status)).toEqual(['failed', 'failed'])

    expect(await visit()).toEqual({ settled: true })
    expect([...report.months].sort()).toEqual([earlier, MONTH])
  })

  it('leaves an earlier month that has no row', async () => {
    const old = previousUtcMonth(new Date(`${previousUtcMonth(new Date(`${MONTH}-01`))}-01`))
    await enqueueInWorkspace({
      queue: 'usage-report',
      dedupeKey: usageReportDedupeKey(old),
      payload: { month: old },
    })
    await testSql()`UPDATE job_queue SET status = 'succeeded'`
    expect(await visit()).toEqual({ settled: true })
    expect(report.months).toEqual([MONTH])
  })

  it('queues no partition slot behind one that still waits', async () => {
    const queue = 'page-view-partitions'
    const cron = parseCron(JOB_DEFINITIONS.find((d) => d.name === queue)!.cron!)
    const slot = latestSlotAtOrBefore(cron, new Date(Date.now() - 48 * 3_600_000))!
    const dedupeKey = slotKey(queue, slot)
    await enqueueInWorkspace({ queue, dedupeKey, payload: { scheduledFor: slot.toISOString() } })
    await visit()
    expect((await rowsFor(queue)).map((r) => [r.dedupe_key, r.status])).toEqual([
      [dedupeKey, 'succeeded'],
    ])
  })

  it('runs no job of another queue, and is settled without it', async () => {
    await enqueueInWorkspace({ queue: MAIL })
    expect(await visit()).toEqual({ settled: true })
    expect(mailed).toEqual([])
    expect((await rowsFor(MAIL)).map((r) => r.status)).toEqual(['pending'])
  })

  it('leaves a report another worker runs, and reclaims it once that lease expires', async () => {
    await testSql()`
      INSERT INTO job_queue (job_id, queue, dedupe_key, workspace_key, payload, status, attempts,
                             max_attempts, lease_token, locked_until, locked_by)
      VALUES ('job_held', 'usage-report', ${usageReportDedupeKey(MONTH)}, ${KEY},
              ${JSON.stringify({ month: MONTH })}::text::jsonb, 'running', 1, 10, gen_random_uuid(),
              now() + interval '1 minute', 'a worker that died')
    `
    expect(await visit()).toEqual({ settled: false })
    expect(report.months).toEqual([])

    await expireLease('usage-report')
    expect(await visit()).toEqual({ settled: true })
    expect(report.months).toEqual([MONTH])
  })

  it('claims nothing more once the workspace has woken', async () => {
    let woken = false
    report.onReport = async () => {
      await enqueueJob({ queue: 'page-view-partitions', dedupeKey: 'late' })
      woken = true
    }
    await visit(() => !woken)
    const late = (await rowsFor('page-view-partitions')).find((r) => r.dedupe_key === 'late')
    expect(late?.status).toBe('pending')
  })

  it('parks a workspace with upkeep left pending when the worker starts', async () => {
    report.onReport = () => Promise.reject(new Error('billing is away'))
    await visit()
    await testSql()`UPDATE job_queue SET run_at = now() - interval '1 hour' WHERE status = 'pending'`

    await startJobWorker()
    expect(getJobWorkerStatus()).toMatchObject({ workspaces: [], dormant: 1 })
    await vi.waitFor(async () => expect((await reportRow())?.attempts).toBe(2))
    await settleTime()
    expect(getJobWorkerStatus()).toMatchObject({ workspaces: [], dormant: 1 })
  })

  it('leaves the follow-up of a backfill to a later visit, with the workspace parked', async () => {
    await oneBackfill('followed')
    await startJobWorker()
    await vi.waitFor(async () =>
      expect((await rowsFor('ticket-frt-reconcile')).map((r) => r.status)).toEqual(['pending'])
    )
    await settleTime()
    expect(getJobWorkerStatus()).toMatchObject({ workspaces: [], dormant: 1 })

    expect(await visit()).toEqual({ settled: false })
    await testSql()`UPDATE job_queue SET run_at = now() WHERE status = 'pending'`
    expect(await visit()).toEqual({ settled: true })
  })

  it('wakes the workspace for other work an upgrade job leaves pending', async () => {
    const entry = await oneBackfill('mailing', { followUp: false })
    __setBackfillsForTests([
      {
        ...entry,
        step: async (tx) => {
          const runAt = new Date(Date.now() + 60_000)
          await enqueueJob({ queue: MAIL, runAt, executor: tx })
        },
      },
    ])
    await startJobWorker()
    await vi.waitFor(() =>
      expect(getJobWorkerStatus().workspaces.map((w) => w.workspaceKey)).toEqual([KEY])
    )
  })

  it('is not settled while a backfill waits for its migration', async () => {
    await oneBackfill('migrating', { followUp: false })
    ledger.missing.add(MIGRATION)
    expect(await visit()).toEqual({ settled: false })
    expect(await rowsFor('startup-backfill')).toEqual([])
    ledger.missing.clear()
    expect(await visit()).toEqual({ settled: true })
  })

  it('is not settled by a backfill that failed for good, unless backfills are paused', async () => {
    oneAttemptEach()
    await oneBackfill('failing', {
      followUp: false,
      onStep: () => Promise.reject(new Error('the step failed')),
    })
    expect(await visit()).toEqual({ settled: false })
    expect((await rowsFor('startup-backfill')).map((r) => r.status)).toEqual(['failed'])
    process.env.QUACKBACK_DISABLED_JOBS = 'startup-backfill'
    expect(await visit()).toEqual({ settled: true })
  })

  it('asks about walks and follow-ups apart, so pausing one does not hide the other', async () => {
    await oneBackfill('apart')
    ledger.missing.add(MIGRATION)
    process.env.QUACKBACK_DISABLED_JOBS = 'ticket-frt-reconcile'
    expect(await visit()).toEqual({ settled: false })
    // With the walk paused and not done, the follow-up has nothing to run.
    process.env.QUACKBACK_DISABLED_JOBS = 'startup-backfill'
    expect(await visit()).toEqual({ settled: true })

    ledger.missing.clear()
    process.env.QUACKBACK_DISABLED_JOBS = 'ticket-frt-reconcile'
    expect(await visit()).toEqual({ settled: true })
    await testSql()`DELETE FROM job_queue WHERE queue = 'ticket-frt-reconcile'`
    ledger.missing.add(MIGRATION)
    process.env.QUACKBACK_DISABLED_JOBS = 'startup-backfill'
    expect(await visit()).toEqual({ settled: false })
  })

  it('is not settled by an index build that failed for good, unless builds are paused', async () => {
    oneAttemptEach()
    __setDeferredIndexSpecsForTests([
      {
        name: 'parked_visit_idx',
        concurrent: true,
        ddl: 'CREATE INDEX CONCURRENTLY parked_visit_idx ON posts (id)',
      },
    ])
    expect(await visit()).toEqual({ settled: false })
    expect((await rowsFor('deferred-index-build')).map((r) => r.status)).toEqual(['failed'])
    process.env.QUACKBACK_DISABLED_JOBS = 'deferred-index-build'
    expect(await visit()).toEqual({ settled: true })
  })

  describe('with every turn for scheduled work taken', () => {
    /** Another workspace's job, holding the only turn until it is released. */
    function takeTheTurn(): () => void {
      process.env.JOB_MAX_SCHEDULED_WORKSPACES = '1'
      let release!: () => void
      startClaimedJob({
        pool: createJobPool(),
        job: { queue: 'usage-report', jobId: 'job_elsewhere' } as ClaimedJob,
        run: () => new Promise((resolve) => (release = () => resolve('succeeded'))),
      })
      pools.length = 0
      return () => release()
    }

    it('waits for a turn and then runs the upkeep', async () => {
      const release = takeTheTurn()
      let done = false
      const visiting = visit().finally(() => (done = true))
      await settleTime()
      expect(done).toBe(false)
      expect(report.months).toEqual([])
      release()
      expect(await visiting).toEqual({ settled: true })
      expect(report.months).toEqual([MONTH])
    })

    it('stops waiting, and leaves the line, when it may not continue', async () => {
      const release = takeTheTurn()
      let may = true
      const visiting = visit(() => may)
      await vi.waitFor(() => expect(pools.some(isWaitingForTurn)).toBe(true))
      may = false
      expect(await visiting).toEqual({ settled: false })
      expect(pools.some(isWaitingForTurn)).toBe(false)
      release()
    })
  })
})

it('a visit keeps up the follow-up queue of every backfill', () => {
  const queues = BATCHED_BACKFILLS.flatMap((b) => (b.followUp ? [b.followUp.queue] : []))
  expect(queues.length).toBeGreaterThan(0)
  expect(UPKEEP_QUEUES).toEqual(expect.arrayContaining(queues))
})
