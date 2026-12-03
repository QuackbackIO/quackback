/**
 * The escalation sweep with its real collaborators, against real Postgres
 * inside the fixture's rolled-back transaction: the source registry and its
 * stored breaker, the lease table, the fresh check built from the stored
 * config and sealed secrets, ingest liveness for a heartbeat, and the email
 * cap from the status settings.
 * Only the network (the probe client) and the settings read are doubled,
 * each answering from what it is asked.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  statusComponents,
  statusIncidents,
  statusIngestLiveness,
  statusMonitorDowntimes,
  statusMonitorLeases,
  statusMonitorSources,
  statusMonitorState,
} from '@/lib/server/db'
import type { ProbeRequest, ProbeResult } from '../monitor/probe-client'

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
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
}))

const net = vi.hoisted(() => ({
  outcomeByUrl: {} as Record<string, 'up' | 'down'>,
  requests: [] as unknown[],
}))
vi.mock('../monitor/probe-client', () => ({
  probeHttp: async (request: ProbeRequest): Promise<Partial<ProbeResult>> => {
    net.requests.push(request)
    return { outcome: net.outcomeByUrl[request.url] ?? 'up' }
  },
}))

const settings = vi.hoisted(() => ({ autoPostEmailsPerDay: 10 }))
vi.mock('@/lib/server/domains/settings/settings.status', () => ({
  getStatusSettings: async () => ({ autoPostEmailsPerDay: settings.autoPostEmailsPerDay }),
}))

import { encodeCheckSecrets } from '../prober/prober-assignments'
import { runEscalationSweep } from '../status.monitor-escalation'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: statusMonitorDowntimes.id, at: statusMonitorDowntimes.postedAt })
      .from(statusMonitorDowntimes)
      .limit(0)
  },
})

const MIN = 60_000
const SOURCE = 'wiring_src'
const URL = 'https://api.example.com/health'

let monitor: StatusComponentId

async function addDownMonitor(values: Partial<typeof statusComponents.$inferInsert> = {}) {
  const [row] = await testDb
    .insert(statusComponents)
    .values({
      name: 'Acme API',
      checkType: 'http',
      checkConfig: { url: URL, headers: [{ name: 'Accept', value: 'application/json' }] },
      checkSecretsEnc: encodeCheckSecrets({
        headers: [{ name: 'X-Api-Key', value: 'k-123' }],
      }),
      checkSources: [SOURCE],
      firstUpAt: new Date(Date.now() - 60 * MIN),
      ...values,
    })
    .returning({ id: statusComponents.id })
  await testDb.insert(statusMonitorState).values({ componentId: row.id, state: 'down' })
  await testDb.insert(statusMonitorDowntimes).values({
    componentId: row.id,
    startedAt: new Date(Date.now() - 20 * MIN),
    confirmedAt: new Date(Date.now() - 19 * MIN),
    postAt: new Date(Date.now() - MIN),
    state: 'not_posted',
    confirmingSources: [SOURCE],
  })
  return row.id
}

async function setLease(lockedUntil: Date) {
  await testDb
    .insert(statusMonitorLeases)
    .values({ sourceId: SOURCE, shard: 0, owner: 'p1', lockedUntil })
    .onConflictDoUpdate({
      target: [statusMonitorLeases.sourceId, statusMonitorLeases.shard],
      set: { lockedUntil },
    })
}

async function downtimeOf(componentId: StatusComponentId) {
  const [row] = await testDb
    .select()
    .from(statusMonitorDowntimes)
    .where(eq(statusMonitorDowntimes.componentId, componentId))
  return row
}

describe.skipIf(!fixture.available)('escalation sweep wiring (real Postgres)', () => {
  beforeEach(async () => {
    await fixture.begin()
    net.outcomeByUrl = { [URL]: 'down' }
    net.requests = []
    settings.autoPostEmailsPerDay = 10
    await testDb.insert(statusMonitorSources).values({ id: SOURCE, kind: 'probe' })
    await setLease(new Date(Date.now() + MIN))
    monitor = await addDownMonitor()
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it('probes the stored URL with its secret header opened and marked secret, then posts', async () => {
    expect(await runEscalationSweep(new Date(), { concurrency: 1 })).toMatchObject({ posted: 1 })
    expect(net.requests[0]).toMatchObject({
      url: URL,
      headers: [
        { name: 'Accept', value: 'application/json' },
        { name: 'X-Api-Key', value: 'k-123', secret: true },
      ],
    })
    const [incident] = await testDb.select().from(statusIncidents)
    expect(incident.notifySubscribers).toBe(true)
  })

  it('a passing fresh check holds the post back', async () => {
    net.outcomeByUrl[URL] = 'up'
    expect(await runEscalationSweep(new Date(), { concurrency: 1 })).toMatchObject({ blocked: 1 })
    expect((await downtimeOf(monitor)).postBlockedReason).toBe('check_passed')
  })

  it('a failing check is retried before it counts, like the prober does', async () => {
    await runEscalationSweep(new Date(), { concurrency: 1 })
    expect(net.requests).toHaveLength(3)
  })

  it('secrets that cannot be opened hold the post back without a probe', async () => {
    await testDb
      .update(statusComponents)
      .set({ checkSecretsEnc: 'sealed:another-purpose:e30' })
      .where(eq(statusComponents.id, monitor))
    expect(await runEscalationSweep(new Date(), { concurrency: 1 })).toMatchObject({ blocked: 1 })
    expect((await downtimeOf(monitor)).postBlockedReason).toBe('not_checked')
    expect(net.requests).toEqual([])
  })

  it('a lapsed lease on the confirming source holds it back', async () => {
    await setLease(new Date(Date.now() - MIN))
    expect(await runEscalationSweep(new Date(), { concurrency: 1 })).toMatchObject({ blocked: 1 })
    expect((await downtimeOf(monitor)).postBlockedReason).toBe('source_unavailable')
    expect(net.requests).toEqual([])
  })

  it("the source's stored breaker holds it back while open", async () => {
    await testDb
      .update(statusMonitorSources)
      .set({ breakerOpenUntil: new Date(Date.now() + 5 * MIN) })
      .where(eq(statusMonitorSources.id, SOURCE))
    expect(await runEscalationSweep(new Date(), { concurrency: 1 })).toMatchObject({ blocked: 1 })
    expect((await downtimeOf(monitor)).postBlockedReason).toBe('source_unavailable')
  })

  it('the email cap comes from the status settings', async () => {
    settings.autoPostEmailsPerDay = 0
    expect(await runEscalationSweep(new Date(), { concurrency: 1 })).toMatchObject({ posted: 1 })
    const [incident] = await testDb.select().from(statusIncidents)
    expect(incident.notifySubscribers).toBe(false)
  })

  describe('a heartbeat, with ingest liveness from its table', () => {
    let heartbeat: StatusComponentId

    beforeEach(async () => {
      heartbeat = await addDownMonitor({
        name: 'Nightly backup',
        checkType: 'heartbeat',
        checkConfig: { graceSeconds: 60 },
        checkSecretsEnc: null,
        checkSources: null,
        intervalSeconds: 60,
      })
      await testDb
        .update(statusMonitorState)
        .set({ lastPingAt: new Date(Date.now() - 25 * MIN) })
        .where(eq(statusMonitorState.componentId, heartbeat))
      await testDb
        .update(statusMonitorDowntimes)
        .set({ confirmingSources: ['heartbeat'] })
        .where(eq(statusMonitorDowntimes.componentId, heartbeat))
    })

    async function stampIngest(aliveAt: Date) {
      await testDb
        .insert(statusIngestLiveness)
        .values({ role: 'web', aliveAt, aliveSince: new Date(Date.now() - 60 * MIN) })
    }

    it('posts while ingest has stamped since before the Down, without a probe', async () => {
      await stampIngest(new Date())
      await runEscalationSweep(new Date(), { concurrency: 1 })
      expect((await downtimeOf(heartbeat)).state).toBe('posted')
      expect(net.requests.map((r) => (r as { url: string }).url)).toEqual([URL, URL, URL])
    })

    it('holds it back when ingest has stopped stamping', async () => {
      await stampIngest(new Date(Date.now() - 5 * MIN))
      await runEscalationSweep(new Date(), { concurrency: 1 })
      const row = await downtimeOf(heartbeat)
      expect(row.state).toBe('not_posted')
      expect(row.postBlockedReason).toBe('source_unavailable')
    })
  })
})
