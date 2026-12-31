/**
 * Two locations checking one monitor, end to end on real Postgres: one
 * prober in process (`loc_a`) and one in another place over the HTTP
 * interface (`loc_b`), each holding its own lease and writing its own
 * verdicts. One location Down and the other Up keeps a 2 of 2 monitor Up and
 * takes a 1 of 2 monitor Down; a location that drops out mid-outage never
 * brings it back Up; and the plan's locations per monitor decide who checks.
 *
 * Tables are copies in a schema of this suite's own, dropped at the end.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'

const scratch = vi.hoisted(() => ({
  schema: `prober_two_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  db: null as unknown,
  maxLocations: null as number | null,
}))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const target = scratch.db as Record<string | symbol, unknown>
        const value = target[prop]
        return typeof value === 'function' ? value.bind(target) : value
      },
    }
  ),
}))
vi.mock('@/lib/server/events/emit', () => ({ emit: vi.fn() }))
vi.mock('@/lib/server/domains/settings/tier-limits.service', async () => {
  const { OSS_TIER_LIMITS } = await import('@/lib/server/domains/settings/tier-limits.types')
  return {
    getTierLimits: async () => ({
      ...OSS_TIER_LIMITS,
      maxStatusMonitorLocations: scratch.maxLocations,
    }),
  }
})

import {
  eq,
  statusComponents,
  statusMonitorDowntimes,
  statusMonitorSources,
  statusMonitorState,
} from '@/lib/server/db'
import { SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import { monitorLocationRows } from '../../status.monitor-locations'
import { singleDatabaseSourceRegistry } from '../../status.monitor-sources'
import { createInProcessBackend, type ProberBackend } from '../prober-backend'
import { singleDatabaseDiscovery } from '../prober-discovery'
import { singleDatabaseProberState } from '../prober-local'
import type { LeaseGrant } from '../prober-lease'
import {
  KEY_B,
  hashProberKey,
  loopbackHttpBackend,
  openScratch,
  testProberApi,
} from './prober-http-harness'

const WS = SINGLE_WORKSPACE_KEY
const db = await openScratch(scratch.schema, scratch)
afterAll(() => db.close())

interface Location {
  backend: ProberBackend
  grants: LeaseGrant[]
}

async function start(backend: ProberBackend): Promise<Location> {
  const { shardCount, grants } = await backend.lease.claim()
  expect(grants).toHaveLength(1)
  await backend.assignments({ shardCount, grants })
  return { backend, grants }
}

async function addMonitor(downQuorum: number | null, checkSources: string[] | null = null) {
  const [row] = await db
    .db!.insert(statusComponents)
    .values({
      name: 'Acme API',
      checkType: 'http',
      checkConfig: { url: 'https://example.com/health' },
      intervalSeconds: 60,
      downQuorum,
      checkSources,
    })
    .returning({ id: statusComponents.id })
  return row.id
}

function say(at: Location, componentId: StatusComponentId, flip: 'up' | 'down') {
  return at.backend.recordSourceVerdict(WS, {
    componentId,
    sourceId: at.backend.sourceId,
    verdict: flip,
    epoch: at.grants[0].epoch,
    configRevision: 0,
    observedAt: new Date(),
    firstFailedAt: flip === 'down' ? new Date(Date.now() - 60_000) : null,
    rootCause: flip === 'down' ? 'HTTP 503' : null,
    sample: null,
    leaseLive: true,
  })
}

async function stateOf(componentId: StatusComponentId) {
  const [row] = await db
    .db!.select()
    .from(statusMonitorState)
    .where(eq(statusMonitorState.componentId, componentId))
  return row
}

describe.skipIf(!db.available)('two locations, one in process and one over HTTP', () => {
  let a: Location
  let b: Location
  const api = testProberApi()
  const local = () =>
    createInProcessBackend({
      sourceId: 'loc_a',
      owner: 'here',
      leaseStore: singleDatabaseProberState.leaseStore,
      registry: singleDatabaseProberState.registry,
      discovery: singleDatabaseDiscovery,
      scoped: (_key, fn) => fn(),
    })
  const remote = () => loopbackHttpBackend(api, { sourceId: 'loc_b', key: KEY_B, owner: 'there' })

  beforeEach(async () => {
    scratch.maxLocations = null
    await db.reset()
    await db.db!.insert(statusMonitorSources).values([
      { id: 'loc_a', kind: 'probe', label: 'Netherlands' },
      { id: 'loc_b', kind: 'probe', label: 'Virginia', keyHash: hashProberKey(KEY_B) },
    ])
  })

  it('keeps a 2 of 2 monitor Up while one location is Down, and takes it Down when both are', async () => {
    const monitor = await addMonitor(null)
    a = await start(local())
    b = await start(remote())
    await say(a, monitor, 'up')
    await say(b, monitor, 'up')
    expect((await stateOf(monitor)).state).toBe('up')

    expect(await say(b, monitor, 'down')).toEqual({
      written: true,
      transition: null,
      downtimeId: null,
    })
    expect((await stateOf(monitor)).state).toBe('up')
    expect(await db.db!.select().from(statusMonitorDowntimes)).toEqual([])

    expect(await say(a, monitor, 'down')).toMatchObject({ written: true, transition: 'down' })
    const down = await stateOf(monitor)
    expect(down).toMatchObject({ state: 'down', quorumRequired: 2, quorumTotal: 2 })
    expect([...down.quorumSourceIds].sort()).toEqual(['loc_a', 'loc_b'])
  })

  it('takes a 1 of 2 monitor Down when one location is Down and the other Up', async () => {
    const monitor = await addMonitor(1)
    a = await start(local())
    b = await start(remote())
    await say(a, monitor, 'up')
    await say(b, monitor, 'up')
    expect(await say(b, monitor, 'down')).toMatchObject({ written: true, transition: 'down' })
    expect(await stateOf(monitor)).toMatchObject({
      state: 'down',
      quorumRequired: 1,
      quorumTotal: 2,
    })
    // The monitor page's rows: what each location says.
    const rows = await monitorLocationRows(monitor, Date.now(), singleDatabaseSourceRegistry)
    expect(rows?.map((r) => [r.sourceId, r.label, r.verdict])).toEqual([
      ['loc_a', 'Netherlands', 'up'],
      ['loc_b', 'Virginia', 'down'],
    ])
    expect(rows?.[0].series).toHaveLength(24)
    // Up again only once no location says Down.
    expect(await say(b, monitor, 'up')).toMatchObject({ transition: 'up' })
  })

  it('never brings a monitor back Up because a location dropped out mid-outage', async () => {
    const monitor = await addMonitor(1)
    a = await start(local())
    b = await start(remote())
    await say(a, monitor, 'down')
    await say(b, monitor, 'down')
    expect((await stateOf(monitor)).state).toBe('down')

    // The remote location gives its lease up (or loses its network).
    await b.backend.lease.release(b.grants)
    expect(await say(a, monitor, 'up')).toEqual({
      written: true,
      transition: null,
      downtimeId: null,
    })
    expect((await stateOf(monitor)).state).toBe('down')

    // Back, it re-asserts what it sees, and only then is the monitor Up.
    b = await start(remote())
    expect(await say(b, monitor, 'up')).toMatchObject({ written: true, transition: 'up' })
  })

  it("is checked only from the plan's number of locations", async () => {
    scratch.maxLocations = 1
    const monitor = await addMonitor(null, ['loc_b', 'loc_a'])
    a = await start(local())
    b = await start(remote())
    expect(await say(a, monitor, 'down')).toEqual({
      written: false,
      reason: 'source_not_assigned',
    })
    expect(await say(b, monitor, 'down')).toMatchObject({ written: true, transition: 'down' })
    expect(await stateOf(monitor)).toMatchObject({ quorumRequired: 1, quorumTotal: 1 })
    // Checked from one location: the page shows no location rows.
    expect(await monitorLocationRows(monitor, Date.now(), singleDatabaseSourceRegistry)).toBeNull()
  })
})
