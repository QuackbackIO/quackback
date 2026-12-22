/**
 * Real-Postgres proof of the delivery claim's stale-lease reclaim. A webhook
 * claim left 'processing' by a crashed attempt is taken over once it is older
 * than the window, so the event is sent again (at-least-once). A recent claim
 * and a recorded outcome are never taken over.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { hookDeliveries, sql } from '@/lib/server/db'
import { claimHookDelivery, hookDeliveryReceipt } from '../hook-idempotency'

const fixture = await createDbTestFixture()

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
})
afterEach(fixture.rollback)
afterAll(fixture.close)

const WINDOW_MS = 60_000

async function seed(outcome: string, ageSecs: number): Promise<string> {
  const jobId = `evt:webhook:${createId('webhook')}`
  await testDb.insert(hookDeliveries).values({
    jobId,
    hookType: 'webhook',
    outcome,
    processedAt: sql`now() - make_interval(secs => ${ageSecs})` as unknown as Date,
  })
  return jobId
}

describe('claimHookDelivery against Postgres', () => {
  it('claims a new delivery once', async () => {
    const jobId = `evt:webhook:${createId('webhook')}`
    expect(await claimHookDelivery(jobId, 'webhook', WINDOW_MS)).toBe(true)
    expect(await claimHookDelivery(jobId, 'webhook', WINDOW_MS)).toBe(false)
    expect((await hookDeliveryReceipt(jobId))?.outcome).toBe('processing')
  })

  it('takes over a processing claim older than the window', async () => {
    const jobId = await seed('processing', 90)
    expect(await claimHookDelivery(jobId, 'webhook', WINDOW_MS)).toBe(true)
  })

  it('leaves a recent processing claim and reports its age', async () => {
    const jobId = await seed('processing', 20)
    expect(await claimHookDelivery(jobId, 'webhook', WINDOW_MS)).toBe(false)
    const receipt = await hookDeliveryReceipt(jobId)
    expect(receipt?.outcome).toBe('processing')
    expect(receipt?.ageMs).toBeGreaterThanOrEqual(19_000)
    expect(receipt?.ageMs).toBeLessThan(WINDOW_MS)
  })

  it('takes over a recent processing claim with a zero window (final attempt)', async () => {
    const jobId = await seed('processing', 1)
    expect(await claimHookDelivery(jobId, 'webhook', 0)).toBe(true)
  })

  it.each(['completed', 'failed'])('never takes over a %s receipt, however old', async (o) => {
    const jobId = await seed(o, 3600)
    expect(await claimHookDelivery(jobId, 'webhook', 0)).toBe(false)
    expect((await hookDeliveryReceipt(jobId))?.outcome).toBe(o)
  })

  it('keeps the 5-minute default for other hooks', async () => {
    const jobId = await seed('processing', 90)
    expect(await claimHookDelivery(jobId, 'ai')).toBe(false)
  })
})
