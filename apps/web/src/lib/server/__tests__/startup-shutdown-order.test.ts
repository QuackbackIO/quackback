/**
 * The shutdown order: the prober gives its leases up before anything else,
 * so a successor can claim them at once, and before the job-wake publisher
 * stops, so a transition it commits while settling still wakes the worker.
 */
import { describe, expect, it, vi } from 'vitest'

const order = vi.hoisted(() => [] as string[])

vi.mock('../domains/status/prober', () => ({
  stopProber: async () => {
    order.push('prober')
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
vi.mock('../realtime/pubsub', () => ({
  closeSubscriber: async () => {
    order.push('pubsub')
  },
}))

describe('shutdown order', () => {
  it('stops the prober first, then the wake publisher, the job worker and pub/sub', async () => {
    const { shutdownSteps } = await import('../startup')
    const steps = shutdownSteps()
    expect(steps.map((s) => s.name)).toEqual([
      'prober',
      'job-wake-publisher',
      'job-worker',
      'pubsub',
    ])
    for (const step of steps) await step.run()
    expect(order).toEqual(['prober', 'job-wake-publisher', 'job-worker', 'pubsub'])
  })
})
