import type postgres from 'postgres'
import { pollFor, supportDb } from './db'
import type { RecoveryApp } from './recovery-app'

// The parent lock now precedes the INSERT. Follow the same writer to its
// checkpoint so the crash still rolls back a real, uncommitted reply.
export async function crashDuringReply(
  app: RecoveryApp,
  gate: postgres.ReservedSql,
  chat: string,
  writer: number
) {
  await supportDb().begin(async (tx) => {
    await tx`SET LOCAL lock_timeout='9s'`
    const [hold] = await tx`SELECT pg_backend_pid() AS pid FROM workflow_runs
      WHERE conversation_id=${chat} AND state='running' FOR NO KEY UPDATE`
    await gate`COMMIT`
    await pollFor('the reply to reach its checkpoint', async () => {
      const [row] = await gate`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND pid=${writer} AND ${hold.pid}=ANY(pg_blocking_pids(pid))
        AND query ILIKE '%update%workflow_runs%'`
      return row
    })
    await app.crash()
  })
}
