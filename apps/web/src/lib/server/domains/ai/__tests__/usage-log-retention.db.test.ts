/**
 * Real-Postgres proof that retention keeps a recorded webhook outcome while
 * its events job can still run, so a retry does not resend a delivered event.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { sql } from '@/lib/server/db'
import { cleanupExpiredLogs } from '../usage-log'

const fixture = await createDbTestFixture()

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
})
afterEach(fixture.rollback)
afterAll(fixture.close)

/** An eight-day-old receipt for a webhook events job in the given state. */
async function seed(
  outcome: string,
  jobStatus: 'pending' | 'succeeded' | 'failed',
  keyedBy: 'dedupe' | 'job' = 'dedupe'
): Promise<string> {
  const jobId = createId('webhook')
  const receipt = keyedBy === 'dedupe' ? `evt:webhook:${jobId}` : jobId
  await testDb.execute(sql`
    INSERT INTO job_queue (job_id, queue, dedupe_key, payload, status, finished_at)
    VALUES (${jobId}, 'events', ${keyedBy === 'dedupe' ? receipt : null},
      ${JSON.stringify({ hookType: 'webhook' })}::jsonb, ${jobStatus},
      ${jobStatus === 'pending' ? null : sql`now()`})`)
  await testDb.execute(sql`
    INSERT INTO hook_deliveries (job_id, hook_type, outcome, processed_at)
    VALUES (${receipt}, 'webhook', ${outcome}, now() - interval '8 days')`)
  return receipt
}

async function kept(receipt: string): Promise<boolean> {
  const rows = await testDb.execute(sql`SELECT 1 FROM hook_deliveries WHERE job_id = ${receipt}`)
  return Array.from(rows as Iterable<unknown>).length > 0
}

describe('cleanupExpiredLogs and webhook receipts', () => {
  it.each(['completed', 'failed'])('keeps a %s receipt while its job is pending', async (o) => {
    const byDedupe = await seed(o, 'pending')
    const byJobId = await seed(o, 'pending', 'job')
    await cleanupExpiredLogs()
    expect(await kept(byDedupe)).toBe(true)
    expect(await kept(byJobId)).toBe(true)
  })

  it('removes a stale processing claim, which the next attempt would resend anyway', async () => {
    const receipt = await seed('processing', 'pending')
    await cleanupExpiredLogs()
    expect(await kept(receipt)).toBe(false)
  })

  it.each(['succeeded', 'failed'] as const)('removes the receipt once its job %s', async (s) => {
    const receipt = await seed('completed', s)
    await cleanupExpiredLogs()
    expect(await kept(receipt)).toBe(false)
  })
})
