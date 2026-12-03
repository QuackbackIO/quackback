/**
 * The monitoring index sync against real Postgres: what a workspace's
 * monitors count as, that a check change queues the sync on its own
 * transaction in a pooled deployment (and not on a single database), and that
 * the job writes the counts for the workspace it runs in.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, sql, statusComponents } from '@/lib/server/db'

const state = vi.hoisted(() => ({
  pooled: false,
  workspaceKey: null as string | null,
  written: [] as Array<[string, unknown]>,
}))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

vi.mock('@/lib/server/workspaces/mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/workspaces/mode')>()),
  isPooledTenancy: () => state.pooled,
}))

vi.mock('@/lib/server/workspaces/workspace-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/workspaces/workspace-context')>()),
  getCurrentWorkspace: () => (state.workspaceKey ? { workspaceKey: state.workspaceKey } : null),
}))

vi.mock('../prober/prober-registry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../prober/prober-registry')>()),
  writeWorkspaceMonitoring: async (key: string, counts: unknown) => {
    state.written.push([key, counts])
  },
}))

import { resetMonitorForCheckChange } from '../status.monitor'
import {
  MONITOR_REGISTRY_SYNC_QUEUE,
  countWorkspaceMonitors,
  runMonitorRegistrySync,
} from '../status-monitor-registry-sync-queue'

const fixture = await createDbTestFixture()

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
  return row!.id
}

async function syncJobs(): Promise<number> {
  const [row] = (await testDb.execute(
    sql`select count(*)::int as n from job_queue where queue = ${MONITOR_REGISTRY_SYNC_QUEUE}`
  )) as unknown as Array<{ n: number }>
  return row!.n
}

describe.skipIf(!fixture.available)('monitoring index sync (real Postgres)', () => {
  beforeEach(async () => {
    await fixture.begin()
    state.pooled = false
    state.workspaceKey = null
    state.written.length = 0
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it('counts live checked and heartbeat monitors and the shortest checked interval', async () => {
    await testDb.delete(statusComponents)
    expect(await countWorkspaceMonitors()).toEqual({
      checkedCount: 0,
      heartbeatCount: 0,
      minIntervalSeconds: null,
    })
    await addMonitor({ intervalSeconds: 300 })
    await addMonitor({ checkType: 'keyword', intervalSeconds: null })
    await addMonitor({ checkType: 'heartbeat', intervalSeconds: 30 })
    await addMonitor({ intervalSeconds: 10, pausedAt: new Date() })
    await addMonitor({ intervalSeconds: 10, deletedAt: new Date() })
    await addMonitor({ checkType: 'manual', checkConfig: null, intervalSeconds: 10 })
    expect(await countWorkspaceMonitors()).toEqual({
      checkedCount: 2,
      heartbeatCount: 1,
      minIntervalSeconds: 60,
    })
  })

  it('queues the sync with a check change in a pooled deployment, and not on a single database', async () => {
    const monitor = await addMonitor()
    const before = await syncJobs()
    await testDb.transaction((tx) => resetMonitorForCheckChange(monitor, tx))
    expect(await syncJobs()).toBe(before)

    state.pooled = true
    await testDb.transaction((tx) => resetMonitorForCheckChange(monitor, tx))
    expect(await syncJobs()).toBe(before + 1)
    const [component] = await testDb
      .select({ revision: statusComponents.configRevision })
      .from(statusComponents)
      .where(eq(statusComponents.id, monitor))
    expect(component!.revision).toBe(2)
  })

  it('writes the counts for the workspace the job runs in', async () => {
    await testDb.delete(statusComponents)
    await addMonitor({ intervalSeconds: 120 })
    state.pooled = true
    state.workspaceKey = 'ws_acme'
    await runMonitorRegistrySync()
    expect(state.written).toEqual([
      ['ws_acme', { checkedCount: 1, heartbeatCount: 0, minIntervalSeconds: 120 }],
    ])
  })

  it('does nothing on a single database', async () => {
    await runMonitorRegistrySync()
    expect(state.written).toEqual([])
  })

  it('refuses to run outside a workspace in a pooled deployment', async () => {
    state.pooled = true
    await expect(runMonitorRegistrySync()).rejects.toThrow('outside a workspace')
  })
})
