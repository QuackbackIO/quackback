import { fireWaitJobsNow, setWorkflowStatus } from './automation'
import { pollFor, supportDb } from './db'
import { expect } from './fixtures'
import type { RecoveryApp } from './recovery-app'

// Read the first commit after a timer claim. Hold the job too so a restart
// must redeliver it, even if the same commit recorded a stop.
export async function crashAtClaim(
  app: RecoveryApp,
  runId: string,
  workflowId: string,
  key: string,
  pause: 'during' | 'after' | null
) {
  const sql = supportDb()
  const gate = await sql.reserve()
  let released = false
  async function unlock() {
    if (released) return
    released = true
    try {
      await gate`ROLLBACK`
    } finally {
      gate.release()
    }
  }
  try {
    await gate`BEGIN`
    await gate`SET LOCAL idle_in_transaction_session_timeout='60s'`
    const [lock] = await gate`SELECT pg_backend_pid() AS pid FROM workflow_runs
      WHERE id=${runId} FOR NO KEY UPDATE`
    expect(await fireWaitJobsNow(runId)).toBe(1)
    const claim = await pollFor('the timer to attempt its claim', async () => {
      const [row] = await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
        AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%update%workflow_runs%'`
      return row
    })
    // The plan is ready. Only the first case sees Pause inside the claim.
    if (pause === 'during') setWorkflowStatus(workflowId, 'paused')
    return await sql.begin(async (tx) => {
      await tx`SET LOCAL lock_timeout='15s'`
      const [reader] = await tx`SELECT pg_backend_pid() AS pid, job_id FROM job_queue
        WHERE queue='workflow-wait' AND dedupe_key=${key} AND status='running'
          AND attempts=1 FOR NO KEY UPDATE`
      expect(reader).toBeDefined()
      const saved =
        tx`SELECT state, cursor ? 'checkpoint' AS recoverable FROM workflow_runs WHERE id=${runId} FOR NO KEY UPDATE`.execute()
      try {
        // The gate and reader have both connections until unlock().
        await pollFor('the reader to queue behind the timer', async () => {
          const [row] = await gate`SELECT 1 WHERE ${claim.pid}=ANY(pg_blocking_pids(${reader.pid}))`
          return row
        })
      } finally {
        await unlock()
        await saved
      }
      // The next write is the stop, the job acknowledgement or the first action.
      // PostgreSQL may finish it after a client crash, so cancel just that
      // write as well to simulate losing it on a database restart.
      const writer = await pollFor('the write after the claim', async () => {
        const [row] = await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND ${reader.pid}=ANY(pg_blocking_pids(pid)) AND
            (query ILIKE '%update%workflow_runs%' OR query ILIKE '%update%job_queue%succeeded%')`
        return row
      })
      if (pause === 'after') setWorkflowStatus(workflowId, 'paused')
      await app.crash()
      await sql`SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE datname=current_database()
        AND pid=${writer.pid} AND ${reader.pid}=ANY(pg_blocking_pids(pid))`
      await pollFor('the interrupted write to leave the queue', async () => {
        const [pending] = await sql`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
          AND pid=${writer.pid} AND ${reader.pid}=ANY(pg_blocking_pids(pid))`
        return pending ? null : true
      })
      // Keep the original job and token. Control only when the lease expires.
      await tx`UPDATE job_queue SET locked_until=now()+interval '1 hour'
        WHERE job_id=${reader.job_id}`
      const [firstCommit] = await saved
      return { jobId: reader.job_id as string, firstCommit }
    })
  } finally {
    await unlock()
  }
}
