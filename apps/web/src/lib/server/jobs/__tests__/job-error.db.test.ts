import { afterAll, expect, it, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import { db, jobQueue } from '@/lib/server/db'
import { cleanupQueues, closeHarness, rowsFor, uniqueQueue } from './harness'
import { __setJobDefinitionsForTests } from '../definitions'
import { claimById, enqueueJob } from '../job-queue'
import { resetJobHandlers, runJob } from '../runner'

const lines = vi.hoisted(() => [] as string[])
vi.mock('@/lib/server/logger', async () => {
  const { createLogger } = await import('@quackback/logger')
  return {
    logger: createLogger({
      level: 'error',
      destination: { write: (line: string) => void lines.push(line) },
    }),
  }
})
vi.mock('@/lib/server/db', async (original) => {
  const { testDb } = await import('./harness')
  return { ...(await original<typeof import('@/lib/server/db')>()), db: testDb() }
})

const queue = uniqueQueue('insert-error')
const timeoutQueue = uniqueQueue('timeout-error')

afterAll(async () => {
  __setJobDefinitionsForTests(null)
  resetJobHandlers()
  await cleanupQueues([queue, timeoutQueue])
  await closeHarness()
})

it('keeps SQL and the violated constraint without the bound value in either record', async () => {
  const secret = 'private-job-body-85e2'
  __setJobDefinitionsForTests([
    {
      name: queue,
      handler:
        async () =>
        async ({ jobId }) => {
          await db.insert(jobQueue).values({ queue, jobId, payload: { body: secret } })
        },
    },
  ])
  const { jobId } = await enqueueJob({ queue })
  const job = await claimById(jobId, 30_000)
  expect(await runJob(job!)).toBe('failed')
  const [row] = await rowsFor(queue)
  expect(row.status).toBe('failed')
  const logs = lines.join('')
  expect(logs).toContain('job.failed')
  for (const record of [row.last_error, logs]) {
    expect.soft(record).not.toContain(secret)
    expect.soft(record).toContain('insert into')
    expect.soft(record).toContain('$1')
    expect.soft(record).toContain('23505')
    expect.soft(record).toContain('job_queue_job_id_idx')
  }
})

it('keeps the reason for a cancelled statement in the job and log', async () => {
  __setJobDefinitionsForTests([
    {
      name: timeoutQueue,
      handler: async () => async () => {
        await db.transaction(async (tx) => {
          await tx.execute(sql`set local statement_timeout = '30ms'`)
          await tx.execute(sql`select pg_sleep(${2})`)
        })
      },
    },
  ])
  const { jobId } = await enqueueJob({ queue: timeoutQueue })
  const job = await claimById(jobId, 30_000)
  expect(await runJob(job!)).toBe('failed')
  const [row] = await rowsFor(timeoutQueue)
  for (const record of [row?.last_error, lines.join('')]) {
    expect(record).toContain('57014')
    expect(record).toContain('statement timeout')
  }
})
