/**
 * Real-Postgres proof of prober ownership: claim, renew, expiry, release,
 * epochs that only grow, the per-workspace fence, and the kill matrix (an
 * owner that stopped without releasing, or stalled through its lease, writes
 * nothing once a successor has claimed).
 *
 * Contenders run on their own connections and commit, so the tables are
 * copies in a schema of this suite's own, dropped at the end. Events are
 * stubbed: the copy has no outbox.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { StatusComponentId } from '@quackback/ids'

const scratch = vi.hoisted(() => ({
  schema: `prober_lease_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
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

vi.mock('@/lib/server/events/emit', () => ({ emit: vi.fn() }))

import {
  eq,
  statusComponents,
  statusMonitorDowntimes,
  statusMonitorLeases,
  statusMonitorProberClaims,
  statusMonitorSources,
  statusMonitorSourceState,
  statusMonitorState,
  type Transaction,
} from '@/lib/server/db'
import { recordSourceVerdict } from '../../status.monitor'
import { createDatabaseLeaseStore, stampProberClaim, type ProberLeaseStore } from '../prober-lease'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'
import type { ProbeResult } from '../../monitor/probe-client'
import { loadCheckedMonitors } from '../prober-assignments'
import { createInProcessBackend } from '../prober-backend'
import { singleDatabaseDiscovery } from '../prober-discovery'
import { ProberRuntime } from '../prober-runtime'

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
]
const SOURCE = 'builtin'
const WS = '__single__'

let admin: postgres.Sql | null = null
let pool: postgres.Sql | null = null
let holderPool: postgres.Sql | null = null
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
    max: 6,
    onnotice: () => {},
    connection: { search_path: schema, application_name: schema, lock_timeout: 15_000 },
  })
  scratch.db = drizzle(pool)
  holderPool = postgres(url, {
    max: 1,
    onnotice: () => {},
    connection: { search_path: schema, application_name: `${schema}_h` },
  })
  available = true
} catch (error) {
  // A test database that cannot be used fails this file. It never skips.
  throw testDatabaseUnusable(error)
}

const db = pool ? drizzle(pool) : null
const holder = holderPool ? drizzle(holderPool) : null

afterAll(async () => {
  await pool?.end()
  await holderPool?.end()
  await admin?.unsafe(`drop schema if exists ${schema} cascade`).catch(() => {})
  await admin?.end()
})

async function claimEpoch(): Promise<number | null> {
  const [row] = await db!
    .select({ epoch: statusMonitorProberClaims.proberEpoch })
    .from(statusMonitorProberClaims)
    .where(eq(statusMonitorProberClaims.sourceId, SOURCE))
  return row?.epoch ?? null
}

async function expireLeases() {
  await db!.update(statusMonitorLeases).set({ lockedUntil: new Date(Date.now() - 60_000) })
}

describe.skipIf(!available)('prober leases (real Postgres)', () => {
  let a: ProberLeaseStore
  let b: ProberLeaseStore

  beforeEach(async () => {
    for (const table of [...TABLES].reverse())
      await admin!.unsafe(`delete from ${schema}."${table}"`)
    await db!.insert(statusMonitorSources).values({ id: SOURCE, kind: 'probe' })
    a = createDatabaseLeaseStore({ stampWorkspaceKey: WS })
    b = createDatabaseLeaseStore({ stampWorkspaceKey: WS })
  })

  it('claims a free shard with the first epoch and stamps the workspace fence in the same commit', async () => {
    const claimed = await a.claim(SOURCE, 'owner-a')
    expect(claimed.shardCount).toBe(1)
    expect(claimed.grants).toEqual([{ shard: 0, epoch: 1, token: expect.any(String) }])
    expect(await claimEpoch()).toBe(1)
    const [lease] = await db!.select().from(statusMonitorLeases)
    expect(lease.owner).toBe('owner-a')
    // The lease runs on the database clock: about 30 s from now.
    const left = lease.lockedUntil!.getTime() - Date.now()
    expect(left).toBeGreaterThan(20_000)
    expect(left).toBeLessThanOrEqual(31_000)
    expect(await a.liveSourceIds()).toEqual(new Set([SOURCE]))
  })

  it('gives a live shard to nobody else', async () => {
    await a.claim(SOURCE, 'owner-a')
    expect((await b.claim(SOURCE, 'owner-b')).grants).toEqual([])
    expect(await claimEpoch()).toBe(1)
  })

  it('lets exactly one of two contenders claiming at once win', async () => {
    for (let round = 0; round < 5; round++) {
      await expireLeases()
      const [ra, rb] = await Promise.all([a.claim(SOURCE, 'owner-a'), b.claim(SOURCE, 'owner-b')])
      const winners = [ra, rb].filter((r) => r.grants.length > 0)
      expect(winners).toHaveLength(1)
      expect(await claimEpoch()).toBe(winners[0].grants[0].epoch)
    }
    const [lease] = await db!.select().from(statusMonitorLeases)
    expect(lease.epoch).toBe(5)
  })

  it('renews every held shard in one statement; a stranger or a lapsed owner renews nothing', async () => {
    const { grants } = await a.claim(SOURCE, 'owner-a')
    await db!.update(statusMonitorLeases).set({ lockedUntil: new Date(Date.now() + 2_000) })
    expect(await a.renew(SOURCE, 'owner-a', grants)).toEqual(grants)
    const [lease] = await db!.select().from(statusMonitorLeases)
    expect(lease.lockedUntil!.getTime() - Date.now()).toBeGreaterThan(20_000)

    expect(await b.renew(SOURCE, 'owner-b', grants)).toEqual([])
    expect(await a.renew(SOURCE, 'owner-a', [{ ...grants[0], token: 'forged' }])).toEqual([])

    // A lease that lapsed is lost, even if nobody has claimed it yet: the
    // owner reclaims with a new epoch rather than resurrecting the old one.
    await expireLeases()
    expect(await a.renew(SOURCE, 'owner-a', grants)).toEqual([])
    expect(await a.liveSourceIds()).toEqual(new Set())
  })

  it('hands a lapsed shard to the next claimer with a later epoch, which fences the old owner', async () => {
    const first = await a.claim(SOURCE, 'owner-a')
    await expireLeases()
    const second = await b.claim(SOURCE, 'owner-b')
    expect(second.grants[0].epoch).toBe(first.grants[0].epoch + 1)
    expect(await claimEpoch()).toBe(2)
    // The old owner's renew and stamp both fail.
    expect(await a.renew(SOURCE, 'owner-a', first.grants)).toEqual([])
    const stamp = await db!.transaction((tx) =>
      stampProberClaim(tx as unknown as Transaction, SOURCE, 1)
    )
    expect(stamp).toBe('newer_owner')
    expect(await claimEpoch()).toBe(2)
  })

  it('releases so a successor claims at once, and the epoch keeps growing', async () => {
    const first = await a.claim(SOURCE, 'owner-a')
    await a.release(SOURCE, 'owner-a', first.grants)
    const [released] = await db!.select().from(statusMonitorLeases)
    expect(released).toMatchObject({ owner: null, leaseToken: null, lockedUntil: null, epoch: 1 })
    const second = await b.claim(SOURCE, 'owner-b')
    expect(second.grants[0].epoch).toBe(2)
    // A release by the old owner after the hand-over touches nothing.
    await a.release(SOURCE, 'owner-a', first.grants)
    const [lease] = await db!.select().from(statusMonitorLeases)
    expect(lease.owner).toBe('owner-b')
  })

  it('never reuses an epoch when the shard count changes', async () => {
    await a.claim(SOURCE, 'owner-a')
    await expireLeases()
    await db!.update(statusMonitorSources).set({ shardCount: 3 })
    const wide = await b.claim(SOURCE, 'owner-b')
    expect(wide.shardCount).toBe(3)
    expect(wide.grants.map((g) => g.epoch).sort()).toEqual([2, 3, 4])
    await expireLeases()
    await db!.update(statusMonitorSources).set({ shardCount: 1 })
    const narrow = await a.claim(SOURCE, 'owner-a')
    expect(narrow.grants).toEqual([{ shard: 0, epoch: 5, token: expect.any(String) }])
  })

  it('claims nothing for a disabled, missing or push source', async () => {
    await db!.update(statusMonitorSources).set({ enabled: false })
    expect(await a.claim(SOURCE, 'owner-a')).toEqual({ shardCount: 0, grants: [] })
    expect(await a.claim('missing', 'owner-a')).toEqual({ shardCount: 0, grants: [] })
    await db!.insert(statusMonitorSources).values({ id: 'pings', kind: 'push' })
    expect(await a.claim('pings', 'owner-a')).toEqual({ shardCount: 0, grants: [] })
  })

  it('makes a new owner wait for an old owner verdict that is already writing', async () => {
    await a.claim(SOURCE, 'owner-a')
    await expireLeases()
    // The old owner's verdict transaction holds the fence row (FOR SHARE).
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    let locked!: () => void
    const isLocked = new Promise<void>((resolve) => (locked = resolve))
    const held = holder!.transaction(async (tx) => {
      await tx
        .select()
        .from(statusMonitorProberClaims)
        .where(eq(statusMonitorProberClaims.sourceId, SOURCE))
        .for('share')
      locked()
      await released
    })
    try {
      await isLocked
      const claim = b.claim(SOURCE, 'owner-b')
      for (let i = 0; i < 500; i++) {
        const [row] = await admin!<{ waiting: number }[]>`
          select count(*)::int as waiting from pg_stat_activity
           where application_name = ${schema} and wait_event_type = 'Lock'`
        if (row!.waiting >= 1) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(await claimEpoch()).toBe(1)
      release()
      await held
      expect((await claim).grants[0].epoch).toBe(2)
      expect(await claimEpoch()).toBe(2)
    } finally {
      release()
      await held.catch(() => {})
    }
  })

  describe('kill matrix: a stopped owner writes nothing after a successor claims', () => {
    let monitor: StatusComponentId
    const LIVE = { kind: 'probe', leaseLive: true, breakerClosed: true } as const

    beforeEach(async () => {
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

    async function lateVerdict(epoch: number) {
      return recordSourceVerdict({
        workspace: null,
        componentId: monitor,
        sourceId: SOURCE,
        verdict: 'down',
        epoch,
        configRevision: 0,
        observedAt: new Date(),
        firstFailedAt: new Date(Date.now() - 60_000),
        rootCause: 'timeout',
        sample: null,
        availability: { [SOURCE]: LIVE },
      })
    }

    async function writtenRows() {
      const [state, sources, downtimes] = await Promise.all([
        db!.select().from(statusMonitorState),
        db!.select().from(statusMonitorSourceState),
        db!.select().from(statusMonitorDowntimes),
      ])
      return { state: state.length, sources: sources.length, downtimes: downtimes.length }
    }

    it.each([
      ['killed without releasing; lease lapsed', 'lapse'],
      ['stopped and released', 'release'],
    ] as const)('%s', async (_, how) => {
      const old = await a.claim(SOURCE, 'owner-a')
      if (how === 'release') await a.release(SOURCE, 'owner-a', old.grants)
      else await expireLeases()
      const next = await b.claim(SOURCE, 'owner-b')
      expect(next.grants[0].epoch).toBeGreaterThan(old.grants[0].epoch)

      const result = await lateVerdict(old.grants[0].epoch)
      expect(result).toEqual({ written: false, reason: 'stale_epoch' })
      expect(await writtenRows()).toEqual({ state: 0, sources: 0, downtimes: 0 })

      // The successor's verdict is the one that lands.
      const fresh = await lateVerdict(next.grants[0].epoch)
      expect(fresh).toMatchObject({ written: true, transition: 'down' })
      expect(await writtenRows()).toEqual({ state: 1, sources: 1, downtimes: 1 })
    })

    it('an owner that stalled through its lease and still holds no successor keeps its fence', async () => {
      // Nobody claimed after the lapse: the fence still names the old epoch,
      // so its write is the only write there is. The prober stops itself at
      // TTL minus 5 s; this is what happens when it does not.
      const old = await a.claim(SOURCE, 'owner-a')
      await expireLeases()
      expect(await lateVerdict(old.grants[0].epoch)).toMatchObject({ written: true })
    })
  })

  describe('two probers end to end', () => {
    const down: ProbeResult = {
      outcome: 'down',
      cause: 'connection_refused',
      detail: 'ECONNREFUSED',
      statusCode: null,
      statusLine: null,
      latencyMs: 3,
      certDaysLeft: null,
      redirects: 0,
      bodyTruncated: false,
      timings: { dnsMs: null, connectMs: null, tlsMs: null, firstByteMs: null, totalMs: 3 },
      sample: {
        method: 'GET',
        url: 'https://example.com/health',
        statusLine: null,
        headers: {},
        bodyExcerpt: '',
      },
    }

    function prober(owner: string) {
      const probes = { count: 0 }
      const runtime = new ProberRuntime({
        backend: createInProcessBackend({
          sourceId: SOURCE,
          owner,
          leaseStore: createDatabaseLeaseStore({ stampWorkspaceKey: WS }),
          discovery: singleDatabaseDiscovery,
          scoped: (_key, fn) => fn(),
          // Real rows, a fast interval so the suite runs in a second.
          loadMonitors: async (id) =>
            (await loadCheckedMonitors(id, { limits: async () => OSS_TIER_LIMITS })).map((m) => ({
              ...m,
              intervalMs: 80,
            })),
        }),
        probe: async () => {
          probes.count++
          return down
        },
        lag: { start() {}, stop() {}, stalledSince: () => false },
        renewMs: 50,
        reloadMs: 3_600_000,
      })
      return { runtime, probes }
    }

    async function until(check: () => Promise<boolean>, what: string) {
      for (let i = 0; i < 200; i++) {
        if (await check()) return
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      throw new Error(`timed out waiting for ${what}`)
    }

    it('one confirms Down; when it stops, the other takes over and re-asserts without a second downtime', async () => {
      await db!.insert(statusComponents).values({
        name: 'Acme API',
        checkType: 'http',
        checkConfig: { url: 'https://example.com/health' },
        intervalSeconds: 60,
      })
      const first = prober('owner-a')
      const second = prober('owner-b')
      try {
        first.runtime.start()
        await until(
          async () => (await db!.select().from(statusMonitorDowntimes)).length === 1,
          'a downtime'
        )
        second.runtime.start()
        await new Promise((resolve) => setTimeout(resolve, 300))
        // The second never held the lease, so it never checked.
        expect(second.probes.count).toBe(0)
        expect(second.runtime.snapshot().shards).toEqual([])

        await first.runtime.stop()
        const stoppedAt = first.probes.count
        await until(async () => second.probes.count >= 6, 'the second prober checking')
        await until(async () => {
          const [row] = await db!.select().from(statusMonitorSourceState)
          return row?.verdict === 'down' && (await claimEpoch()) === 2
        }, 'the re-asserted verdict')
        expect(first.probes.count).toBe(stoppedAt)
        expect(await db!.select().from(statusMonitorDowntimes)).toHaveLength(1)
        const [lease] = await db!.select().from(statusMonitorLeases)
        expect(lease).toMatchObject({ owner: 'owner-b', epoch: 2 })
      } finally {
        await first.runtime.stop()
        await second.runtime.stop()
      }
      const [released] = await db!.select().from(statusMonitorLeases)
      expect(released.owner).toBeNull()
    })
  })
})
