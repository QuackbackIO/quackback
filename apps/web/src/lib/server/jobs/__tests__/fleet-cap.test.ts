/**
 * The fleet-wide cap holds across claims in flight.
 *
 * Each workspace loop claims on its own connection, and on a worker start or
 * after a database restart they all claim at once against the same backlog.
 * Counted only once a claim returned, every one of them saw the last slot free
 * and took it: the cap meant nothing at exactly the moment it exists for. A
 * claim reserves its slots before it goes out and gives back what it did not
 * fill.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

interface PendingClaim {
  specs: Array<{ queue: string; limit: number }>
  resolve: (rows: unknown[]) => void
  reject: (err: Error) => void
}

const { claims, byIdClaims, peekedQueue } = vi.hoisted(() => ({
  peekedQueue: { value: 'heavy' },
  claims: [] as PendingClaim[],
  byIdClaims: [] as Array<(row: unknown) => void>,
}))

vi.mock('@/lib/server/logger', () => {
  const quiet = { info() {}, warn() {}, error() {}, debug() {}, child: () => quiet }
  return { logger: quiet }
})
vi.mock('@/lib/server/workspaces/workspace-context', () => ({ getCurrentWorkspace: () => null }))
vi.mock('../job-queue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../job-queue')>()),
  // A claim that stays in flight until the test settles it: a slow database.
  claimJobs: (input: { specs: Array<{ queue: string; limit: number }> }) =>
    new Promise((resolve, reject) => {
      claims.push({
        specs: input.specs.map(({ queue, limit }) => ({ queue, limit })),
        resolve: resolve as (rows: unknown[]) => void,
        reject,
      })
    }),
  peekRunnableJob: async () => ({ queue: peekedQueue.value }),
  claimById: () => new Promise((resolve) => byIdClaims.push(resolve)),
}))

import { __setJobDefinitionsForTests } from '../definitions'
import {
  TURN_MAX_MS,
  closeJobPool,
  createJobPool,
  dispatchPass,
  runnerConfig,
  startJobsById,
  type JobPool,
} from '../runner'

const config = { ...runnerConfig(), batchSize: 10, maxConcurrency: 50 }

/** A capped queue, and an uncapped one so every poll still sends a claim. */
function withHeavyCap(cap: number) {
  __setJobDefinitionsForTests([
    { name: 'heavy', fleetConcurrency: cap, handler: async () => async () => {} },
    { name: 'light', concurrency: 5, handler: async () => async () => {} },
  ])
}

function heavyAsked(claim: PendingClaim | undefined): number {
  return claim?.specs.find((s) => s.queue === 'heavy')?.limit ?? 0
}

function heavyRow(n: number) {
  return { id: String(n), jobId: `job-${n}`, queue: 'heavy', payload: {}, attempts: 1 }
}

/** A poll from a fresh workspace loop; resolves once its claim is out. */
async function poll(run: () => Promise<'succeeded'> = async () => 'succeeded') {
  const before = claims.length
  const pass = dispatchPass({ pool: createJobPool(), config, run })
  await vi.waitFor(() => expect(claims.length).toBe(before + 1))
  return { pass, claim: claims[before] }
}

afterEach(async () => {
  for (const claim of claims.splice(0)) claim.resolve([])
  for (const settle of byIdClaims.splice(0)) settle(null)
  __setJobDefinitionsForTests(null)
  delete process.env.JOB_MAX_SCHEDULED_WORKSPACES
  await new Promise((resolve) => setTimeout(resolve, 0))
})

describe('the fleet-wide cap', () => {
  it('lets claims in flight together ask for no more than the cap between them', async () => {
    withHeavyCap(2)
    // Five workspaces claim at once, as every loop does when the worker starts.
    const polls = []
    for (let i = 0; i < 5; i++) polls.push(await poll())

    expect(polls.map((p) => heavyAsked(p.claim))).toEqual([1, 1, 0, 0, 0])
    // The other queues are claimed as before.
    expect(polls.every((p) => p.claim.specs.some((s) => s.queue === 'light'))).toBe(true)
  })

  it('frees the slots a claim did not fill as soon as it returns', async () => {
    withHeavyCap(2)
    const first = await poll()
    const second = await poll()
    first.claim.resolve([])
    second.claim.resolve([])
    await Promise.all([first.pass, second.pass])

    const next = await poll()
    const after = await poll()
    expect([heavyAsked(next.claim), heavyAsked(after.claim)]).toEqual([1, 1])
  })

  it('gives back the slots of a claim that failed', async () => {
    withHeavyCap(1)
    const failing = await poll()
    failing.claim.reject(new Error('connection reset'))
    await expect(failing.pass).rejects.toThrow('connection reset')

    const next = await poll()
    expect(heavyAsked(next.claim)).toBe(1)
  })

  it('holds a started job’s slot until the job settles', async () => {
    withHeavyCap(1)
    let finish!: () => void
    const running = new Promise<'succeeded'>((resolve) => {
      finish = () => resolve('succeeded')
    })
    const first = await poll(() => running)
    first.claim.resolve([heavyRow(1)])
    await first.pass

    const whileRunning = await poll()
    expect(heavyAsked(whileRunning.claim)).toBe(0)
    whileRunning.claim.resolve([])
    await whileRunning.pass

    finish()
    await running
    // Let the settle handler run before the next poll looks at the cap.
    await new Promise((resolve) => setTimeout(resolve, 0))
    const next = await poll()
    expect(heavyAsked(next.claim)).toBe(1)
  })

  it('holds the slot of a start-by-id claim while it is in flight', async () => {
    withHeavyCap(1)
    const byId = startJobsById({
      pool: createJobPool(),
      config,
      jobIds: ['job-9'],
      run: async () => 'succeeded',
    })
    await vi.waitFor(() => expect(byIdClaims).toHaveLength(1))

    const meanwhile = await poll()
    expect(heavyAsked(meanwhile.claim)).toBe(0)

    // Another worker took the row first, so this claim comes back empty.
    byIdClaims[0](null)
    expect(await byId).toBe(0)
    const next = await poll()
    expect(heavyAsked(next.claim)).toBe(1)
  })
})

describe('the limit on workspaces running scheduled work', () => {
  const row = (n: number, queue: string) => ({ ...heavyRow(n), queue })

  function withLimit(limit: number) {
    process.env.JOB_MAX_SCHEDULED_WORKSPACES = String(limit)
    __setJobDefinitionsForTests([
      { name: 'sweep', cron: '* * * * *', handler: async () => async () => {} },
      { name: 'digest', cron: '0 * * * *', handler: async () => async () => {} },
      { name: 'reply', handler: async () => async () => {} },
    ])
  }

  function asked(claim: PendingClaim | undefined): string[] {
    return (claim?.specs ?? []).map((s) => s.queue)
  }

  /** A pass of this pool; resolves once its claim is out. */
  async function pass(pool: JobPool, run: () => Promise<'succeeded'> = async () => 'succeeded') {
    const before = claims.length
    const done = dispatchPass({ pool, config, run })
    await vi.waitFor(() => expect(claims.length).toBe(before + 1))
    return { done, claim: claims[before]! }
  }

  async function settle(p: { done: Promise<unknown>; claim: PendingClaim }, rows: unknown[] = []) {
    p.claim.resolve(rows)
    await p.done
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  function jobThatRunsUntilTold() {
    let finish!: () => void
    const running = new Promise<'succeeded'>((resolve) => {
      finish = () => resolve('succeeded')
    })
    return { run: () => running, finish }
  }

  it('lets only so many workspaces claim scheduled work, and never holds back the rest', async () => {
    withLimit(2)
    const passes = []
    for (let i = 0; i < 4; i++) passes.push(await pass(createJobPool()))
    expect(passes.map((p) => asked(p.claim))).toEqual([
      ['sweep', 'digest', 'reply'],
      ['sweep', 'digest', 'reply'],
      ['reply'],
      ['reply'],
    ])
    for (const p of passes) await settle(p)
  })

  it('holds the turn until the last scheduled job settles, and calls the next in line', async () => {
    withLimit(1)
    const calls: string[] = []
    const first = createJobPool()
    const second = createJobPool({ onTurn: () => calls.push('second') })
    const third = createJobPool({ onTurn: () => calls.push('third') })

    const a = jobThatRunsUntilTold()
    const b = jobThatRunsUntilTold()
    const runs = [a.run, b.run]
    await settle(await pass(first, () => runs.shift()!()), [row(1, 'sweep'), row(2, 'digest')])
    for (const pool of [second, third]) await settle(await pass(pool))

    a.finish()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toEqual([])
    b.finish()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls).toEqual(['second'])

    // The one called takes its turn; the one behind it is called when that ends.
    const taken = await pass(second)
    expect(asked(taken.claim)).toContain('sweep')
    await settle(taken)
    expect(calls).toEqual(['second', 'third'])
  })

  it('does not hold a turn for work that no clock enqueued', async () => {
    withLimit(1)
    const reply = jobThatRunsUntilTold()
    await settle(await pass(createJobPool(), reply.run), [row(1, 'reply')])
    const other = await pass(createJobPool())
    expect(asked(other.claim)).toContain('sweep')
    await settle(other)
    reply.finish()
  })

  it('gives the turn back when the claim fails', async () => {
    withLimit(1)
    const failing = await pass(createJobPool())
    failing.claim.reject(new Error('connection reset'))
    await expect(failing.done).rejects.toThrow('connection reset')
    const next = await pass(createJobPool())
    expect(asked(next.claim)).toContain('sweep')
    await settle(next)
  })

  it('does not call a pool whose loop has stopped', async () => {
    withLimit(1)
    const calls: string[] = []
    const holder = await pass(createJobPool())
    const stopped = createJobPool({ onTurn: () => calls.push('stopped') })
    const waiting = createJobPool({ onTurn: () => calls.push('waiting') })
    for (const pool of [stopped, waiting]) await settle(await pass(pool))
    closeJobPool(stopped)
    await settle(holder)
    expect(calls).toEqual(['waiting'])
    // A claim already on its way when the loop stopped asks for nothing scheduled.
    const late = await pass(stopped)
    expect(asked(late.claim)).toEqual(['reply'])
    await settle(late)
  })

  it('calls the next in line when the one it called does not come', async () => {
    withLimit(1)
    const calls: string[] = []
    const holder = await pass(createJobPool())
    for (const name of ['absent', 'present'])
      await settle(await pass(createJobPool({ onTurn: () => calls.push(name) })))
    await settle(holder)
    expect(calls).toEqual(['absent'])
    await vi.waitFor(() => expect(calls).toEqual(['absent', 'present']))
  })

  it('counts the jobs of a claim that outlived its turn', async () => {
    vi.useFakeTimers()
    try {
      withLimit(1)
      const work = jobThatRunsUntilTold()
      const slow = dispatchPass({ pool: createJobPool(), config, run: work.run })
      await vi.advanceTimersByTimeAsync(TURN_MAX_MS)
      claims[0]!.resolve([row(1, 'sweep')])
      await slow

      const ask = async () => {
        const done = dispatchPass({ pool: createJobPool(), config, run: async () => 'succeeded' })
        await vi.advanceTimersByTimeAsync(0)
        claims.at(-1)!.resolve([])
        await done
        return asked(claims.at(-1))
      }
      expect(await ask()).toEqual(['reply'])
      work.finish()
      await vi.advanceTimersByTimeAsync(0)
      expect(await ask()).toContain('sweep')
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends the turn of a job that runs too long, and asks that pool for a new one', async () => {
    vi.useFakeTimers()
    try {
      withLimit(1)
      const settleNow = async (pool: JobPool, run: () => Promise<'succeeded'>, rows: unknown[]) => {
        const done = dispatchPass({ pool, config, run })
        await vi.advanceTimersByTimeAsync(0)
        const claim = claims.at(-1)!
        claim.resolve(rows)
        await done
        return asked(claim)
      }
      const idle = async () => 'succeeded' as const
      const stuck = jobThatRunsUntilTold()
      const first = createJobPool()
      const second = createJobPool()
      await settleNow(first, stuck.run, [row(1, 'sweep')])
      expect(await settleNow(second, idle, [])).toEqual(['reply'])

      await vi.advanceTimersByTimeAsync(TURN_MAX_MS)
      const other = jobThatRunsUntilTold()
      expect(await settleNow(second, other.run, [row(2, 'sweep')])).toContain('sweep')
      // The pool whose job still runs waits for a turn like any other.
      expect(await settleNow(first, idle, [])).toEqual(['reply'])

      // Its late end does not free the turn someone else has.
      stuck.finish()
      await vi.advanceTimersByTimeAsync(0)
      expect(await settleNow(createJobPool(), idle, [])).toEqual(['reply'])
      other.finish()
      await vi.advanceTimersByTimeAsync(0)
      expect(await settleNow(createJobPool(), idle, [])).toContain('sweep')
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts a scheduled job by id only with a turn', async () => {
    withLimit(1)
    peekedQueue.value = 'sweep'
    try {
      const holder = await pass(createJobPool())
      const pool = createJobPool()
      const start = () =>
        startJobsById({ pool, config, jobIds: ['job-9'], run: async () => 'succeeded' })
      expect(await start()).toBe(0)
      expect(byIdClaims).toHaveLength(0)
      await settle(holder)

      const started = start()
      await vi.waitFor(() => expect(byIdClaims).toHaveLength(1))
      byIdClaims.splice(0)[0]!(row(9, 'sweep'))
      expect(await started).toBe(1)
      await Promise.all(pool.active)
      // The turn is free again.
      const next = await pass(createJobPool())
      expect(asked(next.claim)).toContain('sweep')
      await settle(next)
    } finally {
      peekedQueue.value = 'heavy'
    }
  })
})
