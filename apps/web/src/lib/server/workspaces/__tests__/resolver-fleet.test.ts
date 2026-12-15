/**
 * The resolver with a fleet id: the directory first, the registry only for
 * what the directory does not hold, and never while the control database is
 * failing. Without a fleet id every lookup takes the registry path it always
 * has, which the last suite pins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const resolveWorkspaceByHostname = vi.fn()
const resolveWorkspaceById = vi.fn()
const listActiveWorkspaces = vi.fn()

vi.mock('@/lib/server/config', () => ({ config: { workspaceRegistryTtlMs: 30_000 } }))
vi.mock('../pool-cache', () => ({ acquireWorkspacePool: vi.fn() }))
vi.mock('../registry', async (importOriginal) => ({
  normalizeHostHeader: (await importOriginal<typeof import('../registry')>()).normalizeHostHeader,
  clustersOf: (await importOriginal<typeof import('../registry')>()).clustersOf,
  resolveWorkspaceByHostname,
  resolveWorkspaceById,
  listActiveWorkspaces,
}))

const directory = {
  host: new Map<string, unknown>(),
  key: new Map<string, unknown>(),
  active: null as unknown,
  down: false,
}
vi.mock('../directory', () => ({
  directoryHost: (h: string) => directory.host.get(h),
  directoryWorkspace: (k: string) => directory.key.get(k),
  directoryActive: () => directory.active,
  directoryControlDown: () => directory.down,
}))

const OK = { kind: 'ok', workspace: { workspaceKey: 'ws1', revision: 1 } }

async function load() {
  return import('../resolver')
}

beforeEach(async () => {
  vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
  vi.stubEnv('QUACKBACK_FLEET_ID', 'fleet-a')
  vi.clearAllMocks()
  directory.host.clear()
  directory.key.clear()
  directory.active = null
  directory.down = false
  const resolver = await load()
  resolver.invalidateWorkspaceCache()
  resolver.__resetClusterCheckForTests()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('host lookup with a fleet id', () => {
  it('answers from the directory without touching the registry', async () => {
    directory.host.set('ws1.example.com', OK)
    const { lookupWorkspaceByHost } = await load()
    expect(await lookupWorkspaceByHost('WS1.example.com:443')).toBe(OK)
    expect(resolveWorkspaceByHostname).not.toHaveBeenCalled()
  })

  it('falls through to the registry, filtered to this fleet, for a host created since the last pull', async () => {
    resolveWorkspaceByHostname.mockResolvedValue(OK)
    const { lookupWorkspaceByHost } = await load()
    expect(await lookupWorkspaceByHost('new.example.com')).toBe(OK)
    expect(resolveWorkspaceByHostname).toHaveBeenCalledWith('new.example.com', undefined, 'fleet-a')
  })

  it('passes another fleet’s answer through, and caches it like a miss', async () => {
    vi.useFakeTimers()
    const other = { kind: 'other_fleet', workspaceKey: 'wsb', hostname: 'b.example.com' }
    resolveWorkspaceByHostname.mockResolvedValue(other)
    const { lookupWorkspaceByHost } = await load()
    expect(await lookupWorkspaceByHost('b.example.com')).toEqual(other)
    await lookupWorkspaceByHost('b.example.com')
    expect(resolveWorkspaceByHostname).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(5_001)
    await lookupWorkspaceByHost('b.example.com')
    expect(resolveWorkspaceByHostname).toHaveBeenCalledTimes(2)
  })

  it('looks an unknown host up at most once per five seconds', async () => {
    vi.useFakeTimers()
    resolveWorkspaceByHostname.mockResolvedValue({
      kind: 'unknown_host',
      hostname: 'x.example.com',
    })
    const { lookupWorkspaceByHost } = await load()
    await lookupWorkspaceByHost('x.example.com')
    vi.advanceTimersByTime(4_000)
    await lookupWorkspaceByHost('x.example.com')
    expect(resolveWorkspaceByHostname).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1_001)
    await lookupWorkspaceByHost('x.example.com')
    expect(resolveWorkspaceByHostname).toHaveBeenCalledTimes(2)
  })

  it('does not fall through while the control database is failing, and says it cannot tell', async () => {
    // "Gone" and "on another fleet" look the same while the registry is
    // unreachable, so the answer is "try again", never "no workspace here".
    directory.down = true
    const { lookupWorkspaceByHost } = await load()
    expect(await lookupWorkspaceByHost('new.example.com')).toEqual({
      kind: 'registry_unavailable',
      hostname: 'new.example.com',
    })
    expect(resolveWorkspaceByHostname).not.toHaveBeenCalled()
  })

  it('still serves a fallthrough answer it cached before the control database failed', async () => {
    resolveWorkspaceByHostname.mockResolvedValue(OK)
    const { lookupWorkspaceByHost } = await load()
    await lookupWorkspaceByHost('new.example.com')
    directory.down = true
    expect(await lookupWorkspaceByHost('new.example.com')).toBe(OK)
    expect(resolveWorkspaceByHostname).toHaveBeenCalledTimes(1)
  })

  it('prefers the directory over a fallthrough answer cached earlier', async () => {
    resolveWorkspaceByHostname.mockResolvedValue(OK)
    const { lookupWorkspaceByHost } = await load()
    await lookupWorkspaceByHost('ws1.example.com')
    const suspended = {
      kind: 'suspended',
      workspaceKey: 'ws1',
      hostname: 'ws1.example.com',
      reason: 'admin',
    }
    directory.host.set('ws1.example.com', suspended)
    expect(await lookupWorkspaceByHost('ws1.example.com')).toBe(suspended)
  })
})

describe('id lookup with a fleet id', () => {
  it('answers from the directory, and falls through filtered to this fleet', async () => {
    directory.key.set('ws1', OK)
    const { lookupWorkspaceById, readWorkspaceById } = await load()
    expect(await lookupWorkspaceById('ws1')).toBe(OK)
    expect(await readWorkspaceById('ws1')).toBe(OK)
    expect(resolveWorkspaceById).not.toHaveBeenCalled()

    resolveWorkspaceById.mockResolvedValue({
      kind: 'other_fleet',
      workspaceKey: 'wsb',
      hostname: '',
    })
    expect(await lookupWorkspaceById('wsb')).toMatchObject({ kind: 'other_fleet' })
    expect(await readWorkspaceById('wsb')).toMatchObject({ kind: 'other_fleet' })
    expect(resolveWorkspaceById).toHaveBeenCalledWith('wsb', undefined, 'fleet-a')
  })

  it('does not fall through while the control database is failing', async () => {
    directory.down = true
    const { lookupWorkspaceById, readWorkspaceById } = await load()
    expect(await lookupWorkspaceById('wsb')).toEqual({
      kind: 'registry_unavailable',
      workspaceKey: 'wsb',
    })
    expect(await readWorkspaceById('wsb')).toEqual({
      kind: 'registry_unavailable',
      workspaceKey: 'wsb',
    })
    expect(resolveWorkspaceById).not.toHaveBeenCalled()
  })
})

describe('the fleet listing', () => {
  it('reads the directory once it has loaded', async () => {
    const active = { workspaces: [OK.workspace], refused: [] }
    directory.active = active
    const { listServedWorkspaces } = await load()
    expect(await listServedWorkspaces()).toBe(active)
    expect(listActiveWorkspaces).not.toHaveBeenCalled()
  })

  it('reads the registry, narrowed to this fleet, before the first pull', async () => {
    listActiveWorkspaces.mockResolvedValue({ workspaces: [], refused: [] })
    const { listServedWorkspaces } = await load()
    await listServedWorkspaces()
    expect(listActiveWorkspaces).toHaveBeenCalledWith(undefined, 'fleet-a')
  })
})

describe('the fleet listing without a fleet id', () => {
  beforeEach(() => {
    vi.stubEnv('QUACKBACK_FLEET_ID', '')
  })

  const row = (key: string, clusterId: string | null) => ({
    workspaceKey: key,
    physical: { catalogName: null, catalogOid: null, clusterId },
  })

  it('lists every row while they all name one cluster (rows naming none, or an empty one, do not count)', async () => {
    const listed = {
      workspaces: [row('a', 'c1'), row('b', 'c1'), row('n', null), row('e', '')],
      refused: [],
    }
    listActiveWorkspaces.mockResolvedValue(listed)
    const { listServedWorkspaces } = await load()
    expect(await listServedWorkspaces()).toBe(listed)
  })

  it('lists nothing, on every call, once the rows span two clusters', async () => {
    listActiveWorkspaces.mockResolvedValue({
      workspaces: [row('a', 'c1'), row('b', 'c2')],
      refused: [],
    })
    const { listServedWorkspaces } = await load()
    const withheld = { workspaces: [], refused: [], withheld: 'multiple_clusters' }
    expect(await listServedWorkspaces()).toEqual(withheld)
    expect(await listServedWorkspaces()).toEqual(withheld)
    expect(listActiveWorkspaces).toHaveBeenCalledTimes(2)
  })

  it('answers the guard from the same count, reused for 30 seconds', async () => {
    vi.useFakeTimers()
    listActiveWorkspaces.mockResolvedValue({ workspaces: [row('a', 'c1')], refused: [] })
    const { clusterGuardTripped } = await load()
    expect(await clusterGuardTripped()).toBe(false)
    listActiveWorkspaces.mockResolvedValue({
      workspaces: [row('a', 'c1'), row('b', 'c2')],
      refused: [],
    })
    expect(await clusterGuardTripped()).toBe(false)
    vi.advanceTimersByTime(30_000)
    expect(await clusterGuardTripped()).toBe(true)
    expect(listActiveWorkspaces).toHaveBeenCalledTimes(2)
  })

  it('keeps the last answer (initially not tripped) when the listing fails or is slow', async () => {
    vi.useFakeTimers()
    listActiveWorkspaces.mockRejectedValueOnce(new Error('control database down'))
    const { clusterGuardTripped } = await load()
    expect(await clusterGuardTripped()).toBe(false)

    // A slow listing: the caller answers from the last count after the wait.
    listActiveWorkspaces.mockImplementationOnce(() => new Promise(() => {}))
    const slow = clusterGuardTripped()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await slow).toBe(false)
  })

  it('shares one listing between concurrent callers', async () => {
    let finish!: (v: unknown) => void
    listActiveWorkspaces.mockImplementationOnce(() => new Promise((r) => (finish = r)))
    const { clusterGuardTripped } = await load()
    const both = Promise.all([clusterGuardTripped(), clusterGuardTripped()])
    finish({ workspaces: [row('a', 'c1'), row('b', 'c2')], refused: [] })
    expect(await both).toEqual([true, true])
    expect(listActiveWorkspaces).toHaveBeenCalledTimes(1)
  })

  it('refuses to read a workspace by id once the rows span two clusters', async () => {
    listActiveWorkspaces.mockResolvedValue({
      workspaces: [row('a', 'c1'), row('b', 'c2')],
      refused: [],
    })
    resolveWorkspaceById.mockResolvedValue(OK)
    const { readWorkspaceById } = await load()
    expect(await readWorkspaceById('a')).toEqual({
      kind: 'registry_unavailable',
      workspaceKey: 'a',
    })
    expect(resolveWorkspaceById).not.toHaveBeenCalled()
  })
})

describe('without a fleet id', () => {
  beforeEach(() => {
    vi.stubEnv('QUACKBACK_FLEET_ID', '')
    // A directory left behind must not be read by a process with no fleet id.
    directory.host.set('ws1.example.com', { kind: 'suspended' })
    directory.key.set('ws1', { kind: 'suspended' })
    directory.active = { workspaces: [], refused: [] }
    directory.down = true
  })

  it('takes the registry path for every reader, called exactly as before fleets existed', async () => {
    resolveWorkspaceByHostname.mockResolvedValue(OK)
    resolveWorkspaceById.mockResolvedValue(OK)
    listActiveWorkspaces.mockResolvedValue({ workspaces: [], refused: [] })
    const { listServedWorkspaces, lookupWorkspaceByHost, lookupWorkspaceById, readWorkspaceById } =
      await load()
    expect(await lookupWorkspaceByHost('ws1.example.com')).toBe(OK)
    expect(resolveWorkspaceByHostname).toHaveBeenCalledWith('ws1.example.com')
    expect(await lookupWorkspaceById('ws1')).toBe(OK)
    expect(await readWorkspaceById('ws1')).toBe(OK)
    expect(resolveWorkspaceById).toHaveBeenCalledWith('ws1')
    await listServedWorkspaces()
    expect(listActiveWorkspaces).toHaveBeenCalledWith()
  })
})
