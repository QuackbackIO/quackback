/**
 * The shutdown order: the prober gives its leases up before anything else,
 * so a successor can claim them at once, and before the job-wake publisher
 * stops, so a transition it commits while settling still wakes the worker.
 * Ingest liveness stops stamping before the rest drains, so a process on its
 * way out stops vouching for heartbeat pings. The prober coverage watch stops
 * with the prober, so a worker on its way out reads nothing more. The instance
 * lease is given up last: the process is visible to an upgrade for as long as
 * it can still run a query.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { __resetStartupGateForTests, armFirstFloorCheck } from '../upgrade/startup-gate'

const order = vi.hoisted(() => [] as string[])

vi.mock('../domains/status/prober', () => ({
  stopProber: async () => {
    order.push('prober')
  },
}))
vi.mock('../domains/status/prober/prober-coverage', () => ({
  stopProberCoverageWatch: () => {
    order.push('prober-coverage-watch')
  },
}))
vi.mock('../domains/status/status.ingest-liveness', () => ({
  stopIngestLivenessStamps: () => {
    order.push('ingest-liveness')
  },
}))
vi.mock('../domains/status/status.fleet-state-check', () => ({
  stopFleetStateChecks: () => {
    order.push('fleet-state-check')
  },
}))
vi.mock('../jobs/wake', () => ({
  stopJobWakePublisher: () => {
    order.push('job-wake-publisher')
  },
}))
vi.mock('../jobs/worker', () => ({
  stopJobWorker: async () => {
    order.push('job-worker')
  },
}))
vi.mock('../workspaces/directory', () => ({
  stopDirectory: async () => {
    order.push('fleet-directory')
  },
}))
vi.mock('../realtime/pubsub', () => ({
  closeSubscriber: async () => {
    order.push('pubsub')
  },
}))
vi.mock('../upgrade/instance-lease', () => ({
  stopInstanceLease: async () => {
    order.push('instance-lease')
  },
}))

afterEach(() => {
  order.length = 0
  __resetStartupGateForTests()
})

describe('shutdown order', () => {
  it('gives no lease up, and loads no lease module, in a process that never took one', async () => {
    // A pooled replica, and a remote prober, which has no database at all.
    const { shutdownSteps } = await import('../startup')
    for (const step of shutdownSteps()) await step.run()
    expect(order).not.toContain('instance-lease')
    expect(order).toContain('pubsub')
  })

  it('stops the prober and its coverage watch first, then ingest stamps, the per-fleet table check, the wake publisher, the job worker, the fleet directory, pub/sub and the lease', async () => {
    // A single-database process: startup armed the floor check and took a lease.
    armFirstFloorCheck(Promise.resolve())
    const { shutdownSteps } = await import('../startup')
    const steps = shutdownSteps()
    expect(steps.map((s) => s.name)).toEqual([
      'prober',
      'prober-coverage-watch',
      'ingest-liveness',
      'fleet-state-check',
      'job-wake-publisher',
      'job-worker',
      'fleet-directory',
      'pubsub',
      'instance-lease',
    ])
    for (const step of steps) await step.run()
    expect(order).toEqual([
      'prober',
      'prober-coverage-watch',
      'ingest-liveness',
      'fleet-state-check',
      'job-wake-publisher',
      'job-worker',
      'fleet-directory',
      'pubsub',
      'instance-lease',
    ])
  })
})
