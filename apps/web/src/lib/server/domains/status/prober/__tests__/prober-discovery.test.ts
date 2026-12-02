import { describe, expect, it, vi } from 'vitest'
import { createRegistryDiscovery, singleDatabaseDiscovery } from '../prober-discovery'
import { probeAvailability } from '../prober-backend'
import type { MonitorSource } from '../../status.monitor-sources'

describe('single-database discovery', () => {
  it('is the one workspace there is', async () => {
    expect(await singleDatabaseDiscovery.workspaces()).toEqual(['__single__'])
  })
})

describe('registry discovery', () => {
  function setup(keys: string[], withMonitors: Set<string>) {
    let now = 0
    const registry = { keys }
    const hasCheckedMonitors = vi.fn(async (key: string) => withMonitors.has(key))
    const listWorkspaces = vi.fn(async () => registry.keys)
    const discovery = createRegistryDiscovery({
      listWorkspaces,
      hasCheckedMonitors,
      now: () => now,
      recheckMs: 600_000,
      checksPerPass: 2,
      listTtlMs: 60_000,
    })
    return {
      discovery,
      hasCheckedMonitors,
      listWorkspaces,
      registry,
      advance: (ms: number) => (now += ms),
    }
  }

  it('asks a few workspaces per pass and returns those with monitors', async () => {
    const t = setup(['ws_a', 'ws_b', 'ws_c', 'ws_d'], new Set(['ws_b', 'ws_d']))
    expect(await t.discovery.workspaces()).toEqual(['ws_b'])
    expect(t.hasCheckedMonitors.mock.calls.map((c) => c[0])).toEqual(['ws_a', 'ws_b'])
    expect(await t.discovery.workspaces()).toEqual(['ws_b', 'ws_d'])
    expect(t.hasCheckedMonitors).toHaveBeenCalledTimes(4)
    // Every answer is fresh: nothing is asked again until it ages.
    expect(await t.discovery.workspaces()).toEqual(['ws_b', 'ws_d'])
    expect(t.hasCheckedMonitors).toHaveBeenCalledTimes(4)
    t.advance(600_000)
    await t.discovery.workspaces()
    expect(t.hasCheckedMonitors).toHaveBeenCalledTimes(6)
  })

  it('reads the registry at most once per listing window', async () => {
    const t = setup(['ws_a'], new Set())
    await t.discovery.workspaces()
    await t.discovery.workspaces()
    expect(t.listWorkspaces).toHaveBeenCalledTimes(1)
    t.advance(60_000)
    await t.discovery.workspaces()
    expect(t.listWorkspaces).toHaveBeenCalledTimes(2)
  })

  it('picks up a monitor added to a workspace with none when invalidated', async () => {
    const monitored = new Set<string>()
    const t = setup(['ws_a'], monitored)
    expect(await t.discovery.workspaces()).toEqual([])
    monitored.add('ws_a')
    expect(await t.discovery.workspaces()).toEqual([])
    t.discovery.invalidate('ws_a')
    expect(await t.discovery.workspaces()).toEqual(['ws_a'])
  })

  it('finds a new workspace once invalidated, and forgets one that left the registry', async () => {
    const t = setup(['ws_a'], new Set(['ws_a', 'ws_new']))
    expect(await t.discovery.workspaces()).toEqual(['ws_a'])
    t.registry.keys = ['ws_new']
    t.discovery.invalidate('ws_new')
    expect(await t.discovery.workspaces()).toEqual(['ws_new'])
  })

  it('keeps a loaded workspace current without asking it', async () => {
    const t = setup(['ws_a'], new Set(['ws_a']))
    expect(await t.discovery.workspaces()).toEqual(['ws_a'])
    t.advance(500_000)
    t.discovery.noteLoaded('ws_a', 0)
    expect(await t.discovery.workspaces()).toEqual([])
    expect(t.hasCheckedMonitors).toHaveBeenCalledTimes(1)
  })

  it('does not ask an unreachable workspace on every pass', async () => {
    const t = setup(['ws_a'], new Set())
    t.hasCheckedMonitors.mockRejectedValue(new Error('database starting'))
    expect(await t.discovery.workspaces()).toEqual([])
    expect(await t.discovery.workspaces()).toEqual([])
    expect(t.hasCheckedMonitors).toHaveBeenCalledTimes(1)
  })
})

describe('probe availability', () => {
  const source = (id: string, overrides: Partial<MonitorSource> = {}): MonitorSource => ({
    id,
    kind: 'probe',
    label: null,
    region: null,
    enabled: true,
    shardCount: 1,
    breakerOpenUntil: null,
    ...overrides,
  })

  it('is this source with its lease, and no lease query when it is the only one', async () => {
    const liveSourceIds = vi.fn(async () => new Set<string>())
    expect(
      await probeAvailability({
        sourceId: 'builtin',
        leaseLive: true,
        sources: [
          source('builtin'),
          source('pings', { kind: 'push' }),
          source('off', { enabled: false }),
        ],
        liveSourceIds,
      })
    ).toEqual({ builtin: { kind: 'probe', leaseLive: true, breakerClosed: true } })
    expect(liveSourceIds).not.toHaveBeenCalled()
  })

  it('reads other probe sources from their leases', async () => {
    expect(
      await probeAvailability({
        sourceId: 'builtin',
        leaseLive: false,
        sources: [source('builtin'), source('loc_b'), source('loc_c')],
        liveSourceIds: async () => new Set(['loc_b']),
      })
    ).toEqual({
      builtin: { kind: 'probe', leaseLive: false, breakerClosed: true },
      loc_b: { kind: 'probe', leaseLive: true, breakerClosed: true },
      loc_c: { kind: 'probe', leaseLive: false, breakerClosed: true },
    })
  })
})
