/**
 * What the coverage watch reads, against real Postgres inside the fixture's
 * rolled-back transaction: whether a probed monitor is checked from this
 * deployment's own source, and whether any process holds that source's lease.
 * A live lease for another location does not cover the local one.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { statusComponents, statusMonitorLeases, statusMonitorSources } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import type { TierLimits } from '@/lib/server/domains/settings/tier-limits.types'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'
import { readProberCoverageFacts } from '../prober-coverage'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: statusComponents.id, sources: statusComponents.checkSources })
      .from(statusComponents)
      .limit(0)
  },
})

const LOCAL = 'builtin'
const REMOTE = 'us-east'

const limits =
  (overrides: Partial<TierLimits> = {}) =>
  async () => ({ ...OSS_TIER_LIMITS, ...overrides })

async function addMonitor(values: Partial<typeof statusComponents.$inferInsert> = {}) {
  await testDb.insert(statusComponents).values({
    name: 'Acme API',
    checkType: 'http',
    checkConfig: { url: 'https://example.com/health' },
    intervalSeconds: 60,
    ...values,
  })
}

async function addLease(sourceId: string, live: boolean) {
  await testDb.insert(statusMonitorLeases).values({
    sourceId,
    shard: 0,
    owner: `owner-${sourceId}`,
    leaseToken: `token-${sourceId}`,
    epoch: 1,
    lockedUntil: new Date(Date.now() + (live ? 30_000 : -60_000)),
  })
}

async function setEnabled(sourceId: string, enabled: boolean) {
  await testDb
    .insert(statusMonitorSources)
    .values({ id: sourceId, kind: 'probe', enabled })
    .onConflictDoUpdate({ target: statusMonitorSources.id, set: { enabled } })
}

const read = (overrides: Partial<TierLimits> = {}) =>
  readProberCoverageFacts({ sourceId: LOCAL, limits: limits(overrides) })

describe.skipIf(!fixture.available)('readProberCoverageFacts on a single database', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb.delete(statusComponents)
    await testDb.delete(statusMonitorLeases)
    await setEnabled(LOCAL, true)
    await setEnabled(REMOTE, true)
  })

  afterEach(async () => {
    await fixture.rollback()
  })

  afterAll(async () => {
    await fixture.close()
  })

  it('finds a gap when the local source has monitors and no live lease', async () => {
    await addMonitor()
    expect(await read()).toEqual({ probedMonitors: true, liveLease: false })
  })

  it('does not count a remote location holding its own lease as covering the local one', async () => {
    await addMonitor()
    await addLease(REMOTE, true)
    expect(await read()).toEqual({ probedMonitors: true, liveLease: false })
  })

  it('sees the local source covered while a process holds its lease', async () => {
    await addMonitor()
    await addLease(LOCAL, true)
    expect(await read()).toEqual({ probedMonitors: true, liveLease: true })
  })

  it('treats an expired local lease as no lease', async () => {
    await addMonitor()
    await addLease(LOCAL, false)
    expect(await read()).toEqual({ probedMonitors: true, liveLease: false })
  })

  it('finds nothing to check locally when every monitor is checked only from another location', async () => {
    await addMonitor({ checkSources: [REMOTE] })
    expect((await read()).probedMonitors).toBe(false)
  })

  it('finds nothing to check locally when the local source is disabled', async () => {
    await setEnabled(LOCAL, false)
    await addMonitor()
    expect((await read()).probedMonitors).toBe(false)
  })

  it('ignores paused monitors, heartbeat monitors and plans without checked monitors', async () => {
    await addMonitor({ pausedAt: new Date() })
    await addMonitor({ checkType: 'heartbeat', checkConfig: {} })
    expect((await read()).probedMonitors).toBe(false)

    await addMonitor()
    expect((await read({ maxStatusMonitors: 0 })).probedMonitors).toBe(false)
  })
})
