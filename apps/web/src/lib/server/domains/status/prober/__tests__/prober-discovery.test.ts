import { describe, expect, it, vi } from 'vitest'
import { createIndexDiscovery, singleDatabaseDiscovery } from '../prober-discovery'
import { createInProcessBackend, probeAvailability } from '../prober-backend'
import type { MonitorSource } from '../../status.monitor-sources'

describe('single-database discovery', () => {
  it('is the one workspace there is', async () => {
    expect(await singleDatabaseDiscovery.workspaces()).toEqual(['__single__'])
  })
})

describe('monitoring index discovery', () => {
  function setup(rows: Array<[string, number]>) {
    let now = 0
    const index = { rows }
    const list = vi.fn(async () =>
      index.rows.map(([workspaceKey, configRevision]) => ({ workspaceKey, configRevision }))
    )
    const changed: string[] = []
    const discovery = createIndexDiscovery({
      list,
      onChanged: (key) => changed.push(key),
      now: () => now,
      refreshMs: 15_000,
    })
    return { discovery, list, index, changed, advance: (ms: number) => (now += ms) }
  }

  it('returns the indexed workspaces, reading the index at most once per refresh window', async () => {
    const t = setup([
      ['ws_acme', 1],
      ['ws_beta', 4],
    ])
    expect(await t.discovery.workspaces()).toEqual(['ws_acme', 'ws_beta'])
    expect(await t.discovery.hasMonitors()).toBe(true)
    t.advance(14_999)
    await t.discovery.workspaces()
    expect(t.list).toHaveBeenCalledTimes(1)
    t.advance(1)
    await t.discovery.workspaces()
    expect(t.list).toHaveBeenCalledTimes(2)
  })

  it('has no monitors when the index is empty', async () => {
    expect(await setup([]).discovery.hasMonitors()).toBe(false)
  })

  it('reports a moved revision, a new workspace and one that left, and nothing on the first read', async () => {
    const t = setup([
      ['ws_acme', 1],
      ['ws_beta', 4],
    ])
    await t.discovery.refresh()
    expect(t.changed).toEqual([])
    t.index.rows = [
      ['ws_acme', 2],
      ['ws_new', 1],
    ]
    await t.discovery.refresh()
    expect(t.changed).toEqual(['ws_acme', 'ws_new', 'ws_beta'])
    t.changed.length = 0
    await t.discovery.refresh()
    expect(t.changed).toEqual([])
  })

  it('reports a workspace that could not be loaded again on the next read, while it is indexed', async () => {
    const t = setup([['ws_acme', 1]])
    await t.discovery.refresh()
    t.discovery.noteLoadFailed!('ws_acme')
    t.discovery.noteLoadFailed!('ws_left')
    await t.discovery.refresh()
    expect(t.changed).toEqual(['ws_acme'])
    await t.discovery.refresh()
    expect(t.changed).toEqual(['ws_acme'])
  })

  it('runs one read at a time, and keeps the last answer when a read fails', async () => {
    const t = setup([['ws_acme', 1]])
    await Promise.all([t.discovery.refresh(), t.discovery.refresh(), t.discovery.workspaces()])
    expect(t.list).toHaveBeenCalledTimes(1)
    t.list.mockRejectedValueOnce(new Error('registry unreachable'))
    await expect(t.discovery.refresh()).rejects.toThrow('registry unreachable')
    expect(await t.discovery.workspaces()).toEqual(['ws_acme'])
  })
})

describe('a workspace that fails to load', () => {
  it('is reported to discovery so it is retried on the next index read', async () => {
    const noteLoadFailed = vi.fn()
    const backend = createInProcessBackend({
      sourceId: 'builtin',
      owner: 'owner-a',
      leaseStore: {} as never,
      registry: {} as never,
      discovery: {
        workspaces: async () => ['ws_acme'],
        hasMonitors: async () => true,
        noteLoadFailed,
      },
      scoped: async () => {
        throw new Error('workspace database unreachable')
      },
    })
    const [result] = await backend.assignments({
      shardCount: 1,
      grants: [{ shard: 0, epoch: 3, token: 't' }],
    })
    expect(result).toMatchObject({ workspaceKey: 'ws_acme', status: 'error' })
    expect(noteLoadFailed).toHaveBeenCalledWith('ws_acme')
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
