/**
 * The job worker starts one always-on poll loop per workspace and does not
 * detach it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ParkedVisit } from '../parked-visits'

const POLL_MS = 50
const REAP_MS = POLL_MS * 4
const PRUNE_MS = REAP_MS * 10
const WORKSPACE_KEY = 'job_loop_ws'

const workspace = {
  workspaceKey: WORKSPACE_KEY,
  revision: 1,
  database: {
    directUrl: `postgres://direct/${WORKSPACE_KEY}`,
    pooledUrl: `postgres://pooled/${WORKSPACE_KEY}`,
  },
}

interface ClaimPlan {
  claimed: number
  /**
   * Distinct database clusters the registry's active rows name. Unset: one,
   * `fleet-a`. With two, a second workspace on `fleet-b` is listed too.
   */
  clusters?: number
  /** Leave the main workspace out of the listing, as if it had left the fleet. */
  gone?: boolean
  /** `prune` flag of every `runMaintenanceTick` call, in order, when provided. */
  maintenance?: boolean[]
  dispatchCalls?: number
  startByIdCalls?: number
  /** Options of every `createScheduleState` call, in order, when provided. */
  scheduleStates?: unknown[]
  pollMs?: number
  reapMs?: number
  /** Schedule slots fall on multiples of this, as a cron's do. Unset: no slots. */
  slotEveryMs?: number
  /** Schedule ticks so far, and whether each one throws. */
  ticks?: number
  tickThrows?: boolean
  /** A pending job not yet due runs at this instant (ms). */
  pendingAt?: number
  /** Times the loop asked when the next delayed job is due. */
  lookAheads?: number
  /** `Date.now()` at every dispatch pass, when provided. */
  passTimes?: number[]
  scopeError?: Error
  /** Delays applied to successive workspace scope entries. */
  scopeDelaysMs?: number[]
  /** Run as a single-workspace install (no registry, no workspace scopes). */
  single?: boolean
  /** Called inside every schedule tick, in the context the pass runs in. */
  onTick?: () => Promise<void>
  /** Jobs each dispatch pass hands to the loop's runner. */
  jobsPerPass?: number
  /** Called inside every job the loop runs, in the context the job runs in. */
  onJob?: (jobId: string) => Promise<void>
  /** The pools the loops made, each with the call it gets when a turn frees up. */
  pools?: Array<{ onTurn?: () => void; closed?: boolean }>
}

interface DormancyPlan {
  /** What `listActiveWorkspaces` returns; mutable so a refresh can see change. */
  workspaces: Array<typeof workspace & { lastActiveAt?: Date | null }>
  /** What the standing-work probe finds in the workspace database. */
  pendingJobAt: Date | null
  deadlineAt: Date | null
  /** A pending row in a queue the visits own, which only the full probe sees. */
  pendingUpkeepAt?: Date
  /** Answers the deadline question instead of `deadlineAt`, when provided. */
  onDeadline?: () => Promise<Date | null>
  /** Every workspace asked for its deadline, in order, when provided. */
  asked?: Array<{ workspaceKey: string; at: number }>
  /** Every visit made, when provided, and what each one does. */
  visits?: Array<{ workspaceKey: string; month: string; at: number }>
  onVisit?: (visit: ParkedVisit) => Promise<{ settled: boolean }>
}

async function bootJobWorker(
  plan: ClaimPlan,
  dormancy?: DormancyPlan,
  opts?: { hangStop?: Promise<void> }
) {
  vi.resetModules()
  const savedPoll = process.env.JOB_POLL_INTERVAL_MS
  process.env.JOB_POLL_INTERVAL_MS = String(POLL_MS)

  vi.doMock('@/lib/server/process-role', () => ({ shouldRunWorkers: () => true }))
  vi.doMock('@/lib/server/config', () => ({
    config: {
      isPooledTenancy: !plan.single,
      databaseUrl: 'postgres://direct/single',
      workspaceDormantAfterHours: 168,
    },
  }))
  vi.doMock('@/lib/server/workspaces/registry', () => ({
    listActiveWorkspaces: async (_sql?: unknown, fleet?: string | null) => {
      const rows = dormancy
        ? dormancy.workspaces
        : [
            ...(plan.gone ? [] : [{ ...workspace, physical: { clusterId: 'fleet-a' } }]),
            ...((plan.clusters ?? 1) > 1
              ? [{ ...workspace, workspaceKey: 'ws_other', physical: { clusterId: 'fleet-b' } }]
              : []),
          ]
      return {
        workspaces: fleet
          ? rows.filter(
              (r) => (r as { physical?: { clusterId?: string } }).physical?.clusterId === fleet
            )
          : rows,
        refused: [],
      }
    },
    resolveWorkspaceById: async (id: string, _sql?: unknown, fleet?: string | null) => {
      const clusterId = id === 'ws_other' ? 'fleet-b' : 'fleet-a'
      if (fleet && fleet !== clusterId) {
        return { kind: 'other_fleet', workspaceKey: id, hostname: '' }
      }
      return { kind: 'ok', workspace: { ...workspace, workspaceKey: id, physical: { clusterId } } }
    },
    clustersOf: (ws: Array<{ physical?: { clusterId?: string | null } }>) =>
      new Set(ws.map((w) => w.physical?.clusterId).filter((c) => c)).size,
    getControlSql: () => ({}),
  }))
  vi.doMock('../deadlines', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../deadlines')>()),
    earliestWorkspaceDeadline: async () => {
      if (dormancy?.asked) {
        const { getLogContext } = await import('@/lib/server/log-context')
        const scope = getLogContext() as { scope_workspace?: string } | undefined
        dormancy.asked.push({ workspaceKey: scope?.scope_workspace ?? '', at: Date.now() })
      }
      if (dormancy?.onDeadline) return dormancy.onDeadline()
      return dormancy?.deadlineAt ?? null
    },
  }))
  vi.doMock('../job-queue', () => ({
    earliestPendingJobAt: async (exceptQueues: readonly string[] = []) =>
      dormancy?.pendingJobAt ??
      (exceptQueues.includes('usage-report') ? null : dormancy?.pendingUpkeepAt) ??
      null,
    nextPendingJobAt: async () => {
      plan.lookAheads = (plan.lookAheads ?? 0) + 1
      // Mirrors the query: only a job not yet due.
      return plan.pendingAt !== undefined && plan.pendingAt > Date.now()
        ? new Date(plan.pendingAt)
        : null
    },
    isMissingJobQueue: () => false,
  }))
  vi.doMock('../parked-visits', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../parked-visits')>()),
    visitParkedWorkspace: async (visit: ParkedVisit) => {
      const { workspaceKey, month } = visit
      dormancy?.visits?.push({ workspaceKey, month, at: Date.now() })
      return (await dormancy?.onVisit?.(visit)) ?? { settled: true }
    },
  }))
  vi.doMock('@/lib/server/workspaces/fleet', () => ({
    withWorkspaceScopeById: async (id: string, _origin: string, body: () => Promise<unknown>) => {
      if (plan.scopeError) throw plan.scopeError
      const delay = plan.scopeDelaysMs?.shift()
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      // As the real scope does: a child of the active context that copies its
      // fields (a request memo included) forward and carries the workspace.
      const { getLogContext, runWithLogContext } = await import('@/lib/server/log-context')
      const parent = getLogContext()
      return runWithLogContext(
        { ...(parent ?? { request_id: 'scope' }), scope_workspace: id },
        body
      )
    },
  }))
  vi.doMock('@/lib/server/events/event-dispatch-queue', () => ({
    convertRelayOwnedEvents: async () => ({ converted: 0, enqueued: 0 }),
  }))
  vi.doMock('../runner', () => ({
    primeJobHandlers: async () => {},
    resetJobHandlers: () => {},
    runnerConfig: () => ({
      pollIntervalMs: plan.pollMs ?? POLL_MS,
      batchSize: 5,
      reapIntervalMs: plan.reapMs ?? REAP_MS,
      pruneIntervalMs: PRUNE_MS,
      retentionMs: 7 * 24 * 60 * 60 * 1000,
      maxConcurrency: 4,
    }),
    createJobPool: (poolOpts: { onTurn?: () => void } = {}) => {
      const pool = { ...poolOpts }
      plan.pools?.push(pool)
      return pool
    },
    closeJobPool: (pool: { closed?: boolean }) => {
      pool.closed = true
    },
    poolSize: () => 0,
    createScheduleState: (opts?: unknown) => {
      plan.scheduleStates?.push(opts)
      return {}
    },
    runScheduleTick: async () => {
      plan.ticks = (plan.ticks ?? 0) + 1
      await plan.onTick?.()
      if (plan.tickThrows) throw new Error('schedule tick failed')
      const every = plan.slotEveryMs
      const nextSlotAt = every ? new Date((Math.floor(Date.now() / every) + 1) * every) : null
      return { enqueued: 0, attempted: 0, nextSlotAt }
    },
    runMaintenanceTick: async (_config: unknown, opts: { prune?: boolean } = {}) => {
      plan.maintenance?.push(opts.prune !== false)
      return { requeued: 0, terminated: 0, pruned: 0 }
    },
    dispatchPass: async (opts: { run: (job: { jobId: string }) => Promise<string> }) => {
      plan.dispatchCalls = (plan.dispatchCalls ?? 0) + 1
      plan.passTimes?.push(Date.now())
      for (let i = 0; i < (plan.jobsPerPass ?? 0); i++) {
        await opts.run({ jobId: `job_${plan.dispatchCalls}_${i}` })
      }
      return { claimed: plan.claimed, saturated: true }
    },
    startJobsById: async (opts: {
      jobIds: readonly string[]
      run: (job: { jobId: string }) => Promise<string>
    }) => {
      plan.startByIdCalls = (plan.startByIdCalls ?? 0) + 1
      if (!plan.onJob) return 0
      for (const jobId of opts.jobIds) await opts.run({ jobId })
      return opts.jobIds.length
    },
    runJob: async (job: { jobId: string }) => {
      await plan.onJob?.(job.jobId)
      return 'succeeded'
    },
    awaitPool: async () => {
      if (opts?.hangStop) await opts.hangStop
    },
  }))

  const mod = await import('../worker')
  await mod.startJobWorker()
  await vi.advanceTimersByTimeAsync(0)

  return {
    status: () => {
      const row = mod.getJobWorkerStatus().workspaces.find((t) => t.workspaceKey === WORKSPACE_KEY)
      if (!row) throw new Error('job loop missing from status')
      return row
    },
    loops: () =>
      mod
        .getJobWorkerStatus()
        .workspaces.map((t) => t.workspaceKey)
        .sort(),
    dormant: () => mod.getJobWorkerStatus().dormant,
    /** Advance past the registry refresh so the loop set is reconciled once. */
    refresh: async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    },
    wake: async (workspaceKey: string, jobIds: string[] = []) => {
      await mod.handleJobWake({ workspaceKey, jobIds })
    },
    stop: async () => {
      await mod.stopJobWorker()
      vi.resetModules()
      if (savedPoll === undefined) delete process.env.JOB_POLL_INTERVAL_MS
      else process.env.JOB_POLL_INTERVAL_MS = savedPoll
    },
  }
}

let handle: Awaited<ReturnType<typeof bootJobWorker>> | null = null

afterEach(async () => {
  if (handle) {
    await handle.stop()
    handle = null
  }
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('omits bound values from the quarantined workspace detail', async () => {
  vi.useFakeTimers()
  handle = await bootJobWorker({
    claimed: 0,
    scopeError: new Error('Failed query: select $1\nparams: private-9fb4'),
  })
  const { listQuarantinedWorkspaces } = await import('@/lib/server/workspaces/quarantine')
  expect(listQuarantinedWorkspaces()[0].detail).toBe('Failed query: select $1')
})

/**
 * A job or a schedule tick reads workspace settings through the request memo.
 * The worker runs for the life of the process, so a memo bag that outlived one
 * pass or one job would answer every later read with the value from boot: a
 * setting switched on afterwards would never reach a job.
 */
describe('each pass and each job reads afresh', () => {
  async function counterRead() {
    let reads = 0
    const { memoizePerRequest } = await import('@/lib/server/request-memo')
    return () => memoizePerRequest('settings', async () => ++reads)
  }

  it('a single-workspace install reads afresh on every schedule tick', async () => {
    vi.useFakeTimers()
    const seen: number[] = []
    const plan: ClaimPlan = { claimed: 0, single: true, slotEveryMs: POLL_MS }
    handle = await bootJobWorker(plan)
    const read = await counterRead()
    plan.onTick = async () => {
      seen.push(await read())
    }
    await vi.advanceTimersByTimeAsync(POLL_MS * 4)
    expect(seen.length).toBeGreaterThanOrEqual(2)
    expect(new Set(seen).size).toBe(seen.length)
  })

  it('a single-workspace install reads afresh in every job, and once within one', async () => {
    vi.useFakeTimers()
    const perJob: Array<[number, number]> = []
    const plan: ClaimPlan = { claimed: 0, single: true }
    handle = await bootJobWorker(plan)
    const read = await counterRead()
    plan.jobsPerPass = 2
    plan.onJob = async () => {
      perJob.push([await read(), await read()])
    }
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(perJob.length).toBeGreaterThanOrEqual(4)
    // Within a job the memo still dedupes; across jobs nothing carries over.
    for (const [first, second] of perJob) expect(second).toBe(first)
    const firsts = perJob.map(([first]) => first)
    expect(new Set(firsts).size).toBe(firsts.length)
  })

  it('a job started from a committing request does not read that request’s memo', async () => {
    vi.useFakeTimers()
    const jobReads: unknown[] = []
    const plan: ClaimPlan = { claimed: 0, single: true }
    handle = await bootJobWorker(plan)
    const { runWithLogContext } = await import('@/lib/server/log-context')
    const { memoizePerRequest } = await import('@/lib/server/request-memo')
    plan.onJob = async () => {
      jobReads.push(await memoizePerRequest('settings', async () => 'read by the job'))
    }
    await runWithLogContext({ request_id: 'committing-request' }, async () => {
      await memoizePerRequest('settings', async () => 'read by the request')
      await handle!.wake('__single__', ['job_01h00000000000000000000000'])
    })
    expect(jobReads).toEqual(['read by the job'])
  })

  it('a pooled job keeps its workspace scope but not the memo of the pass that claimed it', async () => {
    vi.useFakeTimers()
    const tickReads: number[] = []
    const jobReads: number[] = []
    const jobScopes: unknown[] = []
    const plan: ClaimPlan = { claimed: 0, slotEveryMs: POLL_MS }
    handle = await bootJobWorker(plan)
    const read = await counterRead()
    const { getLogContext } = await import('@/lib/server/log-context')
    plan.onTick = async () => {
      tickReads.push(await read())
    }
    plan.jobsPerPass = 1
    plan.onJob = async () => {
      jobReads.push(await read())
      jobScopes.push(getLogContext()?.scope_workspace)
    }
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(jobReads.length).toBeGreaterThanOrEqual(2)
    expect(new Set([...tickReads, ...jobReads]).size).toBe(tickReads.length + jobReads.length)
    expect(new Set(jobScopes)).toEqual(new Set([WORKSPACE_KEY]))
  })
})

describe('pooled job worker', () => {
  it('starts no loops without a fleet id when the registry spans more than one cluster', async () => {
    // It would iterate every fleet's rows and run jobs on databases another
    // fleet serves.
    vi.useFakeTimers()
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    vi.stubEnv('QUACKBACK_FLEET_ID', '')
    try {
      handle = await bootJobWorker({ claimed: 0, clusters: 2 })
      expect(handle.loops()).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('starts no loop from a job wake without a fleet id while the registry spans two clusters', async () => {
    vi.useFakeTimers()
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    vi.stubEnv('QUACKBACK_FLEET_ID', '')
    try {
      handle = await bootJobWorker({ claimed: 0, clusters: 2 })
      expect(handle.loops()).toEqual([])
      await handle.wake('ws_other')
      await handle.wake(WORKSPACE_KEY)
      expect(handle.loops()).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('starts a loop from a job wake only for its own fleet', async () => {
    vi.useFakeTimers()
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    vi.stubEnv('QUACKBACK_FLEET_ID', 'fleet-a')
    try {
      handle = await bootJobWorker({ claimed: 0, clusters: 2, gone: true })
      expect(handle.loops()).toEqual([])
      await handle.wake('ws_other')
      expect(handle.loops()).toEqual([])
      await handle.wake(WORKSPACE_KEY)
      expect(handle.loops()).toEqual([WORKSPACE_KEY])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('stops every loop at the next refresh once a second cluster appears, with no fleet id', async () => {
    vi.useFakeTimers()
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    vi.stubEnv('QUACKBACK_FLEET_ID', '')
    try {
      const plan: ClaimPlan = { claimed: 0 }
      handle = await bootJobWorker(plan)
      expect(handle.loops()).toEqual([WORKSPACE_KEY])
      plan.clusters = 2
      await handle.refresh()
      expect(handle.loops()).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('stops a loop at the next refresh once its workspace leaves this fleet', async () => {
    vi.useFakeTimers()
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    vi.stubEnv('QUACKBACK_FLEET_ID', 'fleet-a')
    try {
      const plan: ClaimPlan = { claimed: 0 }
      handle = await bootJobWorker(plan)
      expect(handle.loops()).toEqual([WORKSPACE_KEY])
      plan.gone = true
      await handle.refresh()
      expect(handle.loops()).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('starts loops with a fleet id even when the registry spans several clusters', async () => {
    vi.useFakeTimers()
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    vi.stubEnv('QUACKBACK_FLEET_ID', 'fleet-a')
    try {
      handle = await bootJobWorker({ claimed: 0, clusters: 2 })
      expect(handle.loops()).toEqual([WORKSPACE_KEY])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('starts a loop per workspace and keeps polling', async () => {
    vi.useFakeTimers()
    const plan = { claimed: 0 }
    handle = await bootJobWorker(plan)
    expect(handle.status().passes).toBeGreaterThanOrEqual(1)

    const before = handle.status().passes
    plan.claimed = 2
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(handle.status().passes).toBeGreaterThan(before)
    expect(handle.status().claimed).toBeGreaterThanOrEqual(2)
  })

  it("spreads each workspace's schedule by its own key", async () => {
    // Every loop evaluates the same crons. Keyed by workspace, each loop runs a
    // slot at its own offset instead of the whole fleet starting it at once.
    vi.useFakeTimers()
    const plan: ClaimPlan = { claimed: 0, scheduleStates: [] }
    handle = await bootJobWorker(plan)
    expect(plan.scheduleStates).toEqual([{ spreadKey: WORKSPACE_KEY }])
  })

  it('reaps leases on the reap clock and prunes only on the slower prune clock', async () => {
    // Retention is measured in days; pruning on every reap tick scans every
    // workspace's terminal rows for nothing. Only the first tick of each prune
    // window carries the flag.
    vi.useFakeTimers()
    const plan: ClaimPlan = { claimed: 0, maintenance: [] }
    handle = await bootJobWorker(plan)
    expect(plan.maintenance).toEqual([true])

    await vi.advanceTimersByTimeAsync(PRUNE_MS - REAP_MS)
    const withinWindow = plan.maintenance!.slice(1)
    expect(withinWindow.length).toBeGreaterThanOrEqual(2)
    expect(withinWindow.every((prune) => prune === false)).toBe(true)

    await vi.advanceTimersByTimeAsync(REAP_MS * 2)
    expect(plan.maintenance!.filter(Boolean)).toHaveLength(2)
  })

  describe('an idle loop', () => {
    // Every wake is a connection to the workspace's database, and on a pooled
    // fleet one the pooler has closed is a new server process. An idle loop
    // should wake when it has something to do, not on a timer of its own as well.
    const T0 = new Date('2026-01-05T12:00:00.000Z').getTime()

    function idleAt(time: number) {
      vi.useFakeTimers()
      vi.setSystemTime(time)
    }

    it('wakes at its next schedule slot, not at the poll after it', async () => {
      idleAt(T0)
      const plan: ClaimPlan = { claimed: 0, pollMs: 60_000, slotEveryMs: 10_000, passTimes: [] }
      handle = await bootJobWorker(plan)
      expect(plan.passTimes).toEqual([T0])

      await vi.advanceTimersByTimeAsync(9_999)
      expect(plan.passTimes).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(plan.passTimes).toEqual([T0, T0 + 10_000])
      expect(plan.ticks).toBe(2)
    })

    it('wakes when a turn for scheduled work frees up, and closes its pool when it stops', async () => {
      idleAt(T0)
      const plan: ClaimPlan = { claimed: 0, pollMs: 60_000, passTimes: [], pools: [] }
      handle = await bootJobWorker(plan)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(plan.passTimes).toHaveLength(1)

      plan.pools![0]!.onTurn!()
      await vi.advanceTimersByTimeAsync(0)
      expect(plan.passTimes![1]).toBe(T0 + 5_000)

      expect(plan.pools![0]!.closed).toBeUndefined()
      await handle.stop()
      handle = null
      expect(plan.pools![0]!.closed).toBe(true)
    })

    it('never sleeps past the poll interval', async () => {
      idleAt(T0)
      const plan: ClaimPlan = { claimed: 0, pollMs: 1_000, slotEveryMs: 60_000, passTimes: [] }
      handle = await bootJobWorker(plan)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(plan.passTimes).toEqual([T0, T0 + 1_000, T0 + 2_000, T0 + 3_000])
    })

    it('wakes when a delayed job falls due, before its slot or poll', async () => {
      idleAt(T0)
      const plan: ClaimPlan = {
        claimed: 0,
        pollMs: 60_000,
        slotEveryMs: 60_000,
        pendingAt: T0 + 3_000,
        passTimes: [],
      }
      handle = await bootJobWorker(plan)
      await vi.advanceTimersByTimeAsync(2_999)
      expect(plan.passTimes).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(plan.passTimes).toEqual([T0, T0 + 3_000])
    })

    it('does not ask about delayed jobs when it polls often anyway', async () => {
      idleAt(T0)
      const plan: ClaimPlan = {
        claimed: 0,
        pollMs: 1_000,
        slotEveryMs: 60_000,
        pendingAt: T0 + 30_000,
        lookAheads: 0,
      }
      handle = await bootJobWorker(plan)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(plan.dispatchCalls).toBeGreaterThanOrEqual(5)
      expect(plan.lookAheads).toBe(0)
    })

    it('backs off the poll interval after a failed pass instead of retrying at once', async () => {
      // A pass that throws before its tick moved the slot forward leaves the slot
      // in the past. Sleeping until it would retry a failing database in a loop.
      idleAt(T0)
      const plan: ClaimPlan = { claimed: 0, pollMs: 5_000, slotEveryMs: 60_000, tickThrows: true }
      handle = await bootJobWorker(plan)
      expect(plan.ticks).toBe(1)
      await vi.advanceTimersByTimeAsync(4_999)
      expect(plan.ticks).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(plan.ticks).toBe(2)
    })

    it("reaps on every slot's pass, even after a pass that started late", async () => {
      idleAt(T0)
      const plan: ClaimPlan = {
        claimed: 0,
        pollMs: 60_000,
        reapMs: 60_000,
        slotEveryMs: 60_000,
        maintenance: [],
        // The first pass opens its scope 300ms late; the next starts on its slot.
        scopeDelaysMs: [300],
        passTimes: [],
      }
      handle = await bootJobWorker(plan)
      await vi.advanceTimersByTimeAsync(300)
      expect(plan.maintenance).toHaveLength(1)

      await vi.advanceTimersByTimeAsync(60_000 - 300)
      expect(plan.passTimes).toEqual([T0 + 300, T0 + 60_000])
      expect(plan.maintenance).toHaveLength(2)
    })
  })

  describe('dormancy', () => {
    const HOUR = 3_600_000
    const idle = (key: string) => ({
      ...workspace,
      workspaceKey: key,
      lastActiveAt: new Date(Date.now() - 200 * HOUR),
    })
    const live = (key: string) => ({
      ...workspace,
      workspaceKey: key,
      lastActiveAt: new Date(Date.now() - HOUR),
    })

    it('parks idle workspaces with nothing pending and runs loops for the rest', async () => {
      vi.useFakeTimers()
      const dormancy: DormancyPlan = {
        workspaces: [
          live(WORKSPACE_KEY),
          idle('ws_idle'),
          { ...workspace, workspaceKey: 'ws_unstamped' },
        ],
        pendingJobAt: null,
        deadlineAt: null,
      }
      handle = await bootJobWorker({ claimed: 0 }, dormancy)
      expect(handle.loops()).toEqual([WORKSPACE_KEY, 'ws_unstamped'])
      expect(handle.dormant()).toBe(1)
    })

    it('starts the loops in use before it opens any idle workspace, then asks those at a pace', async () => {
      vi.useFakeTimers()
      const startedAt = Date.now()
      const dormancy: DormancyPlan = {
        workspaces: [
          ...Array.from({ length: 20 }, (_, i) => idle(`ws_idle_${i}`)),
          live(WORKSPACE_KEY),
        ],
        pendingJobAt: null,
        deadlineAt: null,
        asked: [],
        // A visit asks as well once it ends. This one does not end during the test.
        onVisit: () =>
          new Promise((resolve) => setTimeout(() => resolve({ settled: true }), 30_000)),
      }
      handle = await bootJobWorker({ claimed: 0 }, dormancy)
      expect(handle.loops()).toEqual([WORKSPACE_KEY])
      expect(handle.dormant()).toBe(20)
      expect(dormancy.asked!.length).toBeLessThanOrEqual(1)

      await vi.advanceTimersByTimeAsync(20_000)
      expect(new Set(dormancy.asked!.map((a) => a.workspaceKey)).size).toBe(20)
      const gaps = dormancy.asked!.slice(1).map((a, i) => a.at - dormancy.asked![i]!.at)
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(500)
      expect(dormancy.asked![0]!.at - startedAt).toBeLessThan(1_000)
      await vi.advanceTimersByTimeAsync(30_000)
    })

    it('visits no workspace that has not been asked yet', async () => {
      vi.useFakeTimers()
      vi.spyOn(Math, 'random').mockReturnValue(0)
      const dormancy: DormancyPlan = {
        workspaces: [idle('ws_idle_0'), idle('ws_idle_1')],
        pendingJobAt: null,
        deadlineAt: null,
        visits: [],
      }
      // The first question is answered after two seconds, the second from six to 56 seconds.
      handle = await bootJobWorker({ claimed: 0, scopeDelaysMs: [2_000, 0, 50_000] }, dormancy)
      await vi.advanceTimersByTimeAsync(50_000)
      expect(dormancy.visits!.map((v) => v.workspaceKey)).toEqual(['ws_idle_0'])
      await vi.advanceTimersByTimeAsync(10_000)
      expect(dormancy.visits!.map((v) => v.workspaceKey)).toEqual(['ws_idle_0', 'ws_idle_1'])
    })

    it('drops a slow answer from before the workspace was parked anew', async () => {
      vi.useFakeTimers()
      const dormancy: DormancyPlan = {
        workspaces: [idle('ws_idle')],
        pendingJobAt: null,
        deadlineAt: null,
      }
      // The first question takes 50 seconds, and finds nothing due.
      let first = true
      dormancy.onDeadline = async () => {
        if (!first) return dormancy.deadlineAt
        first = false
        await new Promise((resolve) => setTimeout(resolve, 50_000))
        return null
      }
      // No visit asks again in this test.
      let endVisit = (_: { settled: boolean }) => {}
      dormancy.onVisit = () => new Promise((resolve) => (endVisit = resolve))
      handle = await bootJobWorker({ claimed: 0 }, dormancy)
      const { __testing } = await import('../worker')
      // Another question is asked meanwhile, and its answer is the later one.
      dormancy.deadlineAt = new Date(Date.now() + 10 * 60_000)
      await __testing.recordClockWork('ws_idle')
      await vi.advanceTimersByTimeAsync(55_000)
      expect(handle.loops()).toEqual([])
      await vi.advanceTimersByTimeAsync(6 * 60_000)
      expect(handle.loops()).toEqual(['ws_idle'])
      endVisit({ settled: true })
    })

    it('wakes a workspace that does not answer, and goes on to the others', async () => {
      vi.useFakeTimers()
      vi.spyOn(Math, 'random').mockReturnValue(0)
      const dormancy: DormancyPlan = {
        workspaces: [idle('ws_hangs'), idle('ws_idle')],
        pendingJobAt: null,
        deadlineAt: null,
        asked: [],
      }
      let hang = true
      dormancy.onDeadline = () => {
        const never = hang
        hang = false
        return never ? new Promise(() => {}) : Promise.resolve(null)
      }
      handle = await bootJobWorker({ claimed: 0 }, dormancy)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(handle.loops()).toEqual(['ws_hangs'])
      await vi.advanceTimersByTimeAsync(31_000)
      expect(dormancy.asked!.map((a) => a.workspaceKey)).toContain('ws_idle')
    })

    it('does not ask again while an unanswered question still waits', async () => {
      vi.useFakeTimers()
      let end = () => {}
      const dormancy: DormancyPlan = {
        workspaces: [idle('ws_hangs')],
        pendingJobAt: null,
        deadlineAt: null,
        asked: [],
        onDeadline: () => new Promise((resolve) => (end = () => resolve(null))),
      }
      handle = await bootJobWorker({ claimed: 0 }, dormancy)
      await vi.advanceTimersByTimeAsync(30 * 60_000)
      expect(dormancy.asked).toHaveLength(1)
      expect(handle.loops()).toEqual(['ws_hangs'])
      // Once it ends the workspace is asked again, and parked.
      dormancy.onDeadline = undefined
      end()
      await vi.advanceTimersByTimeAsync(2 * 60_000)
      expect(dormancy.asked!.length).toBeGreaterThan(1)
      expect(handle.loops()).toEqual([])
    })

    it('stops at once while a workspace does not answer', async () => {
      vi.useFakeTimers()
      const dormancy: DormancyPlan = {
        workspaces: [idle('ws_hangs')],
        pendingJobAt: null,
        deadlineAt: null,
        onDeadline: () => new Promise(() => {}),
      }
      const booted = await bootJobWorker({ claimed: 0 }, dormancy)
      await booted.stop()
    })

    it('wakes for an upkeep retry its loop left, once the month has been visited', async () => {
      vi.useFakeTimers()
      const dormancy: DormancyPlan = {
        workspaces: [idle('ws_idle')],
        pendingJobAt: null,
        deadlineAt: null,
        visits: [],
      }
      handle = await bootJobWorker({ claimed: 0 }, dormancy)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(dormancy.visits).toHaveLength(1)

      await handle.wake('ws_idle')
      dormancy.pendingUpkeepAt = new Date(Date.now() + 15 * 60_000)
      await handle.refresh()
      await handle.refresh()
      expect(handle.loops()).toEqual([])
      await vi.advanceTimersByTimeAsync(12 * 60_000)
      expect(handle.loops()).toEqual(['ws_idle'])
      expect(dormancy.visits).toHaveLength(1)
    })

    it('keeps an idle workspace awake while work falls due within a refresh pass', async () => {
      vi.useFakeTimers()
      const dormancy: DormancyPlan = {
        workspaces: [idle('ws_idle')],
        pendingJobAt: new Date(Date.now() + 30_000),
        deadlineAt: null,
      }
      handle = await bootJobWorker({ claimed: 0 }, dormancy)
      expect(handle.loops()).toEqual(['ws_idle'])
      expect(handle.dormant()).toBe(0)

      // The job drains; a deadline due inside the window still holds it.
      dormancy.pendingJobAt = null
      dormancy.deadlineAt = new Date(Date.now() + 30_000)
      await handle.refresh()
      expect(handle.loops()).toEqual(['ws_idle'])

      // Nothing left: the next refresh parks it.
      dormancy.deadlineAt = null
      await handle.refresh()
      expect(handle.loops()).toEqual([])
      expect(handle.dormant()).toBe(1)
    })

    it('parks a workspace whose next deadline is days away instead of keeping it awake', async () => {
      vi.useFakeTimers()
      const dormancy: DormancyPlan = {
        workspaces: [idle('ws_idle')],
        pendingJobAt: null,
        deadlineAt: new Date(Date.now() + 3 * 24 * HOUR),
      }
      handle = await bootJobWorker({ claimed: 0 }, dormancy)
      expect(handle.loops()).toEqual([])
      expect(handle.dormant()).toBe(1)

      await handle.refresh()
      expect(handle.loops()).toEqual([])
      expect(handle.dormant()).toBe(1)
    })

    it('parks a workspace whose next delayed job is hours away instead of keeping it awake', async () => {
      vi.useFakeTimers()
      const dormancy: DormancyPlan = {
        workspaces: [idle('ws_idle')],
        pendingJobAt: new Date(Date.now() + 2 * HOUR),
        deadlineAt: null,
      }
      handle = await bootJobWorker({ claimed: 0 }, dormancy)
      expect(handle.loops()).toEqual([])
      expect(handle.dormant()).toBe(1)
    })

    it('wakes a parked workspace in the refresh pass before its deadline falls due', async () => {
      vi.useFakeTimers()
      const deadline = new Date(Date.now() + 10 * 60_000)
      const dormancy: DormancyPlan = {
        workspaces: [idle('ws_idle')],
        pendingJobAt: null,
        deadlineAt: deadline,
      }
      handle = await bootJobWorker({ claimed: 0 }, dormancy)
      expect(handle.dormant()).toBe(1)

      // One minute in, the deadline is nine minutes away: still parked.
      await handle.refresh()
      expect(handle.loops()).toEqual([])
      expect(handle.dormant()).toBe(1)

      // At six minutes the deadline is inside the four-minute wake lead: woken, not yet due.
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(handle.loops()).toEqual(['ws_idle'])
      expect(handle.dormant()).toBe(0)
      expect(Date.now()).toBeLessThan(deadline.getTime())
    })

    describe('visits to parked workspaces', () => {
      const parkedFleet = (count: number): DormancyPlan => ({
        workspaces: Array.from({ length: count }, (_, i) => idle(`ws_idle_${i}`)),
        pendingJobAt: null,
        deadlineAt: null,
        visits: [],
      })

      it('visits a parked fleet one workspace at a time and starts no loop', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2026-10-01T00:00:10Z'))
        const dormancy = parkedFleet(20)
        let inFlight = 0
        let peak = 0
        dormancy.onVisit = async () => {
          inFlight += 1
          peak = Math.max(peak, inFlight)
          await new Promise((resolve) => setTimeout(resolve, 2_000))
          inFlight -= 1
          return { settled: true }
        }
        const plan: ClaimPlan = { claimed: 0 }
        handle = await bootJobWorker(plan, dormancy)
        for (let i = 0; i < 15; i++) {
          await handle.refresh()
          expect(handle.loops()).toEqual([])
          expect(handle.dormant()).toBe(20)
        }
        expect(peak).toBe(1)
        expect(plan.ticks ?? 0).toBe(0)
        expect(dormancy.visits!.map((v) => v.month)).toEqual(Array(20).fill('2026-09'))
        expect(new Set(dormancy.visits!.map((v) => v.workspaceKey)).size).toBe(20)
        const gaps = dormancy.visits!.slice(1).map((v, i) => v.at - dormancy.visits![i]!.at)
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(32_000)
      })

      it('wakes the workspace in time for a deadline the visit created', async () => {
        vi.useFakeTimers()
        const dormancy = parkedFleet(1)
        const deadline = Date.now() + 10 * 60_000
        dormancy.onVisit = async () => {
          dormancy.deadlineAt = new Date(deadline)
          return { settled: true }
        }
        handle = await bootJobWorker({ claimed: 0 }, dormancy)
        await handle.refresh()
        expect(handle.loops()).toEqual([])
        await vi.advanceTimersByTimeAsync(5 * 60_000)
        expect(handle.loops()).toEqual(['ws_idle_0'])
        expect(Date.now()).toBeLessThan(deadline)
      })

      it('wakes the workspace at once when that deadline is already close', async () => {
        vi.useFakeTimers()
        const dormancy = parkedFleet(1)
        dormancy.onVisit = async () => {
          dormancy.deadlineAt = new Date(Date.now() + 30_000)
          return { settled: true }
        }
        handle = await bootJobWorker({ claimed: 0 }, dormancy)
        expect(handle.loops()).toEqual(['ws_idle_0'])
        expect(handle.dormant()).toBe(0)
      })

      it('does not wake the workspace for upkeep the visit left pending', async () => {
        vi.useFakeTimers()
        const dormancy = parkedFleet(1)
        dormancy.onVisit = async () => {
          dormancy.pendingUpkeepAt = new Date(Date.now() + 60_000)
          return { settled: false }
        }
        handle = await bootJobWorker({ claimed: 0 }, dormancy)
        for (let i = 0; i < 30; i++) await handle.refresh()
        expect(handle.loops()).toEqual([])
        expect(dormancy.visits).toHaveLength(1)
        for (let i = 0; i < 31; i++) await handle.refresh()
        expect(dormancy.visits).toHaveLength(2)
      })

      it('keeps refreshing, and wakes other workspaces, while a visit hangs', async () => {
        vi.useFakeTimers()
        // The first workspace is the one visited.
        vi.spyOn(Math, 'random').mockReturnValue(0)
        const dormancy = parkedFleet(3)
        let release!: () => void
        const hang = new Promise<void>((resolve) => (release = resolve))
        let mayContinue!: () => boolean
        dormancy.onVisit = async (visit) => {
          mayContinue = visit.mayContinue
          await hang
          return { settled: true }
        }
        handle = await bootJobWorker({ claimed: 0 }, dormancy)
        expect(dormancy.visits).toHaveLength(1)
        try {
          // Two passes go by, each telling the lane about the fleet.
          await handle.refresh()
          await handle.refresh()
          // A request reaches one workspace, a job wake another.
          dormancy.workspaces[1] = live('ws_idle_1')
          await handle.refresh()
          expect(handle.loops()).toEqual(['ws_idle_1'])
          await handle.wake('ws_idle_2')
          expect(handle.loops()).toEqual(['ws_idle_1', 'ws_idle_2'])

          // The workspace being visited wakes too, and the visit is told.
          expect(mayContinue()).toBe(true)
          await handle.wake('ws_idle_0')
          expect(handle.loops()).toEqual(['ws_idle_0', 'ws_idle_1', 'ws_idle_2'])
          expect(mayContinue()).toBe(false)
        } finally {
          release()
        }
      })

      it('wakes the workspace for work that a hanging visit committed', async () => {
        vi.useFakeTimers()
        const dormancy = parkedFleet(1)
        let release!: () => void
        const hang = new Promise<void>((resolve) => (release = resolve))
        dormancy.onVisit = async () => {
          dormancy.pendingJobAt = new Date()
          await hang
          return { settled: true }
        }
        handle = await bootJobWorker({ claimed: 0 }, dormancy)
        try {
          await vi.advanceTimersByTimeAsync(9 * 60_000)
          expect(handle.loops()).toEqual([])
          await vi.advanceTimersByTimeAsync(60_000)
          expect(handle.loops()).toEqual(['ws_idle_0'])
        } finally {
          release()
        }
      })

      it('waits for the visit in flight when it stops', async () => {
        vi.useFakeTimers()
        const dormancy = parkedFleet(2)
        let release!: () => void
        const hang = new Promise<void>((resolve) => (release = resolve))
        dormancy.onVisit = async () => {
          await hang
          return { settled: true }
        }
        handle = await bootJobWorker({ claimed: 0 }, dormancy)
        let stopped = false
        const stopping = handle.stop().then(() => (stopped = true))
        handle = null
        await vi.advanceTimersByTimeAsync(60_000)
        expect(stopped).toBe(false)
        release()
        await stopping
        await vi.advanceTimersByTimeAsync(10 * 60_000)
        expect(dormancy.visits).toHaveLength(1)
      })

      it('makes no visit on a single-workspace install', async () => {
        vi.useFakeTimers()
        const dormancy = parkedFleet(1)
        handle = await bootJobWorker({ claimed: 0, single: true }, dormancy)
        await vi.advanceTimersByTimeAsync(5 * 60_000)
        expect(handle.loops()).toEqual(['__single__'])
        expect(dormancy.visits).toEqual([])
      })
    })

    it('wakes a parked workspace when a request stamps it', async () => {
      vi.useFakeTimers()
      const dormancy: DormancyPlan = {
        workspaces: [idle('ws_idle')],
        pendingJobAt: null,
        deadlineAt: null,
      }
      handle = await bootJobWorker({ claimed: 0 }, dormancy)
      expect(handle.loops()).toEqual([])
      expect(handle.dormant()).toBe(1)

      dormancy.workspaces = [live('ws_idle')]
      await handle.refresh()
      expect(handle.loops()).toEqual(['ws_idle'])
      expect(handle.dormant()).toBe(0)
    })

    it('starts a parked workspace from job-wake without waiting for refresh', async () => {
      vi.useFakeTimers()
      const dormancy: DormancyPlan = {
        workspaces: [idle('ws_idle')],
        pendingJobAt: null,
        deadlineAt: null,
      }
      handle = await bootJobWorker({ claimed: 0 }, dormancy)
      expect(handle.loops()).toEqual([])
      await handle.wake('ws_idle', ['job_01h00000000000000000000000'])
      expect(handle.loops()).toEqual(['ws_idle'])
      expect(handle.dormant()).toBe(0)
    })

    it('deactivates a parked loop before a concurrent wake starts a replacement', async () => {
      vi.useFakeTimers()
      let releaseStop!: () => void
      const hangStop = new Promise<void>((resolve) => {
        releaseStop = resolve
      })
      const dormancy: DormancyPlan = {
        workspaces: [live('ws_idle')],
        pendingJobAt: null,
        deadlineAt: null,
      }
      const plan: ClaimPlan = { claimed: 0, dispatchCalls: 0, startByIdCalls: 0 }
      handle = await bootJobWorker(plan, dormancy, { hangStop })
      expect(handle.loops()).toEqual(['ws_idle'])

      dormancy.workspaces = [idle('ws_idle')]
      try {
        vi.advanceTimersByTime(60_000)
        await vi.advanceTimersByTimeAsync(0)
        await vi.waitFor(() => {
          expect(handle!.dormant()).toBe(1)
        })

        const dispatchesAtPark = plan.dispatchCalls ?? 0
        vi.advanceTimersByTime(POLL_MS * 4)
        await Promise.resolve()
        expect(plan.dispatchCalls).toBe(dispatchesAtPark)

        let returned = false
        const wake = handle.wake('ws_idle', ['job_01h00000000000000000000000']).then(() => {
          returned = true
        })
        await vi.advanceTimersByTimeAsync(POLL_MS * 4)
        expect(handle.loops()).toEqual(['ws_idle'])
        expect(handle.dormant()).toBe(0)
        expect(returned).toBe(false)
        releaseStop()
        await wake
        expect(plan.startByIdCalls).toBe(1)
      } finally {
        releaseStop()
      }
    })

    it('wakes for work left by a drain after the parking probe', async () => {
      vi.useFakeTimers()
      const drain = Promise.withResolvers<void>()
      const visit = Promise.withResolvers<{ settled: boolean }>()
      const dormancy: DormancyPlan = {
        workspaces: [live('ws_idle')],
        pendingJobAt: null,
        deadlineAt: null,
        onVisit: () => visit.promise,
      }
      handle = await bootJobWorker({ claimed: 0 }, dormancy, { hangStop: drain.promise })
      try {
        dormancy.workspaces = [idle('ws_idle')]
        await handle.refresh()
        expect(handle.dormant()).toBe(1)
        dormancy.pendingJobAt = new Date()
        drain.resolve()
        await vi.advanceTimersByTimeAsync(1)
        expect(handle.dormant()).toBe(0)
        expect(handle.loops()).toEqual(['ws_idle'])
      } finally {
        drain.resolve()
        visit.resolve({ settled: true })
      }
    })

    it('forgets a parked workspace that leaves the registry', async () => {
      vi.useFakeTimers()
      const dormancy: DormancyPlan = {
        workspaces: [idle('ws_idle')],
        pendingJobAt: null,
        deadlineAt: null,
      }
      handle = await bootJobWorker({ claimed: 0 }, dormancy)
      expect(handle.dormant()).toBe(1)
      dormancy.workspaces = []
      await handle.refresh()
      expect(handle.dormant()).toBe(0)
      expect(handle.loops()).toEqual([])
    })
  })

  it('does not start the job worker on a web replica', async () => {
    vi.resetModules()
    vi.doMock('@/lib/server/process-role', () => ({ shouldRunWorkers: () => false }))
    vi.doMock('@/lib/server/config', () => ({
      config: { isPooledTenancy: true, databaseUrl: 'postgres://direct/single' },
    }))
    const mod = await import('../worker')
    await mod.startJobWorker()
    expect(mod.getJobWorkerStatus()).toEqual({ running: false, workspaces: [], dormant: 0 })
    vi.resetModules()
  })
})
