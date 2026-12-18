/**
 * The pooled prober's registry tables against real Postgres: two contenders
 * for one source's shards, epochs that only grow, renew and release, the
 * shared breaker, the monitoring index read and the sync upsert.
 *
 * A schema of this suite's own stands in for the registry database, with the
 * four tables created as the registry database's migration creates them, and
 * a minimal `cp_workspace_registry` for the index's join. The last suite checks
 * that the registry's epochs tell the flush scheduler whether counts parked
 * by a lapsed lease may be kept.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import type { StatusComponentId } from '@quackback/ids'
import { clearFleetStateRefusal, fleetStateRefusals } from '../../status.fleet-state'
import { proberBreakerClosed } from '../prober-backend'
import { FlushScheduler } from '../prober-flush'
import type { FlushBatch } from '../prober-rollups'
import {
  createRegistryLeaseStore,
  createRegistrySourceRegistry,
  listMonitoredWorkspaces,
  missingProberRegistryTables,
  registrySourceKeys,
  writeWorkspaceMonitoring,
} from '../prober-registry'

const schema = `prober_registry_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
const SOURCE = 'builtin'

const DDL = `
CREATE TABLE cp_workspace_registry (
  workspace_key text PRIMARY KEY,
  state text NOT NULL,
  pg_cluster_id text
);

CREATE TABLE "cp_monitor_sources" (
  "id" text PRIMARY KEY,
  "kind" text NOT NULL,
  "label" text,
  "region" text,
  "enabled" boolean NOT NULL DEFAULT true,
  "shard_count" integer NOT NULL DEFAULT 1,
  "breaker_open_until" timestamptz,
  "key_hash" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE "cp_monitor_prober_shards" (
  "source_id" text NOT NULL REFERENCES "cp_monitor_sources"("id") ON DELETE CASCADE,
  "shard" integer NOT NULL,
  "owner" text,
  "lease_token" text,
  "epoch" bigint NOT NULL DEFAULT 0,
  "locked_until" timestamptz,
  PRIMARY KEY ("source_id", "shard")
);

CREATE TABLE "cp_monitor_fleet_prober_shards" (
  "source_id" text NOT NULL REFERENCES "cp_monitor_sources"("id") ON DELETE CASCADE,
  "fleet_id" text NOT NULL,
  "shard" integer NOT NULL,
  "owner" text,
  "lease_token" text,
  "epoch" bigint NOT NULL DEFAULT 0,
  "locked_until" timestamptz,
  PRIMARY KEY ("source_id", "fleet_id", "shard")
);

CREATE TABLE "cp_monitor_fleet_breakers" (
  "source_id" text NOT NULL REFERENCES "cp_monitor_sources"("id") ON DELETE CASCADE,
  "fleet_id" text NOT NULL,
  "breaker_open_until" timestamptz,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("source_id", "fleet_id")
);

CREATE TABLE "cp_monitor_epochs" (
  "source_id" text PRIMARY KEY,
  "epoch" bigint NOT NULL DEFAULT 0
);

CREATE TABLE "cp_workspace_monitoring" (
  "workspace_key" text PRIMARY KEY REFERENCES "cp_workspace_registry"("workspace_key") ON DELETE CASCADE,
  "checked_count" integer NOT NULL DEFAULT 0,
  "heartbeat_count" integer NOT NULL DEFAULT 0,
  "min_interval_s" integer,
  "config_revision" bigint NOT NULL DEFAULT 0,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
`

let admin: postgres.Sql | null = null
let one: postgres.Sql | null = null
let two: postgres.Sql | null = null
let available = false
try {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('no test database')
  admin = postgres(url, { max: 1, onnotice: () => {} })
  await admin.unsafe(`create schema ${schema}`)
  const scoped = (name: string) =>
    postgres(url, {
      max: 2,
      onnotice: () => {},
      connection: { search_path: schema, application_name: name, lock_timeout: 15_000 },
    })
  one = scoped(`${schema}_1`)
  two = scoped(`${schema}_2`)
  available = true
} catch (error) {
  // A test database that cannot be used fails this file. It never skips.
  throw testDatabaseUnusable(error)
}
// CI always has a database. A skip there would be a green run that proved nothing.
if (!available && process.env.CI === 'true') {
  throw new Error('prober-registry.db.test.ts needs a test database in CI, and none was reachable')
}

afterAll(async () => {
  await one?.end()
  await two?.end()
  await admin?.unsafe(`drop schema if exists ${schema} cascade`).catch(() => {})
  await admin?.end()
})

const TABLES = [
  'cp_workspace_monitoring',
  'cp_monitor_epochs',
  'cp_monitor_fleet_prober_shards',
  'cp_monitor_fleet_breakers',
  'cp_monitor_prober_shards',
  'cp_monitor_sources',
  'cp_workspace_registry',
]

describe.skipIf(!available)('the registry database tables (real Postgres)', () => {
  it('names every missing table until the migration has run', async () => {
    expect(await missingProberRegistryTables(one!)).toEqual([
      'cp_monitor_epochs',
      'cp_monitor_prober_shards',
      'cp_monitor_sources',
      'cp_workspace_monitoring',
    ])
    await one!.unsafe(DDL)
    expect(await missingProberRegistryTables(one!)).toEqual([])
  })
})

describe.skipIf(!available)('registry leases and index (real Postgres)', () => {
  beforeEach(async () => {
    if ((await missingProberRegistryTables(one!)).length > 0) await one!.unsafe(DDL)
    for (const table of TABLES) await one!.unsafe(`delete from ${table}`)
    await one!`insert into cp_monitor_sources (id, kind) values (${SOURCE}, 'probe')`
  })

  async function expire() {
    await one!`update cp_monitor_prober_shards set locked_until = now() - interval '1 minute'`
  }

  it('gives a free shard to one of two contenders claiming at once', async () => {
    const a = createRegistryLeaseStore({}, one!)
    const b = createRegistryLeaseStore({}, two!)
    const [ra, rb] = await Promise.all([a.claim(SOURCE, 'owner-a'), b.claim(SOURCE, 'owner-b')])
    expect(ra.shardCount).toBe(1)
    expect(rb.shardCount).toBe(1)
    expect(ra.grants.length + rb.grants.length).toBe(1)
    const [row] = await one!<{ owner: string }[]>`select owner from cp_monitor_prober_shards`
    expect(row!.owner).toBe(ra.grants.length ? 'owner-a' : 'owner-b')
  })

  it('takes a lapsed lease with a larger epoch, and the old owner can no longer renew', async () => {
    const a = createRegistryLeaseStore({}, one!)
    const b = createRegistryLeaseStore({}, two!)
    const first = await a.claim(SOURCE, 'owner-a')
    expect((await b.claim(SOURCE, 'owner-b')).grants).toEqual([])
    await expire()
    const second = await b.claim(SOURCE, 'owner-b')
    expect(second.grants).toHaveLength(1)
    expect(second.grants[0]!.epoch).toBeGreaterThan(first.grants[0]!.epoch)
    expect(await a.renew(SOURCE, 'owner-a', first.grants)).toEqual([])
    expect(await b.renew(SOURCE, 'owner-b', second.grants)).toEqual(second.grants)
  })

  it('never reuses an epoch, even when the shard count changes', async () => {
    const store = createRegistryLeaseStore({}, one!)
    const seen: number[] = []
    for (const shards of [1, 3, 1, 2]) {
      await one!`update cp_monitor_sources set shard_count = ${shards}`
      const claimed = await store.claim(SOURCE, 'owner-a')
      expect(claimed.shardCount).toBe(shards)
      seen.push(...claimed.grants.map((g) => g.epoch))
      await store.release(SOURCE, 'owner-a', claimed.grants)
    }
    expect(seen).toHaveLength(7)
    expect([...seen].sort((x, y) => x - y)).toEqual(seen)
    expect(new Set(seen).size).toBe(seen.length)
  })

  it('releases so a successor claims at once, and reports live sources', async () => {
    const a = createRegistryLeaseStore({}, one!)
    const b = createRegistryLeaseStore({}, two!)
    const held = await a.claim(SOURCE, 'owner-a')
    expect(await b.liveSourceIds()).toEqual(new Set([SOURCE]))
    await a.release(SOURCE, 'owner-a', held.grants)
    expect(await b.liveSourceIds()).toEqual(new Set())
    expect((await b.claim(SOURCE, 'owner-b')).grants).toHaveLength(1)
  })

  it('claims nothing for a source that is missing, disabled or not a probe source', async () => {
    const store = createRegistryLeaseStore({}, one!)
    expect(await store.claim('loc-missing', 'owner-a')).toEqual({ shardCount: 0, grants: [] })
    await one!`update cp_monitor_sources set enabled = false`
    expect(await store.claim(SOURCE, 'owner-a')).toEqual({ shardCount: 0, grants: [] })
    await one!`insert into cp_monitor_sources (id, kind) values ('pings', 'push')`
    expect(await store.claim('pings', 'owner-a')).toEqual({ shardCount: 0, grants: [] })
  })

  it('reads sources and keeps the breaker open for the longest hold asked', async () => {
    const registry = createRegistrySourceRegistry(two!)
    const long = await registry.openBreaker(SOURCE, 600_000)
    const short = await createRegistrySourceRegistry(one!).openBreaker(SOURCE, 1_000)
    expect(short!.getTime()).toBe(long!.getTime())
    expect(await registry.openBreaker('loc-missing', 1_000)).toBeNull()
    const [source] = await registry.listSources()
    expect(source).toMatchObject({ id: SOURCE, kind: 'probe', enabled: true, shardCount: 1 })
    expect(source!.breakerOpenUntil!.getTime()).toBe(long!.getTime())
  })

  it('reads every source key hash on its own, and leaves it out of the source list', async () => {
    await one!`update cp_monitor_sources set key_hash = ${'ab'.repeat(32)}`
    await one!`insert into cp_monitor_sources (id, kind) values ('us-east', 'probe')`
    const keys = await registrySourceKeys(two!)
    expect(keys.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: SOURCE, keyHash: 'ab'.repeat(32), enabled: true, kind: 'probe' },
      { id: 'us-east', keyHash: null, enabled: true, kind: 'probe' },
    ])
    const [source] = await createRegistrySourceRegistry(two!).listSources()
    expect(JSON.stringify(source)).not.toContain('ab'.repeat(32))
  })

  it('lists active workspaces with a checked monitor, with their revisions', async () => {
    await one!`insert into cp_workspace_registry (workspace_key, state) values
      ('ws_acme', 'active'), ('ws_beta', 'active'), ('ws_gone', 'suspended'), ('ws_none', 'active')`
    const counts = { checkedCount: 2, heartbeatCount: 0, minIntervalSeconds: 60 }
    await writeWorkspaceMonitoring('ws_acme', counts, one!)
    await writeWorkspaceMonitoring('ws_beta', counts, one!)
    await writeWorkspaceMonitoring('ws_beta', { ...counts, minIntervalSeconds: 30 }, one!)
    await writeWorkspaceMonitoring('ws_gone', counts, one!)
    await writeWorkspaceMonitoring(
      'ws_none',
      { checkedCount: 0, heartbeatCount: 1, minIntervalSeconds: null },
      one!
    )
    expect(await listMonitoredWorkspaces(two!, null, async () => false)).toEqual([
      { workspaceKey: 'ws_acme', configRevision: 1 },
      { workspaceKey: 'ws_beta', configRevision: 2 },
    ])
    // Rows with no cluster are on one cluster as far as a process without a fleet id knows.
    expect(await listMonitoredWorkspaces(two!, null, async () => false)).toHaveLength(2)
    const [beta] = await one!<{ min_interval_s: number; heartbeat_count: number }[]>`
      select min_interval_s, heartbeat_count from cp_workspace_monitoring
      where workspace_key = 'ws_beta'`
    expect(beta).toEqual({ min_interval_s: 30, heartbeat_count: 0 })
  })
})

describe.skipIf(!available)('the monitoring index across fleets (real Postgres)', () => {
  beforeEach(async () => {
    if ((await missingProberRegistryTables(one!)).length > 0) await one!.unsafe(DDL)
    await one!`delete from cp_workspace_monitoring`
    await one!`delete from cp_workspace_registry`
    await one!`insert into cp_workspace_registry (workspace_key, state, pg_cluster_id) values
      ('ws_a', 'active', 'fleet-a'), ('ws_b', 'active', 'fleet-b')`
    const counts = { checkedCount: 1, heartbeatCount: 0, minIntervalSeconds: 60 }
    await writeWorkspaceMonitoring('ws_a', counts, one!)
    await writeWorkspaceMonitoring('ws_b', counts, one!)
  })

  it('lists only its own fleet\u2019s workspaces with a fleet id', async () => {
    expect(await listMonitoredWorkspaces(two!, 'fleet-b')).toEqual([
      { workspaceKey: 'ws_b', configRevision: 1 },
    ])
  })

  it('lists nothing without a fleet id once the registry spans two clusters', async () => {
    expect(await listMonitoredWorkspaces(two!, null, async () => true)).toEqual([])
    expect(await listMonitoredWorkspaces(two!, null, async () => false)).toHaveLength(2)
  })
})

describe.skipIf(!available)('shard leases across fleets (real Postgres)', () => {
  beforeEach(async () => {
    if ((await missingProberRegistryTables(one!)).length > 0) await one!.unsafe(DDL)
    for (const table of TABLES) await one!.unsafe(`delete from ${table}`)
    await one!`insert into cp_monitor_sources (id, kind, shard_count) values (${SOURCE}, 'probe', 2)`
    await one!`insert into cp_workspace_registry (workspace_key, state, pg_cluster_id) values
      ('ws_a', 'active', 'fleet-a'), ('ws_b', 'active', 'fleet-b')`
    const counts = { checkedCount: 1, heartbeatCount: 0, minIntervalSeconds: 60 }
    await writeWorkspaceMonitoring('ws_a', counts, one!)
    await writeWorkspaceMonitoring('ws_b', counts, one!)
  })

  it('gives each fleet its own lease on every shard, and each probes only its own monitors', async () => {
    const a = createRegistryLeaseStore({ fleet: 'fleet-a' }, one!)
    const b = createRegistryLeaseStore({ fleet: 'fleet-b' }, two!)
    const ra = await a.claim(SOURCE, 'owner-a')
    const rb = await b.claim(SOURCE, 'owner-b')
    expect(ra.grants.map((g) => g.shard)).toEqual([0, 1])
    expect(rb.grants.map((g) => g.shard)).toEqual([0, 1])
    // A second process on fleet-a finds fleet-a's shards taken.
    expect(
      (await createRegistryLeaseStore({ fleet: 'fleet-a' }, two!).claim(SOURCE, 'x')).grants
    ).toEqual([])
    // Epochs come from one per-source sequence, so they never repeat across fleets.
    const epochs = [...ra.grants, ...rb.grants].map((g) => g.epoch)
    expect(new Set(epochs).size).toBe(4)
    expect(await a.renew(SOURCE, 'owner-a', ra.grants)).toEqual(ra.grants)
    expect(await a.held(SOURCE, rb.grants)).toEqual([])
    expect(await b.liveSourceIds()).toEqual(new Set([SOURCE]))

    expect(await listMonitoredWorkspaces(one!, 'fleet-a')).toEqual([
      { workspaceKey: 'ws_a', configRevision: 1 },
    ])
    expect(await listMonitoredWorkspaces(two!, 'fleet-b')).toEqual([
      { workspaceKey: 'ws_b', configRevision: 1 },
    ])

    // A process without a fleet id still leases from the original table, untouched.
    const legacy = await createRegistryLeaseStore({ fleet: null }, one!).claim(SOURCE, 'owner-l')
    expect(legacy.grants).toHaveLength(2)
    await a.release(SOURCE, 'owner-a', ra.grants)
    expect(await a.liveSourceIds()).toEqual(new Set())
    expect(await b.liveSourceIds()).toEqual(new Set([SOURCE]))
  })

  it('names the per-fleet table as missing only for a process with a fleet id', async () => {
    await one!.unsafe('ALTER TABLE cp_monitor_fleet_prober_shards RENAME TO fleet_shards_aside')
    try {
      expect(await missingProberRegistryTables(one!, 'fleet-a')).toEqual([
        'cp_monitor_fleet_prober_shards',
      ])
      expect(await missingProberRegistryTables(one!, null)).toEqual([])
    } finally {
      await one!.unsafe('ALTER TABLE fleet_shards_aside RENAME TO cp_monitor_fleet_prober_shards')
    }
  })
})

describe.skipIf(!available)('circuit breakers across fleets (real Postgres)', () => {
  beforeEach(async () => {
    if ((await missingProberRegistryTables(one!)).length > 0) await one!.unsafe(DDL)
    for (const table of TABLES) await one!.unsafe(`delete from ${table}`)
    await one!`insert into cp_monitor_sources (id, kind) values (${SOURCE}, 'probe')`
  })
  afterEach(() => clearFleetStateRefusal('breakers'))

  const own = async (registry: ReturnType<typeof createRegistrySourceRegistry>) =>
    (await registry.listSources()).find((s) => s.id === SOURCE)!

  it('holds only the opening fleet\u2019s Downs', async () => {
    const a = createRegistrySourceRegistry(one!, 'fleet-a')
    const b = createRegistrySourceRegistry(two!, 'fleet-b')
    const until = await a.openBreaker(SOURCE, 600_000)
    expect(until).not.toBeNull()
    expect(proberBreakerClosed(await own(a))).toBe(false)
    expect((await own(a)).breakerOpenUntil!.getTime()).toBe(until!.getTime())
    // Fleet B's breaker is closed, and so is the shared one.
    expect(await own(b)).toMatchObject({ id: SOURCE, breakerOpenUntil: null })
    expect(proberBreakerClosed(await own(b))).toBe(true)
    // By default the registry is this process's fleet's (QUACKBACK_FLEET_ID).
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    vi.stubEnv('QUACKBACK_FLEET_ID', 'fleet-a')
    try {
      expect((await own(createRegistrySourceRegistry(two!))).breakerOpenUntil!.getTime()).toBe(
        until!.getTime()
      )
    } finally {
      vi.unstubAllEnvs()
    }
    const [shared] = await one!<{ until: Date | null }[]>`
      select breaker_open_until as until from cp_monitor_sources`
    expect(shared!.until).toBeNull()
    // The longest hold wins within a fleet, and an unknown source opens nothing.
    const short = await a.openBreaker(SOURCE, 1_000)
    expect(short!.getTime()).toBe(until!.getTime())
    expect(await b.openBreaker('loc-missing', 1_000)).toBeNull()
  })

  it('leaves a process without a fleet id on the shared breaker, deaf to every fleet\u2019s', async () => {
    const shared = createRegistrySourceRegistry(one!, null)
    const a = createRegistrySourceRegistry(two!, 'fleet-a')
    await a.openBreaker(SOURCE, 600_000)
    expect((await own(shared)).breakerOpenUntil).toBeNull()
    const until = await shared.openBreaker(SOURCE, 600_000)
    expect((await own(shared)).breakerOpenUntil!.getTime()).toBe(until!.getTime())
    // And the shared breaker holds no fleet's Downs.
    expect((await own(createRegistrySourceRegistry(two!, 'fleet-b'))).breakerOpenUntil).toBeNull()
  })

  it('refuses visibly while the fleet table is missing, never reading the shared breaker', async () => {
    await one!`update cp_monitor_sources set breaker_open_until = null`
    await one!.unsafe('ALTER TABLE cp_monitor_fleet_breakers RENAME TO fleet_breakers_aside')
    try {
      const a = createRegistrySourceRegistry(one!, 'fleet-a')
      // The sources still list, so pages and monitor saves keep working; the
      // breaker reads as open, so probe Downs are held, not confirmed.
      const source = await own(a)
      expect(source).toMatchObject({ id: SOURCE, kind: 'probe', shardCount: 1 })
      expect(proberBreakerClosed(source)).toBe(false)
      expect(fleetStateRefusals()).toEqual(['breakers'])
      await expect(a.openBreaker(SOURCE, 1_000)).rejects.toMatchObject({ code: '42P01' })
      const [shared] = await one!<{ until: Date | null }[]>`
        select breaker_open_until as until from cp_monitor_sources`
      expect(shared!.until).toBeNull()
      // The prober with a fleet id will not start without it.
      expect(await missingProberRegistryTables(one!, 'fleet-a')).toEqual([
        'cp_monitor_fleet_breakers',
      ])
      expect(await missingProberRegistryTables(one!, null)).toEqual([])
      // A process without a fleet id is untouched.
      expect(proberBreakerClosed(await own(createRegistrySourceRegistry(one!, null)))).toBe(true)
    } finally {
      await one!.unsafe('ALTER TABLE fleet_breakers_aside RENAME TO cp_monitor_fleet_breakers')
    }
    expect(proberBreakerClosed(await own(createRegistrySourceRegistry(one!, 'fleet-a')))).toBe(true)
    expect(fleetStateRefusals()).toEqual([])
  })
})

describe.skipIf(!available)('registry epochs and parked counts (real Postgres)', () => {
  beforeEach(async () => {
    if ((await missingProberRegistryTables(one!)).length > 0) await one!.unsafe(DDL)
    for (const table of TABLES) await one!.unsafe(`delete from ${table}`)
    await one!`insert into cp_monitor_sources (id, kind) values (${SOURCE}, 'probe')`
  })

  const lapse = (shard?: number) =>
    shard === undefined
      ? one!`update cp_monitor_prober_shards set locked_until = now() - interval '1 second'`
      : one!`update cp_monitor_prober_shards set locked_until = now() - interval '1 second' where shard = ${shard}`

  /** A scheduler with one parked check, and the epochs it writes. */
  async function parkedAfterOneCheck() {
    const a = createRegistryLeaseStore({ ttlMs: 60_000 }, one!)
    const writes: number[] = []
    const f = new FlushScheduler({
      write: async (_key, batch: FlushBatch) => {
        writes.push(batch.epoch)
        return 'written'
      },
      clock: { now: () => Date.now(), monotonic: () => performance.now() },
      epochOf: () => null,
      intervalMs: 3_600_000,
    })
    const c1 = await a.claim(SOURCE, 'owner-a')
    f.claimed(c1.grants, c1.grants)
    f.track('w', c1.grants[0].epoch)
    f.record('w', {
      componentId: 'status_comp_acme' as StatusComponentId,
      at: Date.now(),
      failed: false,
      latencyMs: 20,
      statusCode: 200,
      rootCause: null,
      sample: null,
    })
    f.letGo('w', { shard: 0, epoch: c1.grants[0].epoch })
    return { a, f, c1, writes }
  }

  it('keeps them under the new epoch when this process claims again with nobody in between', async () => {
    const { a, f, writes } = await parkedAfterOneCheck()
    await lapse()
    const c2 = await a.claim(SOURCE, 'owner-a')
    f.claimed(c2.grants, c2.grants)
    f.track('w', 2)
    await f.flushNow('w', 2)
    expect(writes).toEqual([2])
  })

  it('drops them when another owner claimed and let go in between', async () => {
    const { a, f, writes } = await parkedAfterOneCheck()
    await lapse()
    await createRegistryLeaseStore({ ttlMs: 60_000 }, two!).claim(SOURCE, 'owner-b')
    await lapse()
    const c2 = await a.claim(SOURCE, 'owner-a')
    expect(c2.grants.map((g) => g.epoch)).toEqual([3])
    f.claimed(c2.grants, c2.grants)
    f.track('w', 3)
    await f.flushNow('w', 3)
    expect(writes).toEqual([])
  })

  it('keeps them only if this process wins a race for the shard', async () => {
    const { a, f, writes } = await parkedAfterOneCheck()
    await lapse()
    const b = createRegistryLeaseStore({ ttlMs: 60_000 }, two!)
    const [cb, ca] = await Promise.all([b.claim(SOURCE, 'owner-b'), a.claim(SOURCE, 'owner-a')])
    expect(cb.grants.length + ca.grants.length).toBe(1)
    f.claimed(ca.grants, ca.grants)
    const epoch = ca.grants[0]?.epoch ?? cb.grants[0].epoch
    f.track('w', epoch)
    await f.flushNow('w', epoch)
    expect(writes).toEqual(ca.grants.length ? [2] : [])
  })

  it('keeps them when this process claims one of two shards again with nobody in between', async () => {
    await one!`update cp_monitor_sources set shard_count = 2`
    const { a, f, c1, writes } = await parkedAfterOneCheck()
    expect(c1.grants.map((g) => g.epoch)).toEqual([1, 2])
    await lapse(0)
    const c2 = await a.claim(SOURCE, 'owner-a')
    expect(c2.grants.map((g) => [g.shard, g.epoch])).toEqual([[0, 3]])
    f.claimed(c2.grants, [c2.grants[0], c1.grants[1]])
    f.track('w', 3)
    await f.flushNow('w', 3)
    expect(writes).toEqual([3])
  })
})
