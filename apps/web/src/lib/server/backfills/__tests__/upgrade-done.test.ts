/** What `enqueueUpgradeWork` promises a caller when one of its passes fails. */
import { expect, it, vi } from 'vitest'

const passes = vi.hoisted(() => ({
  backfills: async (): Promise<number> => 0,
  indexes: async (): Promise<number> => 0,
}))
vi.mock('@/lib/server/kv/pg-kv', () => ({ kvSetNx: async () => false }))
vi.mock('../batched', () => ({
  DURABLE_KV_TTL_SECONDS: 1,
  backfillWorkDone: async () => false,
  enqueueBackfillPass: () => passes.backfills(),
  registeredBackfills: () => [],
}))
vi.mock('../deferred-indexes', () => ({
  deferredIndexSpecs: () => [],
  enqueueDeferredIndexBuilds: () => passes.indexes(),
  pendingDeferredIndexes: async () => [],
}))

import { enqueueUpgradeWork } from '../upgrade-done'

it.each([
  ['backfills', 'indexes'],
  ['indexes', 'backfills'],
] as const)('reports that the %s pass failed once the %s pass has ended', async (bad, slow) => {
  let end!: () => void
  passes[bad] = () => Promise.reject(new Error(`${bad} failed`))
  passes[slow] = () => new Promise((resolve) => (end = () => resolve(0)))
  let failure: unknown = null
  const work = enqueueUpgradeWork().catch((err: unknown) => void (failure = err))
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(failure).toBeNull()
  end()
  await work
  expect(failure).toEqual(new Error(`${bad} failed`))
})
