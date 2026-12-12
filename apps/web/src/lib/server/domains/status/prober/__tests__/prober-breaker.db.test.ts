/**
 * Real-Postgres proof that the circuit breaker is stored, not held in one
 * process: a breaker one process opens is read by another, renewing never
 * shortens it, and while it is open the in-process backend refuses a Down
 * (writing nothing) but still writes an Up that recovers the monitor.
 *
 * The processes run on their own connections and commit, so the tables are
 * copies in a schema of this suite's own, dropped at the end. Events are
 * stubbed: the copy has no outbox.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { StatusComponentId } from '@quackback/ids'

const scratch = vi.hoisted(() => ({
  schema: `prober_breaker_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  db: null as unknown,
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

const emitted = vi.hoisted(() => ({ emit: vi.fn() }))
vi.mock('@/lib/server/events/emit', () => emitted)

import {
  eq,
  statusComponents,
  statusMonitorDowntimes,
  statusMonitorSources,
  statusMonitorSourceState,
  statusMonitorState,
} from '@/lib/server/db'
import { clearFleetStateRefusal, fleetStateRefusals } from '../../status.fleet-state'
import { singleDatabaseSourceRegistry } from '../../status.monitor-sources'
import { createRegistrySourceRegistry } from '../prober-registry'
import { createInProcessBackend, type ProberBackend, type ProberVerdict } from '../prober-backend'
import { singleDatabaseDiscovery } from '../prober-discovery'
import { createDatabaseLeaseStore } from '../prober-lease'

const { schema } = scratch
const TABLES = [
  'status_monitor_sources',
  'status_monitor_leases',
  'status_monitor_prober_claims',
  'status_components',
  // A new downtime reads the incident it may reopen.
  'status_incidents',
  'status_monitor_state',
  'status_monitor_source_state',
  'status_monitor_downtimes',
  // A Down reads whether maintenance holds the monitor.
  'status_maintenance_windows',
  'status_incident_components',
  // An Up looks for conversations linked to the downtime it ends.
  'status_incident_conversations',
]
const SOURCE = 'builtin'
const WS = '__single__'

let admin: postgres.Sql | null = null
let pool: postgres.Sql | null = null
let otherPool: postgres.Sql | null = null
let available = false
try {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('no test database')
  admin = postgres(url, { max: 2, onnotice: () => {} })
  await admin.unsafe(`create schema ${schema}`)
  for (const table of TABLES) {
    await admin.unsafe(`create table ${schema}."${table}" (like public."${table}" including all)`)
  }
  pool = postgres(url, {
    max: 4,
    onnotice: () => {},
    connection: { search_path: schema, application_name: schema },
  })
  scratch.db = drizzle(pool)
  // A second process: its own connection, reading what the first committed.
  otherPool = postgres(url, {
    max: 1,
    onnotice: () => {},
    connection: { search_path: schema, application_name: `${schema}_b` },
  })
  available = true
} catch (error) {
  // A test database that cannot be used fails this file. It never skips.
  throw testDatabaseUnusable(error)
}

const db = pool ? drizzle(pool) : null
const other = otherPool ? drizzle(otherPool) : null

afterAll(async () => {
  await pool?.end()
  await otherPool?.end()
  await admin?.unsafe(`drop schema if exists ${schema} cascade`).catch(() => {})
  await admin?.end()
})

function backend(owner: string): ProberBackend {
  return createInProcessBackend({
    sourceId: SOURCE,
    owner,
    leaseStore: createDatabaseLeaseStore({ stampWorkspaceKey: WS }),
    discovery: singleDatabaseDiscovery,
    scoped: (_key, fn) => fn(),
  })
}

describe.skipIf(!available)('prober circuit breaker (real Postgres)', () => {
  let monitor: StatusComponentId

  beforeEach(async () => {
    for (const table of [...TABLES].reverse())
      await admin!.unsafe(`delete from ${schema}."${table}"`)
    await db!.insert(statusMonitorSources).values({ id: SOURCE, kind: 'probe' })
    const [row] = await db!
      .insert(statusComponents)
      .values({
        name: 'Acme API',
        checkType: 'http',
        checkConfig: { url: 'https://example.com/health' },
        intervalSeconds: 60,
      })
      .returning({ id: statusComponents.id })
    monitor = row.id
  })

  async function storedUntil(): Promise<Date | null> {
    const [row] = await other!
      .select({ until: statusMonitorSources.breakerOpenUntil })
      .from(statusMonitorSources)
      .where(eq(statusMonitorSources.id, SOURCE))
    return row?.until ?? null
  }

  it('is stored on the source row, so another process reads it open', async () => {
    const a = backend('owner-a')
    const b = backend('owner-b')
    expect(await b.breaker.openUntil()).toBeNull()

    const until = await a.breaker.open(60_000)
    // On the database clock: about a minute from now.
    expect(until!.getTime() - Date.now()).toBeGreaterThan(50_000)
    expect(until!.getTime() - Date.now()).toBeLessThanOrEqual(61_000)
    expect(await storedUntil()).toEqual(until)
    expect(await b.breaker.openUntil()).toEqual(until)
  })

  it('a renewal never shortens it, and once it lapses it reads closed', async () => {
    const a = backend('owner-a')
    const long = await a.breaker.open(60_000)
    expect(await a.breaker.open(1_000)).toEqual(long)

    await db!
      .update(statusMonitorSources)
      .set({ breakerOpenUntil: new Date(Date.now() - 1_000) })
      .where(eq(statusMonitorSources.id, SOURCE))
    expect(await backend('owner-b').breaker.openUntil()).toBeNull()
    expect(await singleDatabaseSourceRegistry.openBreaker('missing', 1_000)).toBeNull()
  })

  it('while open, a Down is refused with nothing written and an Up still recovers', async () => {
    const a = backend('owner-a')
    const { grants } = await a.lease.claim()
    const epoch = grants[0].epoch
    const flip = (verdict: 'up' | 'down'): ProberVerdict => ({
      componentId: monitor,
      sourceId: SOURCE,
      verdict,
      epoch,
      configRevision: 0,
      observedAt: new Date(),
      firstFailedAt: verdict === 'down' ? new Date(Date.now() - 60_000) : null,
      rootCause: verdict === 'down' ? 'timeout' : null,
      sample: null,
      leaseLive: true,
    })

    // Closed: a Down confirms.
    expect(await a.recordSourceVerdict(WS, flip('down'))).toMatchObject({ transition: 'down' })

    // Another process opens the breaker.
    await backend('owner-b').breaker.open(60_000)
    const before = await db!.select().from(statusMonitorSourceState)
    expect(await a.recordSourceVerdict(WS, flip('down'))).toEqual({
      written: false,
      reason: 'breaker_open',
    })
    expect(await db!.select().from(statusMonitorSourceState)).toEqual(before)

    const up = await a.recordSourceVerdict(WS, flip('up'))
    expect(up).toMatchObject({ written: true, transition: 'up' })
    const [state] = await db!.select().from(statusMonitorState)
    expect(state.state).toBe('up')

    // A new Down while still open writes nothing at all.
    expect(await a.recordSourceVerdict(WS, flip('down'))).toMatchObject({ reason: 'breaker_open' })
    expect(await db!.select().from(statusMonitorDowntimes)).toHaveLength(1)
    const [source] = await db!.select().from(statusMonitorSourceState)
    expect(source.verdict).toBe('up')

    // Once it lapses, the re-confirmed Down records normally, its post_at
    // counted from this confirmation (at least 5 minutes from now).
    await db!
      .update(statusMonitorSources)
      .set({ breakerOpenUntil: new Date(Date.now() - 1_000) })
      .where(eq(statusMonitorSources.id, SOURCE))
    expect(await a.recordSourceVerdict(WS, flip('down'))).toMatchObject({ transition: 'down' })
    const open = (await db!.select().from(statusMonitorDowntimes)).filter((d) => !d.endedAt)
    expect(open).toHaveLength(1)
    expect(open[0].postAt!.getTime() - Date.now()).toBeGreaterThan(4 * 60_000)
  })
})

describe.skipIf(!available)('a fleet whose breaker table is missing (real Postgres)', () => {
  let monitor: StatusComponentId

  beforeEach(async () => {
    for (const table of [...TABLES].reverse())
      await admin!.unsafe(`delete from ${schema}."${table}"`)
    await db!.insert(statusMonitorSources).values({ id: SOURCE, kind: 'probe' })
    const [row] = await db!
      .insert(statusComponents)
      .values({
        name: 'Acme API',
        checkType: 'http',
        checkConfig: { url: 'https://example.com/health' },
        intervalSeconds: 60,
      })
      .returning({ id: statusComponents.id })
    monitor = row.id
    emitted.emit.mockClear()
  })

  it('confirms no Down and raises nothing, and never reads the shared breaker', async () => {
    // The registry has its sources but not cp_monitor_fleet_breakers; the
    // shared breaker on the source row is closed.
    const registrySql = ((strings: TemplateStringsArray) =>
      strings.join('?').includes('cp_monitor_fleet_breakers')
        ? Promise.reject(Object.assign(new Error('relation does not exist'), { code: '42P01' }))
        : Promise.resolve([
            { id: SOURCE, kind: 'probe', label: null, region: null, enabled: true, shard_count: 1 },
          ])) as unknown as postgres.Sql
    const a = createInProcessBackend({
      sourceId: SOURCE,
      owner: 'owner-a',
      leaseStore: createDatabaseLeaseStore({ stampWorkspaceKey: WS }),
      discovery: singleDatabaseDiscovery,
      scoped: (_key, fn) => fn(),
      registry: createRegistrySourceRegistry(registrySql, 'fleet-a'),
    })
    try {
      const { grants } = await a.lease.claim()
      const result = await a.recordSourceVerdict(WS, {
        componentId: monitor,
        sourceId: SOURCE,
        verdict: 'down',
        epoch: grants[0].epoch,
        configRevision: 0,
        observedAt: new Date(),
        firstFailedAt: new Date(Date.now() - 60_000),
        rootCause: 'timeout',
        sample: null,
        leaseLive: true,
      })
      expect(result).toEqual({ written: false, reason: 'breaker_open' })
      expect(await db!.select().from(statusMonitorSourceState)).toEqual([])
      expect(await db!.select().from(statusMonitorDowntimes)).toEqual([])
      expect(emitted.emit).not.toHaveBeenCalled()
      expect(fleetStateRefusals()).toContain('breakers')
      await expect(a.breaker.open(60_000)).rejects.toMatchObject({ code: '42P01' })
    } finally {
      clearFleetStateRefusal('breakers')
    }
  })
})
