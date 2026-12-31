/** Stop this test's worker at its next timeline insert. PostgreSQL may finish
 * an already submitted statement even after a client dies. Cancel that one
 * blocked insert as well to model losing the write before commit. */
import { expect } from '@playwright/test'
import { pollFor, supportDb } from './db'
import type { RecoveryApp } from './recovery-app'

export async function loseTimelineWrite(
  app: RecoveryApp,
  proceed: () => Promise<void>,
  observe: () => Promise<void>
) {
  const sql = supportDb()
  const gate = await sql.reserve()
  try {
    await gate`BEGIN`
    await gate`SET LOCAL lock_timeout='10s'`
    await gate`SET LOCAL idle_in_transaction_session_timeout='60s'`
    const [lock] = await gate`SELECT pg_backend_pid() AS pid`
    await gate`LOCK TABLE workflow_run_events IN SHARE MODE`
    await proceed()
    const writer = await pollFor('the run history insert to block', async () => {
      const [row] = await sql`SELECT pid FROM pg_stat_activity
        WHERE datname=current_database() AND ${lock.pid}=ANY(pg_blocking_pids(pid))
          AND query ILIKE '%insert%workflow_run_events%'`
      return row
    })
    await observe()
    await app.crash()
    await sql`SELECT pg_cancel_backend(pid) FROM pg_stat_activity
      WHERE datname=current_database() AND pid=${writer.pid}
        AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%workflow_run_events%'`
    await pollFor('the blocked insert to leave the queue', async () => {
      const [row] = await sql`SELECT pid FROM pg_stat_activity
        WHERE datname=current_database() AND pid=${writer.pid}
          AND ${lock.pid}=ANY(pg_blocking_pids(pid))`
      return row ? null : true
    })
  } finally {
    await gate`ROLLBACK`
    gate.release()
  }
}

/** An open chat declines the rating prompt. Queue a lock on the run
 * while the worker is writing that reason. The insert can then commit
 * but the final update must wait for us. These are the only two test
 * connections, so each observes the other while it is blocked. */
export async function crashAfterSkippedRating(app: RecoveryApp, runId: string, jobId: string) {
  const sql = supportDb()
  const ledger = await sql.reserve()
  const gate = await sql.reserve()
  let released = false
  try {
    await ledger`BEGIN`
    await ledger`SET LOCAL idle_in_transaction_session_timeout='60s'`
    const [history] = await ledger`SELECT pg_backend_pid() AS pid`
    await ledger`SET LOCAL lock_timeout='10s'`
    await ledger`LOCK TABLE workflow_run_events IN SHARE MODE`
    await gate`UPDATE job_queue SET run_at=now() WHERE job_id=${jobId}`
    await pollFor('the skipped rating event', async () => {
      const [writer] = await gate`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND ${history.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%insert%workflow_run_events%'`
      return writer
    })
    await gate`BEGIN`
    await gate`SET LOCAL idle_in_transaction_session_timeout='60s'`
    const [lock] = await gate`SELECT pg_backend_pid() AS pid`
    const holding = gate`SELECT id FROM workflow_runs WHERE id=${runId} FOR NO KEY UPDATE`.execute()
    await pollFor('the completion gate', async () => {
      await ledger`SELECT pg_stat_clear_snapshot()`
      const [row] = await ledger`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND pid=${lock.pid} AND query ILIKE '%workflow_runs%for no key update%'`
      return row
    })
    await ledger`ROLLBACK`
    released = true
    await holding
    const updating = await pollFor('the final state update', async () => {
      const [writer] =
        await ledger`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%update%workflow_runs%'`
      return writer
    })
    const skipped =
      await ledger`SELECT id FROM workflow_run_events WHERE run_id=${runId} AND kind='block_skipped'`
    expect(skipped).toHaveLength(1)
    await app.crash()
    await ledger`SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE datname=current_database()
        AND pid=${updating.pid} AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%update%workflow_runs%'`
    await pollFor('the completion write to leave the queue', async () => {
      const [row] = await ledger`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND pid=${updating.pid} AND ${lock.pid}=ANY(pg_blocking_pids(pid))`
      return row ? null : true
    })
  } finally {
    if (!released) await ledger`ROLLBACK`
    ledger.release()
    await gate`ROLLBACK`
    gate.release()
  }
}
