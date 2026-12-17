/**
 * A renew that commits late, on real Postgres. Another connection holds the
 * lease row (`FOR UPDATE`), so the prober's renew waits on it the way a
 * commit stuck on a slow disk does.
 *
 * - A renew that overran the renew interval but finished inside the lease is
 *   followed by another at once, so the lease is kept.
 * - A renew that finished after the lease lapsed loses the shard. When this
 *   process re-claims it with nobody in between, the checks it counted
 *   before are still written; when another owner held it in between, they
 *   are not.
 *
 * Tables are copies in a schema of this suite's own, dropped at the end.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'

const scratch = vi.hoisted(() => ({
  schema: `prober_stall_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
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

import { sql, statusComponents, statusMonitorLeases, statusMonitorSources } from '@/lib/server/db'
import { SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'
import type { ProbeResult } from '../../monitor/probe-client'
import { loadCheckedMonitors } from '../prober-assignments'
import { createInProcessBackend } from '../prober-backend'
import { singleDatabaseDiscovery } from '../prober-discovery'
import { systemClock } from '../prober-lag'
import { createDatabaseLeaseStore } from '../prober-lease'
import { ProberRuntime } from '../prober-runtime'
import { openScratch } from './prober-http-harness'

const SOURCE = 'builtin'
const STALL_TTL_MS = 1_500
const WS = SINGLE_WORKSPACE_KEY
const { schema } = scratch
const store = await openScratch(schema, scratch)
const connect = () =>
  postgres(process.env.DATABASE_URL!, {
    max: 1,
    onnotice: () => {},
    connection: { search_path: schema, application_name: `${schema}_h` },
  })
/** Holds the lease row. */
const holderSql = store.available ? connect() : null
/** Watches the prober's queries while the holder waits. */
const watchSql = store.available ? connect() : null

afterAll(async () => {
  await holderSql?.end()
  await watchSql?.end()
  await store.close()
})

const up: ProbeResult = {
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

function prober(owner: string, lease: { ttlMs: number; safetyMs: number; renewMs: number }) {
  const probes = { count: 0 }
  // An hourly flush runs on the hour, even if this test started a second
  // before it. Start the prober's wall clock at the top of an hour so all
  // counted checks stay buffered. Lease durations still use real elapsed time.
  const flushIntervalMs = 3_600_000
  const shift = systemClock.now() % flushIntervalMs
  const runtime = new ProberRuntime({
    backend: createInProcessBackend({
      sourceId: SOURCE,
      owner,
      leaseStore: createDatabaseLeaseStore({ ttlMs: lease.ttlMs, stampWorkspaceKey: WS }),
      discovery: singleDatabaseDiscovery,
      scoped: (_key, fn) => fn(),
      loadMonitors: async (id) =>
        (await loadCheckedMonitors(id, { limits: async () => OSS_TIER_LIMITS })).map((m) => ({
          ...m,
          intervalMs: 80,
        })),
    }),
    probe: async () => {
      probes.count++
      return up
    },
    lag: { start() {}, stop() {}, stalledSince: () => false },
    ...lease,
    reloadMs: 3_600_000,
    clock: { ...systemClock, now: () => systemClock.now() - shift },
    flushIntervalMs,
  })
  return { runtime, probes }
}

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 20_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`timed out waiting for ${what}`)
}

const db = () => store.db!

async function lease() {
  const [row] = await db()
    .select({
      owner: statusMonitorLeases.owner,
      epoch: statusMonitorLeases.epoch,
      lockedUntil: statusMonitorLeases.lockedUntil,
      lapsed: sql<boolean>`${statusMonitorLeases.lockedUntil} <= now()`,
    })
    .from(statusMonitorLeases)
  return row
}

async function storedChecks(): Promise<number> {
  const rows = await db().execute<{ checks: string | null }>(
    sql`select sum(checks) as checks from status_monitor_rollups`
  )
  return Number(rows[0]?.checks ?? 0)
}

/** Whether the runtime holds the shard with `epoch` and has loaded its workspace. */
function loadedAt(runtime: ProberRuntime, epoch: number): boolean {
  const snap = runtime.snapshot()
  return snap.shards.some((g) => g.epoch === epoch) && (snap.workspaces[WS]?.length ?? 0) > 0
}

/**
 * Hold the lease row from another connection until `release` resolves; the
 * prober's renew queues behind it. `whileHeld` runs on the holding
 * transaction just before it commits.
 */
function holdLeaseRow(
  release: Promise<void>,
  whileHeld?: (tx: postgres.TransactionSql) => Promise<void>
): { locked: Promise<void>; done: Promise<unknown> } {
  let locked!: () => void
  const lockedP = new Promise<void>((resolve) => (locked = resolve))
  const done = holderSql!.begin(async (tx) => {
    await tx`select 1 from status_monitor_leases for update`
    locked()
    await release
    await whileHeld?.(tx)
  })
  return { locked: lockedP, done }
}

/**
 * Wait until the lease has lapsed, and so has what the renew queued behind
 * the holder will write: a statement's `now()` is its transaction's start, so
 * that renew still matches the live lease and extends it from when it began.
 * Then the next renew finds the lease lapsed and the shard is lost.
 */
async function pastStalledRenew() {
  await until(async () => (await lease())?.lapsed === true, 'the lease to lapse')
  await new Promise((resolve) => setTimeout(resolve, STALL_TTL_MS + 500))
}

/** Seconds the prober's renew has been waiting on the lease row, or null. */
async function renewWaitingFor(): Promise<number | null> {
  const rows = await watchSql!<{ age: number }[]>`
    select extract(epoch from clock_timestamp() - query_start)::float8 as age
    from pg_stat_activity
    where application_name = ${schema}
      and wait_event_type = 'Lock'
      and query ilike 'update%status_monitor_leases%'`
  return rows[0]?.age ?? null
}

describe.skipIf(!store.available)('a renew that commits late (real Postgres)', () => {
  beforeEach(async () => {
    await store.reset()
    await db().insert(statusMonitorSources).values({ id: SOURCE, kind: 'probe' })
    await db()
      .insert(statusComponents)
      .values({
        name: 'Acme API',
        checkType: 'http',
        checkConfig: { url: 'https://example.com/health' },
        intervalSeconds: 60,
      })
  })

  it('renews again at once after a renew that overran its interval, so the lease is kept', async () => {
    // The renew at 3 s waits at least 6.2 s and extends the lease to about
    // 11.4 s. The ticks at 6 s and 9 s pass meanwhile; the next (12 s) would
    // come after the lease lapsed, so only a renew sent at once keeps it.
    // That one has about 2.2 s to spare.
    const ttlMs = 8_400
    const { runtime } = prober('owner-a', { ttlMs, safetyMs: 300, renewMs: 3_000 })
    let release!: () => void
    try {
      runtime.start()
      await until(() => loadedAt(runtime, 1), 'the first claim')
      let releasedAt = 0
      let stalledStart: number | null = null
      const held = holdLeaseRow(new Promise<void>((resolve) => (release = resolve)), async (tx) => {
        const [row] = await tx<{ ms: number }[]>`
            select extract(epoch from clock_timestamp())::float8 * 1000 as ms`
        releasedAt = row.ms
        const [waiting] = await tx<{ ms: number }[]>`
            select extract(epoch from query_start)::float8 * 1000 as ms from pg_stat_activity
            where application_name = ${schema} and wait_event_type = 'Lock'
              and query ilike 'update%status_monitor_leases%'`
        stalledStart = waiting?.ms ?? null
      })
      await held.locked
      await until(async () => ((await renewWaitingFor()) ?? 0) >= 6.2, 'a renew waiting 6.2 s')
      release()
      await held.done
      // A renew sent after the stalled one committed extends the lease past
      // this; a lease that lapsed first is claimed again at epoch 2.
      let row = await lease()
      await until(async () => {
        row = await lease()
        return row?.epoch !== 1 || (row?.lockedUntil?.getTime() ?? 0) >= releasedAt + ttlMs
      }, 'the renew after the stalled one')
      // On failure, say how much of the lease was left when the stalled renew
      // committed and how long after that the next renew began.
      const timing = {
        marginAtReleaseMs:
          stalledStart === null ? null : Math.round(stalledStart + ttlMs - releasedAt),
        nextRenewAfterReleaseMs:
          row?.epoch === 1
            ? Math.round((row.lockedUntil?.getTime() ?? 0) - ttlMs - releasedAt)
            : null,
      }
      expect(row?.epoch, `the lease was lost: ${JSON.stringify(timing)}`).toBe(1)
      expect(row?.owner).toBe('owner-a')
      expect(runtime.snapshot().shards.map((g) => g.epoch)).toEqual([1])
    } finally {
      release?.()
      await runtime.stop()
    }
  }, 60_000)

  it('writes the checks counted before the lease lapsed when this process re-claims it with nobody in between', async () => {
    const { runtime, probes } = prober('owner-a', {
      ttlMs: STALL_TTL_MS,
      safetyMs: 300,
      renewMs: 300,
    })
    let release!: () => void
    try {
      runtime.start()
      await until(() => probes.count >= 15, '15 checks')
      const held = holdLeaseRow(new Promise<void>((resolve) => (release = resolve)))
      await held.locked
      const before = probes.count
      await pastStalledRenew()
      release()
      await held.done
      await until(() => loadedAt(runtime, 2), 'the re-claim')
      await runtime.stop()
      // Every check before the stall is written once (a check may still have
      // been in flight when the lease lapsed), and nothing is counted twice.
      const stored = await storedChecks()
      expect(stored).toBeGreaterThanOrEqual(before - 1)
      expect(stored).toBeLessThanOrEqual(probes.count)
    } finally {
      release?.()
      await runtime.stop()
    }
  })

  it.each([
    ['still holds it when this process claims again', 600],
    ['let it lapse before this process claims again', -1_000],
  ])(
    'drops the checks counted before the lease lapsed when another owner claimed it in between and %s',
    async (_, othersLeaseMs) => {
      const { runtime, probes } = prober('owner-a', {
        ttlMs: STALL_TTL_MS,
        safetyMs: 300,
        renewMs: 300,
      })
      let release!: () => void
      try {
        runtime.start()
        await until(() => probes.count >= 15, '15 checks')
        const held = holdLeaseRow(
          new Promise<void>((resolve) => (release = resolve)),
          // Another owner claims the lapsed shard (the next epoch, stamped into
          // the workspace's fence) and writes nothing. Either this process's
          // next claim finds it held and comes back empty, or it gets the shard
          // at once at the epoch after the other owner's.
          async (tx) => {
            await tx`update status_monitor_leases
            set owner = 'owner-b', lease_token = gen_random_uuid()::text, epoch = epoch + 1,
                locked_until = clock_timestamp() + ${othersLeaseMs}::int * interval '1 millisecond'`
            await tx`update status_monitor_prober_claims set prober_epoch = prober_epoch + 1`
          }
        )
        await held.locked
        await pastStalledRenew()
        const before = probes.count
        expect(await storedChecks()).toBe(0)
        release()
        await held.done
        await until(() => loadedAt(runtime, 3), 'the claim after the other owner')
        await runtime.stop()
        // Only checks after this process claimed again are written.
        expect(await storedChecks()).toBeLessThanOrEqual(probes.count - before)
      } finally {
        release?.()
        await runtime.stop()
      }
    }
  )
})
