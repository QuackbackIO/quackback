/**
 * Discovery on a single database, against real Postgres inside the fixture's
 * rolled-back transaction: which monitors the prober checks, the probe
 * request built from stored config and sealed secrets, the plan interval,
 * and the in-process backend stamping the fence before it hands monitors out.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  statusComponents,
  statusMonitorProberClaims,
  statusMonitorSources,
} from '@/lib/server/db'

// Sealing is covered by the encryption suite; here it only has to round-trip
// under the right purpose and refuse anything else.
vi.mock('@/lib/server/encryption', () => ({
  encrypt: (plaintext: string, purpose: string) =>
    `sealed:${purpose}:${Buffer.from(plaintext).toString('base64url')}`,
  decrypt: (ciphertext: string, purpose: string) => {
    const prefix = `sealed:${purpose}:`
    if (!ciphertext.startsWith(prefix)) throw new Error('cannot open')
    return Buffer.from(ciphertext.slice(prefix.length), 'base64url').toString()
  },
}))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import type { TierLimits } from '@/lib/server/domains/settings/tier-limits.types'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'
import { encodeCheckSecrets, hasProbedMonitors, loadCheckedMonitors } from '../prober-assignments'
import { createInProcessBackend } from '../prober-backend'
import { singleDatabaseDiscovery } from '../prober-discovery'
import type { ProberLeaseStore } from '../prober-lease'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: statusComponents.id, rev: statusComponents.configRevision })
      .from(statusComponents)
      .limit(0)
  },
})

const SOURCE = 'builtin'
const limits =
  (overrides: Partial<TierLimits> = {}) =>
  async () => ({
    ...OSS_TIER_LIMITS,
    ...overrides,
  })

async function addMonitor(values: Partial<typeof statusComponents.$inferInsert> = {}) {
  const [row] = await testDb
    .insert(statusComponents)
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

describe.skipIf(!fixture.available)('prober discovery on a single database', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb.delete(statusComponents)
    await testDb
      .insert(statusMonitorSources)
      .values({ id: SOURCE, kind: 'probe' })
      .onConflictDoUpdate({ target: statusMonitorSources.id, set: { enabled: true } })
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it('lists live, unpaused HTTP, Keyword, Port and DNS monitors checked from this source', async () => {
    const http = await addMonitor()
    const keyword = await addMonitor({
      checkType: 'keyword',
      checkConfig: {
        url: 'https://example.com/',
        keyword: { text: 'All good', mode: 'present' },
      },
    })
    await addMonitor({ checkType: 'manual', checkConfig: null })
    await addMonitor({ checkType: 'heartbeat', checkConfig: null })
    await addMonitor({ pausedAt: new Date() })
    await addMonitor({ deletedAt: new Date() })
    await addMonitor({ checkSources: ['somewhere-else'] })
    const port = await addMonitor({
      checkType: 'port',
      checkConfig: { host: 'db.example.com', port: 5432, tls: true, certExpiryWarnDays: [14] },
    })
    const dns = await addMonitor({
      checkType: 'dns',
      checkConfig: {
        host: 'example.com',
        recordType: 'MX',
        resolver: '203.0.113.53',
        expectedAnswer: { mode: 'contains', value: 'mail.example.com' },
      },
    })

    const monitors = await loadCheckedMonitors(SOURCE, { limits: limits() })
    expect(monitors.map((m) => m.componentId).sort()).toEqual([http, keyword, port, dns].sort())
    expect(monitors.find((m) => m.componentId === port)?.probe).toEqual({
      type: 'port',
      request: { host: 'db.example.com', port: 5432, tls: true },
    })
    expect(monitors.find((m) => m.componentId === dns)?.probe).toEqual({
      type: 'dns',
      request: {
        host: 'example.com',
        recordType: 'MX',
        resolver: '203.0.113.53',
        expectedAnswer: { mode: 'contains', value: 'mail.example.com' },
      },
    })
    expect(monitors.find((m) => m.componentId === keyword)?.probe.request).toMatchObject({
      keyword: { text: 'All good', mode: 'present' },
    })
    expect(await hasProbedMonitors()).toBe(true)
  })

  it('checks nothing when the plan has no checked monitors', async () => {
    await addMonitor()
    expect(await loadCheckedMonitors(SOURCE, { limits: limits({ maxStatusMonitors: 0 }) })).toEqual(
      []
    )
  })

  it('runs each monitor at its interval raised to the plan floor', async () => {
    const fast = await addMonitor({ intervalSeconds: 10 })
    const unset = await addMonitor({ intervalSeconds: null })
    const slow = await addMonitor({ intervalSeconds: 300 })
    const byId = async (l: () => Promise<TierLimits>) =>
      new Map((await loadCheckedMonitors(SOURCE, { limits: l })).map((m) => [m.componentId, m]))

    const open = await byId(limits({ minStatusMonitorIntervalSeconds: null }))
    expect(open.get(fast)?.intervalMs).toBe(30_000)
    expect(open.get(unset)?.intervalMs).toBe(60_000)
    expect(open.get(slow)?.intervalMs).toBe(300_000)

    const floored = await byId(limits({ minStatusMonitorIntervalSeconds: 120 }))
    expect(floored.get(fast)?.intervalMs).toBe(120_000)
    expect(floored.get(slow)?.intervalMs).toBe(300_000)
    // The plan change reschedules the monitor.
    expect(floored.get(fast)?.fingerprint).not.toBe(open.get(fast)?.fingerprint)
    expect(floored.get(slow)?.fingerprint).toBe(open.get(slow)?.fingerprint)
  })

  it('builds the request from the stored config, with sealed headers marked secret', async () => {
    const id = await addMonitor({
      checkConfig: {
        url: 'https://example.com/health',
        method: 'POST',
        body: '{}',
        headers: [{ name: 'Accept', value: 'application/json' }],
        expectedStatus: ['2xx', 301],
        // A keyword on an HTTP monitor is not checked.
        keyword: { text: 'ok', mode: 'present' },
        timeoutMs: 5_000,
      },
      checkSecretsEnc: encodeCheckSecrets({
        headers: [{ name: 'Authorization', value: 'Bearer acme-token' }],
      }),
    })
    const [monitor] = await loadCheckedMonitors(SOURCE, { limits: limits() })
    expect(monitor.componentId).toBe(id)
    expect(monitor.probe).toEqual({
      type: 'http',
      request: {
        url: 'https://example.com/health',
        method: 'POST',
        body: '{}',
        expectedStatus: ['2xx', 301],
        timeoutMs: 5_000,
        headers: [
          { name: 'Accept', value: 'application/json' },
          { name: 'Authorization', value: 'Bearer acme-token', secret: true },
        ],
      },
    })
    expect(monitor.fingerprint).not.toContain('acme-token')
  })

  it('skips a monitor whose config or secrets cannot be used, and keeps the rest', async () => {
    const good = await addMonitor()
    await addMonitor({ checkConfig: { url: 42 } })
    await addMonitor({ checkConfig: null })
    await addMonitor({ checkType: 'keyword' })
    // A Port or DNS monitor whose config is still an HTTP check is not guessed at.
    await addMonitor({ checkType: 'port' })
    await addMonitor({ checkType: 'dns', checkConfig: { host: 'example.com' } })
    await addMonitor({ checkSecretsEnc: 'not.a.ciphertext' })
    const monitors = await loadCheckedMonitors(SOURCE, { limits: limits() })
    expect(monitors.map((m) => m.componentId)).toEqual([good])
  })

  it('has no probed monitors when there are none', async () => {
    await addMonitor({ checkType: 'manual', checkConfig: null })
    expect(await hasProbedMonitors()).toBe(false)
  })

  describe('the in-process backend', () => {
    const leaseStore: ProberLeaseStore = {
      claim: vi.fn(),
      renew: vi.fn(),
      release: vi.fn(),
      liveSourceIds: vi.fn(async () => new Set<string>()),
      held: vi.fn(async () => []),
    }

    function backend() {
      return createInProcessBackend({
        sourceId: SOURCE,
        owner: 'owner-a',
        leaseStore,
        discovery: singleDatabaseDiscovery,
        scoped: (_key, fn) => fn(),
        loadMonitors: (id) => loadCheckedMonitors(id, { limits: limits() }),
      })
    }

    async function fence() {
      const [row] = await testDb
        .select({ epoch: statusMonitorProberClaims.proberEpoch })
        .from(statusMonitorProberClaims)
        .where(eq(statusMonitorProberClaims.sourceId, SOURCE))
      return row?.epoch ?? null
    }

    it('stamps the shard epoch into the fence before handing the monitors out', async () => {
      const id: StatusComponentId = await addMonitor()
      await testDb.delete(statusMonitorProberClaims)
      const [ws] = await backend().assignments({
        shardCount: 1,
        grants: [{ shard: 0, epoch: 9, token: 't' }],
      })
      expect(ws).toMatchObject({ workspaceKey: '__single__', shard: 0, epoch: 9, status: 'ok' })
      expect(ws.monitors.map((m) => m.componentId)).toEqual([id])
      expect(await fence()).toBe(9)
    })

    it('hands nothing out when a later owner has stamped the workspace', async () => {
      await addMonitor()
      await testDb
        .insert(statusMonitorProberClaims)
        .values({ sourceId: SOURCE, proberEpoch: 12 })
        .onConflictDoUpdate({
          target: statusMonitorProberClaims.sourceId,
          set: { proberEpoch: 12 },
        })
      const [ws] = await backend().assignments({
        shardCount: 1,
        grants: [{ shard: 0, epoch: 9, token: 't' }],
      })
      expect(ws).toMatchObject({ status: 'fenced', monitors: [] })
      expect(await fence()).toBe(12)
    })

    it('claims nothing while there is no monitor to check', async () => {
      const claim = vi.fn(async () => ({
        shardCount: 1,
        grants: [{ shard: 0, epoch: 1, token: 't' }],
      }))
      const gated = createInProcessBackend({
        sourceId: SOURCE,
        owner: 'owner-a',
        leaseStore: { ...leaseStore, claim },
        discovery: singleDatabaseDiscovery,
        scoped: (_key, fn) => fn(),
      })
      await addMonitor({ checkType: 'manual', checkConfig: null })
      expect(await gated.lease.claim()).toEqual({ shardCount: 0, grants: [] })
      expect(claim).not.toHaveBeenCalled()
      await addMonitor()
      expect((await gated.lease.claim()).grants).toHaveLength(1)
      expect(claim).toHaveBeenCalledWith(SOURCE, 'owner-a')
    })

    it('loads nothing for a shard it does not hold', async () => {
      await addMonitor()
      expect(await backend().assignments({ shardCount: 1, grants: [] })).toEqual([])
    })
  })
})
