/**
 * Starting the prober in this process: a single-database install starts one
 * runtime on the app database's leases; a pooled process starts one on the
 * registry database's, once it has seen the registry tables, and none when
 * they are missing.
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
  missing: [] as string[] | Error,
  preflight: null as Promise<void> | null,
  logged: [] as Array<[string, unknown]>,
}))

const log = vi.hoisted(() => ({
  child: () => ({
    error: (obj: unknown, msg: string) => state.logged.push(['error', msg]),
    warn: (obj: unknown, msg: string) => state.logged.push(['warn', msg]),
    info: () => {},
  }),
}))

vi.mock('@/lib/server/logger', () => ({ logger: log }))

vi.mock('@/lib/server/workspaces/fleet', () => ({ withWorkspaceScopeById: vi.fn() }))

vi.mock('../prober-registry', () => ({
  missingProberRegistryTables: async () => {
    await state.preflight
    if (state.missing instanceof Error) throw state.missing
    return state.missing
  },
  createRegistryLeaseStore: () => ({ registry: true }),
  createRegistrySourceRegistry: () => ({}),
  listMonitoredWorkspaces: async () => [],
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

const verifyNow = vi.hoisted(() => vi.fn(async () => 'down' as const))
vi.mock('../prober-verify', () => ({
  verifyNow,
  FreshCheckResponder: class {
    poll = async () => {}
  },
}))

import {
  POOLED_FULL_RELOAD_MS,
  proberSourceId,
  proberStatus,
  startProber,
  stopProber,
  verifyInProcess,
} from '..'

describe('starting the prober', () => {
  afterEach(async () => {
    await stopProber()
    state.runtimes.length = 0
    state.leaseOptions.length = 0
    state.pooled = false
    state.missing = []
    state.preflight = null
    state.logged.length = 0
  })

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  it('starts one runtime on a single database, stamping the fence in the claim', async () => {
    startProber()
    startProber()
    expect(state.runtimes).toHaveLength(1)
    expect(state.runtimes[0].start).toHaveBeenCalledTimes(1)
    expect(state.leaseOptions).toEqual([{ stampWorkspaceKey: '__single__' }])
    await stopProber()
    expect(state.runtimes[0].stop).toHaveBeenCalledTimes(1)
  })

  it('starts one runtime on the registry leases in a pooled process', async () => {
    state.pooled = true
    startProber()
    startProber()
    await settle()
    expect(state.runtimes).toHaveLength(1)
    expect(state.runtimes[0].start).toHaveBeenCalledTimes(1)
    const options = state.runtimes[0].options as { reloadMs: number }
    expect(options.reloadMs).toBe(POOLED_FULL_RELOAD_MS)
    expect(state.leaseOptions).toEqual([])
  })

  it('starts nothing while the registry tables are missing, says so every minute, and starts once they appear', async () => {
    vi.useFakeTimers()
    try {
      state.pooled = true
      state.missing = ['cp_monitor_fleet_prober_shards']
      startProber()
      await vi.advanceTimersByTimeAsync(0)
      expect(state.runtimes).toHaveLength(0)
      expect(state.logged).toEqual([['error', expect.stringContaining('lacks the prober tables')]])
      expect(proberStatus()).toBe('refused')

      await vi.advanceTimersByTimeAsync(60_000)
      expect(state.runtimes).toHaveLength(0)
      expect(state.logged.map(([level]) => level)).toEqual(['error', 'error'])

      state.missing = []
      await vi.advanceTimersByTimeAsync(60_000)
      expect(state.runtimes).toHaveLength(1)
      expect(state.runtimes[0].start).toHaveBeenCalledTimes(1)
      expect(proberStatus()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts nothing when stopped while it checks the registry', async () => {
    state.pooled = true
    let finish!: () => void
    state.preflight = new Promise<void>((resolve) => (finish = resolve))
    startProber()
    await stopProber()
    finish()
    await settle()
    expect(state.runtimes).toHaveLength(0)
  })

  it('waits for an unreachable registry rather than giving up', async () => {
    state.pooled = true
    state.missing = new Error('connection refused')
    startProber()
    await settle()
    expect(state.runtimes).toHaveLength(0)
    expect(state.logged.map(([level]) => level)).toEqual(['warn'])
  })

  it('stops cleanly when it never started', async () => {
    await expect(stopProber()).resolves.toBeUndefined()
  })

  it('runs a fresh check in process only for the source this prober checks for', async () => {
    expect(await verifyInProcess('__single__', 'status_component_x', 0, 'builtin')).toBeNull()
    startProber()
    expect(await verifyInProcess('__single__', 'status_component_x', 0, 'builtin')).toBe('down')
    expect(verifyNow).toHaveBeenCalledTimes(1)
    // Another source's check must leave from its own prober's addresses.
    expect(await verifyInProcess('__single__', 'status_component_x', 0, 'loc-b')).toBeNull()
    expect(verifyNow).toHaveBeenCalledTimes(1)
  })

  it('checks for the built-in source unless told otherwise', () => {
    expect(proberSourceId({})).toBe('builtin')
    expect(proberSourceId({ QUACKBACK_PROBER_SOURCE: ' loc-b ' })).toBe('loc-b')
    expect(proberSourceId({ QUACKBACK_PROBER_SOURCE: '' })).toBe('builtin')
  })
})
