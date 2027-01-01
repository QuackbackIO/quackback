import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeWorkspaceDescriptor, withWorkspace } from '@/lib/server/__tests__/workspace-scope'
import { hasStandingWork, isMarkedDormant } from '@/lib/server/workspaces/activity'
import { cleanupQueues, closeHarness, rowsFor, uniqueQueue } from './harness'
import { __setJobDefinitionsForTests } from '../definitions'
import * as jobs from '../job-queue'
import {
  awaitPool,
  closeJobPool,
  createJobPool,
  dispatchPass,
  runJob,
  runnerConfig,
  startJobsById,
} from '../runner'
import { getJobWorkerStatus, startJobWorker, stopJobWorker, wakeWorkspace } from '../worker'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('./harness')).testDb(),
}))
vi.mock('@/lib/server/config', () => ({
  config: { isPooledTenancy: true, workspaceDormantAfterHours: 168 },
}))
vi.mock('@/lib/server/workspaces/resolver', () => ({
  readWorkspaceById: async (key: string) => ({
    kind: 'ok',
    workspace: makeWorkspaceDescriptor(key),
  }),
  listServedWorkspaces: async () => ({
    workspaces: served.map((key) => ({
      ...makeWorkspaceDescriptor(key),
      lastActiveAt: idle ? new Date(0) : new Date(),
    })),
    refused: [],
  }),
}))
vi.mock('@/lib/server/workspaces/fleet', () => ({
  withWorkspaceScopeById: (key: string, _origin: string, body: () => Promise<unknown>) =>
    withWorkspace(key, body),
}))
// Keep the worker on this test's queues. Maintenance and conversion span the whole database.
vi.mock('../runner', async (original) => ({
  ...(await original<typeof import('../runner')>()),
  runMaintenanceTick: async () => ({ requeued: 0, terminated: 0, pruned: 0 }),
}))
vi.mock('@/lib/server/events/event-dispatch-queue', () => ({
  convertRelayOwnedEvents: async () => ({ converted: 0, enqueued: 0 }),
}))

let idle: boolean
let served: string[]
const queue = uniqueQueue('drain')
const enqueue = () => jobs.enqueueJob({ queue, maxAttempts: 1 })

beforeEach(() => {
  idle = false
  served = ['ws_first']
  __setJobDefinitionsForTests([
    { name: queue, concurrency: 3, handler: async () => async () => {} },
  ])
})

afterEach(async () => {
  await stopJobWorker()
  vi.useRealTimers()
  vi.restoreAllMocks()
  __setJobDefinitionsForTests(null)
  await cleanupQueues([queue])
})
afterAll(closeHarness)

it('drains a single-attempt claim whose result arrives during shutdown', async () => {
  await withWorkspace('ws_first', enqueue)
  const release = Promise.withResolvers<void>()
  const claim = jobs.claimJobs
  vi.spyOn(jobs, 'claimJobs').mockImplementationOnce(async (input) => {
    const rows = await claim(input)
    await release.promise
    return rows
  })
  await startJobWorker()
  try {
    await vi.waitFor(async () =>
      expect(await rowsFor(queue)).toMatchObject([{ status: 'running' }])
    )
    const stopping = stopJobWorker().then(() => rowsFor(queue))
    // Let shutdown reach the drain while the database result is outstanding.
    await rowsFor(queue)
    release.resolve()
    expect(await stopping).toMatchObject([{ status: 'succeeded', attempts: 1 }])
  } finally {
    release.resolve()
    await vi.waitFor(async () =>
      expect(await rowsFor(queue)).toMatchObject([{ status: 'succeeded' }])
    )
  }
})

it('leaves a peeked job and a waiting poll unspent when the pool closes', async () => {
  const first = await enqueue()
  await enqueue()
  const pool = createJobPool()
  const opts = { pool, config: runnerConfig(), run: runJob }
  const peek = jobs.peekRunnableJob
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  vi.spyOn(jobs, 'peekRunnableJob').mockImplementationOnce(async (id) => {
    const row = await peek(id)
    entered.resolve()
    await release.promise
    return row
  })
  const wake = startJobsById({ ...opts, jobIds: [first.jobId] })
  await entered.promise
  const poll = dispatchPass(opts)
  closeJobPool(pool)
  try {
    const drained = await Promise.race([
      awaitPool(pool).then(() => true),
      new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
    ])
    expect(drained).toBe(true)
  } finally {
    release.resolve()
    await Promise.all([wake, poll])
  }
  expect(await rowsFor(queue)).toMatchObject([
    { status: 'pending', attempts: 0 },
    { status: 'pending', attempts: 0 },
  ])
})

it('finishes the current claim by id without spending the rest of the batch', async () => {
  const first = await enqueue()
  const second = await enqueue()
  const pool = createJobPool()
  const claim = jobs.claimById
  vi.spyOn(jobs, 'claimById').mockImplementationOnce(async (...args) => {
    const row = await claim(...args)
    closeJobPool(pool)
    return row
  })
  await startJobsById({
    pool,
    config: runnerConfig(),
    run: runJob,
    jobIds: [first.jobId, second.jobId],
  })
  await awaitPool(pool)
  expect(await rowsFor(queue)).toMatchObject([
    { status: 'succeeded', attempts: 1 },
    { status: 'pending', attempts: 0 },
  ])
})

it('refreshes past a removed workspace but waits for its job at shutdown', async () => {
  const release = Promise.withResolvers<void>()
  __setJobDefinitionsForTests([{ name: queue, handler: async () => () => release.promise }])
  await withWorkspace('ws_first', enqueue)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await startJobWorker()
  let stopped = false
  try {
    await vi.waitFor(() => expect(getJobWorkerStatus().workspaces[0]?.inFlight).toBe(1))
    served = []
    await vi.advanceTimersByTimeAsync(60_000)
    served = ['ws_next']
    await vi.advanceTimersByTimeAsync(60_000)
    const keys = getJobWorkerStatus().workspaces.map((w) => w.workspaceKey)
    const stopping = stopJobWorker().then(() => {
      stopped = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect.soft(keys).toContain('ws_next')
    expect(stopped).toBe(false)
    release.resolve()
    await stopping
    expect(await rowsFor(queue)).toMatchObject([{ status: 'succeeded', attempts: 1 }])
  } finally {
    release.resolve()
    await vi.waitFor(async () =>
      expect(await rowsFor(queue)).toMatchObject([{ status: 'succeeded' }])
    )
  }
})

it.each(['poll', 'by id'])('leaves a late %s result for the reaper', async (path) => {
  let runs = 0
  __setJobDefinitionsForTests([
    {
      name: queue,
      leaseMs: 10,
      handler: async () => async () => {
        runs++
      },
    },
  ])
  const { jobId } = await jobs.enqueueJob({ queue, maxAttempts: 2 })
  const pool = createJobPool()
  const opts = { pool, config: runnerConfig(), run: runJob }
  const delay = async <T>(result: Promise<T>) => {
    const rows = await result
    await new Promise((resolve) => setTimeout(resolve, 30))
    return rows
  }
  if (path === 'poll') {
    const claim = jobs.claimJobs
    vi.spyOn(jobs, 'claimJobs').mockImplementationOnce((input) => delay(claim(input)))
    await dispatchPass(opts)
  } else {
    const claim = jobs.claimById
    vi.spyOn(jobs, 'claimById').mockImplementationOnce((...args) => delay(claim(...args)))
    await startJobsById({ ...opts, jobIds: [jobId] })
  }
  await awaitPool(pool)
  expect.soft(runs).toBe(0)
  expect(await rowsFor(queue)).toMatchObject([{ status: 'running', attempts: 1 }])
})

it('keeps a workspace awake while its poll claim is returning', async () => {
  const release = Promise.withResolvers<void>()
  const claim = jobs.claimJobs
  vi.spyOn(jobs, 'claimJobs').mockImplementationOnce(async (input) => {
    const rows = await claim(input)
    await release.promise
    return rows
  })
  // Only this queue belongs to the workspace in the shared database.
  vi.spyOn(jobs, 'earliestPendingJobAt').mockImplementation(
    async () => (await rowsFor(queue)).find((row) => row.status === 'pending')?.run_at ?? null
  )
  __setJobDefinitionsForTests([
    {
      name: queue,
      retryBackoffMs: 0,
      handler: async () => async (job) => {
        if (job.attempts === 1) throw new Error('try again')
      },
    },
  ])
  await withWorkspace('ws_first', () => jobs.enqueueJob({ queue, maxAttempts: 2 }))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await startJobWorker()
  try {
    await vi.waitFor(async () =>
      expect(await rowsFor(queue)).toMatchObject([{ status: 'running' }])
    )
    idle = true
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.waitFor(() =>
      expect(hasStandingWork('ws_first') || isMarkedDormant('ws_first')).toBe(true)
    )
    expect(isMarkedDormant('ws_first')).toBe(false)
    release.resolve()
    await vi.waitFor(async () =>
      expect(await rowsFor(queue)).toMatchObject([{ status: 'succeeded', attempts: 2 }])
    )
  } finally {
    release.resolve()
  }
})

it.each(['refresh', 'job-wake'])(
  'keeps the queue serial across two removals and a %s',
  async (path) => {
    const release = Promise.withResolvers<void>()
    __setJobDefinitionsForTests([
      { name: queue, concurrency: 1, handler: async () => () => release.promise },
    ])
    await withWorkspace('ws_first', enqueue)
    const second = await withWorkspace('ws_first', enqueue)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await startJobWorker()
    try {
      await vi.waitFor(() => expect(getJobWorkerStatus().workspaces[0]?.inFlight).toBe(1))
      let wake: Promise<void> | undefined
      for (let i = 0; i < 2; i++) {
        served = []
        await vi.advanceTimersByTimeAsync(60_000)
        served = ['ws_first']
        if (i === 1 && path === 'job-wake') wake = wakeWorkspace('ws_first', [second.jobId])
        else await vi.advanceTimersByTimeAsync(60_000)
        await vi.waitFor(() =>
          expect(getJobWorkerStatus().workspaces[0]?.passes).toBeGreaterThan(0)
        )
        expect(await rowsFor(queue)).toMatchObject([{ status: 'running' }, { status: 'pending' }])
      }
      release.resolve()
      await wake
      await vi.waitFor(async () =>
        expect(await rowsFor(queue)).toMatchObject([
          { status: 'succeeded' },
          { status: 'succeeded' },
        ])
      )
    } finally {
      release.resolve()
    }
  }
)
