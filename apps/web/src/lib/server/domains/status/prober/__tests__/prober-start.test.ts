/**
 * Starting the prober in this process: a single-database install starts one
 * runtime on the app database's leases; a pooled process starts none, since
 * its leases belong in the registry database.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  pooled: false,
  runtimes: [] as Array<{
    options: unknown
    start: ReturnType<typeof vi.fn>
    stop: ReturnType<typeof vi.fn>
  }>,
  leaseOptions: [] as unknown[],
}))

vi.mock('@/lib/server/config', () => ({
  config: {
    get isPooledTenancy() {
      return state.pooled
    },
  },
}))

vi.mock('../prober-runtime', () => ({
  ProberRuntime: class {
    start = vi.fn()
    stop = vi.fn(async () => {})
    constructor(public options: unknown) {
      state.runtimes.push(this as never)
    }
  },
}))

vi.mock('../prober-lease', () => ({
  createDatabaseLeaseStore: (options: unknown) => {
    state.leaseOptions.push(options)
    return {}
  },
}))

import { proberSourceId, startProber, stopProber } from '..'

describe('starting the prober', () => {
  afterEach(async () => {
    await stopProber()
    state.runtimes.length = 0
    state.leaseOptions.length = 0
    state.pooled = false
  })

  it('starts one runtime on a single database, stamping the fence in the claim', async () => {
    startProber()
    startProber()
    expect(state.runtimes).toHaveLength(1)
    expect(state.runtimes[0].start).toHaveBeenCalledTimes(1)
    expect(state.leaseOptions).toEqual([{ stampWorkspaceKey: '__single__' }])
    await stopProber()
    expect(state.runtimes[0].stop).toHaveBeenCalledTimes(1)
  })

  it('starts nothing in a pooled process', () => {
    state.pooled = true
    startProber()
    expect(state.runtimes).toHaveLength(0)
  })

  it('stops cleanly when it never started', async () => {
    await expect(stopProber()).resolves.toBeUndefined()
  })

  it('checks for the built-in source unless told otherwise', () => {
    expect(proberSourceId({})).toBe('builtin')
    expect(proberSourceId({ QUACKBACK_PROBER_SOURCE: ' loc-b ' })).toBe('loc-b')
    expect(proberSourceId({ QUACKBACK_PROBER_SOURCE: '' })).toBe('builtin')
  })
})
