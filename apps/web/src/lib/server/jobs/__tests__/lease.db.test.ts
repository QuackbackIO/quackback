import { sql } from 'drizzle-orm'
import { afterAll, expect, it } from 'vitest'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { leaseClaimGroupedSql } from '../lease'
import { cleanupQueues, closeHarness, testDb, testSql, uniqueQueue } from './harness'

afterAll(closeHarness)

it('keeps the capped poll small in the query plan even with many queues', async () => {
  const queues = Array.from({ length: 20 }, () => uniqueQueue('plan'))
  const claim = leaseClaimGroupedSql({
    table: 'job_queue',
    groupColumn: 'queue',
    groups: Object.fromEntries(queues.map((queue) => [queue, { limit: 5, leaseMs: 30000 }])),
    totalLimit: 5,
    workerId: 'poller',
    returning: sql`j.job_id`,
  })
  const result = await testDb().execute(sql`EXPLAIN (FORMAT JSON) ${claim}`)
  type Plan = { 'Plan Rows': number; 'Node Type': string; Plans: Plan[] }
  const [row] = getExecuteRows<{ 'QUERY PLAN': { Plan: Plan }[] }>(result)
  const plan = row['QUERY PLAN'][0].Plan
  // A large estimate here can turn five primary key lookups into a scan of the queue.
  expect.soft(plan['Plan Rows']).toBeLessThanOrEqual(5)
  const poll = plan.Plans.find((node) => node['Node Type'] === 'Recursive Union')
  expect(poll?.['Plan Rows']).toBeLessThanOrEqual(1 + queues.length * 5)
})

it('leaves the oldest unclaimed job unlocked during a capped poll', async () => {
  const first = uniqueQueue('first')
  const second = uniqueQueue('second')
  const spec = { limit: 1, leaseMs: 30000 }
  const claim = (queues: string[]) =>
    leaseClaimGroupedSql({
      table: 'job_queue',
      groupColumn: 'queue',
      groups: Object.fromEntries(queues.map((queue) => [queue, spec])),
      totalLimit: 1,
      workerId: 'poller',
      returning: sql`j.job_id`,
    })
  try {
    await testSql()`INSERT INTO job_queue (queue, job_id) VALUES
      (${first}, ${first}), (${second}, ${second}), (${second}, ${second + '-later'})`
    await testDb().transaction(async (tx) => {
      expect(getExecuteRows(await tx.execute(claim([first, second])))).toEqual([{ job_id: first }])
      expect(getExecuteRows(await testDb().execute(claim([second])))).toEqual([{ job_id: second }])
    })
  } finally {
    await cleanupQueues([first, second])
  }
})

it('shares capped slots after skipping a locked queue', async () => {
  const queues = ['locked', 'ready', 'other'].map(uniqueQueue)
  const claim = leaseClaimGroupedSql({
    table: 'job_queue',
    groupColumn: 'queue',
    groups: Object.fromEntries(queues.map((queue) => [queue, { limit: 2, leaseMs: 30000 }])),
    totalLimit: 3,
    workerId: 'poller',
    returning: sql`j.job_id`,
  })
  try {
    for (const queue of queues) {
      await testSql()`INSERT INTO job_queue (queue, job_id) VALUES
        (${queue}, ${queue}), (${queue}, ${queue + '-later'})`
    }
    await testSql().begin(async (tx) => {
      await tx`SELECT id FROM job_queue WHERE queue = ${queues[0]} FOR UPDATE`
      const rows = getExecuteRows<{ job_id: string }>(await testDb().execute(claim))
      expect(rows.map((row) => row.job_id).sort()).toEqual(
        [queues[1], queues[2], queues[1] + '-later'].sort()
      )
    })
  } finally {
    await cleanupQueues(queues)
  }
})
