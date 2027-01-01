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
import { JOB_DEFINITIONS, __setJobDefinitionsForTests } from '../definitions'
import { enqueueJob } from '../job-queue'
import { UPKEEP_QUEUES, visitParkedWorkspace } from '../parked-visits'
import { runnerConfig } from '../runner'
import { getJobWorkerStatus, startJobWorker, stopJobWorker } from '../worker'

const MONTH = previousUtcMonth()
const MAIL = 'visit-mail'
const mailed: string[] = []

function workspace() {
  return makeWorkspaceDescriptor(KEY)
}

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
  __setBackfillsForTests([])
  __setDeferredIndexSpecsForTests([])
  __setJobDefinitionsForTests([
    ...JOB_DEFINITIONS.filter((d) => UPKEEP_QUEUES.includes(d.name)),
    { name: MAIL, handler: async () => async (job) => void mailed.push(job.jobId) },
  ])
})

afterEach(async () => {
  await stopJobWorker()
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
      await enqueueJob({ queue: MAIL })
      woken = true
    }
    await visit(() => !woken)
    expect(mailed).toEqual([])
    expect((await rowsFor(MAIL)).map((r) => r.status)).toEqual(['pending'])
  })
})
