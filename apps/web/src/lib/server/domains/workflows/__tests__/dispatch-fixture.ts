import { randomUUID } from 'node:crypto'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import { sql } from '@/lib/server/db'
import type { EventData } from '@/lib/server/events/types'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { DispatchProgress } from '../workflow-dispatch-progress'

/** A claimed job in the current rolled-back fixture transaction. */
export async function claimedDispatch(event?: EventData) {
  const leaseToken = randomUUID()
  const jobId = randomUUID()
  await testDb.execute(sql`INSERT INTO job_queue
    (job_id, queue, status, lease_token, locked_until, attempts, max_attempts, payload)
    VALUES (${jobId}, 'workflow-dispatch','running',${leaseToken},now() + interval '1 minute',1,3,
            ${JSON.stringify({ event })}::jsonb)`)
  return async (token = leaseToken) => {
    const [row] = getExecuteRows<{ id: string; payload: Record<string, unknown> }>(
      await testDb.execute(sql`SELECT id::text,payload FROM job_queue WHERE job_id=${jobId}`)
    )
    return new DispatchProgress({ ...row, leaseToken: token })
  }
}
