import postgres from 'postgres'
import { pollFor, supportDb } from './db'
import { supportEnv } from './env'

// Two support connections may already be busy with the competing write
// and the observer. Release the worker independently of both.
export async function withHandoffGate<T>(
  stage: 'insert' | 'policy',
  job: string,
  compete: (tx: postgres.TransactionSql, release: () => Promise<void>, worker: number) => Promise<T>
) {
  const gate = postgres(supportEnv().databaseUrl, { max: 1, onnotice: () => {} })
  const db = supportDb()
  try {
    await gate`BEGIN`
    await gate`SET LOCAL idle_in_transaction_session_timeout='60s'`
    await gate`SET LOCAL lock_timeout='10s'`
    const [holder] = await gate`SELECT pg_backend_pid() AS pid`
    if (stage === 'insert') await gate`LOCK TABLE workflow_runs IN SHARE MODE`
    else await gate`LOCK TABLE sla_policies IN ACCESS EXCLUSIVE MODE`
    await db`UPDATE job_queue SET run_at=now() WHERE job_id=${job}`
    const worker = await pollFor(
      'handoff to reach the ' + stage,
      async () => {
        const [row] = await db`SELECT pid FROM pg_stat_activity
          WHERE datname=current_database() AND ${holder.pid}=ANY(pg_blocking_pids(pid))
          AND query ILIKE ${stage === 'insert' ? '%insert%workflow_runs%' : '%select%from%sla_policies%'}`
        return row
      },
      { timeoutMs: 20_000 }
    )
    const release = async () => {
      await gate`ROLLBACK`
    }
    return await db.begin((tx) => compete(tx, release, worker.pid))
  } finally {
    await gate.end({ timeout: 2 })
  }
}
