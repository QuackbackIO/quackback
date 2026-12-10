/**
 * Counts parked by a lease that lapsed under this process, through the
 * handovers that can follow it, on real Postgres: a reply lost across a
 * re-stamp, a write in flight refused by this process's own re-claim, a
 * second runtime that probes and flushes, two shards, a second lapse before
 * the reload, and shutdown.
 *
 * Tables are copies in a schema of this suite's own, dropped at the end.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'

const scratch = vi.hoisted(() => ({
  schema: `prober_handover_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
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

import { sql, statusComponents, statusMonitorSources } from '@/lib/server/db'
import { SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'
import type { ProbeResult } from '../../monitor/probe-client'
import type { FlushResult } from '../../status.monitor-rollups'
import { loadCheckedMonitors } from '../prober-assignments'
import { createInProcessBackend } from '../prober-backend'
import { singleDatabaseDiscovery } from '../prober-discovery'
import { FlushScheduler } from '../prober-flush'
import { createDatabaseLeaseStore, type ProberLeaseStore } from '../prober-lease'
import type { FlushBatch } from '../prober-rollups'
import { ProberRuntime } from '../prober-runtime'
import { openScratch } from './prober-http-harness'

const SOURCE = 'builtin'
const WS = SINGLE_WORKSPACE_KEY
const { schema } = scratch
const store = await openScratch(schema, scratch)
const connect = (app = `${schema}_h`) =>
  postgres(process.env.DATABASE_URL!, {
    max: 2,
    onnotice: () => {},
    connection: { search_path: schema, application_name: app },
  })
const holderSql = store.available ? connect() : null

afterAll(async () => {
  await holderSql?.end()
  await store.close()
})

const db = () => store.db!
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let componentId = ''

async function storedChecks(): Promise<number> {
  const rows = await db().execute<{ checks: string | null }>(
    sql`select sum(checks) as checks from status_monitor_rollups`
  )
  return Number(rows[0]?.checks ?? 0)
}

const check = (at: number) => ({
  componentId: componentId as never,
  at,
  failed: false,
  latencyMs: 20,
  statusCode: 200,
  rootCause: null,
  sample: null,
})

function backend(owner: string, leaseStore: ProberLeaseStore) {
  return createInProcessBackend({
    sourceId: SOURCE,
    owner,
    leaseStore,
    discovery: singleDatabaseDiscovery,
    scoped: (_key, fn) => fn(),
    loadMonitors: async (id) =>
      (await loadCheckedMonitors(id, { limits: async () => OSS_TIER_LIMITS })).map((m) => ({
        ...m,
        intervalMs: 80,
      })),
  })
}

function scheduler(write: (k: string, b: FlushBatch, r: boolean) => Promise<FlushResult>) {
  return new FlushScheduler({
    write,
    clock: { now: () => Date.now(), monotonic: () => performance.now() },
    epochOf: () => null,
    intervalMs: 3_600_000,
  })
}

describe.skipIf(!store.available)('parked counts through a handover (real Postgres)', () => {
  beforeEach(async () => {
    await store.reset()
    await db().insert(statusMonitorSources).values({ id: SOURCE, kind: 'probe' })
    const [c] = await db()
      .insert(statusComponents)
      .values({
        name: 'Acme API',
        checkType: 'http',
        checkConfig: { url: 'https://example.com/health' },
        intervalSeconds: 60,
      })
      .returning({ id: statusComponents.id })
    componentId = c.id
  })

  it('a batch that landed under N with its reply lost is resent once under N+1 and skipped', async () => {
    const leases = createDatabaseLeaseStore({ ttlMs: 400, stampWorkspaceKey: WS })
    const be = backend('owner-a', leases)
    const results: string[] = []
    let loseReply = true
    const f = scheduler(async (k, b, retry) => {
      const r = await be.flush(k, b, retry)
      results.push(`${r}@${b.epoch}${retry ? ' retry' : ''}`)
      if (loseReply) {
        loseReply = false
        throw new Error('reply lost')
      }
      return r
    })
    const c1 = await leases.claim(SOURCE, 'owner-a')
    expect(c1.grants.map((g) => g.epoch)).toEqual([1])
    f.claimed(c1.grants, c1.grants)
    f.track(WS, 1)
    for (let i = 0; i < 5; i++) f.record(WS, check(Date.now() - 1000 + i))
    await f.flushNow(WS, 1)
    expect(await storedChecks()).toBe(5)
    f.letGo(WS, { shard: 0, epoch: 1 })
    await sleep(600)
    const c2 = await leases.claim(SOURCE, 'owner-a')
    expect(c2.grants.map((g) => g.epoch)).toEqual([2])
    f.claimed(c2.grants, c2.grants)
    f.track(WS, 2)
    await f.flushNow(WS, 2)
    expect(results).toEqual(['written@1', 'already_flushed@2 retry'])
    expect(await storedChecks()).toBe(5)
    f.record(WS, check(Date.now()))
    await f.flushNow(WS, 2)
    expect(await storedChecks()).toBe(6)
  })

  it('a write in flight under N, refused once this process re-claims at N+1 and stamps, is written once', async () => {
    const leases = createDatabaseLeaseStore({ ttlMs: 400, stampWorkspaceKey: WS })
    const noStamp = createDatabaseLeaseStore({ ttlMs: 400 })
    const be = backend('owner-a', leases)
    const results: string[] = []
    const f = scheduler(async (k, b, retry) => {
      const r = await be.flush(k, b, retry)
      results.push(`${r}@${b.epoch}${retry ? ' retry' : ''}`)
      return r
    })
    const c1 = await leases.claim(SOURCE, 'owner-a')
    f.claimed(c1.grants, c1.grants)
    f.track(WS, 1)
    for (let i = 0; i < 5; i++) f.record(WS, check(Date.now() - 1000 + i))
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let locked!: () => void
    const isLocked = new Promise<void>((r) => (locked = r))
    const holder = holderSql!.begin(async (tx) => {
      await tx`select 1 from status_monitor_prober_claims for update`
      locked()
      await gate
      // This process's own re-claim stamps the workspace, as its claim does.
      await tx`update status_monitor_prober_claims set prober_epoch = 2`
    })
    await isLocked
    const inFlight = f.flushNow(WS, 1)
    await sleep(100)
    f.letGo(WS, { shard: 0, epoch: 1 })
    await sleep(600)
    const c2 = await noStamp.claim(SOURCE, 'owner-a')
    expect(c2.grants.map((g) => g.epoch)).toEqual([2])
    f.claimed(c2.grants, c2.grants)
    release()
    await holder
    await inFlight
    expect(await storedChecks()).toBe(0)
    f.track(WS, 2)
    await f.flushNow(WS, 2)
    expect(results).toEqual(['stale_epoch@1', 'written@2'])
    expect(await storedChecks()).toBe(5)
  })

  it('a second runtime claims the lapsed shard, probes and flushes: A never adds its parked counts', async () => {
    const mk = (owner: string) => {
      const probes = { count: 0 }
      const runtime = new ProberRuntime({
        backend: backend(owner, createDatabaseLeaseStore({ ttlMs: 1_500, stampWorkspaceKey: WS })),
        probe: async () => {
          probes.count++
          return {
            outcome: 'up',
            cause: null,
            detail: null,
            statusCode: 200,
            statusLine: 'HTTP/1.1 200 OK',
            latencyMs: 12,
            certDaysLeft: null,
            redirects: 0,
            bodyTruncated: false,
            timings: { dnsMs: null, connectMs: null, tlsMs: null, firstByteMs: null, totalMs: 12 },
            sample: null,
          } as unknown as ProbeResult
        },
        lag: { start() {}, stop() {}, stalledSince: () => false },
        ttlMs: 1_500,
        safetyMs: 300,
        renewMs: 300,
        reloadMs: 3_600_000,
        flushIntervalMs: 400,
      })
      return { runtime, probes }
    }
    const a = mk('owner-a')
    const b = mk('owner-b')
    let release!: () => void
    try {
      a.runtime.start()
      const t0 = Date.now()
      while (a.probes.count < 15 && Date.now() - t0 < 20_000) await sleep(20)
      await sleep(900) // At least one periodic flush from A.
      let locked!: () => void
      const isLocked = new Promise<void>((r) => (locked = r))
      const holder = holderSql!.begin(async (tx) => {
        await tx`select 1 from status_monitor_leases for update`
        locked()
        await new Promise<void>((r) => (release = r))
      })
      await isLocked
      // Wait past the lapse and past what A's queued renew will write.
      await sleep(1_500 + 1_500 + 500)
      const aBefore = a.probes.count
      const storedAtStall = await storedChecks()
      b.runtime.start() // B's claim queues behind the holder too.
      await sleep(200)
      release()
      await holder
      const t1 = Date.now()
      while (Date.now() - t1 < 20_000) {
        const snap = b.runtime.snapshot()
        if (snap.shards.length > 0 || a.runtime.snapshot().shards.length > 0) break
        await sleep(20)
      }
      await sleep(1_500)
      const winner = b.probes.count > 0 ? 'b' : 'a'
      await b.runtime.stop()
      await a.runtime.stop()
      const stored = await storedChecks()
      if (winner === 'b') {
        // A's counts from before the stall that were not yet flushed never
        // land; what lands after it is B's, and A's after a later claim of its own.
        expect(stored - storedAtStall).toBeLessThanOrEqual(
          b.probes.count + (a.probes.count - aBefore)
        )
        // Exactly: nothing A parked (aBefore - storedAtStall checks) landed.
        expect(stored).toBe(storedAtStall + b.probes.count + (a.probes.count - aBefore))
        expect(stored).toBeLessThanOrEqual(a.probes.count + b.probes.count)
      } else {
        expect(b.probes.count).toBe(0)
        expect(stored).toBeLessThanOrEqual(a.probes.count)
        expect(stored).toBeGreaterThanOrEqual(aBefore - 1)
      }
    } finally {
      release?.()
      await a.runtime.stop()
      await b.runtime.stop()
    }
  }, 60_000)

  it('two shards (single database): another owner on our shard opens a gap; our own re-claim does not', async () => {
    await db()
      .update(statusMonitorSources)
      .set({ shardCount: 2 })
      .where(sql`true`)
    const a = createDatabaseLeaseStore({ ttlMs: 60_000 })
    const b = createDatabaseLeaseStore({ ttlMs: 60_000 })
    const writes: number[] = []
    const f = scheduler(async (_k, batch) => {
      writes.push(batch.epoch)
      return 'written'
    })
    const lapse = (shard: number) =>
      db().execute(
        sql`update status_monitor_leases set locked_until = now() - interval '1 second' where shard = ${shard}`
      )
    const c1 = await a.claim(SOURCE, 'owner-a')
    expect(c1.grants.map((g) => [g.shard, g.epoch])).toEqual([
      [0, 1],
      [1, 2],
    ])
    f.claimed(c1.grants, c1.grants)
    f.track('ws0', 1)
    f.record('ws0', check(Date.now()))
    // Own re-claim of shard 0 only: 3 = 2 + 1, kept.
    f.letGo('ws0', { shard: 0, epoch: 1 })
    await lapse(0)
    const c2 = await a.claim(SOURCE, 'owner-a')
    expect(c2.grants.map((g) => [g.shard, g.epoch])).toEqual([[0, 3]])
    const held1 = [c2.grants[0], c1.grants[1]]
    f.claimed(c2.grants, held1)
    f.track('ws0', 3)
    await f.flushNow('ws0', 3)
    expect(writes).toEqual([3])
    // Now B takes shard 0 between: dropped.
    f.record('ws0', check(Date.now()))
    f.letGo('ws0', { shard: 0, epoch: 3 })
    await lapse(0)
    const cb = await b.claim(SOURCE, 'owner-b')
    expect(cb.grants.map((g) => [g.shard, g.epoch])).toEqual([[0, 4]])
    await lapse(0)
    const c3 = await a.claim(SOURCE, 'owner-a')
    expect(c3.grants.map((g) => [g.shard, g.epoch])).toEqual([[0, 5]])
    f.claimed(c3.grants, [c3.grants[0], c1.grants[1]])
    f.track('ws0', 5)
    await f.flushNow('ws0', 5)
    expect(writes).toEqual([3])
  })

  it('a second lapse before reload (1 -> 2 -> 3, all ours): counts written once under 3', async () => {
    const leases = createDatabaseLeaseStore({ ttlMs: 400, stampWorkspaceKey: WS })
    const be = backend('owner-a', leases)
    const results: string[] = []
    const f = scheduler(async (k, b, retry) => {
      const r = await be.flush(k, b, retry)
      results.push(`${r}@${b.epoch}`)
      return r
    })
    const c1 = await leases.claim(SOURCE, 'owner-a')
    f.claimed(c1.grants, c1.grants)
    f.track(WS, 1)
    for (let i = 0; i < 5; i++) f.record(WS, check(Date.now() - 1000 + i))
    f.letGo(WS, { shard: 0, epoch: 1 })
    await sleep(600)
    const c2 = await leases.claim(SOURCE, 'owner-a')
    f.claimed(c2.grants, c2.grants)
    // Not loaded at 2; it lapses again.
    await sleep(600)
    const c3 = await leases.claim(SOURCE, 'owner-a')
    expect(c3.grants.map((g) => g.epoch)).toEqual([3])
    f.claimed(c3.grants, c3.grants)
    f.track(WS, 3)
    await f.flushNow(WS, 3)
    expect(results).toEqual(['written@3'])
    expect(await storedChecks()).toBe(5)
  })

  it('writes parked counts carried over to an epoch it holds at shutdown, once', async () => {
    const leases = createDatabaseLeaseStore({ ttlMs: 400, stampWorkspaceKey: WS })
    const be = backend('owner-a', leases)
    const results: string[] = []
    const f = scheduler(async (k, b, retry) => {
      const r = await be.flush(k, b, retry)
      results.push(`${r}@${b.epoch}`)
      return r
    })
    const c1 = await leases.claim(SOURCE, 'owner-a')
    f.claimed(c1.grants, c1.grants)
    f.track(WS, 1)
    for (let i = 0; i < 5; i++) f.record(WS, check(Date.now() - 1000 + i))
    f.letGo(WS, { shard: 0, epoch: 1 })
    await sleep(600)
    const c2 = await leases.claim(SOURCE, 'owner-a')
    expect(c2.grants.map((g) => g.epoch)).toEqual([2])
    f.claimed(c2.grants, c2.grants)
    // Stopped before the workspace is loaded again.
    await f.flushAll([], c2.grants)
    expect(results).toEqual(['written@2'])
    expect(await storedChecks()).toBe(5)
  })

  it('drops parked counts at shutdown that were never carried over', async () => {
    const leases = createDatabaseLeaseStore({ ttlMs: 400, stampWorkspaceKey: WS })
    const be = backend('owner-a', leases)
    const f = scheduler((k, b, retry) => be.flush(k, b, retry))
    const c1 = await leases.claim(SOURCE, 'owner-a')
    f.claimed(c1.grants, c1.grants)
    f.track(WS, 1)
    f.record(WS, check(Date.now()))
    f.letGo(WS, { shard: 0, epoch: 1 })
    await f.flushAll([], [])
    expect(await storedChecks()).toBe(0)
  })
})
