/**
 * The serving process's lease and its app-floor check.
 *
 * The database statements are covered against a real database in
 * `packages/db/src/__tests__/upgrade-state.test.ts`. This file covers what the
 * process does with their answers: the order it asks in, what makes it exit,
 * and what must never make it exit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const silentLog = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  fatal: vi.fn(),
}))
vi.mock('@/lib/server/logger', () => ({
  logger: { child: () => silentLog },
}))
const tenancy = vi.hoisted(() => ({ pooled: false }))
vi.mock('@/lib/server/config', () => ({
  config: {
    get isPooledTenancy() {
      return tenancy.pooled
    },
  },
}))
vi.mock('@/lib/server/process-role', () => ({ getProcessRole: () => 'all' }))

import {
  __resetInstanceLeaseForTests,
  instanceLeaseFirstTick,
  instanceLeaseSettled,
  leaseTick,
  startInstanceLease,
  stopInstanceLease,
  type InstanceLeaseDeps,
} from '../instance-lease'

function makeDeps(over: Partial<InstanceLeaseDeps['ops']> = {}, appVersion = '0.17.0') {
  const calls: string[] = []
  const exit = vi.fn()
  const ops: InstanceLeaseDeps['ops'] = {
    upsertInstanceLease: vi.fn(async () => {
      calls.push('upsert')
      return true
    }),
    readMinAppVersion: vi.fn(async () => {
      calls.push('floor')
      return null
    }),
    recordServedVersion: vi.fn(async () => {
      calls.push('first-boot')
      return { firstBoot: true, raisedLastServed: true }
    }),
    releaseInstanceLease: vi.fn(async () => {
      calls.push('release')
    }),
    ...over,
  }
  const deps: InstanceLeaseDeps = {
    reader: {},
    instanceId: 'inst-1',
    appVersion,
    role: 'all',
    renewMs: 30_000,
    exit,
    ops,
  }
  return { deps, calls, exit, ops }
}

beforeEach(() => {
  vi.clearAllMocks()
  tenancy.pooled = false
})

afterEach(async () => {
  await __resetInstanceLeaseForTests()
  vi.useRealTimers()
})

describe('leaseTick', () => {
  it('writes the lease before it reads the floor, then records that this build served', async () => {
    // The order is the contract a later upgrade step relies on: a server that
    // is about to pass the floor check is already visible when it asks.
    const { deps, calls, exit } = makeDeps()
    expect(await leaseTick(deps)).toBe('ok')
    expect(calls).toEqual(['upsert', 'floor', 'first-boot'])
    expect(deps.ops.upsertInstanceLease).toHaveBeenCalledWith(deps.reader, {
      instanceId: 'inst-1',
      appVersion: '0.17.0',
      role: 'all',
    })
    expect(exit).not.toHaveBeenCalled()
  })

  it('exits 1 when the database floor is above this build, and gives its lease up first', async () => {
    const { deps, calls, exit } = makeDeps({
      readMinAppVersion: vi.fn(async () => '0.18.0'),
    })
    expect(await leaseTick(deps)).toBe('refused')
    expect(exit).toHaveBeenCalledWith(1)
    expect(calls).toEqual(['upsert', 'release'])
    const [, message] = silentLog.fatal.mock.calls[0] as [unknown, string]
    expect(message).toContain('0.18.0')
    expect(message).toMatch(/upgrade/i)
    expect(message).toMatch(/restore a backup/i)
  })

  it('still exits when giving the lease up fails', async () => {
    const { deps, exit } = makeDeps({
      readMinAppVersion: vi.fn(async () => '0.18.0'),
      releaseInstanceLease: vi.fn(async () => {
        throw new Error('connection lost')
      }),
    })
    expect(await leaseTick(deps)).toBe('refused')
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('does not exit when the floor cannot be read', async () => {
    // Only a verdict may stop a server. A database that did not answer says
    // nothing about which builds it allows.
    const { deps, exit } = makeDeps({
      readMinAppVersion: vi.fn(async () => {
        throw new Error('connect ECONNREFUSED')
      }),
    })
    expect(await leaseTick(deps)).toBe('failed')
    expect(exit).not.toHaveBeenCalled()
    expect(silentLog.warn).toHaveBeenCalled()
  })

  it('still reads the floor when the lease write fails', async () => {
    const { deps, exit } = makeDeps({
      upsertInstanceLease: vi.fn(async () => {
        throw new Error('deadlock')
      }),
      readMinAppVersion: vi.fn(async () => '0.18.0'),
    })
    expect(await leaseTick(deps)).toBe('refused')
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('records no served version while the tables are missing', async () => {
    // SKIP_MIGRATIONS=true with the migration job still to run: the upsert
    // reports that it wrote nothing, and the next tick tries again.
    const { deps, calls } = makeDeps({ upsertInstanceLease: vi.fn(async () => false) })
    expect(await leaseTick(deps)).toBe('ok')
    expect(calls).not.toContain('first-boot')
  })
})

describe('startInstanceLease', () => {
  it('ticks at once, renews on the interval and records the served version only once', async () => {
    vi.useFakeTimers()
    const { deps, ops } = makeDeps()
    await startInstanceLease(deps)
    expect(ops.upsertInstanceLease).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(ops.upsertInstanceLease).toHaveBeenCalledTimes(3)
    expect(ops.readMinAppVersion).toHaveBeenCalledTimes(3)
    expect(ops.recordServedVersion).toHaveBeenCalledTimes(1)
  })

  it('exits on a later renewal when a floor appears above this build', async () => {
    vi.useFakeTimers()
    let floor: string | null = null
    const { deps, exit } = makeDeps({ readMinAppVersion: vi.fn(async () => floor) })
    await startInstanceLease(deps)
    expect(exit).not.toHaveBeenCalled()
    floor = '0.18.0'
    await vi.advanceTimersByTimeAsync(30_000)
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('does nothing under pooled tenancy: no lease, no timer, no query', async () => {
    // A pooled replica serves many workspace databases, and a database only
    // suspends at zero connections. A heartbeat into each would keep every one
    // of them awake.
    vi.useFakeTimers()
    tenancy.pooled = true
    const { deps, ops } = makeDeps()
    await startInstanceLease(deps)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(ops.upsertInstanceLease).not.toHaveBeenCalled()
    expect(ops.readMinAppVersion).not.toHaveBeenCalled()
    await expect(instanceLeaseSettled()).resolves.toBeUndefined()
  })

  it('stopInstanceLease stops renewing and gives the lease up', async () => {
    vi.useFakeTimers()
    const { deps, ops } = makeDeps()
    await startInstanceLease(deps)
    await stopInstanceLease()
    expect(ops.releaseInstanceLease).toHaveBeenCalledWith(deps.reader, 'inst-1')
    await vi.advanceTimersByTimeAsync(90_000)
    expect(ops.upsertInstanceLease).toHaveBeenCalledTimes(1)
  })
})

describe('instanceLeaseSettled', () => {
  it('resolves at once when no lease was started', async () => {
    await expect(instanceLeaseSettled()).resolves.toBeUndefined()
  })

  it('waits for the first check, so a build below the floor serves nothing', async () => {
    let answer!: (floor: string | null) => void
    const { deps } = makeDeps({
      readMinAppVersion: vi.fn(() => new Promise<string | null>((resolve) => (answer = resolve))),
    })
    void startInstanceLease(deps)
    let settled = false
    void instanceLeaseSettled().then(() => (settled = true))
    await new Promise((r) => setTimeout(r, 20))
    expect(settled).toBe(false)
    answer(null)
    await new Promise((r) => setTimeout(r, 20))
    expect(settled).toBe(true)
  })

  it('arms one wait limit for the process, not one timer per request', async () => {
    vi.useFakeTimers()
    const { deps } = makeDeps()
    await startInstanceLease(deps)
    await instanceLeaseSettled()
    const before = vi.getTimerCount()
    for (let i = 0; i < 50; i++) await instanceLeaseSettled()
    expect(vi.getTimerCount()).toBe(before)
    // The renewal interval is the only timer left.
    expect(before).toBe(1)
  })

  it('instanceLeaseFirstTick has no limit: background work waits for the answer', async () => {
    vi.useFakeTimers()
    let answer!: (floor: string | null) => void
    const { deps } = makeDeps({
      readMinAppVersion: vi.fn(() => new Promise<string | null>((resolve) => (answer = resolve))),
    })
    void startInstanceLease(deps)
    let first = false
    void instanceLeaseFirstTick().then(() => (first = true))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(first).toBe(false)
    answer(null)
    await vi.advanceTimersByTimeAsync(1)
    expect(first).toBe(true)
  })

  it('stops waiting after its limit when the database does not answer', async () => {
    vi.useFakeTimers()
    const { deps } = makeDeps({
      readMinAppVersion: vi.fn(() => new Promise<string | null>(() => {})),
    })
    void startInstanceLease(deps)
    let settled = false
    void instanceLeaseSettled().then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(4_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(settled).toBe(true)
  })
})
