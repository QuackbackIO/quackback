/**
 * One contract for every prober backend, run against the in-process backend
 * and against the HTTP backend (whose requests reach the app's handler in
 * process), on real Postgres: leases, assignments behind the fence, verdict
 * flips and stale epochs, the breaker, flushes and fresh checks. A prober
 * behaves the same whichever backend it runs on.
 *
 * Tables are copies in a schema of this suite's own, dropped at the end.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'

const scratch = vi.hoisted(() => ({
  schema: `prober_contract_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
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
vi.mock('@/lib/server/encryption', () => ({
  encrypt: (plaintext: string, purpose: string) =>
    `sealed:${purpose}:${Buffer.from(plaintext).toString('base64url')}`,
  decrypt: (ciphertext: string, purpose: string) => {
    const prefix = `sealed:${purpose}:`
    if (!ciphertext.startsWith(prefix)) throw new Error('cannot open')
    return Buffer.from(ciphertext.slice(prefix.length), 'base64url').toString()
  },
}))
vi.mock('@/lib/server/domains/settings/tier-limits.service', async () => {
  const { OSS_TIER_LIMITS } = await import('@/lib/server/domains/settings/tier-limits.types')
  return { getTierLimits: async () => OSS_TIER_LIMITS }
})

import {
  and,
  eq,
  statusComponents,
  statusMonitorFailures,
  statusMonitorLeases,
  statusMonitorProberClaims,
  statusMonitorRollups,
  statusMonitorSources,
  statusMonitorSourceState,
  statusMonitorState,
} from '@/lib/server/db'
import { SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import { encodeCheckSecrets } from '../prober-assignments'
import { createInProcessBackend, type ProberBackend } from '../prober-backend'
import { singleDatabaseDiscovery } from '../prober-discovery'
import { singleDatabaseProberState } from '../prober-local'
import { emptyCounts, type FlushBatch } from '../prober-rollups'
import {
  KEY_A,
  hashProberKey,
  loopbackHttpBackend,
  openScratch,
  testProberApi,
} from './prober-http-harness'

const SOURCE = 'loc_a'
const OTHER = 'loc_b'
const WS = SINGLE_WORKSPACE_KEY

const db = await openScratch(scratch.schema, scratch)
afterAll(() => db.close())

type MakeBackend = (owner: string) => ProberBackend

const inProcess: MakeBackend = (owner) =>
  createInProcessBackend({
    sourceId: SOURCE,
    owner,
    leaseStore: singleDatabaseProberState.leaseStore,
    registry: singleDatabaseProberState.registry,
    discovery: singleDatabaseDiscovery,
    scoped: (_key, fn) => fn(),
  })

const overHttp: MakeBackend = (owner) =>
  loopbackHttpBackend(testProberApi(), { sourceId: SOURCE, key: KEY_A, owner })

async function addMonitor(values: Partial<typeof statusComponents.$inferInsert> = {}) {
  const [row] = await db
    .db!.insert(statusComponents)
    .values({
      name: 'Acme API',
      checkType: 'http',
      checkConfig: { url: 'https://example.com/health' },
      intervalSeconds: 60,
      ...values,
    })
    .returning({ id: statusComponents.id })
  return row.id
}

async function fence(): Promise<number | null> {
  const [row] = await db
    .db!.select({ epoch: statusMonitorProberClaims.proberEpoch })
    .from(statusMonitorProberClaims)
    .where(eq(statusMonitorProberClaims.sourceId, SOURCE))
  return row?.epoch ?? null
}

function verdict(componentId: StatusComponentId, epoch: number, flip: 'up' | 'down' = 'down') {
  return {
    componentId,
    sourceId: SOURCE,
    verdict: flip,
    epoch,
    configRevision: 0,
    observedAt: new Date(),
    firstFailedAt: flip === 'down' ? new Date(Date.now() - 60_000) : null,
    rootCause: flip === 'down' ? 'HTTP 503' : null,
    sample:
      flip === 'down'
        ? {
            method: 'GET',
            url: 'https://example.com/health',
            statusLine: 'HTTP/1.1 503',
            headers: {},
            bodyExcerpt: '',
          }
        : null,
    leaseLive: true,
  }
}

function contract(name: string, make: MakeBackend) {
  describe.skipIf(!db.available)(name, () => {
    beforeEach(async () => {
      await db.reset()
      await db
        .db!.insert(statusMonitorSources)
        .values({ id: SOURCE, kind: 'probe', keyHash: hashProberKey(KEY_A) })
    })

    it('claims nothing without a monitor to check', async () => {
      expect(await make('owner-a').lease.claim()).toEqual({ shardCount: 0, grants: [] })
    })

    it('claims, renews and releases its shards', async () => {
      await addMonitor()
      const backend = make('owner-a')
      const claimed = await backend.lease.claim()
      expect(claimed).toEqual({
        shardCount: 1,
        grants: [{ shard: 0, epoch: 1, token: expect.any(String) }],
      })
      expect(await backend.lease.renew(claimed.grants)).toEqual(claimed.grants)
      // Nobody else gets it while it is held.
      expect((await make('owner-b').lease.claim()).grants).toEqual([])
      await backend.lease.release(claimed.grants)
      const [lease] = await db.db!.select().from(statusMonitorLeases)
      expect(lease).toMatchObject({ owner: null, leaseToken: null })
      expect((await make('owner-b').lease.claim()).grants[0].epoch).toBe(2)
    })

    it("loads this source's monitors with their secrets after stamping the fence", async () => {
      await db.db!.insert(statusMonitorSources).values({ id: OTHER, kind: 'probe' })
      const mine = await addMonitor({
        checkSecretsEnc: encodeCheckSecrets({
          headers: [{ name: 'Authorization', value: 'mine-secret-1' }],
        }),
      })
      const theirs = await addMonitor({
        checkSources: [OTHER],
        checkSecretsEnc: encodeCheckSecrets({
          headers: [{ name: 'Authorization', value: 'theirs-secret-2' }],
        }),
      })
      const backend = make('owner-a')
      const { shardCount, grants } = await backend.lease.claim()
      const [loaded] = await backend.assignments({ shardCount, grants })
      expect(loaded).toMatchObject({ workspaceKey: WS, shard: 0, epoch: 1, status: 'ok' })
      expect(loaded.monitors.map((m) => m.componentId)).toEqual([mine])
      expect(JSON.stringify(loaded.monitors)).not.toContain(theirs)
      expect(JSON.stringify(loaded.monitors)).not.toContain('theirs-secret-2')
      expect(loaded.monitors[0].probe).toMatchObject({
        type: 'http',
        request: {
          url: 'https://example.com/health',
          headers: [{ name: 'Authorization', value: 'mine-secret-1', secret: true }],
        },
      })
      expect(await fence()).toBe(1)
      // One workspace by key, the same way.
      expect(await backend.assignments({ shardCount, grants, workspaceKey: WS })).toHaveLength(1)
    })

    it('reports a workspace a later owner stamped as fenced', async () => {
      await addMonitor()
      const backend = make('owner-a')
      const { shardCount, grants } = await backend.lease.claim()
      await db.db!.update(statusMonitorProberClaims).set({ proberEpoch: 9 })
      const [loaded] = await backend.assignments({ shardCount, grants })
      expect(loaded).toMatchObject({ status: 'fenced', monitors: [] })
    })

    it('writes a verdict flip under its epoch, and nothing under a stale one', async () => {
      const monitor = await addMonitor()
      const backend = make('owner-a')
      const { shardCount, grants } = await backend.lease.claim()
      await backend.assignments({ shardCount, grants })
      const epoch = grants[0].epoch

      expect(await backend.recordSourceVerdict(WS, verdict(monitor, epoch))).toEqual({
        written: true,
        transition: 'down',
        downtimeId: expect.any(String),
      })
      const [row] = await db
        .db!.select()
        .from(statusMonitorSourceState)
        .where(eq(statusMonitorSourceState.sourceId, SOURCE))
      expect(row).toMatchObject({ verdict: 'down', lastError: null })
      const [state] = await db.db!.select().from(statusMonitorState)
      expect(state.state).toBe('down')

      expect(await backend.recordSourceVerdict(WS, verdict(monitor, epoch + 5, 'up'))).toEqual({
        written: false,
        reason: 'stale_epoch',
      })
      expect(await backend.recordSourceVerdict(WS, verdict(monitor, epoch, 'up'))).toMatchObject({
        written: true,
        transition: 'up',
      })
    })

    it('holds a Down while its breaker is open, and reads the breaker back', async () => {
      const monitor = await addMonitor()
      const backend = make('owner-a')
      const { shardCount, grants } = await backend.lease.claim()
      await backend.assignments({ shardCount, grants })
      expect(await backend.breaker.openUntil()).toBeNull()
      const until = await backend.breaker.open(60_000)
      expect(until).toBeInstanceOf(Date)
      expect((await backend.breaker.openUntil())?.getTime()).toBe(until!.getTime())
      expect(await backend.recordSourceVerdict(WS, verdict(monitor, grants[0].epoch))).toEqual({
        written: false,
        reason: 'breaker_open',
      })
      // An Up is written whatever the breaker says.
      expect(
        await backend.recordSourceVerdict(WS, verdict(monitor, grants[0].epoch, 'up'))
      ).toMatchObject({ written: true })
    })

    it('flushes a batch once, and refuses a stale epoch', async () => {
      const monitor = await addMonitor()
      const backend = make('owner-a')
      const { shardCount, grants } = await backend.lease.claim()
      await backend.assignments({ shardCount, grants })
      const hour = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000)
      const counts = {
        ...emptyCounts(),
        checks: 3,
        failures: 1,
        latencyCount: 3,
        latencySumMs: 300,
      }
      const batch: FlushBatch = {
        epoch: grants[0].epoch,
        through: new Date(),
        rollups: [{ componentId: monitor, bucketStart: hour, counts }],
        lastChecks: [{ componentId: monitor, checkedAt: new Date(), latencyMs: 120, error: null }],
        failures: [
          {
            componentId: monitor,
            checkedAt: new Date(),
            latencyMs: 80.5,
            statusCode: 503,
            rootCause: 'HTTP 503',
            sample: null,
          },
        ],
      }
      expect(await backend.flush(WS, batch, false)).toBe('written')
      expect(await backend.flush(WS, batch, true)).toBe('already_flushed')
      expect(await backend.flush(WS, { ...batch, epoch: 99 }, false)).toBe('stale_epoch')
      const rollups = await db.db!.select().from(statusMonitorRollups)
      expect(rollups.map((r) => [r.sourceId, r.checks, r.failures])).toEqual([[SOURCE, 3, 1]])
      expect(await db.db!.select().from(statusMonitorFailures)).toHaveLength(1)
      const [last] = await db.db!.select().from(statusMonitorSourceState)
      expect(last).toMatchObject({ sourceId: SOURCE, lastLatencyMs: 120 })
    })

    it('reads and answers its fresh check requests', async () => {
      const monitor = await addMonitor()
      const backend = make('owner-a')
      const { shardCount, grants } = await backend.lease.claim()
      await backend.assignments({ shardCount, grants })
      await backend.recordSourceVerdict(WS, verdict(monitor, grants[0].epoch))
      const requestedAt = new Date(Math.floor(Date.now()))
      await db
        .db!.update(statusMonitorSourceState)
        .set({ freshCheckRequestedAt: requestedAt, freshCheckRevision: 0 })
        .where(
          and(
            eq(statusMonitorSourceState.componentId, monitor),
            eq(statusMonitorSourceState.sourceId, SOURCE)
          )
        )
      const pending = await backend.freshChecks.pending(WS)
      expect(pending).toEqual([{ componentId: monitor, configRevision: 0, requestedAt }])
      await backend.freshChecks.answer(WS, pending[0], 'up')
      expect(await backend.freshChecks.pending(WS)).toEqual([])
      const [row] = await db
        .db!.select()
        .from(statusMonitorSourceState)
        .where(eq(statusMonitorSourceState.sourceId, SOURCE))
      expect(row.freshCheckOutcome).toBe('up')
    })
  })
}

contract('the in-process prober backend', inProcess)
contract('the HTTP prober backend', overHttp)
